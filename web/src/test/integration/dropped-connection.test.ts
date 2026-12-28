import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type { TestDbHandle } from '@/test/db-harness';

/** An 'error' event nobody listens for would fail the run as an uncaught exception. */
describe.skipIf(!process.env.DATABASE_URL_TEST)('a connection PostgreSQL drops', () => {
  let database: TestDbHandle;
  let server: typeof import('@/server/db');
  let logger: typeof import('@/server/lib/logger').logger;

  beforeAll(async () => {
    database = await (await import('@/test/db-harness')).setupTestDb();
    server = await import('@/server/db');
    ({ logger } = await import('@/server/lib/logger'));
  });

  afterAll(async () => {
    await database?.cleanup();
    if (server) await server.db.end();
  });

  const backend = async (client: PoolClient) =>
    (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;

  const terminate = (pid: number | undefined) =>
    database.pool.query('SELECT pg_terminate_backend($1)', [pid]);

  // Not events.once, which would add the missing error listener itself.
  const closed = (client: PoolClient) => new Promise<void>((resolve) => client.once('end', resolve));

  async function expectOneLogAndANewConnection(
    errorLog: { mock: { calls: unknown[][] } },
    droppedPid: number | undefined,
  ) {
    expect(errorLog.mock.calls).toEqual([
      [expect.objectContaining({ source: 'database', errorType: 'pool_error' }), 'PostgreSQL connection error'],
    ]);
    const next = await server.getPoolClient();
    try {
      expect(await backend(next)).not.toBe(droppedPid);
    } finally {
      next.release();
    }
  }

  it('is logged once when dropped between the queries of its user', async () => {
    const errorLog = vi.spyOn(logger, 'error');
    const client = await server.getPoolClient();
    const pid = await backend(client);
    const end = closed(client);

    await terminate(pid);
    await end;

    await expect(client.query('SELECT 1')).rejects.toThrow();
    client.release();
    await expectOneLogAndANewConnection(errorLog, pid);
  });

  it('fails the query running on it and is logged once', async () => {
    const errorLog = vi.spyOn(logger, 'error');
    const client = await server.getPoolClient();
    const pid = await backend(client);
    const end = closed(client);
    const running = expect(client.query('SELECT pg_sleep(30)')).rejects.toMatchObject({ code: '57P01' });
    await vi.waitFor(async () => {
      const { rows } = await database.pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'",
        [pid],
      );
      expect(rows).toHaveLength(1);
    });

    await terminate(pid);
    await running;
    await end;

    client.release();
    await expectOneLogAndANewConnection(errorLog, pid);
  });

  it('is logged once when dropped while idle in the pool', async () => {
    const errorLog = vi.spyOn(logger, 'error');
    const client = await server.getPoolClient();
    const pid = await backend(client);
    const end = closed(client);
    client.release();

    await terminate(pid);
    await end;

    await expectOneLogAndANewConnection(errorLog, pid);
  });
});
