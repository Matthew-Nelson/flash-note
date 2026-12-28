/**
 * Real-database integration harness for Phase 4 PHI integration tests.
 *
 * Boots a clean Postgres pool against DATABASE_URL_TEST and applies
 * schema migrations in order. Tests using this harness must be skipped when
 * DATABASE_URL_TEST is not set (use `describe.skipIf(!process.env.DATABASE_URL_TEST)`).
 *
 * Why a real DB (not mocks): the phi-migration.test.ts suite exercises
 * PostgreSQL triggers, check constraints, and foreign keys — these cannot be
 * meaningfully mocked. Unit tests of DAL modules continue to mock pg.query.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { parseTestDatabaseUrl } from './database-url';

const { Pool } = pg;

// Keeps test files of one run apart if they are started in parallel.
// Not 1: the migration runner takes that one while this is held.
const TEST_RUN_LOCK = 2;

export interface TestDbHandle {
  pool: pg.Pool;
  cleanup: () => Promise<void>;
}

/**
 * Apply schema migrations against the DATABASE_URL_TEST database and return
 * a Pool + cleanup function. Throws if DATABASE_URL_TEST is not set.
 *
 * The caller is responsible for calling cleanup() in an afterAll hook.
 *
 * Tables are dropped (CASCADE) before migrations are applied, so each test run
 * starts from a clean slate. This is safe for a dedicated test DB only — never
 * run against a database that may contain real data.
 */
export async function setupTestDb(): Promise<TestDbHandle> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    throw new Error(
      'DATABASE_URL_TEST not set — integration tests using db-harness must be skipped.'
    );
  }

  parseTestDatabaseUrl(url, 'test');
  if (process.env.DATABASE_URL !== url) {
    throw new Error('DATABASE_URL must match DATABASE_URL_TEST. Use pnpm test:db to set both.');
  }

  // One connection more than the tests use: the lock holds it until cleanup.
  const pool = new Pool({ connectionString: url, max: 5 });
  let lock: pg.PoolClient | undefined;
  const close = async (): Promise<void> => {
    // Destroying the connection is what frees its advisory lock.
    lock?.release(true);
    await pool.end();
  };
  try {
    lock = await pool.connect();
    const { rows } = await lock.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked', [TEST_RUN_LOCK],
    );
    if (!rows[0]?.locked) {
      throw new Error(
        'Another test file is using this database. Database test files cannot run in parallel: use pnpm test:db.'
      );
    }
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
    await pool.query('CREATE SCHEMA public');

    // Use the same migration history and execution order as deployment.
    execFileSync(
      path.join(process.cwd(), 'node_modules/.bin/tsx'),
      [path.join(process.cwd(), 'src/server/db/migrate.ts')],
      { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } },
    );
  } catch (error) {
    await close();
    throw error;
  }

  return { pool, cleanup: close };
}

/** Make inserts matching a condition fail for the duration of a callback. */
export async function withFailingInsert(
  pool: pg.Pool,
  table: string,
  condition: string,
  run: () => Promise<void>,
): Promise<void> {
  await pool.query(
    `CREATE FUNCTION reject_insert() RETURNS trigger AS $$
     BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql;
     CREATE TRIGGER reject_insert BEFORE INSERT ON ${table}
     FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION reject_insert()`,
  );
  try { await run(); } finally {
    await pool.query('DROP FUNCTION reject_insert() CASCADE');
  }
}
