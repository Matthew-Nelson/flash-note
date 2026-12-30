import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

vi.mock('@/server/services/email', () => ({ sendPilotInviteRedeemedEmail: vi.fn(), sendVerificationEmail: vi.fn() }));

describe.skipIf(!process.env.DATABASE_URL_TEST)('pilot access with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/server/services/auth');
  let pilot: typeof import('@/server/dal/pilot-access');
  let generation: typeof import('@/server/dal/pilot-generation');
  let sessions: typeof import('@/server/dal/sessions');
  let operatorId: string;
  const email = 'fictional-pilot@example.test';
  const password = 'FictionalPassword1';
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');

  beforeAll(async () => {
    vi.stubEnv('PILOT_MODE', 'true');
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    database = await (await import('@/test/db-harness')).setupTestDb();
    // Same fresh-database operator bootstrap documented in the launch checklist.
    const { rows: [operator] } = await database.pool.query<{ id: string }>(
      `WITH operator AS (
         INSERT INTO users (email, password_hash)
         VALUES ('pilot-operator@example.invalid', crypt(encode(gen_random_bytes(32), 'hex'), gen_salt('bf', 12)))
         RETURNING id
       )
       INSERT INTO audit_logs (user_id, action, status)
       SELECT id, 'PILOT_OPERATOR_BOOTSTRAPPED', 'SUCCESS' FROM operator
       RETURNING user_id AS id`,
    );
    if (!operator) throw new Error('Expected operator bootstrap to return a user ID');
    operatorId = operator.id;
    auth = await import('@/server/services/auth');
    pilot = await import('@/server/dal/pilot-access');
    generation = await import('@/server/dal/pilot-generation');
    sessions = await import('@/server/dal/sessions');
  });

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  it('binds a one-week grant to one verified account and revokes its sessions', async () => {
    const inviteCode = await pilot.issuePilotInvite(operatorId, email, 'recruiter');
    expect(await auth.register('wrong@example.test', password, { inviteCode })).toEqual({
      success: false, error: 'invalid_invite_code',
    });
    const signup = await auth.register(email, password, { inviteCode });
    expect(signup.success).toBe(true);
    if (!signup.success) throw new Error('Expected registration to succeed');
    const { id } = signup.user;
    // Unverified accounts keep a session so the app can send them to email verification.
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toMatchObject({ user_id: id, email_verified: false });
    await expect(generation.reservePilotAttempt(id)).rejects.toMatchObject({ code: 'pilot_access_required' });
    const { rows: [grant] } = await database.pool.query<{ seven_days: boolean }>(
      `SELECT p.expires_at = i.used_at + INTERVAL '7 days' AS seven_days
       FROM pilot_access p JOIN invite_codes i ON i.id = p.invite_code_id WHERE p.user_id = $1`, [id],
    );
    expect(grant?.seven_days).toBe(true);
    await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toMatchObject({ user_id: id });

    expect(await pilot.setPilotAccessDisabled(operatorId, id, true)).toBe('changed');
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toBeNull();
    expect(await auth.login(email, password, {})).toEqual({ success: false, error: 'pilot_access_ended' });
    const sessionsAfterDisable = await database.pool.query('SELECT id FROM sessions WHERE user_id = $1', [id]);
    expect(sessionsAfterDisable.rows).toEqual([]);
    expect(await pilot.setPilotAccessDisabled(operatorId, id, false)).toBe('changed');
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toBeNull();
    const login = await auth.login(email, password, {});
    if (!login.success) throw new Error('Expected re-enabled account to be able to sign in');
    await database.pool.query("UPDATE pilot_access SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [id]);
    expect(await sessions.findSessionByTokenHash(hash(login.token))).toBeNull();
    expect(await auth.login(email, password, {})).toEqual({ success: false, error: 'pilot_access_ended' });
    expect(await auth.login(email, 'IncorrectPassword1', {})).toEqual({ success: false, error: 'invalid_credentials' });
  });

  it('extends an active grant from its end date and an ended one from today', async () => {
    const invitee = 'extended-pilot@example.test';
    const inviteCode = await pilot.issuePilotInvite(operatorId, invitee, 'pt');
    const signup = await auth.register(invitee, password, { inviteCode });
    if (!signup.success) throw new Error('Expected registration to succeed');
    const { id } = signup.user;
    const daysLeft = async () => {
      const { rows: [row] } = await database.pool.query<{ days: number }>(
        'SELECT ROUND(EXTRACT(EPOCH FROM expires_at - NOW()) / 86400)::int AS days FROM pilot_access WHERE user_id = $1', [id],
      );
      return row?.days;
    };

    expect(await pilot.extendPilotAccess(operatorId, id)).toMatchObject({ disabled: false });
    expect(await daysLeft()).toBe(14);

    await database.pool.query("UPDATE pilot_access SET expires_at = NOW() - INTERVAL '3 days' WHERE user_id = $1", [id]);
    expect(await auth.login(invitee, password, {})).toEqual({ success: false, error: 'pilot_access_ended' });
    await pilot.extendPilotAccess(operatorId, id);
    expect(await daysLeft()).toBe(7);
    expect((await auth.login(invitee, password, {})).success).toBe(true);

    await pilot.setPilotAccessDisabled(operatorId, id, true);
    expect(await pilot.extendPilotAccess(operatorId, id)).toMatchObject({ disabled: true });
    expect(await auth.login(invitee, password, {})).toEqual({ success: false, error: 'pilot_access_ended' });
  });

  it('revokes an unredeemed invite without touching a redeemed one', async () => {
    const invitee = 'revoked-pilot@example.test';
    const inviteCode = await pilot.issuePilotInvite(operatorId, invitee, 'pt');
    expect(await pilot.revokePilotInvites(operatorId, 'Revoked-Pilot@example.test')).toBe(1);
    expect(await auth.register(invitee, password, { inviteCode })).toEqual({
      success: false, error: 'invalid_invite_code',
    });
    expect(await pilot.revokePilotInvites(operatorId, invitee)).toBe(0);
    const { rows: audits } = await database.pool.query(
      `SELECT a.user_id FROM audit_logs a JOIN invite_codes i ON i.id::text = a.metadata->>'codeId'
       WHERE a.action = 'INVITE_CODE_REVOKED' AND i.code = $1`, [inviteCode],
    );
    expect(audits).toEqual([{ user_id: operatorId }]);

    const redeemable = await pilot.issuePilotInvite(operatorId, invitee, 'pt');
    expect((await auth.register(invitee, password, { inviteCode: redeemable })).success).toBe(true);
    expect(await pilot.revokePilotInvites(operatorId, invitee)).toBe(0);
  });

  it('reports failed invite issuance and lets the operator retry the same output path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flashnote-pilot-invite-'));
    const output = join(directory, 'invite');
    function issue(actor: string) {
      return spawnSync('node_modules/.bin/tsx', [
        '--conditions=react-server', 'scripts/pilot-access.ts', 'issue',
        actor, 'pt', 'invite-tester@example.test', output,
      ], { encoding: 'utf8' });
    }
    try {
      const failed = issue(randomUUID());
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('23503');
      expect(failed.stderr).not.toContain('invite-tester@example.test');
      await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });

      const issued = issue(operatorId);
      expect(issued.status).toBe(0);
      expect(issued.stdout).toContain('fictional patients and visits only');
      expect((await stat(output)).mode & 0o777).toBe(0o600);
      const saved = await readFile(output, 'utf8');
      expect(saved.trim()).not.toBe('');
      const duplicate = issue(operatorId);
      expect(duplicate.status).toBe(1);
      expect(duplicate.stderr).toContain('EEXIST');
      expect(await readFile(output, 'utf8')).toBe(saved);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('exits with an error when an operator command matches nothing', async () => {
    const invitee = 'cli-match@example.test';
    const inviteCode = await pilot.issuePilotInvite(operatorId, invitee, 'pt');
    const signup = await auth.register(invitee, password, { inviteCode });
    if (!signup.success) throw new Error('Expected registration to succeed');
    function run(...args: string[]) {
      return spawnSync('node_modules/.bin/tsx', [
        '--conditions=react-server', 'scripts/pilot-access.ts', ...args,
      ], { encoding: 'utf8' });
    }

    for (const action of ['disable', 'enable', 'extend']) {
      const unknown = run(action, operatorId, randomUUID());
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain('No pilot access exists for that user ID');
    }
    // Repeating a command on a real account is harmless, so it still succeeds.
    const unchanged = run('enable', operatorId, signup.user.id);
    expect(unchanged.status).toBe(0);
    expect(unchanged.stdout).toContain('already enabled');

    // The invite above is redeemed, so nothing is left to revoke.
    const redeemed = run('revoke', operatorId, invitee);
    expect(redeemed.status).toBe(1);
    expect(redeemed.stderr).toContain('No unredeemed invite');
    expect(redeemed.stderr).not.toContain(invitee);
  }, 30_000);

  it('enforces both allowances during concurrent requests and preserves history across pause and reset', async () => {
    async function verifiedTester(address: string, role: 'pt' | 'recruiter') {
      const inviteCode = await pilot.issuePilotInvite(operatorId, address, role);
      const signup = await auth.register(address, password, { inviteCode });
      if (!signup.success) throw new Error('Expected pilot registration to succeed');
      await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [signup.user.id]);
      return signup.user.id;
    }

    await expect(generation.reservePilotAttempt(operatorId)).rejects.toMatchObject({ code: 'pilot_access_required' });
    const client = await database.pool.connect();
    try {
      await expect(sessions.createSession(operatorId, {}, client)).rejects.toBeInstanceOf(sessions.SessionAccessDeniedError);
    } finally {
      client.release();
    }
    const recruiter = await verifiedTester('recruiter@example.test', 'recruiter');
    const firstPt = await verifiedTester('first-pt@example.test', 'pt');
    const secondPt = await verifiedTester('second-pt@example.test', 'pt');
    for (let index = 0; index < 5; index++) await generation.reservePilotAttempt(recruiter);
    await expect(generation.reservePilotAttempt(recruiter)).rejects.toMatchObject({ code: 'pilot_generation_limit' });
    for (let index = 0; index < 50; index++) await generation.reservePilotAttempt(firstPt);
    await expect(generation.reservePilotAttempt(firstPt)).rejects.toMatchObject({ code: 'pilot_generation_limit' });

    for (let index = 0; index < 44; index++) await generation.reservePilotAttempt(secondPt);
    const { findBuiltinTemplates, findTemplateWithUserStyle } = await import('@/server/dal/note-templates');
    const [builtin] = await findBuiltinTemplates();
    if (!builtin) throw new Error('Expected a seeded test template');
    const template = await findTemplateWithUserStyle(builtin.id, secondPt);
    if (!template) throw new Error('Expected access to the seeded template');
    const { generateNote } = await import('@/server/services/note-generation');
    const input = { template, noteType: 'daily_note', quickNotes: 'Fictional exercise tolerance improved.', patientContext: null } as const;
    const finalSlots = [generateNote(input, secondPt), generateNote(input, secondPt)];
    const results = await Promise.allSettled(finalSlots);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ code: 'pilot_generation_limit' }) });
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 1, paused: false, dictation_enabled: false, attempts: 100 });

    const login = await auth.login('recruiter@example.test', password, {});
    if (!login.success) throw new Error('Expected verified recruiter to sign in');
    // Transcription needs access and an open pilot, but no attempt: the recruiter has none left
    await generation.assertPilotOpen(recruiter);
    await expect(generation.assertPilotOpen(operatorId)).rejects.toMatchObject({ code: 'pilot_access_required' });
    await database.pool.query("UPDATE pilot_access SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [firstPt]);
    await expect(generation.assertPilotOpen(firstPt)).rejects.toMatchObject({ code: 'pilot_access_required' });
    await generation.updatePilotGeneration(operatorId, 'pause');
    await expect(generation.assertPilotOpen(recruiter)).rejects.toMatchObject({ code: 'pilot_generation_paused' });
    await expect(generation.reservePilotAttempt(recruiter)).rejects.toMatchObject({ code: 'pilot_generation_paused' });
    expect(await sessions.findSessionByTokenHash(hash(login.token))).toMatchObject({ user_id: recruiter });
    await generation.updatePilotGeneration(operatorId, 'reset');
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 2, paused: true, dictation_enabled: false, attempts: 0 });
    await generation.updatePilotGeneration(operatorId, 'resume');
    await generation.reservePilotAttempt(recruiter);
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 2, paused: false, dictation_enabled: false, attempts: 1 });

    // The dictation switch and the pause leave each other alone
    expect(await generation.isDictationEnabled()).toBe(false);
    await generation.updatePilotGeneration(operatorId, 'dictation-on');
    await generation.updatePilotGeneration(operatorId, 'pause');
    expect(await generation.getPilotGenerationStatus()).toMatchObject({ paused: true, dictation_enabled: true });
    await generation.updatePilotGeneration(operatorId, 'dictation-off');
    expect(await generation.getPilotGenerationStatus()).toMatchObject({ paused: true, dictation_enabled: false });
    await generation.updatePilotGeneration(operatorId, 'resume');
    const { rows: [change] } = await database.pool.query<{ metadata: unknown }>(
      "SELECT metadata FROM audit_logs WHERE action = 'PILOT_GENERATION_CHANGED' AND metadata->>'operation' = 'dictation-on'",
    );
    expect(change?.metadata).toMatchObject({ dictation_enabled: true });

    const { rows } = await database.pool.query('SELECT COUNT(*)::int AS attempts FROM pilot_generation_attempts WHERE cycle = 1');
    expect(rows).toEqual([{ attempts: 100 }]);
  });

  describe('recruiter demo cases', () => {
    let notes: typeof import('@/server/dal/clinical-notes');
    let patients: typeof import('@/server/dal/patients');
    let versions: typeof import('@/server/dal/note-versions');

    beforeAll(async () => {
      notes = await import('@/server/dal/clinical-notes');
      patients = await import('@/server/dal/patients');
      versions = await import('@/server/dal/note-versions');
    });

    const scopeOf = (userId: string) => ({ type: 'user', userId }) as const;

    async function signUp(address: string, role: 'pt' | 'recruiter') {
      const inviteCode = await pilot.issuePilotInvite(operatorId, address, role);
      const signup = await auth.register(address, password, { inviteCode });
      if (!signup.success) throw new Error('Expected pilot registration to succeed');
      return signup.user.id;
    }

    it('gives a recruiter both visits as ordinary saved notes, and a PT nothing', async () => {
      const recruiter = await signUp('seeded-recruiter@example.test', 'recruiter');
      const pt = await signUp('unseeded-pt@example.test', 'pt');

      const { patients: [patient], total } = await patients.findPatientsByScope(scopeOf(recruiter));
      expect(total).toBe(1);
      const saved = await notes.findClinicalNotesByScope(scopeOf(recruiter));
      // Newest first, although both rows were written in one transaction.
      expect(saved.notes.map((note) => note.noteType)).toEqual(['progress_note', 'initial_eval']);
      expect((await notes.findRecentWork(recruiter)).notes.map((note) => note.noteType))
        .toEqual(['progress_note', 'initial_eval']);
      const { DEMO_VISITS } = await import('@/server/services/recruiter-cases');
      for (const [index, note] of saved.notes.toReversed().entries()) {
        const visit = DEMO_VISITS[index];
        expect(note).toMatchObject({
          userId: recruiter, patientId: patient?.id, patientLastName: 'Sample (fictional)',
          quickNotes: visit?.quickNotes, patientContext: visit?.patientContext, content: visit?.content,
        });
        const history = await versions.findVersionsByNoteId(scopeOf(recruiter), note.id);
        expect(history.map((version) => [version.sectionTitle, version.version, version.content])).toEqual(
          note.content.map((section) => [section.title, 1, section.content]),
        );
      }
      const { rows: [dates] } = await database.pool.query<{ days: number[] }>(
        `SELECT array_agg((NOW() AT TIME ZONE 'UTC')::date - visit_date ORDER BY visit_date) AS days
         FROM clinical_notes WHERE user_id = $1`, [recruiter],
      );
      expect(dates?.days).toEqual([32, 4]);

      const { rows: audits } = await database.pool.query(
        `SELECT user_id, action, metadata->>'source' AS source FROM audit_logs
         WHERE metadata->>'targetUserId' = $1 ORDER BY action`, [recruiter],
      );
      expect(audits).toEqual(['NOTE_SAVED', 'NOTE_SAVED', 'PATIENT_CREATED'].map((action) => ({
        user_id: null, action, source: 'recruiter_demo_seed',
      })));

      expect((await patients.findPatientsByScope(scopeOf(pt))).total).toBe(0);
      expect((await notes.findClinicalNotesByScope(scopeOf(pt))).total).toBe(0);
    });

    it('uses no allowance, stays readable at the limit, and is invisible to other accounts', async () => {
      const recruiter = await signUp('limited-recruiter@example.test', 'recruiter');
      const other = await signUp('other-recruiter@example.test', 'recruiter');
      await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [recruiter]);
      const { rows: [spent] } = await database.pool.query(
        `SELECT (SELECT COUNT(*)::int FROM pilot_generation_attempts WHERE user_id = $1) AS attempts,
                (SELECT COUNT(*)::int FROM usage WHERE user_id = $1) AS usage`, [recruiter],
      );
      expect(spent).toEqual({ attempts: 0, usage: 0 });

      // All five attempts are still available, and the sixth is refused.
      for (let index = 0; index < 5; index++) await generation.reservePilotAttempt(recruiter);
      await expect(generation.reservePilotAttempt(recruiter)).rejects.toMatchObject({ code: 'pilot_generation_limit' });

      const { notes: seeded } = await notes.findClinicalNotesByScope(scopeOf(recruiter));
      expect(seeded).toHaveLength(2);
      for (const { id, patientId } of seeded) {
        if (!patientId) throw new Error('Expected a seeded note to have a patient');
        expect(await notes.findClinicalNoteById(scopeOf(recruiter), id)).toMatchObject({ id });
        expect(await notes.findClinicalNoteById(scopeOf(other), id)).toBeNull();
        expect(await versions.findVersionsByNoteId(scopeOf(other), id)).toEqual([]);
        expect(await patients.findPatientById(scopeOf(other), patientId)).toBeNull();
      }
    });

    it('leaves no account behind when the second visit cannot be saved', async () => {
      const address = 'rolled-back-recruiter@example.test';
      const inviteCode = await pilot.issuePilotInvite(operatorId, address, 'recruiter');
      const countRows = async () => (await database.pool.query<Record<'users' | 'patients' | 'notes' | 'audits', string>>(
        `SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM patients) AS patients,
                (SELECT COUNT(*) FROM clinical_notes) AS notes, (SELECT COUNT(*) FROM audit_logs) AS audits`,
      )).rows;
      const before = await countRows();
      await database.pool.query(
        `CREATE FUNCTION reject_progress_note() RETURNS trigger AS $$
         BEGIN RAISE EXCEPTION 'forced seeding failure'; END; $$ LANGUAGE plpgsql;
         CREATE TRIGGER reject_progress_note BEFORE INSERT ON clinical_notes
         FOR EACH ROW WHEN (NEW.note_type = 'progress_note') EXECUTE FUNCTION reject_progress_note()`,
      );
      try {
        await expect(auth.register(address, password, { inviteCode })).rejects.toMatchObject({ code: 'P0001' });
      } finally {
        await database.pool.query('DROP FUNCTION reject_progress_note() CASCADE');
      }
      expect(await countRows()).toEqual(before);
      // The invite was not spent, so the recruiter can simply try again.
      expect((await auth.register(address, password, { inviteCode })).success).toBe(true);
    });
  });
});
