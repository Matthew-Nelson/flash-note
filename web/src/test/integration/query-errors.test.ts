import { inspect } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

/**
 * Next.js prints unhandled server errors itself, with every field, so an error has
 * to be clean before it leaves the query. inspect() is what console.error prints.
 * All patient details are invented.
 */
describe.skipIf(!process.env.DATABASE_URL_TEST)('query errors with PostgreSQL', () => {
  let database: TestDbHandle;
  let server: typeof import('@/server/db');

  const failure = (query: Promise<unknown>) => query.then(
    () => { throw new Error('Expected the query to fail'); },
    (error: unknown) => error as Error & { code: string; constraint?: string },
  );

  beforeAll(async () => {
    database = await (await import('@/test/db-harness')).setupTestDb();
    server = await import('@/server/db');
    await database.pool.query(
      "CREATE TABLE fictional_people (last_name text CONSTRAINT fictional_check CHECK (last_name = 'x'))",
    );
  });

  afterAll(async () => {
    await database?.pool.query('DROP TABLE IF EXISTS fictional_people');
    await database?.cleanup();
    if (server) await server.db.end();
  });

  it.each(['pool', 'client'])('keeps row and parameter values out of errors from a %s query', async (source) => {
    const client = source === 'client' ? await server.getPoolClient() : null;
    const connection = client ?? server.db;
    try {
      const failingRow = await failure(
        connection.query('INSERT INTO fictional_people VALUES ($1)', ['Quillfeather']),
      );
      expect(inspect(failingRow)).not.toContain('Quillfeather');
      expect(failingRow).toMatchObject({ code: '23514', constraint: 'fictional_check' });
      expect(failingRow.message).toContain('violates check constraint "fictional_check"');

      const badInput = await failure(connection.query('SELECT $1::date', ['Quillfeather']));
      expect(inspect(badInput)).not.toContain('Quillfeather');
      expect(badInput).toMatchObject({ code: '22007', message: '[message withheld: SQLSTATE 22007]' });
      expect(badInput.stack).toContain('query-errors.test.ts');

      expect((await connection.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    } finally {
      client?.release();
    }
  });
});
