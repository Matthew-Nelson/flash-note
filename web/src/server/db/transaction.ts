import 'server-only';

import type pg from 'pg';

import { getPoolClient } from '@/server/db';
import { logger } from '@/server/lib/logger';

/**
 * An expected refusal inside a transaction. Throwing it rolls back, and `code`
 * is the error code for the caller to return.
 */
export class TransactionAbort<Code extends string = string> extends Error {
  constructor(readonly code: Code) {
    super(code);
    this.name = 'TransactionAbort';
  }
}

/**
 * Run `fn` in a transaction on its own connection. Any throw rolls back and
 * reaches the caller unchanged, as does a failure to get a connection.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPoolClient();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    const { command } = await client.query('COMMIT');
    // PostgreSQL answers COMMIT with ROLLBACK, not an error, when fn hid a failed query.
    if (command === 'ROLLBACK') throw new Error('Transaction was rolled back on COMMIT');
    return result;
  } catch (error) {
    try {
      // After a failed COMMIT there may be nothing left to roll back; PostgreSQL only warns.
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      // The transaction may still be open, so the next caller must not get this connection.
      broken = true;
      logger.error(
        { err: rollbackError, source: 'database', errorType: 'rollback_failed' },
        'Transaction rollback failed',
      );
    }
    throw error;
  } finally {
    client.release(broken);
  }
}
