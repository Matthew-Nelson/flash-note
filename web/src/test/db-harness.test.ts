import { describe, expect, it, vi } from 'vitest';
import { setupTestDb } from './db-harness';
import lockTestDatabase from './db-run-lock';

const openPool = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({
  default: { Pool: class {
    constructor() {
      openPool();
      throw new Error('Pool must not open for an unsafe test target');
    }
  } },
}));

describe('integration database guard', () => {
  it.each([
    'postgres://localhost/flashnote',
    'postgres://db.example.test/flashnote_test',
    'postgres://localhost/flashnote_test?dbname=flashnote',
  ])('rejects an unsafe database before connecting', async url => {
    vi.stubEnv('DATABASE_URL_TEST', url);
    vi.stubEnv('DATABASE_URL', url);
    await expect(setupTestDb()).rejects.toThrow(/local PostgreSQL database ending in _test/);
    expect(openPool).not.toHaveBeenCalled();
  });

  it('takes no run lock without a test database', async () => {
    vi.stubEnv('DATABASE_URL_TEST', '');
    await expect(lockTestDatabase()).resolves.toBeUndefined();
  });

  it('requires the application pool and harness to use the same database', async () => {
    vi.stubEnv('DATABASE_URL_TEST', 'postgres://localhost/flashnote_test');
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/flashnote');
    await expect(setupTestDb()).rejects.toThrow(/must match DATABASE_URL_TEST/);
    expect(openPool).not.toHaveBeenCalled();
  });
});
