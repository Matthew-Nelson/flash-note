/**
 * Signing in or up from a browser that already has a session, through the real
 * Server Actions and PostgreSQL. Only the request (cookies, headers) and email are faked.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withFailingInsert, type TestDbHandle } from '@/test/db-harness';
import { toFormData } from '@/test/form-data';

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '203.0.113.9', 'user-agent': 'IntegrationTest/1.0' })),
}));
vi.mock('@/server/services/email', () => ({
  sendPasswordResetEmail: vi.fn(), sendPilotInviteRedeemedEmail: vi.fn(), sendVerificationEmail: vi.fn(),
}));

const password = 'FictionalPassword1';

describe.skipIf(!process.env.DATABASE_URL_TEST)('replacing the session of a browser with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/actions/auth');
  let hashSessionToken: typeof import('@/server/lib/session-cookie').hashSessionToken;
  let maxSessions: number;
  let passwordHash: string;
  let first: { id: string; email: string };
  let second: { id: string; email: string };

  beforeAll(async () => {
    vi.stubEnv('REGISTRATION_MODE', 'open');
    database = await (await import('@/test/db-harness')).setupTestDb();
    auth = await import('@/actions/auth');
    ({ hashSessionToken } = await import('@/server/lib/session-cookie'));
    ({ MAX_SESSIONS_PER_USER: maxSessions } = await import('@/server/db/config'));
    // Lowest bcrypt cost: these tests sign in often and do not depend on the work factor.
    passwordHash = await bcrypt.hash(password, 4);
  });

  const newEmail = () => `replaced-${randomUUID()}@example.test`;
  const signUp = (email: string) => auth.registerAction(toFormData({
    email, password, confirmPassword: password, acceptedLegalTerms: 'true',
  }));
  const logIn = (email: string, attempt = password) => auth.loginAction(toFormData({ email, password: attempt }));

  async function createAccount(): Promise<{ id: string; email: string }> {
    const email = newEmail();
    const { rows: [row] } = await database.pool.query<{ id: string }>(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, passwordHash],
    );
    if (!row) throw new Error('Expected the test user to be created');
    return { id: row.id, email };
  }

  const cookie = (): string => {
    const token = cookieJar.get('session_id');
    if (!token) throw new Error('Expected a session cookie');
    return token;
  };

  const isOpen = async (token: string) => (await database.pool.query(
    'SELECT id FROM sessions WHERE token_hash = $1', [hashSessionToken(token)],
  )).rows.length === 1;

  const auditRows = async (userId: string, action: string) => (await database.pool.query<Record<string, unknown>>(
    'SELECT status, metadata, host(ip_address) AS ip, user_agent FROM audit_logs WHERE user_id = $1 AND action = $2', [userId, action],
  )).rows;

  const replacedRow = {
    status: 'SUCCESS',
    metadata: { reason: 'replaced_by_new_session' },
    ip: '203.0.113.9',
    user_agent: 'IntegrationTest/1.0',
  };

  beforeEach(async () => {
    cookieJar.clear();
    first = await createAccount();
    second = await createAccount();
  });

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  it('ends and audits the session of another account on sign-in', async () => {
    await logIn(first.email);
    const old = cookie();

    expect(await logIn(second.email)).toMatchObject({ success: true });

    expect([await isOpen(old), await isOpen(cookie())]).toEqual([false, true]);
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([replacedRow]);
    expect(await auditRows(second.id, 'LOGOUT')).toEqual([]);
  });

  it('ends and audits the session of another account on signup', async () => {
    await logIn(first.email);
    const old = cookie();

    expect(await signUp(newEmail())).toMatchObject({ success: true });

    expect([await isOpen(old), await isOpen(cookie())]).toEqual([false, true]);
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([replacedRow]);
  });

  it('replaces the browser session of the same account and keeps its other devices, even at the session limit', async () => {
    const devices: string[] = [];
    for (let i = 0; i < maxSessions; i++) {
      cookieJar.clear();
      await logIn(first.email);
      devices.push(cookie());
    }
    const [current, ...others] = devices.reverse();

    expect(await logIn(first.email)).toMatchObject({ success: true });

    expect(await isOpen(current)).toBe(false);
    expect(await Promise.all([cookie(), ...others].map(isOpen))).toEqual(Array(maxSessions).fill(true));
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([replacedRow]);
    expect(await auditRows(first.id, 'SESSION_LIMIT_EXCEEDED')).toEqual([]);
  });

  it('keeps the other devices of the account whose browser session was replaced', async () => {
    await logIn(first.email);
    const otherDevice = cookie();
    cookieJar.clear();
    await logIn(first.email);

    await logIn(second.email);

    expect(await isOpen(otherDevice)).toBe(true);
  });

  it('leaves the session alone when the sign-in or signup is refused', async () => {
    await logIn(first.email);
    const old = cookie();

    expect(await logIn(second.email, 'IncorrectPassword1')).toEqual({ success: false, error: 'invalid_credentials' });
    expect(await signUp(second.email)).toEqual({ success: false, error: 'registration_failed' });

    expect(cookie()).toBe(old);
    expect(await isOpen(old)).toBe(true);
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([]);
  });

  it.each([
    ['the new session cannot be created', 'sessions', 'TRUE'],
    ['the end of the old session cannot be audited', 'audit_logs', "NEW.action = 'LOGOUT'"],
  ])('leaves the session alone when %s', async (_case, table, condition) => {
    await logIn(first.email);
    const old = cookie();
    const unused = newEmail();

    await withFailingInsert(database.pool, table, condition, async () => {
      await expect(logIn(second.email)).rejects.toMatchObject({ code: 'P0001' });
      await expect(signUp(unused)).rejects.toMatchObject({ code: 'P0001' });
    });

    expect(cookie()).toBe(old);
    expect(await isOpen(old)).toBe(true);
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([]);
    expect((await database.pool.query('SELECT id FROM sessions WHERE user_id = $1', [second.id])).rows).toEqual([]);
    expect((await database.pool.query('SELECT id FROM users WHERE email = $1', [unused])).rows).toEqual([]);
  });

  it.each([
    ['unknown', randomUUID()],
    ['malformed', "';--\u0000 \ud800 not a token"],
    ['very long', 'x'.repeat(5000)],
    ['empty', ''],
  ])('signs in and up with an %s cookie and audits no ended session', async (_case, value) => {
    const { rows: before } = await database.pool.query("SELECT id FROM audit_logs WHERE action = 'LOGOUT'");

    cookieJar.set('session_id', value);
    expect(await logIn(first.email)).toMatchObject({ success: true });
    expect(await isOpen(cookie())).toBe(true);

    cookieJar.set('session_id', value);
    expect(await signUp(newEmail())).toMatchObject({ success: true });
    expect(await isOpen(cookie())).toBe(true);

    expect((await database.pool.query("SELECT id FROM audit_logs WHERE action = 'LOGOUT'")).rows).toEqual(before);
  });

  it('signs in with an expired session and does not record it as ended now', async () => {
    await logIn(first.email);
    await database.pool.query("UPDATE sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [first.id]);

    expect(await logIn(second.email)).toMatchObject({ success: true });

    expect(await isOpen(cookie())).toBe(true);
    expect(await auditRows(first.id, 'LOGOUT')).toEqual([]);
  });
});
