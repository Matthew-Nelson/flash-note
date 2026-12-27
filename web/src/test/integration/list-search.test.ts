/**
 * Patient and note search against PostgreSQL, called through the real Server
 * Actions, session lookup and DAL. Only the request (cookies, headers) is faked.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';
import { toFormData } from '@/test/form-data';

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  }),
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'IntegrationTest/1.0' })),
}));

const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';
const SUBJECTIVE_ID = '00000000-0000-0000-0000-000000000011';

describe.skipIf(!process.env.DATABASE_URL_TEST)('list search with PostgreSQL', () => {
  let database: TestDbHandle;
  let patients: typeof import('@/actions/patients');
  let notes: typeof import('@/actions/notes');
  let hashSessionToken: typeof import('@/server/lib/session-cookie').hashSessionToken;
  let ownerPatientId: string;

  async function createAccount(name: string): Promise<string> {
    const { rows: [user] } = await database.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, email_verified, trial_ends_at)
       VALUES ($1, 'unusable', true, NOW() + INTERVAL '14 days') RETURNING id`,
      [`${name}@example.test`],
    );
    if (!user) throw new Error('Expected a user');
    await database.pool.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
      [user.id, hashSessionToken(`${name}-token`)],
    );
    return user.id;
  }

  async function createPatient(userId: string, lastName: string): Promise<string> {
    const { rows: [patient] } = await database.pool.query<{ id: string }>(
      "INSERT INTO patients (user_id, first_name, last_name, context) VALUES ($1, 'Sam', $2, 'private context') RETURNING id",
      [userId, lastName],
    );
    if (!patient) throw new Error('Expected a patient');
    return patient.id;
  }

  async function createNote(userId: string, subjective: string, noteType: string, patientId: string | null = null) {
    await database.pool.query(
      `INSERT INTO clinical_notes (user_id, patient_id, template_id, note_type, content, quick_notes)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'private shorthand')`,
      [userId, patientId, SOAP_TEMPLATE_ID, noteType,
        JSON.stringify([{ sectionId: SUBJECTIVE_ID, title: 'Subjective', content: subjective }])],
    );
  }

  function signInAs(name: string) {
    cookieJar.set('session_id', `${name}-token`);
  }

  beforeAll(async () => {
    database = await (await import('@/test/db-harness')).setupTestDb();
    ({ hashSessionToken } = await import('@/server/lib/session-cookie'));
    patients = await import('@/actions/patients');
    notes = await import('@/actions/notes');

    const owner = await createAccount('owner');
    const other = await createAccount('other');
    ownerPatientId = await createPatient(owner, 'Ownerson');
    await createPatient(other, 'Otherson');
    for (let i = 0; i < 51; i++) await createPatient(owner, `Bulk${i}`);
    await createNote(owner, 'Reports ownerknee pain.', 'initial_eval', ownerPatientId);
    await createNote(owner, 'Reports ownerknee stiffness.', 'daily_note');
    await createNote(other, 'Reports otherknee pain.', 'daily_note');
  });

  afterAll(async () => {
    await database?.cleanup();
    if (patients) await (await import('@/server/db')).db.end();
  });

  it("finds only the signed-in account's patients", async () => {
    signInAs('owner');
    expect(await patients.searchPatientList(toFormData({ query: 'ownerson', page: '1' })))
      .toMatchObject({ success: true, data: { total: 1, items: [{ id: ownerPatientId, lastName: 'Ownerson' }] } });

    signInAs('other');
    expect(await patients.searchPatientList(toFormData({ query: 'ownerson', page: '1' })))
      .toEqual({ success: true, data: { total: 0, items: [] } });
    // A term that matches both accounts returns only the caller's own row
    expect(await patients.searchPatientList(toFormData({ query: 'sam', page: '1' })))
      .toMatchObject({ success: true, data: { total: 1, items: [{ lastName: 'Otherson' }] } });
  });

  it("finds only the signed-in account's notes, even when filtered to another's patient", async () => {
    signInAs('owner');
    expect(await notes.searchNoteList(toFormData({ query: 'ownerknee', page: '1' })))
      .toMatchObject({ success: true, data: { total: 2 } });

    signInAs('other');
    const filters: Record<string, string>[] = [{}, { patientId: ownerPatientId }];
    for (const filter of filters) {
      expect(await notes.searchNoteList(toFormData({ query: 'ownerknee', page: '1', ...filter })))
        .toEqual({ success: true, data: { total: 0, items: [] } });
    }
    expect(await notes.searchNoteList(toFormData({ query: 'knee', page: '1' })))
      .toMatchObject({ success: true, data: { total: 1, items: [{ preview: 'Reports otherknee pain.' }] } });
  });

  it('combines note filters with the term', async () => {
    signInAs('owner');
    const filters: Record<string, string>[] = [{ noteType: 'initial_eval' }, { patientId: ownerPatientId }];
    for (const filter of filters) {
      expect(await notes.searchNoteList(toFormData({ query: 'ownerknee', page: '1', ...filter })))
        .toMatchObject({ success: true, data: { total: 1, items: [{ preview: 'Reports ownerknee pain.' }] } });
    }
  });

  it('pages through matches with the full total', async () => {
    signInAs('owner');
    const first = await patients.searchPatientList(toFormData({ query: 'bulk', page: '1' }));
    const second = await patients.searchPatientList(toFormData({ query: 'bulk', page: '2' }));
    if (!first.success || !second.success) throw new Error('Expected both pages');
    expect([first.data.total, first.data.items.length]).toEqual([51, 50]);
    expect([second.data.total, second.data.items.length]).toEqual([51, 1]);
    const ids = [...first.data.items, ...second.data.items].map((patient) => patient.id);
    expect(new Set(ids).size).toBe(51);
  });

  it('refuses a caller without a valid session', async () => {
    cookieJar.set('session_id', 'forged-token');
    const form = toFormData({ query: 'ownerson', page: '1' });
    expect(await patients.searchPatientList(form)).toEqual({ success: false, error: 'unauthenticated' });
    expect(await notes.searchNoteList(form)).toEqual({ success: false, error: 'unauthenticated' });
  });
});
