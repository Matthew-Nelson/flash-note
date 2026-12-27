import { beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import pino from 'pino';

/**
 * Asserts on the JSON the real logger emits with NODE_ENV=production, because
 * the GCP config adds its own copy of the stack after our options are applied.
 * All patient details below are invented.
 */

type Entry = Record<string, unknown> & { err: Record<string, unknown> };

let logger: pino.Logger;
let lines: string[];

function lastEntry(): Entry {
  return JSON.parse(lines[lines.length - 1]) as Entry;
}

beforeEach(async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('LOG_LEVEL', 'info');
  // Without a project ID the GCP config asks the metadata server for one.
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'test-project');
  vi.resetModules();
  ({ logger } = await import('./logger'));
  lines = [];
  Object.assign(logger, {
    [pino.symbols.streamSym]: { write: (line: string) => lines.push(line) },
  });
});

function pgError(message: string, fields: Partial<pg.DatabaseError>): pg.DatabaseError {
  return Object.assign(new pg.DatabaseError(message, message.length, 'error'), {
    severity: 'ERROR',
    ...fields,
  });
}

const failingRow = () =>
  pgError('new row for relation "patients" violates check constraint "patients_name_check"', {
    code: '23514',
    detail: 'Failing row contains (7, Zelda, Quillfeather, 1961-02-03).',
    where: 'COPY patients, line 1: "Zelda Quillfeather"',
    internalQuery: "SELECT 'Quillfeather'",
    schema: 'public',
    table: 'patients',
    column: 'last_name',
    constraint: 'patients_name_check',
    routine: 'ExecConstraints',
  });

const invalidInput = () =>
  pgError('invalid input syntax for type date: "Quillfeather"', {
    code: '22P02',
    where: "unnamed portal parameter $1 = 'Quillfeather'",
    routine: 'DateTimeParseError',
  });

function parseFailure(): Error {
  try {
    JSON.parse('Quillfeather reports knee pain');
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected JSON.parse to fail');
}

describe('production error logging', () => {
  it('drops the row values from a constraint failure and keeps what identifies it', () => {
    logger.error({ err: failingRow(), source: 'action_create_patient' }, 'Create patient failed');

    expect(lines[0]).not.toMatch(/Zelda|Quillfeather|1961/);
    const entry = lastEntry();
    expect(entry.message).toBe('Create patient failed');
    expect(entry.err).toMatchObject({
      type: 'DatabaseError',
      message: 'new row for relation "patients" violates check constraint "patients_name_check"',
      code: '23514',
      table: 'patients',
      column: 'last_name',
      constraint: 'patients_name_check',
    });
    expect(entry.stack_trace).toMatch(/\n\s+at /);
  });

  it('withholds a message that quotes the input, including in both stacks', () => {
    logger.error({ err: invalidInput() }, 'Update patient failed');

    expect(lines[0]).not.toContain('Quillfeather');
    const entry = lastEntry();
    expect(entry.err.code).toBe('22P02');
    expect(entry.err.message).toBe('[message withheld: SQLSTATE 22P02]');
    expect(entry.err.stack).toMatch(/\n\s+at /);
    expect(entry.stack_trace).toMatch(/\n\s+at /);
  });

  it.each([
    ['the error alone', (err: Error) => logger.error(err)],
    ['an err field without a message', (err: Error) => logger.error({ err })],
    ['a message built from the error', (err: Error) => logger.error({ err }, `[page] ${err.message}`)],
    ['a format argument', (err: Error) => logger.error({ err }, 'failed: %s', err.message)],
    ['a child logger', (err: Error) => logger.child({ source: 'x' }).error(err)],
    ['child bindings', (err: Error) => logger.child({ err }).error('failed')],
  ])('covers %s', (_name, log) => {
    log(invalidInput());

    expect(lines[0]).not.toContain('Quillfeather');
    expect(lines[0]).toContain('SQLSTATE 22P02');
  });

  it('covers a database error nested as a cause and quoted by its wrapper', () => {
    const cause = invalidInput();
    const err = new Error(`Save failed: ${cause.message}`, { cause });
    logger.error({ err }, 'Save note failed');

    expect(lines[0]).not.toContain('Quillfeather');
    expect(lastEntry().err.message).toContain('Save failed: [message withheld: SQLSTATE 22P02]');
  });

  it('covers database errors inside an AggregateError', () => {
    logger.error({ err: new AggregateError([failingRow(), invalidInput()], 'both failed') }, 'failed');

    expect(lines[0]).not.toMatch(/Zelda|Quillfeather|1961/);
    expect(lastEntry().err.aggregateErrors).toMatchObject([{ code: '23514' }, { code: '22P02' }]);
  });

  it('covers errors held in enumerable properties, including cycles', () => {
    const err = Object.assign(new Error('batch failed'), {
      errors: [failingRow()],
      original: invalidInput(),
    });
    Object.assign(err.original, { cause: err });
    logger.error({ err }, 'failed');

    expect(lines[0]).not.toMatch(/Zelda|Quillfeather|1961/);
    expect(lastEntry().err.original).toMatchObject({ code: '22P02' });
  });

  it('withholds a JSON parse message, which quotes the text being parsed', () => {
    const cause = parseFailure();
    expect(cause.message).toContain('Quill');
    logger.error({ err: new Error('Invalid JSON in Gemini response', { cause }) }, 'failed');

    expect(lines[0]).not.toContain('Quill');
    expect(lastEntry().err.message).toBe(
      'Invalid JSON in Gemini response: [message withheld: SyntaxError]'
    );
  });

  it('leaves ordinary errors and values intact', () => {
    const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' });
    logger.error({ err, userId: 'user-1' }, 'Email send failed');

    const entry = lastEntry();
    expect(entry.userId).toBe('user-1');
    expect(entry.stack_trace).toBe(err.stack);
    expect(entry.err).toMatchObject({
      type: 'Error',
      message: 'write EPIPE',
      stack: err.stack,
      code: 'EPIPE',
      syscall: 'write',
    });

    logger.error({ err: 'not an error' }, 'odd');
    expect(lastEntry().err).toBe('not an error');
    logger.info('plain');
    expect(lastEntry().message).toBe('plain');
  });

  it('logs neither the search term nor the row for an unhandled page error', async () => {
    const { onRequestError } = await import('@/instrumentation');
    await onRequestError(
      invalidInput(),
      { method: 'GET', path: '/dashboard/patients?q=Quillfeather', headers: {} },
      { routerKind: 'App Router', routeType: 'render', routePath: '/dashboard/patients', revalidateReason: undefined }
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('Quillfeather');
    expect(lastEntry()).toMatchObject({
      url: '/dashboard/patients',
      message: '[render] [message withheld: SQLSTATE 22P02]',
    });
  });
});
