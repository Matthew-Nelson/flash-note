import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

vi.mock('@/server/services/email', () => ({ sendVerificationEmail: vi.fn() }));

describe.skipIf(!process.env.DATABASE_URL_TEST)('pilot access with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/server/services/auth');
  let pilot: typeof import('@/server/dal/pilot-access');
  let generation: typeof import('@/server/dal/pilot-generation');
  let sessions: typeof import('@/server/dal/sessions');
  const operatorId = randomUUID();
  const email = 'fictional-pilot@example.test';
  const password = 'FictionalPassword1';
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');

  beforeAll(async () => {
    vi.stubEnv('PILOT_MODE', 'true');
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    database = await (await import('@/test/db-harness')).setupTestDb();
    await database.pool.query('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)', [
      operatorId, 'operator@example.test', 'unused',
    ]);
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
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toBeNull();
    await expect(generation.reservePilotAttempt(id)).rejects.toMatchObject({ code: 'pilot_access_required' });
    const { rows: [grant] } = await database.pool.query<{ seven_days: boolean }>(
      `SELECT p.expires_at = i.used_at + INTERVAL '7 days' AS seven_days
       FROM pilot_access p JOIN invite_codes i ON i.id = p.invite_code_id WHERE p.user_id = $1`, [id],
    );
    expect(grant?.seven_days).toBe(true);
    await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toMatchObject({ user_id: id });

    expect(await pilot.setPilotAccessDisabled(operatorId, id, true)).toBe(true);
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toBeNull();
    expect(await auth.login(email, password, {})).toEqual({ success: false, error: 'invalid_credentials' });
    const sessionsAfterDisable = await database.pool.query('SELECT id FROM sessions WHERE user_id = $1', [id]);
    expect(sessionsAfterDisable.rows).toEqual([]);
    expect(await pilot.setPilotAccessDisabled(operatorId, id, false)).toBe(true);
    expect(await sessions.findSessionByTokenHash(hash(signup.token))).toBeNull();
    const login = await auth.login(email, password, {});
    if (!login.success) throw new Error('Expected re-enabled account to be able to sign in');
    await database.pool.query("UPDATE pilot_access SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [id]);
    expect(await sessions.findSessionByTokenHash(hash(login.token))).toBeNull();
    expect(await auth.login(email, password, {})).toEqual({ success: false, error: 'invalid_credentials' });
  });

  it('enforces both allowances during concurrent requests and preserves history across pause and reset', async () => {
    async function verifiedTester(address: string, role: 'pt' | 'recruiter') {
      const inviteCode = await pilot.issuePilotInvite(operatorId, address, role);
      const signup = await auth.register(address, password, { inviteCode });
      if (!signup.success) throw new Error('Expected pilot registration to succeed');
      await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [signup.user.id]);
      return signup.user.id;
    }

    await expect(generation.reservePilotAttempt(operatorId)).rejects.toMatchObject({ code: 'pilot_access_required' });
    await expect(sessions.createSession(operatorId)).rejects.toBeInstanceOf(sessions.SessionAccessDeniedError);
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
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 1, paused: false, attempts: 100 });

    const login = await auth.login('recruiter@example.test', password, {});
    if (!login.success) throw new Error('Expected verified recruiter to sign in');
    await generation.updatePilotGeneration(operatorId, 'pause');
    await expect(generation.reservePilotAttempt(recruiter)).rejects.toMatchObject({ code: 'pilot_generation_paused' });
    expect(await sessions.findSessionByTokenHash(hash(login.token))).toMatchObject({ user_id: recruiter });
    await generation.updatePilotGeneration(operatorId, 'reset');
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 2, paused: true, attempts: 0 });
    await generation.updatePilotGeneration(operatorId, 'resume');
    await generation.reservePilotAttempt(recruiter);
    expect(await generation.getPilotGenerationStatus()).toEqual({ cycle: 2, paused: false, attempts: 1 });
    const { rows } = await database.pool.query('SELECT COUNT(*)::int AS attempts FROM pilot_generation_attempts WHERE cycle = 1');
    expect(rows).toEqual([{ attempts: 100 }]);
  });
});
