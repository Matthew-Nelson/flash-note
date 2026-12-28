import 'server-only';

import type pg from 'pg';
import { z } from 'zod';

import { db, getPoolClient } from '@/server/db';
import type { User, SubscriptionStatus } from '@/server/types';
import type { UserRow } from '@/lib/types/database';

// Zod schema to validate subscription_status from DB (same pattern as orgRoleSchema in organization-members.ts)
const subscriptionStatusSchema = z.enum(['trialing', 'active', 'canceled', 'past_due', 'unpaid']);

// Shared column list — update here when adding new user fields
const USER_COLUMNS = `
  id, email, password_hash, stripe_customer_id, subscription_id,
  subscription_status, trial_ends_at, created_at, updated_at,
  failed_login_attempts, locked_until, last_failed_login_at,
  email_verified, email_verified_at, organization_id,
  is_deleted, deleted_at
`;

/**
 * Transform database row (snake_case) to User type (camelCase)
 */
function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    stripeCustomerId: row.stripe_customer_id,
    subscriptionId: row.subscription_id,
    subscriptionStatus: subscriptionStatusSchema.parse(row.subscription_status),
    trialEndsAt: row.trial_ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    failedLoginAttempts: row.failed_login_attempts ?? 0,
    lockedUntil: row.locked_until,
    lastFailedLoginAt: row.last_failed_login_at,
    emailVerified: row.email_verified ?? false,
    emailVerifiedAt: row.email_verified_at,
    organizationId: row.organization_id ?? null,
    isDeleted: row.is_deleted ?? false,
    deletedAt: row.deleted_at ?? null,
  };
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE LOWER(email) = $1 AND NOT is_deleted`,
    [email.toLowerCase().trim()]
  );

  if (result.rows.length === 0) return null;
  return rowToUser(result.rows[0]);
}

export async function findUserById(id: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 AND NOT is_deleted`,
    [id]
  );

  if (result.rows.length === 0) return null;
  return rowToUser(result.rows[0]);
}

// H-12 fix: Check rows.length before accessing result.rows[0]
export async function createUser(
  email: string,
  passwordHash: string
): Promise<User> {
  const normalizedEmail = email.toLowerCase().trim();
  const result = await db.query<UserRow>(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     RETURNING ${USER_COLUMNS}`,
    [normalizedEmail, passwordHash]
  );

  if (result.rows.length === 0) {
    throw new Error('createUser: INSERT RETURNING returned no rows');
  }
  return rowToUser(result.rows[0]);
}

// H-12 fix: Check rows.length before accessing result.rows[0]
export async function createUserWithClient(
  client: pg.PoolClient,
  email: string,
  passwordHash: string
): Promise<User> {
  const normalizedEmail = email.toLowerCase().trim();
  const result = await client.query<UserRow>(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     RETURNING ${USER_COLUMNS}`,
    [normalizedEmail, passwordHash]
  );

  if (result.rows.length === 0) {
    throw new Error('createUserWithClient: INSERT RETURNING returned no rows');
  }
  return rowToUser(result.rows[0]);
}

/**
 * Run a subscription update and its audit row in one transaction. Do not call Stripe
 * inside: a slow answer would keep the connection, and a burst would empty the pool.
 */
export async function withBillingTransaction<T>(
  work: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPoolClient();
  let unusable = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Its transaction could still be open, so it must not go back to the pool.
      unusable = true;
    }
    throw error;
  } finally {
    client.release(unusable);
  }
}

export interface StoredSubscription {
  subscriptionId: string | null;
  status: SubscriptionStatus;
  /**
   * updated_at as text, because a Date drops the microseconds. Only compare it for
   * equality: the clock can go backwards.
   */
  version: string;
}

/** Read before asking Stripe, so that the write can tell whether anything changed since. */
export async function findSubscription(userId: string): Promise<StoredSubscription | null> {
  const result = await db.query<{ subscription_id: string | null; subscription_status: string; version: string }>(
    `SELECT subscription_id, subscription_status, updated_at::text AS version
     FROM users WHERE id = $1 AND NOT is_deleted`,
    [userId]
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    subscriptionId: row.subscription_id,
    status: subscriptionStatusSchema.parse(row.subscription_status),
    version: row.version,
  };
}

// The three updates below use clock_timestamp(). NOW() is when the transaction started,
// which can be before another write that this one waited for.

/**
 * Store a different subscription for the user. Returns false if nothing changed,
 * because the row is no longer the version the caller read.
 */
