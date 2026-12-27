import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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

  it.each([
    ['UPDATE fictional_people SET id = NULL', '23502', 'null value in column "id"'],
    ['ALTER TABLE fictional_people ALTER last_name TYPE date USING last_name::date', '22007', 'message withheld'],
  ])('keeps row values out of the output of a failed migration: %s', (statement, code, message) => {
    // Beside the real script, so that it resolves the same packages.
    const directory = fs.mkdtempSync(path.join(process.cwd(), '.migrate-test-'));
    try {
      fs.mkdirSync(path.join(directory, 'migrations'));
      fs.copyFileSync('src/server/db/migrate.ts', path.join(directory, 'migrate.ts'));
      fs.writeFileSync(path.join(directory, 'migrations/999_fails.sql'), `
        CREATE TEMP TABLE fictional_people (id int NOT NULL, last_name text);
        INSERT INTO fictional_people VALUES (7, 'Quillfeather');
        ${statement};`);

      const result = spawnSync('node_modules/.bin/tsx', [path.join(directory, 'migrate.ts')], { encoding: 'utf8' });

      expect(result.status).toBe(1);
      const output = result.stdout + result.stderr;
      expect(output).toContain('Migration failed');
      expect(output).toContain(code);
      expect(output).toContain(message);
      expect(output).not.toContain('Quillfeather');
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  });
});
