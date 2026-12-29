import { describe, it, expect, beforeEach } from 'vitest';
import {
  mockGetSession,
  mockGetRequestContext,
  mockCheckRateLimit,
  mockGenerateNote,
  mockAuditLog,
  mockFindClinicalNotesByScope,
  mockLogger,
  makeFormData,
  createSession,
} from '@/test/notes-action-setup';
import {
  generateNoteAction,
  saveNoteAction,
  updateNoteSectionsAction,
  archiveNoteAction,
  searchNoteList,
} from './notes';
import { toFormData } from '@/test/form-data';
import { createMockSession } from '@/test/factories/session-factory';
import { createMockNote } from '@/test/factories/clinical-note-factory';

describe('searchNoteList', () => {
  const PATIENT = '00000000-0000-0000-0000-0000000abcde';
  const form = (overrides: Record<string, string> = {}) => toFormData({ query: 'Marjorie', page: '1', ...overrides });

  beforeEach(() => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 100, remaining: 99, reset: 0 });
    mockFindClinicalNotesByScope.mockResolvedValue({ notes: [], total: 0 });
  });

  it.each([
    ['blank term', form({ query: ' ' })],
    ['over-long term', form({ query: 'x'.repeat(101) })],
    ['bad page', form({ page: '0' })],
    ['unknown note type', form({ noteType: 'bogus' })],
    ['malformed patient id', form({ patientId: 'nope' })],
    ['non-FormData argument', { query: 'Marjorie', page: 1 } as unknown as FormData],
  ])('rejects a %s before querying', async (_name, input) => {
    expect(await searchNoteList(input)).toEqual({ success: false, error: 'validation_error' });
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
  });

  it('requires a session with a verified email', async () => {
    mockGetSession.mockResolvedValueOnce(null).mockResolvedValueOnce(createSession({ emailVerified: false }));
    expect(await searchNoteList(form())).toEqual({ success: false, error: 'unauthenticated' });
    expect(await searchNoteList(form())).toEqual({ success: false, error: 'email_not_verified' });
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
  });

  it('is rate limited per user', async () => {
    mockCheckRateLimit.mockResolvedValueOnce({ success: false, limit: 100, remaining: 0, reset: 0 });
    expect(await searchNoteList(form())).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mockCheckRateLimit).toHaveBeenCalledWith('mock-api-limiter', 'search-notes:user-1');
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
  });

  it("combines the term with the page's filters, in the user's scope", async () => {
    await searchNoteList(form({ query: ' gait ', page: '3', noteType: 'initial_eval', patientId: PATIENT }));
    expect(mockFindClinicalNotesByScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1' },
      { search: 'gait', noteType: 'initial_eval', patientId: PATIENT, limit: 50, offset: 100 },
    );
  });

  it('returns only what a list row shows', async () => {
    mockFindClinicalNotesByScope.mockResolvedValue({
      notes: [{
        ...createMockNote({ quickNotes: 'private shorthand', patientContext: 'private context' }),
        patientFirstName: 'Jane', patientLastName: 'Doe',
      }],
      total: 51,
    });
    const result = await searchNoteList(form());
    expect(result).toMatchObject({
      success: true,
      data: { total: 51, items: [{ patientName: 'Jane Doe', preview: 'Patient reports ROM improving.' }] },
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  // The term is matched against note content, so it is PHI by construction.
  it('never logs the term or the patient id', async () => {
    await searchNoteList(form({ patientId: PATIENT }));
    mockFindClinicalNotesByScope.mockRejectedValue(new Error('db down'));
    expect(await searchNoteList(form({ patientId: PATIENT }))).toEqual({ success: false, error: 'internal_error' });

    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'action_search_notes', filteredByPatient: true, resultCount: 0 }),
      'Notes list searched',
    );
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify([mockLogger.info.mock.calls, mockLogger.error.mock.calls]);
    expect(logged).not.toContain('Marjorie');
    expect(logged).not.toContain(PATIENT);
  });
});

describe('before a pilot account confirms fictional patients only', () => {
  it.each([
    ['generateNoteAction', () => generateNoteAction(makeFormData())],
    ['saveNoteAction', () => saveNoteAction(new FormData())],
    ['updateNoteSectionsAction', () => updateNoteSectionsAction(new FormData())],
    ['archiveNoteAction', () => archiveNoteAction('any-id')],
    ['searchNoteList', () => searchNoteList(toFormData({ query: 'knee', page: '1' }))],
  ])('%s is refused and audited without touching the database', async (_name, call) => {
    mockGetSession.mockResolvedValue(createMockSession({ mustConfirmFictionalOnly: true }));
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true });

    expect(await call()).toEqual({ success: false, error: 'fictional_only_unconfirmed' });
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
    expect(mockGenerateNote).not.toHaveBeenCalled();
    expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ACCESS_DENIED', status: 'FAILURE',
      metadata: expect.objectContaining({ reason: 'fictional_only_unconfirmed' }),
    }));
  });
});
