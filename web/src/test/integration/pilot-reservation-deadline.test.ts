import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

vi.mock('@/server/services/email', () => ({ sendPilotInviteRedeemedEmail: vi.fn(), sendVerificationEmail: vi.fn() }));

describe.skipIf(!process.env.DATABASE_URL_TEST)('pilot reservation behind a held lock', () => {
  let database: TestDbHandle;
  let generate: () => Promise<unknown>;
  let closePool: (() => Promise<void>) | undefined;
  const fetchModel = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('PILOT_MODE', 'true');
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    vi.stubEnv('USE_MOCK_AI', 'false');
    vi.stubEnv('GEMINI_USE_ADC', 'false');
    vi.stubEnv('GEMINI_API_KEY', 'test-api-key');
    database = await (await import('@/test/db-harness')).setupTestDb();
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

    const { issuePilotInvite } = await import('@/server/dal/pilot-access');
    const { register } = await import('@/server/services/auth');
    const inviteCode = await issuePilotInvite(operator.id, 'slow-lock@example.test', 'pt');
    const { db } = await import('@/server/db');
    closePool = () => db.end();
    const signup = await register('slow-lock@example.test', 'FictionalPassword1', { inviteCode });
    if (!signup.success) throw new Error('Expected pilot registration to succeed');
    const userId = signup.user.id;
    await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [userId]);

    const { findBuiltinTemplates, findTemplateWithUserStyle } = await import('@/server/dal/note-templates');
    const [builtin] = await findBuiltinTemplates();
    if (!builtin) throw new Error('Expected a seeded test template');
    const template = await findTemplateWithUserStyle(builtin.id, userId);
    if (!template) throw new Error('Expected access to the seeded template');
    const { generateNote } = await import('@/server/services/note-generation');
    generate = () => generateNote(
      { template, noteType: 'daily_note', quickNotes: 'Fictional exercise tolerance improved.', patientContext: null },
      userId,
    );
  });

  afterAll(async () => {
    await database?.cleanup();
    await closePool?.();
  });

  it.each([
    { released: 'in time', afterMs: 1_000, modelCalls: 1 },
    { released: 'just before the deadline', afterMs: 59_000, modelCalls: 0 },
    { released: 'after the deadline', afterMs: 61_000, modelCalls: 0 },
  ])('counts only an attempt that can run when the lock is released $released', async ({ afterMs, modelCalls }) => {
    const note = { subjective: 's', objective: 'o', assessment: 'a', plan: 'p' };
    fetchModel.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        candidates: [{ content: { parts: [{ text: JSON.stringify(note) }] }, finishReason: 'STOP' }],
      }),
    });
    vi.stubGlobal('fetch', fetchModel);
    await database.pool.query('DELETE FROM pilot_generation_attempts');
    const holder = await database.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT cycle FROM pilot_generation_control FOR UPDATE');
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

      const outcome = generate().then(() => 'generated', (error: Error) => error.name);
      // No timers here: the fake clock must not move until the reservation is queued on the lock.
      let waiting = 0;
      while (waiting === 0) {
        const { rows } = await database.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        waiting = rows.length;
      }
      await vi.advanceTimersByTimeAsync(afterMs);
      await holder.query('COMMIT');

      expect(await outcome).toBe(modelCalls ? 'generated' : 'TimeoutError');
      // Queues behind the reservation, so an abandoned one has finished by now.
      await database.pool.query('SELECT cycle FROM pilot_generation_control FOR UPDATE');
      const { rows: [spent] } = await database.pool.query<{ attempts: number }>(
        'SELECT COUNT(*)::int AS attempts FROM pilot_generation_attempts',
      );
      expect({ modelCalls: fetchModel.mock.calls.length, attempts: spent?.attempts })
        .toEqual({ modelCalls, attempts: modelCalls });
    } finally {
      vi.useRealTimers();
      holder.release();
    }
  });
});
