/**
 * Vitest globalSetup. Holds the test database for the whole run, because the
 * harness's own lock is free between one test file and the next.
 */
import pg from 'pg';
import { parseTestDatabaseUrl } from './database-url';

// Not 1 (migration runner) or 2 (db-harness): both are taken while this is held.
const TEST_RUN_LOCK = 3;

export default async function lockTestDatabase(): Promise<(() => Promise<void>) | undefined> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) return;
  parseTestDatabaseUrl(url, 'test');

  // PostgreSQL drops the lock with the connection, so a killed run frees it.
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const { rows } = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS locked', [TEST_RUN_LOCK],
  );
  if (!rows[0]?.locked) {
    await client.end();
    throw new Error(
      'Another test run is using this database. Wait for it to finish, or point DATABASE_URL_TEST at another one.'
    );
  }
  return () => client.end();
}
