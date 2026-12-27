import 'server-only';

import { stdSerializers, type LoggerOptions } from 'pino';

/**
 * Keeps patient values out of logged errors.
 *
 * Postgres puts row and parameter values in an error's `detail`, `where`,
 * `internalQuery` and, for some codes, its message. V8 quotes the text being
 * parsed in JSON.parse messages. Pino logs all of these by default, and key-based
 * redaction can't help once a value is inside a message or a stack.
 */

/** An allowlist, so a field added by a later pg version is dropped, not leaked. */
const DATABASE_ERROR_KEYS = new Set([
  'digest', 'code', 'severity', 'schema', 'table', 'column', 'dataType', 'constraint',
  'position', 'file', 'line', 'routine',
]);

/**
 * SQLSTATE classes whose built-in messages name objects or conditions, not values:
 * connection, integrity, authorization, rollback, resources, state and intervention.
 * Any other class has its message withheld. That includes 42: a parameter cast to
 * regclass or parsed by to_tsquery is quoted in a 42P01 or 42601 message.
 */
const VALUE_FREE_MESSAGE = /^(08|23|28|40|53|55|57)/;

const SQLSTATE = /^[0-9A-Z]{5}$/;

type ErrorLike = { message: string } & Record<string, unknown>;

function isErrorLike(value: unknown): value is ErrorLike {
  return typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string';
}

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// By shape, not instanceof: bundling can leave two copies of pg's class. Severity
// or detail is needed because system codes such as EPIPE also look like a SQLSTATE.
function isDatabaseError(err: ErrorLike): err is ErrorLike & { code: string } {
  return typeof err.code === 'string' && SQLSTATE.test(err.code) && ('severity' in err || 'detail' in err);
}

/** RAISE can attach any SQLSTATE to any text, so its code says nothing about its message. */
function hasValueFreeMessage(err: ErrorLike & { code: string }): boolean {
  return VALUE_FREE_MESSAGE.test(err.code) && err.routine !== 'exec_stmt_raise';
}

function withheldMessage(code: string): string {
  return `[message withheld: SQLSTATE ${code}]`;
}

/**
 * Removes row and parameter values from a database error itself, not a copy.
 * Next.js prints unhandled server errors with every field, outside our logger, so
 * the connection pool calls this before an error leaves the query.
 */
export function stripDatabaseValues(err: unknown): void {
  if (!isErrorLike(err) || !isDatabaseError(err)) return;
  if (!hasValueFreeMessage(err) && err.message) {
    const label = withheldMessage(err.code);
    // The stack repeats the message.
    if (typeof err.stack === 'string') err.stack = err.stack.replaceAll(err.message, () => label);
    err.message = label;
  }
  for (const key of Object.keys(err)) {
    if (key !== 'name' && !DATABASE_ERROR_KEYS.has(key)) delete err[key];
  }
}

/** Every string reachable from the error that may hold a value, mapped to its replacement. */
function findSensitiveText(
  value: unknown,
  found = new Map<string, string>(),
  seen = new Set<unknown>()
): Map<string, string> {
  if (typeof value !== 'object' || value === null || seen.has(value)) return found;
  seen.add(value);

  if (isErrorLike(value)) {
    if (isDatabaseError(value)) {
      const label = withheldMessage(value.code);
      const texts = [value.detail, value.where, value.internalQuery];
      if (!hasValueFreeMessage(value)) texts.push(value.message);
      for (const text of texts) {
        if (typeof text === 'string' && text) found.set(text, label);
      }
    } else if (value.name === 'SyntaxError' && value.message) {
      found.set(value.message, '[message withheld: SyntaxError]');
    }
    // Neither is enumerable on a built-in error, so Object.values misses them.
    findSensitiveText(value.cause, found, seen);
    findSensitiveText(value.errors, found, seen);
  } else if (!Array.isArray(value) && !isPlainObject(value)) {
    return found;
  }

  for (const child of Object.values(value)) findSensitiveText(child, found, seen);
  return found;
}

function scrub(text: string, sensitive: Map<string, string>): string {
  // Longest first, so a string contained in another can't break up the longer match.
  return [...sensitive]
    .sort(([a], [b]) => b.length - a.length)
    .reduce((result, [value, label]) => result.replaceAll(value, () => label), text);
}

