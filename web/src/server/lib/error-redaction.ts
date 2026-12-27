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
  'type', 'message', 'stack', 'digest',
  'code', 'severity', 'schema', 'table', 'column', 'dataType', 'constraint',
  'position', 'file', 'line', 'routine',
]);

/**
 * SQLSTATE classes whose messages name objects or conditions, never values:
 * connection, integrity, authorization, rollback, access rule, resources, state
 * and intervention. Any other class (22 quotes the input) has its message withheld.
 */
const VALUE_FREE_MESSAGE = /^(08|23|28|40|42|53|55|57)/;

type LoggedError = Error & Record<string, unknown>;

function isErrorLike(value: unknown): value is LoggedError {
  return typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string';
}

// By shape, not instanceof: bundling can leave two copies of pg's class. Severity
// or detail is needed because system codes such as EPIPE also look like a SQLSTATE.
function isDatabaseError(err: LoggedError): err is LoggedError & { code: string } {
  return typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && ('severity' in err || 'detail' in err);
}

/** Every string in the error tree that may hold a value, mapped to its replacement. */
function findSensitiveText(
  err: unknown,
  found = new Map<string, string>(),
  seen = new Set<unknown>()
): Map<string, string> {
  if (!isErrorLike(err) || seen.has(err)) return found;
  seen.add(err);

  if (isDatabaseError(err)) {
    const label = `[message withheld: SQLSTATE ${err.code}]`;
    const texts = [err.detail, err.where, err.internalQuery];
    if (!VALUE_FREE_MESSAGE.test(err.code)) texts.push(err.message);
    for (const text of texts) {
      if (typeof text === 'string' && text) found.set(text, label);
    }
  } else if (err.name === 'SyntaxError' && err.message) {
    found.set(err.message, '[message withheld: SyntaxError]');
  }

  const grouped: unknown[] = Array.isArray(err.errors) ? err.errors : [];
  const nested = [err.cause, ...grouped, ...Object.values(err)];
  for (const value of nested) findSensitiveText(value, found, seen);
  return found;
}

function scrub(text: string, sensitive: Map<string, string>): string {
  // Longest first, so a string contained in another can't break up the longer match.
  return [...sensitive]
    .sort(([a], [b]) => b.length - a.length)
    .reduce((result, [value, label]) => result.replaceAll(value, () => label), text);
}

/** Cleans pino's own serialized copy in place; the caller's error is not touched. */
function cleanSerialized(node: Record<string, unknown>, sensitive: Map<string, string>): void {
  const isDatabase = isErrorLike(node.raw) && isDatabaseError(node.raw);
  // Pino serializes `errors` as aggregateErrors but also copies the raw array if it is enumerable.
  if (node.aggregateErrors) delete node.errors;

  for (const [key, value] of Object.entries(node)) {
    if (isDatabase && !DATABASE_ERROR_KEYS.has(key)) {
      delete node[key];
    } else if (typeof value === 'string') {
      node[key] = scrub(value, sensitive);
    } else {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isErrorLike(child)) cleanSerialized(child, sensitive);
      }
    }
  }
}

export function serializeError(err: unknown): unknown {
  if (!isErrorLike(err)) return err;
  const serialized = stdSerializers.err(err);
  cleanSerialized(serialized, findSensitiveText(err));
  return serialized;
}

/** The error's own stack, for the copy the GCP config makes outside the serializer. */
export function safeStack(err: Error): string | undefined {
  return err.stack && scrub(err.stack, findSensitiveText(err));
}

/**
 * Cleans the log message, which serializers can't match to its error. Covers
 * messages built from err.message and pino's fallback to err.message.
 */
export const redactErrorMessage: NonNullable<NonNullable<LoggerOptions['hooks']>['logMethod']> = function (
  args,
  method
) {
  const [first, ...rest] = args as unknown[];
  const err = first instanceof Error ? first : (first as { err?: unknown } | null | undefined)?.err;
  const sensitive = findSensitiveText(err);
  if (sensitive.size === 0) return method.apply(this, args);

  if (rest[0] === undefined) rest[0] = (err as Error).message;
  const cleaned = rest.map((arg) => (typeof arg === 'string' ? scrub(arg, sensitive) : arg));
  return method.apply(this, [first, ...cleaned] as typeof args);
};
