import { readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionData } from '@/server/types';
import { resetFakeRedis } from '@/test/fake-redis';
import { createMockSession } from '@/test/factories/session-factory';
import { toFormData } from '@/test/form-data';

/**
 * Calls every note, patient and style action with the real access checks, the
 * real limiters and the real DAL. Only the session, the request, Redis and the
 * database connection are replaced, so any query would show up here.
 */

const mockGetSession = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
const mockQuery = vi.hoisted(() => vi.fn());
const mockGetPoolClient = vi.hoisted(() => vi.fn());
const mockGenerateNote = vi.hoisted(() => vi.fn());

vi.mock('@/server/lib/redis', async () => ({ redis: (await import('@/test/fake-redis')).fakeRedis }));
vi.mock('@/server/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: () => Promise.resolve({ ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' }),
}));
vi.mock('@/server/db/config', () => ({ config: { PILOT_MODE: false } }));
vi.mock('@/server/db', () => ({ db: { query: mockQuery }, getPoolClient: mockGetPoolClient }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog, logWithClient: vi.fn() } }));
vi.mock('@/server/services/note-generation', () => ({ generateNote: mockGenerateNote }));

import { apiRateLimit, checkRateLimit, generateRateLimit } from '@/server/lib/rate-limit';
import * as notes from './notes';
import * as patients from './patients';
import * as templates from './templates';

const ID = '11111111-1111-4111-8111-111111111111';

interface GuardedAction {
  call: () => Promise<unknown>;
  resource: string;
  limiter: typeof apiRateLimit;
  limitKey: (userId: string) => string;
}

const patientForm = () => toFormData({ firstName: 'Sample', lastName: 'Fictional' });
const guarded = (resource: string, bucket: string, call: GuardedAction['call']): GuardedAction => ({
  call, resource, limiter: apiRateLimit, limitKey: (userId) => `${bucket}:${userId}`,
});

const ACTIONS: Record<string, GuardedAction> = {
  generateNoteAction: {
    call: () => notes.generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: 'Fictional knee pain improved.' })),
    resource: 'note_generation',
    limiter: generateRateLimit,
    limitKey: (userId) => `203.0.113.7:${userId}`,
  },
  saveNoteAction: guarded('note', 'save-note', () => notes.saveNoteAction(toFormData({
    templateId: ID, noteType: 'daily_note', visitDate: '2026-01-05', quickNotes: 'Fictional knee pain.',
    content: JSON.stringify([{ sectionId: ID, title: 'Subjective', content: 'Fictional.' }]),
    attempt: '1',
    draft: JSON.stringify({
      generationId: ID, salt: 's1', patientContext: null, content: [{ sectionId: ID, title: 'Subjective', content: 'Fictional.' }],
    }),
  }))),
  updateNoteSectionsAction: guarded('note', 'update-note', () => notes.updateNoteSectionsAction(toFormData({
    noteId: ID, expectedUpdatedAt: '2026-01-05T00:00:00.000Z', sections: JSON.stringify({ [ID]: 'Fictional.' }),
  }))),
  archiveNoteAction: guarded('note', 'archive-note', () => notes.archiveNoteAction(ID)),
  loadRecentWork: guarded('note', 'recent', () => notes.loadRecentWork()),
  searchNoteList: guarded('note', 'search-notes', () => notes.searchNoteList(toFormData({ query: 'knee', page: '1' }))),
  createPatientAction: guarded('patient', 'patient', () => patients.createPatientAction(patientForm())),
  updatePatientAction: guarded('patient', 'patient', () => patients.updatePatientAction(ID, patientForm())),
  archivePatientAction: guarded('patient', 'patient', () => patients.archivePatientAction(ID)),
  updatePatientContextAction: guarded('patient', 'patient', () => patients.updatePatientContextAction(ID, 'Fictional')),
  searchNotePatients: guarded('patient', 'patient', () => patients.searchNotePatients(toFormData({ query: 'sample' }))),
  loadNotePatient: guarded('patient', 'patient', () => patients.loadNotePatient(toFormData({ id: ID }))),
  searchPatientList: guarded('patient', 'search-patients', () => patients.searchPatientList(toFormData({ query: 'sample', page: '1' }))),
  updateSectionStyleAction: guarded('style_preferences', 'style-prefs', () =>
    templates.updateSectionStyleAction(toFormData({ sectionId: ID, verbosity: 'detailed' }))),
};

function expectNoDataAccess() {
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockGetPoolClient).not.toHaveBeenCalled();
  expect(mockGenerateNote).not.toHaveBeenCalled();
}

describe('access checks on Server Actions', () => {
  let session: SessionData;
  let users = 0;

  beforeEach(() => {
    resetFakeRedis();
    // The limiters remember blocked keys in memory, so each test needs its own user
    session = createMockSession({ userId: `user-${++users}` });
    mockGetSession.mockImplementation(() => Promise.resolve(session));
    mockQuery.mockRejectedValue(new Error('reached the database'));
    mockGetPoolClient.mockRejectedValue(new Error('reached the database'));
  });

  // A new file fails here until someone decides whether its actions belong in ACTIONS.
  // Auth and billing run their own checks, covered by their own tests.
  it('knows every action file', () => {
    const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
    expect(files.sort()).toEqual(['auth.ts', 'billing.ts', 'notes.ts', 'patients.ts', 'templates.ts']);
  });

  it('covers every action in the three files', () => {
    expect(Object.keys(ACTIONS).sort())
      .toEqual([...Object.keys(notes), ...Object.keys(patients), ...Object.keys(templates)].sort());
  });

  it.each([
    ['archiveNoteAction', () => notes.archiveNoteAction('not-an-id')],
    ['searchNoteList', () => notes.searchNoteList(new FormData())],
    ['searchPatientList', () => patients.searchPatientList(new FormData())],
  ])('%s checks access before it reads its input', async (_name, call) => {
    mockGetSession.mockResolvedValue(null);
    expect(await call()).toEqual({ success: false, error: 'unauthenticated' });
  });

  describe.each(Object.entries(ACTIONS))('%s', (_name, { call, resource, limiter, limitKey }) => {
    it('refuses a caller with no session', async () => {
      mockGetSession.mockResolvedValue(null);
      expect(await call()).toEqual({ success: false, error: 'unauthenticated' });
      expectNoDataAccess();
    });

    it('refuses an unverified email, before asking for the fictional-only confirmation', async () => {
      session = { ...session, emailVerified: false, mustConfirmFictionalOnly: true };
      expect(await call()).toEqual({ success: false, error: 'email_not_verified' });
      expect(mockAuditLog).not.toHaveBeenCalled();
      expectNoDataAccess();
    });

    it('refuses an unconfirmed tester and audits it once', async () => {
      session = { ...session, mustConfirmFictionalOnly: true };
      expect(await call()).toEqual({ success: false, error: 'fictional_only_unconfirmed' });
      expect(mockAuditLog).toHaveBeenCalledTimes(1);
      expect(mockAuditLog).toHaveBeenCalledWith({
        userId: session.userId, action: 'ACCESS_DENIED', status: 'FAILURE',
        metadata: { reason: 'fictional_only_unconfirmed', resource },
        ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0',
      });
      expectNoDataAccess();
    });

    it('refuses a caller who has used up the limit', async () => {
      const key = limitKey(session.userId);
      while ((await checkRateLimit(limiter, key)).success);
      expect(await call()).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expectNoDataAccess();
    });

    it('lets an allowed caller through to the database', async () => {
      await call().catch(() => undefined);
      expect(mockQuery.mock.calls.length + mockGetPoolClient.mock.calls.length).toBeGreaterThan(0);
    });
  });
});
