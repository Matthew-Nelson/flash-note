import { describe, expect, it } from 'vitest';
import { setupTestDb } from '../db-harness';
import lockTestDatabase from '../db-run-lock';

describe.skipIf(!process.env.DATABASE_URL_TEST)('integration database lock', () => {
  // No file holds the database here, as between two files of a run.
  it('refuses another run for as long as this one lasts', async () => {
    await expect(lockTestDatabase()).rejects.toThrow(/Another test run is using this database/);
  });

  it('refuses a second run without resetting the schema of the first', async () => {
    const first = await setupTestDb();
    try {
      await first.pool.query('CREATE TABLE first_run_marker (id int)');

      await expect(setupTestDb()).rejects.toThrow(/Another test file is using this database/);

      await expect(first.pool.query('SELECT * FROM first_run_marker')).resolves.toBeDefined();
    } finally {
      await first.cleanup();
    }
  }, 60_000);

  it('frees the database for the next run on cleanup', async () => {
    await (await setupTestDb()).cleanup();
    await (await setupTestDb()).cleanup();
  }, 60_000);
});