export async function updateUserSubscription(
  client: pg.PoolClient,
  userId: string,
  version: string,
  stripeCustomerId: string,
  subscriptionId: string,
  status: SubscriptionStatus
): Promise<boolean> {
  const result = await client.query(
    `UPDATE users SET
       stripe_customer_id = $1,
       subscription_id = $2,
       subscription_status = $3,
       updated_at = clock_timestamp()
     WHERE id = $4 AND NOT is_deleted AND updated_at = $5::timestamptz`,
    [stripeCustomerId, subscriptionId, status, userId, version]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Update the status of the subscription the user has. Returns false if nothing changed,
 * because the row is no longer the version the caller read. Call it even when the
 * status is the same: the new version stops an older answer from being stored later.
 */
export async function updateSubscriptionStatus(
  client: pg.PoolClient,
  userId: string,
  version: string,
  status: SubscriptionStatus
): Promise<boolean> {
  const result = await client.query(
    `UPDATE users SET subscription_status = $1, updated_at = clock_timestamp()
     WHERE id = $2 AND NOT is_deleted AND updated_at = $3::timestamptz`,
    [status, userId, version]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Change only the version, after an event for a subscription the user does not have. A
 * checkout may be about to store that subscription with a status it read before the event.
 * Returns false if the subscription has been stored since, or the user is gone.
 */
export async function changeVersionUnlessStored(
  userId: string,
  subscriptionId: string
): Promise<boolean> {
  const result = await db.query(
    `UPDATE users SET updated_at = clock_timestamp()
     WHERE id = $1 AND NOT is_deleted AND subscription_id IS DISTINCT FROM $2`,
    [userId, subscriptionId]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function markEmailVerified(
  userId: string,
  client?: pg.PoolClient
): Promise<void> {
  await (client ?? db).query(
    `UPDATE users
     SET email_verified = TRUE,
         email_verified_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND NOT is_deleted`,
    [userId]
  );
}

/**
 * Update password hash. Returns number of affected rows (0 = user not found or soft-deleted).
 * Accepts optional PoolClient for transaction composition
 * (Rule 1: password reset = update password + invalidate sessions + reset lockout).
 */
export async function updatePassword(
  userId: string,
  passwordHash: string,
  client?: pg.PoolClient
): Promise<number> {
  const result = await (client ?? db).query(
    `UPDATE users
     SET password_hash = $1,
         updated_at = NOW()
     WHERE id = $2 AND NOT is_deleted`,
    [passwordHash, userId]
  );
  return result.rowCount ?? 0;
}

/**
 * Lock the user row, but only if its password hash is still the given one.
 * Until the transaction ends, a password reset waits for this lock; if one was
 * already committing, this waits for it and returns false. Logins for one user
 * also wait for each other, so each counts the others' sessions against the limit.
 */
export async function lockUserWithPasswordHash(
  client: pg.PoolClient,
  userId: string,
  passwordHash: string
): Promise<boolean> {
  const result = await client.query(
    'SELECT id FROM users WHERE id = $1 AND password_hash = $2 AND NOT is_deleted FOR NO KEY UPDATE',
    [userId, passwordHash]
  );
  return result.rows.length > 0;
}

/**
 * Reset lockout state for a user — used after successful password reset.
 * Accepts optional PoolClient for transaction composition (Rule 1).
 */
export async function resetLockout(
  userId: string,
  client?: pg.PoolClient
): Promise<void> {
  await (client ?? db).query(
    `UPDATE users
     SET failed_login_attempts = 0,
         locked_until = NULL,
         last_failed_login_at = NULL,
         updated_at = NOW()
     WHERE id = $1 AND NOT is_deleted`,
    [userId]
  );
}

/**
 * Set user's organization_id (denormalized for fast subscription checks).
 * Must be called within a transaction (uses PoolClient).
 */
export async function updateUserOrganization(
  client: pg.PoolClient,
  userId: string,
  organizationId: string
): Promise<void> {
  await client.query(
    `UPDATE users SET organization_id = $1, updated_at = NOW() WHERE id = $2 AND NOT is_deleted`,
    [organizationId, userId]
  );
}

/**
 * Clear user's organization_id (e.g., on org leave/removal).
 * Must be called within a transaction (uses PoolClient).
 */
export async function clearUserOrganization(
  client: pg.PoolClient,
  userId: string
): Promise<void> {
  await client.query(
    `UPDATE users SET organization_id = NULL, updated_at = NOW() WHERE id = $1 AND NOT is_deleted`,
    [userId]
  );
}

// --- Lockout DAL functions ---

export interface LockoutFields {
  failedLoginAttempts: number;
  lockedUntil: Date | null;
}

export interface LockoutUpdateResult {
  failedLoginAttempts: number;
  lockedUntil: Date | null;
}

/**
 * Get lockout-related fields for a user.
 * Returns null if user not found or soft-deleted.
 */
export async function getLockoutFields(userId: string): Promise<LockoutFields | null> {
  const result = await db.query<{
    failed_login_attempts: number;
    locked_until: Date | null;
  }>(
    `SELECT failed_login_attempts, locked_until
     FROM users WHERE id = $1 AND NOT is_deleted`,
    [userId]
  );

  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    failedLoginAttempts: row.failed_login_attempts,
    lockedUntil: row.locked_until,
  };
}

/**
 * Atomically increment failed login attempts and set lockout timestamp.
 * Uses CASE WHEN to set lockout duration based on threshold in a single UPDATE,
 * preventing race conditions where concurrent requests could bypass lockout.
 *
 * Attempts made during an active lock are not counted: otherwise anyone who knows
 * an email could keep its owner locked out. A concurrent attempt waits for the row
 * and PostgreSQL rechecks the WHERE clause, so it sees a lock that just started.
 *
 * Returns null if the attempt was not counted: the account is already locked, or
 * there is no such user. Callers must not read null as "not locked".
 */
export async function recordFailedLoginAttempt(
  userId: string
): Promise<LockoutUpdateResult | null> {
  const result = await db.query<{
    failed_login_attempts: number;
    locked_until: Date | null;
  }>(
    `UPDATE users
     SET failed_login_attempts = failed_login_attempts + 1,
         last_failed_login_at = NOW(),
         updated_at = NOW(),
         locked_until = CASE
           WHEN failed_login_attempts + 1 >= 15 THEN NOW() + INTERVAL '1440 minutes'
           WHEN failed_login_attempts + 1 >= 10 THEN NOW() + INTERVAL '60 minutes'
           WHEN failed_login_attempts + 1 >= 5 THEN NOW() + INTERVAL '15 minutes'
           ELSE locked_until
         END
     WHERE id = $1 AND NOT is_deleted
       AND (locked_until IS NULL OR locked_until <= NOW())
     RETURNING failed_login_attempts, locked_until`,
    [userId]
  );

  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    failedLoginAttempts: row.failed_login_attempts,
    lockedUntil: row.locked_until,
  };
}
