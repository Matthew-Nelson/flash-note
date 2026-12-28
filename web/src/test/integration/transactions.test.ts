/**
 * What the Server Actions leave behind in PostgreSQL when a transaction cannot
 * finish, or has to wait for another one. Only the request (cookies, headers)
 * and email are faked.
 */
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

const oldPassword = 'FictionalPassword1';
const newPassword = 'FictionalPassword2';
const TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';
const SHORTHAND = 'Fictional knee pain improved.';
const SECTION_ID = '00000000-0000-0000-0000-000000000011';

describe.skipIf(!process.env.DATABASE_URL_TEST)('action transactions with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/actions/auth');
  let notes: typeof import('@/actions/notes');
  let notesDal: typeof import('@/server/dal/clinical-notes');
  let versionsDal: typeof import('@/server/dal/note-versions');
  let withTransaction: typeof import('@/server/db/transaction').withTransaction;
  let createToken: typeof import('@/server/services/token').createToken;

  beforeAll(async () => {
    vi.stubEnv('REGISTRATION_MODE', 'open');
    database = await (await import('@/test/db-harness')).setupTestDb();
    auth = await import('@/actions/auth');
    notes = await import('@/actions/notes');
    notesDal = await import('@/server/dal/clinical-notes');
    versionsDal = await import('@/server/dal/note-versions');
    ({ withTransaction } = await import('@/server/db/transaction'));
    ({ createToken } = await import('@/server/services/token'));
  });

  beforeEach(() => cookieJar.clear());

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  const count = async (sql: string, params: unknown[] = []) =>
    (await database.pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${sql}`, params)).rows[0]?.n;

  /** Sign up through the real action, which also leaves the session cookie behind. */
  async function signUp(email: string, { verified }: { verified: boolean }): Promise<string> {
    const result = await auth.registerAction(toFormData({
      email, password: oldPassword, confirmPassword: oldPassword, acceptedLegalTerms: 'true',
    }));
    if (!result.success) throw new Error('Expected signup to succeed');
    const { id } = result.data.user;
    if (verified) await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
    return id;
  }

  async function saveNote(): Promise<string> {
    const generated = await notes.generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: SHORTHAND }));
    if (!generated.success) throw new Error(`Expected a draft, got ${generated.error}`);
    const { content, draft, patientContext } = generated.data;
    const saved = await notes.saveNoteAction(toFormData({
      templateId: TEMPLATE_ID,
      noteType: 'daily_note',
      visitDate: '2026-04-17',
      quickNotes: SHORTHAND,
      content: JSON.stringify(content),
      attempt: '1',
      draft: JSON.stringify({ ...draft, content, patientContext }),
    }));
    if (!saved.success) throw new Error(`Expected the note to save, got ${saved.error}`);
    return saved.data.id;
  }

  it('rejects when a callback hides a failed query, because PostgreSQL then rolls back on COMMIT', async () => {
    const email = 'swallowed@example.test';
    const insert = "INSERT INTO users (email, password_hash) VALUES ($1, 'unusable')";

    await expect(withTransaction(async (client) => {
      await client.query(insert, [email]);
      await client.query(insert, [email]).catch((error: { code?: string }) => expect(error.code).toBe('23505'));
      return 'saved';
    })).rejects.toThrow('Transaction was rolled back on COMMIT');
    expect(await count('users WHERE email = $1', [email])).toBe(0);

    // The connection it used is still good for the next transaction.
    await withTransaction((client) => client.query(insert, [email]));
    expect(await count('users WHERE email = $1', [email])).toBe(1);
  });

  it('leaves a note unarchived when its audit row cannot be written', async () => {
    await signUp('archive@example.test', { verified: true });
    const noteId = await saveNote();
    const archived = () => count('clinical_notes WHERE id = $1 AND archived_at IS NOT NULL', [noteId]);
    const audited = () => count("audit_logs WHERE action = 'NOTE_ARCHIVED' AND metadata->>'noteId' = $1", [noteId]);

    await withFailingInsert(database.pool, 'audit_logs', "NEW.action = 'NOTE_ARCHIVED'", async () => {
      expect(await notes.archiveNoteAction(noteId)).toEqual({ success: false, error: 'internal_error' });
    });
    expect([await archived(), await audited()]).toEqual([0, 0]);

    expect(await notes.archiveNoteAction(noteId)).toEqual({ success: true });
    expect([await archived(), await audited()]).toEqual([1, 1]);
  });

  it('keeps the old password, sessions and reset link when the reset cannot be audited', async () => {
    const email = 'reset@example.test';
    const userId = await signUp(email, { verified: true });
    const token = await createToken(userId, 'password_reset');
    const reset = () => auth.resetPasswordAction(toFormData({ token, password: newPassword, confirmPassword: newPassword }));
    const logIn = async (password: string) => (await auth.loginAction(toFormData({ email, password }))).success;
    const audited = () => count("audit_logs WHERE action = 'PASSWORD_RESET_SUCCESS' AND user_id = $1", [userId]);

    await withFailingInsert(database.pool, 'audit_logs', "NEW.action = 'PASSWORD_RESET_SUCCESS'", async () => {
      expect(await reset()).toEqual({ success: false, error: 'service_unavailable' });
    });
    expect(await count('sessions WHERE user_id = $1', [userId])).toBe(1);
    expect(await audited()).toBe(0);
    expect([await logIn(newPassword), await logIn(oldPassword)]).toEqual([false, true]);

    expect(await reset()).toEqual({ success: true });
    expect(await count('sessions WHERE user_id = $1', [userId])).toBe(0);
    expect(await audited()).toBe(1);
    expect([await logIn(oldPassword), await logIn(newPassword)]).toEqual([false, true]);
  });

  it('leaves an email unverified and its link usable when the verification cannot be audited', async () => {
    const userId = await signUp('verify@example.test', { verified: false });
    const token = await createToken(userId, 'email_verification');
    const verify = () => auth.verifyEmailAction(toFormData({ token }));
    const verified = () => count('users WHERE id = $1 AND email_verified', [userId]);
    const audited = () => count("audit_logs WHERE action = 'EMAIL_VERIFICATION_SUCCESS' AND user_id = $1", [userId]);

    await withFailingInsert(database.pool, 'audit_logs', "NEW.action = 'EMAIL_VERIFICATION_SUCCESS'", async () => {
      expect(await verify()).toEqual({ success: false, error: 'service_unavailable' });
    });
    expect([await verified(), await audited()]).toEqual([0, 0]);

    expect(await verify()).toEqual({ success: true, data: {} });
    expect([await verified(), await audited()]).toEqual([1, 1]);
  });

  it('refuses a section edit that waited for another edit of the same note', async () => {
    const userId = await signUp('concurrent@example.test', { verified: true });
    const noteId = await saveNote();
    const scope = { type: 'user' as const, userId };
    const before = await notesDal.findClinicalNoteById(scope, noteId);
    if (!before) throw new Error('Expected the saved note');
    const section = before.content[0];
    if (!section) throw new Error('Expected a section');

    const first = await database.pool.connect();
    let second: ReturnType<typeof notes.updateNoteSectionsAction>;
    try {
      await first.query('BEGIN');
      const { rows: [backend] } = await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      expect(await notesDal.updateClinicalNoteContent(
        first, scope, noteId, before.content.map((s) => (s === section ? { ...s, content: 'First edit.' } : s)), before.updatedAt,
      )).not.toBeNull();
      await versionsDal.createVersionForSection(first, noteId, SECTION_ID, 'First edit.', 'manual', userId);

      second = notes.updateNoteSectionsAction(toFormData({
        noteId,
        expectedUpdatedAt: before.updatedAt.toISOString(),
        sections: JSON.stringify({ [SECTION_ID]: 'Second edit.' }),
      }));
      // Without this wait the second edit could start after the commit and never overlap.
      await vi.waitFor(async () => {
        expect(await count('pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [backend?.pid])).toBe(1);
      }, { timeout: 5000 });
      await first.query('COMMIT');
    } finally {
      first.release();
    }

    expect(await second).toEqual({ success: false, error: 'conflict' });
    const { rows: versions } = await database.pool.query(
      'SELECT version, content FROM note_versions WHERE note_id = $1 AND section_id = $2 ORDER BY version', [noteId, SECTION_ID],
    );
    expect(versions).toEqual([{ version: 1, content: section.content }, { version: 2, content: 'First edit.' }]);
    expect((await notesDal.findClinicalNoteById(scope, noteId))?.content[0]?.content).toBe('First edit.');
    expect(await count("audit_logs WHERE action = 'NOTE_UPDATED' AND metadata->>'noteId' = $1", [noteId])).toBe(0);
  });
});
