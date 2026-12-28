import { describe, expect, it, vi } from 'vitest';

import { logger } from '@/server/lib/logger';
import { mockClientQuery, mockGetPoolClient, setupMockClient } from '@/test/dal-helpers';

import { TransactionAbort, withTransaction } from './transaction';

const statements = () => mockClientQuery.mock.calls.map(([sql]) => sql);

describe('withTransaction', () => {
  it('commits, returns the result and gives the connection back', async () => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValue({ rows: [] });

    const result = await withTransaction(async (tx) => {
      expect(tx).toBe(client);
      await tx.query('UPDATE');
      return 'done';
    });

    expect(result).toBe('done');
    expect(statements()).toEqual(['BEGIN', 'UPDATE', 'COMMIT']);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([new Error('insert failed'), new TransactionAbort('patient_not_found')])(
    'rolls back and rethrows %s unchanged', async (error) => {
      const client = setupMockClient();
      mockClientQuery.mockResolvedValue({ rows: [] });

      await expect(withTransaction(() => Promise.reject(error))).rejects.toBe(error);

      expect(statements()).toEqual(['BEGIN', 'ROLLBACK']);
      expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
    },
  );

  it('rolls back when the commit fails', async () => {
    const client = setupMockClient();
    const commitError = new Error('commit failed');
    mockClientQuery.mockImplementation((sql) =>
      sql === 'COMMIT' ? Promise.reject(commitError) : Promise.resolve({ rows: [] }));

    await expect(withTransaction(() => Promise.resolve())).rejects.toBe(commitError);

    expect(statements()).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('drops the connection, logs and keeps the original error when the rollback fails', async () => {
    const client = setupMockClient();
    const logError = vi.spyOn(logger, 'error');
    const error = new TransactionAbort('patient_not_found');
    const rollbackError = new Error('connection lost');
    mockClientQuery.mockImplementation((sql) =>
      sql === 'ROLLBACK' ? Promise.reject(rollbackError) : Promise.resolve({ rows: [] }));

    await expect(withTransaction(() => Promise.reject(error))).rejects.toBe(error);

    expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      { err: rollbackError, source: 'database', errorType: 'rollback_failed' },
      expect.any(String),
    );
  });

  it('passes on a failure to get a connection', async () => {
    const error = new Error('connect timeout');
    mockGetPoolClient.mockRejectedValue(error);
    await expect(withTransaction(() => Promise.resolve())).rejects.toBe(error);
  });
});