/** Copies rather than edits: anything reachable from an error may belong to the caller. */
function cleanCopy(value: unknown, sensitive: Map<string, string>, ancestors: unknown[] = []): unknown {
  if (typeof value === 'string') return scrub(value, sensitive);
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.includes(value)) return '[Circular]';

  const copy = (child: unknown) => cleanCopy(child, sensitive, [...ancestors, value]);
  if (Array.isArray(value)) return value.map(copy);
  if (isErrorLike(value) && (!isPlainObject(value) || isDatabaseError(value))) {
    return cleanError(value, copy);
  }
  if (value instanceof Date) return value;
  // Anything else may hold connection details or data. pg-pool, for one, attaches its client.
  if (!isPlainObject(value)) return `[${value.constructor.name}]`;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copy(child)]));
}

function cleanError(err: ErrorLike, copy: (value: unknown) => unknown): Record<string, unknown> {
  // Pino's serializer tags the object it is given and recurses into its properties,
  // so give it a stand-in with only what it needs to join the causes' messages.
  const { message, stack } = stdSerializers.err({
    name: '',
    message: err.message,
    stack: err.stack as string | undefined,
    cause: err.cause,
  });
  const result: Record<string, unknown> = {
    type: err.constructor.name,
    message: copy(message),
    stack: copy(stack),
  };
  const isDatabase = isDatabaseError(err);
  if (Array.isArray(err.errors) && !isDatabase) result.aggregateErrors = copy(err.errors);

  for (const [key, value] of Object.entries(err)) {
    // As pino does: causes are already in the message and stack, and `raw` is reserved
    // (Stripe keeps the whole API response there).
    if (key in result || key === 'raw' || (key === 'cause' && isErrorLike(value))) continue;
    if (key === 'errors' && result.aggregateErrors) continue;
    if (isDatabase && !DATABASE_ERROR_KEYS.has(key)) continue;
    result[key] = copy(value);
  }
  return result;
}

/** Logged when cleaning fails: a log call must not throw, or fall back to the raw error. */
function withheldError(err: unknown): { type: string; message: string; code?: string } {
  try {
    const { constructor, code } = err as { constructor: { name: string }; code?: unknown };
    const type = constructor.name;
    if (typeof code !== 'string' || !SQLSTATE.test(code)) {
      return { type, message: `[error withheld: ${type}]` };
    }
    return { type, message: `[error withheld: ${type} ${code}]`, code };
  } catch {
    return { type: 'unknown', message: '[error withheld: unknown]' };
  }
}

export function serializeError(err: unknown): unknown {
  try {
    if (!isErrorLike(err)) return err;
    const sensitive = findSensitiveText(err);
    return cleanError(err, (value) => cleanCopy(value, sensitive, [err]));
  } catch {
    return withheldError(err);
  }
}

/** The error's own stack, for the copy the GCP config makes outside the serializer. */
export function safeStack(err: Error): string | undefined {
  try {
    return err.stack && scrub(err.stack, findSensitiveText(err));
  } catch {
    return withheldError(err).message;
  }
}

/** The log arguments after the merge object, with values quoted from its error removed. */
function cleanMessageArgs(err: unknown, rest: unknown[]): unknown[] {
  try {
    const sensitive = findSensitiveText(err);
    if (sensitive.size === 0) return rest;
    // Without a message pino falls back to the raw err.message.
    const args = rest[0] === undefined ? [(err as Error).message] : rest;
    return args.map((arg) => (typeof arg === 'string' ? scrub(arg, sensitive) : arg));
  } catch {
    return [withheldError(err).message];
  }
}

/** Cleans the log message, which serializers can't match to its error. */
export const redactErrorMessage: NonNullable<NonNullable<LoggerOptions['hooks']>['logMethod']> = function (
  args,
  method
) {
  const [first, ...rest] = args as unknown[];
  const err = first instanceof Error ? first : (first as { err?: unknown } | null | undefined)?.err;
  return method.apply(this, [first, ...cleanMessageArgs(err, rest)] as typeof args);
};
