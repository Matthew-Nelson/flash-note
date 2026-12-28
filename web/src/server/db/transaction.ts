import 'server-only';

import type pg from 'pg';

import { getPoolClient } from '@/server/db';

/**
 * An expected refusal inside a transaction. Throwing it rolls back, and `code`
 * is the error code for the caller to return.
 */
export class TransactionAbort extends Error {
  constructor(readonly code: string) {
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
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may still be open, so the next caller must not get this connection.
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}
