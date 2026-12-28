import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withFailingInsert, type TestDbHandle } from '@/test/db-harness';

describe.skipIf(!process.env.DATABASE_URL_TEST)('account lockout with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/server/services/auth');
  let users: typeof import('@/server/dal/users');
  let passwordHash: string;
  let userId: string;
  let email: string;
  const password = 'FictionalPassword1';
  const rejected = { success: false, error: 'invalid_credentials' };

  const guess = () => auth.login(email, 'IncorrectPassword1', {});

  const state = async () => {
    const { rows: [row] } = await database.pool.query<{
      attempts: number; locked_until: Date | null; minutes: number | null;
    }>(
      `SELECT failed_login_attempts AS attempts, locked_until,
              ROUND(EXTRACT(EPOCH FROM locked_until - last_failed_login_at) / 60)::int AS minutes
       FROM users WHERE id = $1`, [userId],
    );
    if (!row) throw new Error('Expected the test user to exist');
    return row;
  };

  const setAttempts = (attempts: number) => database.pool.query(
    'UPDATE users SET failed_login_attempts = $2, locked_until = NULL, last_failed_login_at = NOW() WHERE id = $1',
    [userId, attempts],
  );

  const expireLock = () => database.pool.query(
    "UPDATE users SET locked_until = NOW() - INTERVAL '1 second' WHERE id = $1", [userId],
  );

  const auditCount = async (action: string) => {
    const { rows } = await database.pool.query(
      'SELECT id FROM audit_logs WHERE user_id = $1 AND action = $2', [userId, action],
    );
    return rows.length;
  };

  /** The newest ACCOUNT_LOCKED row must describe the lock that is stored on the user. */
  const expectAuditToMatchStoredLock = async () => {
    const { rows: [row] } = await database.pool.query<{ metadata: unknown }>(
      `SELECT metadata FROM audit_logs WHERE user_id = $1 AND action = 'ACCOUNT_LOCKED'
       ORDER BY created_at DESC LIMIT 1`, [userId],
    );
    const stored = await state();
    expect(row?.metadata).toEqual({
      lockoutMinutes: stored.minutes,
      failedAttempts: stored.attempts,
      expiresAt: stored.locked_until?.toISOString(),
    });
  };

  const failureReasons = async () => {
    const { rows } = await database.pool.query<{ reason: string | null }>(
      `SELECT metadata->>'reason' AS reason FROM audit_logs
       WHERE user_id = $1 AND action = 'LOGIN_FAILED' ORDER BY created_at`, [userId],
    );
    return rows.map((row) => row.reason);
  };

  beforeAll(async () => {
    database = await (await import('@/test/db-harness')).setupTestDb();
    auth = await import('@/server/services/auth');
    users = await import('@/server/dal/users');
    // Lowest bcrypt cost: these tests make many guesses and do not depend on the work factor.
    passwordHash = await bcrypt.hash(password, 4);
  });

  beforeEach(async () => {
    email = `lockout-${randomUUID()}@example.test`;
    const { rows: [row] } = await database.pool.query<{ id: string }>(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, passwordHash],
    );
    if (!row) throw new Error('Expected the test user to be created');
    userId = row.id;
  });

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  it('does not count or extend a lock for guesses made while it is active', async () => {
    for (let i = 0; i < 5; i++) expect(await guess()).toEqual(rejected);
    const locked = await state();
    expect(locked).toMatchObject({ attempts: 5, minutes: 15 });

    for (let i = 0; i < 20; i++) expect(await guess()).toEqual(rejected);

    expect(await state()).toEqual(locked);
    expect(await auditCount('LOGIN_FAILED')).toBe(25);
    expect(await auditCount('ACCOUNT_LOCKED')).toBe(1);
  });

  it('records account_locked for either password during a lock, but not for the guess that starts it', async () => {
    await setAttempts(4);
    await guess();
    await guess();
    await auth.login(email, password, {});
    expect(await failureReasons()).toEqual([null, 'account_locked', 'account_locked']);

    await expireLock();
    await guess();
    expect((await failureReasons()).at(-1)).toBeNull();
  });

  it('records a sign-in that stops on a server error once and passes the error on', async () => {
    await withFailingInsert(database.pool, 'sessions', 'TRUE', async () => {
      await expect(auth.login(email, password, {})).rejects.toMatchObject({ code: 'P0001' });
    });
    expect(await failureReasons()).toEqual(['session_error']);

    expect(await auth.login(email, password, {})).toMatchObject({ success: true });
    expect(await failureReasons()).toEqual(['session_error']);
  });

  it('rejects the correct password during a lock and accepts it after the lock expires', async () => {
    await setAttempts(4);
    await guess();
    expect(await auth.login(email, password, {})).toEqual(rejected);

    await expireLock();

    expect(await auth.login(email, password, {})).toMatchObject({ success: true });
    expect(await state()).toMatchObject({ attempts: 0, locked_until: null });
  });

  it.each([
    [3, null], [4, 15], [5, 15], [8, 15], [9, 60], [13, 60], [14, 1440], [18, 1440], [19, 1440], [50, 1440],
  ])('after %i counted failures the next one locks for %s minutes', async (attempts, minutes) => {
    await setAttempts(attempts);
    await guess();
    expect(await state()).toMatchObject({ attempts: attempts + 1, minutes });
    expect(await auditCount('ACCOUNT_LOCKED')).toBe(minutes === null ? 0 : 1);
    if (minutes !== null) await expectAuditToMatchStoredLock();
  });

  it('locks for 24 hours again, never longer, on each wrong guess after a 24-hour lock expires', async () => {
    await setAttempts(14);
    for (let lock = 1; lock <= 8; lock++) {
      await guess();
      expect(await state()).toMatchObject({ attempts: 14 + lock, minutes: 1440 });
      expect(await auditCount('ACCOUNT_LOCKED')).toBe(lock);
      await expectAuditToMatchStoredLock();
      await expireLock();
    }
    expect(await auth.login(email, password, {})).toMatchObject({ success: true });
  });

  it('lets the owner of an account locked under the old permanent rule sign in', async () => {
    await setAttempts(20);
    expect(await auth.login(email, password, {})).toMatchObject({ success: true });
    expect(await state()).toMatchObject({ attempts: 0, locked_until: null });
  });

  it('starts one lock when parallel guesses reach a threshold', async () => {
    await Promise.all(Array.from({ length: 30 }, guess));
    expect(await state()).toMatchObject({ attempts: 5, minutes: 15 });
    expect(await auditCount('ACCOUNT_LOCKED')).toBe(1);
    expect(await auditCount('LOGIN_FAILED')).toBe(30);
  });

  it('counts one of several parallel guesses made after a lock expires', async () => {
    await setAttempts(15);
    await expireLock();
    await Promise.all(Array.from({ length: 10 }, guess));
    expect(await state()).toMatchObject({ attempts: 16, minutes: 1440 });
    expect(await auditCount('ACCOUNT_LOCKED')).toBe(1);
  });

  it('rechecks the lock for a guess that waited on the guess that started it', async () => {
    await setAttempts(4);
    const first = await database.pool.connect();
    let waiting: ReturnType<typeof users.recordFailedLoginAttempt>;
    try {
      await first.query('BEGIN');
      await first.query(
        `UPDATE users SET failed_login_attempts = 5, last_failed_login_at = NOW(),
                locked_until = NOW() + INTERVAL '15 minutes' WHERE id = $1`, [userId],
      );
      waiting = users.recordFailedLoginAttempt(userId);
      await expect.poll(async () => {
        const { rows } = await database.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        return rows.length;
      }).toBe(1);
      await first.query('COMMIT');
    } finally {
      first.release();
    }
    expect(await waiting).toBeNull();
    expect(await state()).toMatchObject({ attempts: 5, minutes: 15 });
  });

  it('refuses a login that checked the old password while a reset was committing', async () => {
    const reset = await database.pool.connect();
    let waiting: ReturnType<typeof auth.login>;
    try {
      await reset.query('BEGIN');
      await users.updatePassword(userId, await bcrypt.hash('ReplacementPassword1', 4), reset);
      await reset.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      waiting = auth.login(email, password, {});
      await expect.poll(async () => {
        const { rows } = await database.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        return rows.length;
      }).toBe(1);
      await reset.query('COMMIT');
    } finally {
      reset.release();
    }

    expect(await waiting).toEqual(rejected);
    const { rows } = await database.pool.query('SELECT id FROM sessions WHERE user_id = $1', [userId]);
    expect(rows).toHaveLength(0);
    expect(await auditCount('LOGIN_FAILED')).toBe(1);
    expect(await auth.login(email, 'ReplacementPassword1', {})).toMatchObject({ success: true });
  });

  it('makes a reset wait for a login that already rechecked the password', async () => {
    const login = await database.pool.connect();
    let reset: Promise<number>;
    try {
      await login.query('BEGIN');
      expect(await users.lockUserWithPasswordHash(login, userId, passwordHash)).toBe(true);
      reset = users.updatePassword(userId, await bcrypt.hash('ReplacementPassword1', 4));
      await expect.poll(async () => {
        const { rows } = await database.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        return rows.length;
      }).toBe(1);
      await login.query('COMMIT');
    } finally {
      login.release();
    }
    expect(await reset).toBe(1);
  });

  it('keeps the session limit when many logins arrive together', async () => {
    for (let round = 0; round < 2; round++) {
      const logins = await Promise.all(Array.from({ length: 10 }, () => auth.login(email, password, {})));
      expect(logins.every((result) => result.success)).toBe(true);
    }
    const { rows } = await database.pool.query('SELECT id FROM sessions WHERE user_id = $1', [userId]);
    expect(rows).toHaveLength(5);
  });
});
