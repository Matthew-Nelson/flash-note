/**
 * The pilot's fictional-patients confirmation against PostgreSQL, called through
 * the real Server Actions and session lookup. Only the request (cookies, headers)
 * and email are faked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';
import { toFormData } from '@/test/form-data';
import { FICTIONAL_ONLY } from '@/lib/pilot';

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'IntegrationTest/1.0' })),
}));
vi.mock('@/server/services/email', () => ({
  sendPasswordResetEmail: vi.fn(), sendPilotInviteRedeemedEmail: vi.fn(), sendVerificationEmail: vi.fn(),
}));

const password = 'FictionalPassword1';

describe.skipIf(!process.env.DATABASE_URL_TEST)('fictional-only confirmation with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/actions/auth');
  let patients: typeof import('@/actions/patients');
  let notes: typeof import('@/actions/notes');
  let pilot: typeof import('@/server/dal/pilot-access');
  let session: typeof import('@/server/lib/get-session');
  let config: typeof import('@/server/db/config').config;
  let operatorId: string;

  beforeAll(async () => {
    vi.stubEnv('PILOT_MODE', 'true');
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    database = await (await import('@/test/db-harness')).setupTestDb();
    const { rows: [operator] } = await database.pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ('operator@example.invalid', 'unusable') RETURNING id",
    );
    if (!operator) throw new Error('Expected an operator');
    operatorId = operator.id;
    ({ config } = await import('@/server/db/config'));
    auth = await import('@/actions/auth');
    patients = await import('@/actions/patients');
    notes = await import('@/actions/notes');
    pilot = await import('@/server/dal/pilot-access');
    session = await import('@/server/lib/get-session');
  });

  beforeEach(() => cookieJar.clear());

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  const count = async (sql: string, params: unknown[] = []) =>
    (await database.pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${sql}`, params)).rows[0]?.n;

  async function signUp(email: string, role: 'pt' | 'recruiter', extra: Record<string, string> = { fictionalOnly: 'true' }) {
    const inviteCode = await pilot.issuePilotInvite(operatorId, email, role);
    const form = toFormData({ email, password, confirmPassword: password, inviteCode, ...extra });
    return { inviteCode, form, result: await auth.registerAction(form) };
  }

  async function acceptances(userId: string) {
    return (await database.pool.query<{ document_type: string }>(
      `SELECT document_type, document_version, host(ip_address) AS ip, user_agent,
              accepted_at BETWEEN NOW() - INTERVAL '1 minute' AND NOW() AS recent
       FROM legal_acceptances WHERE user_id = $1 ORDER BY document_type`, [userId],
    )).rows;
  }
  const accepted = {
    document_type: 'fictional_only', document_version: FICTIONAL_ONLY.version,
    ip: '203.0.113.7', user_agent: 'IntegrationTest/1.0', recent: true,
  };

  /** An account as signup left it before this confirmation existed, signed in and verified. */
  async function earlierAccount(email: string, role: 'pt' | 'recruiter') {
    const { result } = await signUp(email, role);
    if (!result.success) throw new Error('Expected signup to succeed');
    const { id } = result.data.user;
    await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
    await database.pool.query("UPDATE legal_acceptances SET document_type = 'baa', document_version = '0.1' WHERE user_id = $1", [id]);
    return id;
  }

  /** Make inserts matching a condition fail for the duration of a callback. */
  async function withFailingInsert(table: string, condition: string, run: () => Promise<void>) {
    await database.pool.query(
      `CREATE FUNCTION reject_insert() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql;
       CREATE TRIGGER reject_insert BEFORE INSERT ON ${table}
       FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION reject_insert()`,
    );
    try { await run(); } finally {
      await database.pool.query('DROP FUNCTION reject_insert() CASCADE');
    }
  }

  it.each(['pt', 'recruiter'] as const)('refuses a %s signup without the confirmation and keeps the invite usable', async (role) => {
    const email = `refused-${role}@example.test`;
    const { inviteCode, result } = await signUp(email, role, { acceptedLegalTerms: 'true' });
    expect(result).toMatchObject({ success: false, error: 'validation_error' });
    expect(cookieJar.size).toBe(0);
    expect(await count('users WHERE email = $1', [email])).toBe(0);
    expect(await count('invite_codes WHERE code = $1 AND used_by IS NULL', [inviteCode])).toBe(1);
  });

  it.each(['pt', 'recruiter'] as const)('records only the confirmation for a new %s, who is not asked again', async (role) => {
    const { result } = await signUp(`new-${role}@example.test`, role);
    if (!result.success) throw new Error('Expected signup to succeed');
    const { id } = result.data.user;
    expect(await acceptances(id)).toEqual([accepted]);
    const { rows } = await database.pool.query(
      "SELECT metadata FROM audit_logs WHERE user_id = $1 AND action = 'LEGAL_CONSENT_ACCEPTED'", [id],
    );
    expect(rows).toEqual([{ metadata: { documentVersions: { fictional_only: FICTIONAL_ONLY.version } } }]);
    expect(await session.getSession()).toMatchObject({ userId: id, mustConfirmFictionalOnly: false });
  });

  it('creates no account when the confirmation cannot be recorded', async () => {
    const email = 'rolled-back@example.test';
    const inviteCode = await pilot.issuePilotInvite(operatorId, email, 'pt');
    const form = toFormData({ email, password, confirmPassword: password, inviteCode, fictionalOnly: 'true' });
    await withFailingInsert('legal_acceptances', "NEW.document_type = 'fictional_only'", async () => {
      await expect(auth.registerAction(form)).rejects.toMatchObject({ code: 'P0001' });
    });
    expect(await count('users WHERE email = $1', [email])).toBe(0);
    expect((await auth.registerAction(form)).success).toBe(true);
  });

  it.each(['pt', 'recruiter'] as const)('blocks an earlier %s account until it confirms once', async (role) => {
    const id = await earlierAccount(`earlier-${role}@example.test`, role);
    expect(await session.getSession()).toMatchObject({ userId: id, mustConfirmFictionalOnly: true });

    const newPatient = () => toFormData({ firstName: 'Sample', lastName: 'Fictional' });
    const before = [await count('patients'), await count('clinical_notes'), await count('note_versions')];
    const blocked = { success: false, error: 'fictional_only_unconfirmed' };
    expect(await notes.generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: 'Fictional knee pain improved.' }))).toEqual(blocked);
    expect(await notes.saveNoteAction(new FormData())).toEqual(blocked);
    expect(await notes.updateNoteSectionsAction(new FormData())).toEqual(blocked);
    expect(await notes.archiveNoteAction(id)).toEqual(blocked);
    expect(await patients.createPatientAction(newPatient())).toEqual(blocked);
    expect(await patients.updatePatientAction(id, newPatient())).toEqual(blocked);
    expect(await patients.updatePatientContextAction(id, 'Fictional')).toEqual(blocked);
    expect(await patients.archivePatientAction(id)).toEqual(blocked);
    expect([await count('patients'), await count('clinical_notes'), await count('note_versions')]).toEqual(before);
    expect(await count('pilot_generation_attempts WHERE user_id = $1', [id])).toBe(0);
    expect(await count(
      "audit_logs WHERE user_id = $1 AND action = 'ACCESS_DENIED' AND metadata->>'reason' = 'fictional_only_unconfirmed'", [id],
    )).toBe(8);

    // A failed audit write must leave the account blocked (Rule 9).
    const confirm = () => auth.confirmFictionalOnlyAction(toFormData({ fictionalOnly: 'true' }));
    await withFailingInsert('audit_logs', "NEW.action = 'LEGAL_CONSENT_ACCEPTED'", async () => {
      expect(await confirm()).toEqual({ success: false, error: 'internal_error' });
    });
    expect(await session.getSession()).toMatchObject({ mustConfirmFictionalOnly: true });

    expect(await confirm()).toEqual({ success: true });
    expect(await session.getSession()).toMatchObject({ mustConfirmFictionalOnly: false });
    // The earlier record stays, and repeating the call adds nothing.
    expect(await confirm()).toEqual({ success: true });
    expect(await acceptances(id)).toEqual([{ ...accepted, document_type: 'baa', document_version: '0.1' }, accepted]);
    expect((await patients.createPatientAction(newPatient())).success).toBe(true);
  });

  it('asks again when an account accepted another version', async () => {
    const id = await earlierAccount('older-version@example.test', 'pt');
    await database.pool.query("UPDATE legal_acceptances SET document_type = 'fictional_only', document_version = '0.0' WHERE user_id = $1", [id]);
    expect(await session.getSession()).toMatchObject({ mustConfirmFictionalOnly: true });
  });

  it('lets an unconfirmed account sign out', async () => {
    const id = await earlierAccount('signing-out@example.test', 'pt');
    await auth.logoutAction();
    expect(await count('sessions WHERE user_id = $1', [id])).toBe(0);
    expect(cookieJar.size).toBe(0);
  });

  it('leaves signup outside pilot mode on the three legal documents, with nothing to confirm', async () => {
    const pilotConfig = { ...config };
    Object.assign(config, { PILOT_MODE: false, REGISTRATION_MODE: 'open' });
    try {
      const signup = { email: 'ordinary@example.test', password, confirmPassword: password };
      expect(await auth.registerAction(toFormData({ ...signup, fictionalOnly: 'true' })))
        .toMatchObject({ success: false, error: 'validation_error' });
      const result = await auth.registerAction(toFormData({ ...signup, acceptedLegalTerms: 'true' }));
      if (!result.success) throw new Error('Expected signup to succeed');
      const { id } = result.data.user;
      expect((await acceptances(id)).map((row) => row.document_type))
        .toEqual(['baa', 'privacy_policy', 'terms_of_service']);
      expect(await session.getSession()).toMatchObject({ userId: id, mustConfirmFictionalOnly: false });
      await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
      expect((await patients.createPatientAction(toFormData({ firstName: 'Sample', lastName: 'Fictional' }))).success).toBe(true);
    } finally {
      Object.assign(config, pilotConfig);
    }
  });

  it('still rejects unknown document types after migration 009', async () => {
    await expect(database.pool.query(
      "INSERT INTO legal_acceptances (user_id, document_type, document_version) VALUES ($1, 'other', '1')", [operatorId],
    )).rejects.toMatchObject({ code: '23514' });
  });
});
