import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  mockGetSession,
  mockGetRequestContext,
  mockCheckRateLimit,
  mockAuditLogWithClient,
  mockIsTemplateUsableByUser,
  mockFindPatientById,
  mockCreateClinicalNote,
  mockFindClinicalNoteById,
  mockUpdateClinicalNoteContent,
  mockUpdateNoteFromDraft,
  mockArchiveClinicalNote,
  mockCreateInitialVersions,
  mockLockNoteGeneration,
  mockLockClinicalNoteByGeneration,
  mockFindVersionTexts,
  mockCreateVersionForSection,
  mockGetPoolClient,
  mockLogger,
  createSession,
  SOAP_TEMPLATE_ID,
  SUB_ID,
  OBJ_ID,
  ASS_ID,
  PLA_ID,
  now,
} from '@/test/notes-action-setup';
import { saveNoteAction, updateNoteSectionsAction, archiveNoteAction } from './notes';
import { toFormData } from '@/test/form-data';
import { fingerprintDraft } from '@/server/services/draft-fingerprint';

// ---------------------------------------------------------------------------
// saveNoteAction
// ---------------------------------------------------------------------------

function createMockPoolClient() {
  return {
    query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: vi.fn(),
  };
}

const PATIENT_ID = '11111111-1111-1111-1111-111111111111';
const NOTE_ID = '55555555-5555-5555-5555-555555555555';

const GENERATION_ID = '66666666-6666-4666-8666-666666666666';
const DRAFT_CONTENT = [
  { sectionId: SUB_ID, title: 'Subjective', content: 'S content' },
  { sectionId: OBJ_ID, title: 'Objective', content: 'O content' },
  { sectionId: ASS_ID, title: 'Assessment', content: 'A content' },
  { sectionId: PLA_ID, title: 'Plan', content: 'P content' },
];

const AI_CONTEXT = 'PHI_CONTEXT_GIVEN_TO_THE_AI';

/** A save of an unedited draft, with its fingerprint stored for the server to find. */
function makeSaveFormData(overrides: Record<string, string> = {}): FormData {
  const fields = {
    templateId: SOAP_TEMPLATE_ID,
    visitDate: '2024-02-29',
    noteType: 'daily_note',
    content: JSON.stringify(DRAFT_CONTENT),
    draft: JSON.stringify({ generationId: GENERATION_ID, salt: 'salt', content: DRAFT_CONTENT, patientContext: AI_CONTEXT }),
    attempt: '2',
    quickNotes: 'pt reports pain 5/10, ROM improving, strength gaining',
    ...overrides,
  };
  mockLockNoteGeneration.mockResolvedValue({
    id: GENERATION_ID,
    digest: fingerprintDraft('salt', {
      noteType: 'daily_note',
      templateId: fields.templateId,
      patientId: overrides.patientId ?? null,
      quickNotes: fields.quickNotes,
      patientContext: AI_CONTEXT,
      sections: DRAFT_CONTENT,
    }),
    model: 'gemini-2.5-flash',
    appVersion: 'test-build',
  });
  return toFormData(fields);
}

describe('saveNoteAction', () => {
  let poolClient: ReturnType<typeof createMockPoolClient>;

  beforeEach(() => {
    poolClient = createMockPoolClient();
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 100, remaining: 99, reset: 0 });
    mockGetPoolClient.mockResolvedValue(poolClient);
    mockCreateClinicalNote.mockResolvedValue({
      id: NOTE_ID,
      userId: 'user-1',
      templateId: SOAP_TEMPLATE_ID,
      noteType: 'daily_note',
      content: [],
      createdAt: now,
      updatedAt: now,
    });
    mockCreateInitialVersions.mockResolvedValue([]);
    mockAuditLogWithClient.mockResolvedValue(undefined);
    mockFindPatientById.mockResolvedValue(null);
    mockIsTemplateUsableByUser.mockResolvedValue(true);
    mockLockClinicalNoteByGeneration.mockResolvedValue(null);
  });

  // --- The generated draft (stored history is covered in draft-history.test.ts) ---

  const EDITED = DRAFT_CONTENT.map((s) => (s.sectionId === PLA_ID ? { ...s, content: 'P edited' } : s));

  it("looks the draft up for the session user and stores the AI's text apart from the edit", async () => {
    expect(await saveNoteAction(makeSaveFormData({ content: JSON.stringify(EDITED) }))).toMatchObject({ success: true });

    expect(mockLockNoteGeneration).toHaveBeenCalledWith(poolClient, 'user-1', GENERATION_ID);
    expect(mockCreateClinicalNote).toHaveBeenCalledWith(poolClient, expect.anything(), expect.objectContaining({
      content: EDITED,
      generation: expect.objectContaining({ id: GENERATION_ID, model: 'gemini-2.5-flash', appVersion: 'test-build', saveAttempt: 2 }),
    }));
    expect(mockCreateInitialVersions).toHaveBeenCalledWith(poolClient, NOTE_ID, DRAFT_CONTENT, 'generated', 'user-1', true);
    expect(mockCreateVersionForSection.mock.calls).toEqual([
      [poolClient, NOTE_ID, PLA_ID, 'P edited', 'manual', 'user-1', true],
    ]);
  });

  it('refuses text that does not match its draft, and logs only identifiers', async () => {
    const forged = DRAFT_CONTENT.map((s) => ({ ...s, content: 'Not what the AI wrote' }));
    expect(await saveNoteAction(makeSaveFormData({
      draft: JSON.stringify({ generationId: GENERATION_ID, salt: 'salt', content: forged, patientContext: AI_CONTEXT }),
    }))).toEqual({ success: false, error: 'draft_unverified' });

    expect(mockCreateClinicalNote).not.toHaveBeenCalled();
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockLogger.error.mock.calls).toEqual([[
      { source: 'action_save_note', errorType: 'draft_unverified', userId: 'user-1', generationId: GENERATION_ID },
      'Saved text did not match its generated draft',
    ]]);
  });

  describe('when the draft was already saved', () => {
    const reviewed = DRAFT_CONTENT.map((s) => ({ sectionId: s.sectionId, content: s.content, fromReview: true }));

    beforeEach(() => {
      mockLockClinicalNoteByGeneration.mockResolvedValue({ id: NOTE_ID, archivedAt: null, saveAttempt: 1 });
      mockFindVersionTexts.mockResolvedValue(reviewed);
      mockUpdateNoteFromDraft.mockResolvedValue({ id: NOTE_ID });
    });

    it('returns the first note for the same text and stores only the attempt', async () => {
      expect(await saveNoteAction(makeSaveFormData())).toEqual({ success: true, data: { id: NOTE_ID } });
      expect(mockCreateClinicalNote).not.toHaveBeenCalled();
      expect(mockUpdateNoteFromDraft).toHaveBeenCalledExactlyOnceWith(poolClient, 'user-1', NOTE_ID, DRAFT_CONTENT, 2);
      expect(mockCreateVersionForSection).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('adds a further edit to it, audited in the same transaction', async () => {
      expect(await saveNoteAction(makeSaveFormData({ content: JSON.stringify(EDITED) })))
        .toEqual({ success: true, data: { id: NOTE_ID } });
      expect(mockUpdateNoteFromDraft).toHaveBeenCalledExactlyOnceWith(poolClient, 'user-1', NOTE_ID, EDITED, 2);
      expect(mockCreateVersionForSection.mock.calls).toEqual([
        [poolClient, NOTE_ID, PLA_ID, 'P edited', 'manual', 'user-1', true],
      ]);
      expect(mockAuditLogWithClient).toHaveBeenCalledExactlyOnceWith(poolClient, expect.objectContaining({
        action: 'NOTE_UPDATED', metadata: { noteId: NOTE_ID, editedSectionCount: 1 },
      }));
    });

    it('refuses a further edit after the note was edited elsewhere', async () => {
      mockFindVersionTexts.mockResolvedValue([...reviewed, { sectionId: PLA_ID, content: 'Elsewhere', fromReview: false }]);
      expect(await saveNoteAction(makeSaveFormData({ content: JSON.stringify(EDITED) })))
        .toEqual({ success: false, error: 'draft_conflict' });
      expect(mockUpdateNoteFromDraft).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it.each(['1', '2'])('ignores attempt %s when attempt 2 was already stored', async (attempt) => {
      mockLockClinicalNoteByGeneration.mockResolvedValue({ id: NOTE_ID, archivedAt: null, saveAttempt: 2 });
      expect(await saveNoteAction(makeSaveFormData({ content: JSON.stringify(EDITED), attempt })))
        .toEqual({ success: true, data: { id: NOTE_ID } });
      expect(mockUpdateNoteFromDraft).not.toHaveBeenCalled();
      expect(mockCreateVersionForSection).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('refuses even the same text after the note was archived', async () => {
      mockLockClinicalNoteByGeneration.mockResolvedValue({ id: NOTE_ID, archivedAt: now, saveAttempt: 1 });
      expect(await saveNoteAction(makeSaveFormData())).toEqual({ success: false, error: 'draft_conflict' });
    });

    it('rolls back when the locked note cannot be updated', async () => {
      mockUpdateNoteFromDraft.mockRejectedValue(new Error('no rows'));
      expect(await saveNoteAction(makeSaveFormData({ content: JSON.stringify(EDITED) })))
        .toEqual({ success: false, error: 'internal_error' });
      expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockCreateVersionForSection).not.toHaveBeenCalled();
    });
  });

  // --- Auth / rate limit ---

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const result = await saveNoteAction(makeSaveFormData());
    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockGetPoolClient).not.toHaveBeenCalled();
    expect(mockCreateClinicalNote).not.toHaveBeenCalled();
  });

  it('returns email_not_verified when email not verified', async () => {
    mockGetSession.mockResolvedValueOnce(createSession({ emailVerified: false }));
    const result = await saveNoteAction(makeSaveFormData());
    expect(result).toEqual({ success: false, error: 'email_not_verified' });
    expect(mockCreateClinicalNote).not.toHaveBeenCalled();
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValueOnce({ success: false, limit: 100, remaining: 0, reset: 0 });
    const result = await saveNoteAction(makeSaveFormData());
    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mockGetPoolClient).not.toHaveBeenCalled();
  });

  // --- Validation ---

  it('returns validation_error with fieldErrors on bad FormData', async () => {
    const result = await saveNoteAction(makeSaveFormData({ templateId: 'not-a-uuid' }));
    expect(result).toEqual({
      success: false,
      error: 'validation_error',
      fieldErrors: { templateId: ['Validation failed'] },
    });
  });

  it('returns validation_error when content is not valid JSON', async () => {
    const fd = makeSaveFormData();
    fd.set('content', '{invalid-json');
    const result = await saveNoteAction(fd);
    expect(result).toEqual({ success: false, error: 'validation_error' });
  });

  // --- Template authorization ---

  it('checks the template inside the transaction for the session user', async () => {
    await saveNoteAction(makeSaveFormData({ userId: 'user-2' }));

    expect(mockIsTemplateUsableByUser).toHaveBeenCalledWith(poolClient, SOAP_TEMPLATE_ID, 'user-1');
    expect(poolClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
  });

  it('returns template_unavailable and rolls back when the template is not usable by the user', async () => {
    mockIsTemplateUsableByUser.mockResolvedValueOnce(false);

    const result = await saveNoteAction(makeSaveFormData());

    expect(result).toEqual({ success: false, error: 'template_unavailable' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockCreateClinicalNote).not.toHaveBeenCalled();
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalled();
  });

  // --- Happy path transactional flow (Rule 1 + Rule 9) ---

  it('wraps create + initial versions + audit in BEGIN/COMMIT', async () => {
    // userId in the form is client-supplied; the note must be created for the session user.
    await saveNoteAction(makeSaveFormData({ userId: 'user-2' }));

    expect(poolClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(mockCreateClinicalNote).toHaveBeenCalledWith(
      poolClient,
      expect.objectContaining({ userId: 'user-1' }),
      expect.objectContaining({
        templateId: SOAP_TEMPLATE_ID,
        noteType: 'daily_note',
      }),
    );
    expect(mockCreateInitialVersions).toHaveBeenCalledWith(
      poolClient,
      NOTE_ID,
      expect.any(Array),
      'generated',
      'user-1',
      true,
    );
    expect(mockAuditLogWithClient).toHaveBeenCalledWith(
      poolClient,
      expect.objectContaining({
        action: 'NOTE_SAVED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({ noteId: NOTE_ID, sectionCount: 4 }),
      }),
    );
    expect(poolClient.query).toHaveBeenCalledWith('COMMIT');
    expect(poolClient.release).toHaveBeenCalled();
  });

  it('returns { id } on success', async () => {
    const result = await saveNoteAction(makeSaveFormData());
    expect(result).toEqual({ success: true, data: { id: NOTE_ID } });
  });

  // --- The context saved is the context the AI was given ---

  it('checks the patient inside the transaction, and saves the context from the draft rather than its current one', async () => {
    mockFindPatientById.mockResolvedValueOnce({ id: PATIENT_ID, firstName: 'Pat', lastName: 'Zero', context: 'CHANGED_SINCE' });

    expect(await saveNoteAction(makeSaveFormData({ patientId: PATIENT_ID }))).toMatchObject({ success: true });

    expect(mockFindPatientById).toHaveBeenCalledWith({ type: 'user', userId: 'user-1' }, PATIENT_ID, poolClient);
    expect(mockCreateClinicalNote).toHaveBeenCalledWith(
      poolClient,
      expect.anything(),
      expect.objectContaining({ patientContext: AI_CONTEXT }),
    );
  });

  it('ROLLBACKs and returns patient_not_found when patientId supplied but findPatientById returns null', async () => {
    mockFindPatientById.mockResolvedValueOnce(null);
    const result = await saveNoteAction(makeSaveFormData({ patientId: PATIENT_ID }));

    expect(result).toEqual({ success: false, error: 'patient_not_found' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockCreateClinicalNote).not.toHaveBeenCalled();
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalled();
  });

  // --- Induced rollback (Rule 1) ---

  it('ROLLBACKs, does not audit, and returns internal_error when createInitialVersions throws', async () => {
    mockCreateInitialVersions.mockRejectedValueOnce(new Error('induced failure'));

    const result = await saveNoteAction(makeSaveFormData());

    expect(result).toEqual({ success: false, error: 'internal_error' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalled();
  });

  // --- PHI-in-logs guard ---

  it('catch-block logger never includes PHI (quickNotes, content, patientContext, patient PII)', async () => {
    mockCreateClinicalNote.mockRejectedValueOnce(new Error('db down'));
    const PHI_PATIENT_ID = '99999999-9999-9999-9999-999999999999';
    mockFindPatientById.mockResolvedValueOnce({
      id: PHI_PATIENT_ID,
      firstName: 'PHI_FIRST_NAME',
      lastName: 'PHI_LAST_NAME',
      dateOfBirth: '1970-01-01',
      context: 'PHI_CTX_VALUE',
    });

    await saveNoteAction(makeSaveFormData({ patientId: PHI_PATIENT_ID }));

    expect(mockLogger.error).toHaveBeenCalled();
    const logPayload = JSON.stringify(mockLogger.error.mock.calls[0][0]);
    for (const forbidden of [
      'PHI_FIRST_NAME',
      'PHI_LAST_NAME',
      'PHI_CTX_VALUE',
      AI_CONTEXT,
      'pt reports pain',
      'S content',
    ]) {
      expect(logPayload).not.toContain(forbidden);
    }
  });
});

// ---------------------------------------------------------------------------
// updateNoteSectionsAction
// ---------------------------------------------------------------------------

function makeUpdateFormData(overrides: Record<string, string> = {}): FormData {
  return toFormData({
    noteId: NOTE_ID,
    expectedUpdatedAt: '2026-04-18T00:00:00.000Z',
    sections: JSON.stringify({ [SUB_ID]: 'new subjective text' }),
    ...overrides,
  });
}

describe('updateNoteSectionsAction', () => {
  let poolClient: ReturnType<typeof createMockPoolClient>;

  const existingNote = {
    id: NOTE_ID,
    userId: 'user-1',
    organizationId: null,
    templateId: SOAP_TEMPLATE_ID,
    noteType: 'daily_note',
    content: [
      { sectionId: SUB_ID, title: 'Subjective', content: 'old sub' },
      { sectionId: OBJ_ID, title: 'Objective', content: 'old obj' },
    ],
    quickNotes: '…',
    patientContext: null,
    modality: null,
    durationMinutes: null,
    generationTimeMs: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    patientId: null,
    patientFirstName: null,
    patientLastName: null,
  };

  beforeEach(() => {
    poolClient = createMockPoolClient();
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 100, remaining: 99, reset: 0 });
    mockGetPoolClient.mockResolvedValue(poolClient);
    mockFindClinicalNoteById.mockResolvedValue(existingNote);
    mockUpdateClinicalNoteContent.mockResolvedValue({
      ...existingNote,
      content: [...existingNote.content],
    });
    mockCreateVersionForSection.mockResolvedValue({});
    mockAuditLogWithClient.mockResolvedValue(undefined);
  });

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const result = await updateNoteSectionsAction(makeUpdateFormData());
    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockGetPoolClient).not.toHaveBeenCalled();
    expect(mockFindClinicalNoteById).not.toHaveBeenCalled();
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValueOnce({ success: false, limit: 100, remaining: 0, reset: 0 });
    const result = await updateNoteSectionsAction(makeUpdateFormData());
    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mockGetPoolClient).not.toHaveBeenCalled();
  });

  it('returns validation_error when sections is not parseable JSON', async () => {
    const fd = makeUpdateFormData();
    fd.set('sections', '{nope');
    const result = await updateNoteSectionsAction(fd);
    expect(result).toEqual({ success: false, error: 'validation_error' });
  });

  it('returns note_not_found and ROLLBACKs when the note does not exist', async () => {
    mockFindClinicalNoteById.mockResolvedValueOnce(null);
    const result = await updateNoteSectionsAction(makeUpdateFormData());
    expect(result).toEqual({ success: false, error: 'note_not_found' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockUpdateClinicalNoteContent).not.toHaveBeenCalled();
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalled();
  });

  it('returns invalid_section_id and ROLLBACKs when submitted sectionId is not in existing note', async () => {
    const fd = makeUpdateFormData({
      sections: JSON.stringify({ '00000000-0000-0000-0000-000000009999': 'rogue' }),
    });
    const result = await updateNoteSectionsAction(fd);
    expect(result).toEqual({ success: false, error: 'invalid_section_id' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockUpdateClinicalNoteContent).not.toHaveBeenCalled();
  });

  it('returns conflict and ROLLBACKs when optimistic lock stale (updateClinicalNoteContent returns null)', async () => {
    mockUpdateClinicalNoteContent.mockResolvedValueOnce(null);
    const result = await updateNoteSectionsAction(makeUpdateFormData());
    expect(result).toEqual({ success: false, error: 'conflict' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockCreateVersionForSection).not.toHaveBeenCalled();
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
  });

  // --- UNIQUE (note_id, section_id, version) violation ---

  it('UNIQUE violation (pg 23505) on version INSERT surfaces as conflict with ROLLBACK + release', async () => {
    const uniqueError = Object.assign(new Error('duplicate key'), { code: '23505' });
    mockCreateVersionForSection.mockRejectedValueOnce(uniqueError);

    const result = await updateNoteSectionsAction(makeUpdateFormData());

    expect(result).toEqual({ success: false, error: 'conflict' });
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(poolClient.query).not.toHaveBeenCalledWith('COMMIT');
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalled();
  });

  it('commits successfully on happy path and writes NOTE_UPDATED audit in-transaction (Rule 9)', async () => {
    // userId in the form is client-supplied; note access must use the session user.
    const result = await updateNoteSectionsAction(makeUpdateFormData({ userId: 'user-2' }));
    expect(result).toEqual({
      success: true,
      data: { note: expect.objectContaining({ id: NOTE_ID }) },
    });
    expect(mockFindClinicalNoteById).toHaveBeenCalledWith({ type: 'user', userId: 'user-1' }, NOTE_ID, poolClient);
    expect(poolClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(mockCreateVersionForSection).toHaveBeenCalledWith(
      poolClient,
      NOTE_ID,
      SUB_ID,
      'new subjective text',
      'manual',
      'user-1',
    );
    expect(mockAuditLogWithClient).toHaveBeenCalledWith(
      poolClient,
      expect.objectContaining({
        action: 'NOTE_UPDATED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({ noteId: NOTE_ID, editedSectionCount: 1 }),
      }),
    );
    expect(poolClient.query).toHaveBeenCalledWith('COMMIT');
  });

  it('catch-block logger never includes PHI', async () => {
    mockUpdateClinicalNoteContent.mockRejectedValueOnce(new Error('db down'));
    await updateNoteSectionsAction(makeUpdateFormData({
      sections: JSON.stringify({ [SUB_ID]: 'PHI_NEW_CONTENT' }),
    }));
    const logPayload = JSON.stringify(mockLogger.error.mock.calls[0][0]);
    expect(logPayload).not.toContain('PHI_NEW_CONTENT');
    expect(logPayload).not.toContain('old sub');
  });
});

// ---------------------------------------------------------------------------
// archiveNoteAction
// ---------------------------------------------------------------------------

describe('archiveNoteAction', () => {
  let poolClient: ReturnType<typeof createMockPoolClient>;

  beforeEach(() => {
    poolClient = createMockPoolClient();
    mockGetPoolClient.mockResolvedValue(poolClient);
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 100, remaining: 99, reset: 0 });
    mockArchiveClinicalNote.mockResolvedValue(true);
    mockAuditLogWithClient.mockResolvedValue(undefined);
  });

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const result = await archiveNoteAction(NOTE_ID);
    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockArchiveClinicalNote).not.toHaveBeenCalled();
  });

  it('returns validation_error when noteId is not a UUID', async () => {
    const result = await archiveNoteAction('not-a-uuid');
    expect(result).toEqual({ success: false, error: 'validation_error' });
    expect(mockArchiveClinicalNote).not.toHaveBeenCalled();
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValueOnce({ success: false, limit: 100, remaining: 0, reset: 0 });
    const result = await archiveNoteAction(NOTE_ID);
    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mockArchiveClinicalNote).not.toHaveBeenCalled();
  });

  it('returns archive_failed when DAL returns false (not found / out-of-scope)', async () => {
    mockArchiveClinicalNote.mockResolvedValueOnce(false);
    const result = await archiveNoteAction(NOTE_ID);
    expect(result).toEqual({ success: false, error: 'archive_failed' });
    expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    expect(poolClient.query).toHaveBeenCalledWith('ROLLBACK');
  });

  it('writes NOTE_ARCHIVED audit in the archive transaction', async () => {
    const result = await archiveNoteAction(NOTE_ID);
    expect(result).toEqual({ success: true });
    expect(mockArchiveClinicalNote).toHaveBeenCalledWith(poolClient, { type: 'user', userId: 'user-1' }, NOTE_ID);
    expect(mockAuditLogWithClient).toHaveBeenCalledWith(
      poolClient,
      expect.objectContaining({
        action: 'NOTE_ARCHIVED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({ noteId: NOTE_ID }),
      }),
    );
  });

  it('catch-block logger never includes PHI', async () => {
    mockArchiveClinicalNote.mockRejectedValueOnce(new Error('db down'));
    const result = await archiveNoteAction(NOTE_ID);
    expect(result).toEqual({ success: false, error: 'internal_error' });
    const logPayload = JSON.stringify(mockLogger.error.mock.calls[0][0]);
    // audit metadata never logged — only noteId in error context
    expect(logPayload).not.toContain('content');
    expect(logPayload).not.toContain('quickNotes');
  });
});

describe('when no database connection is available', () => {
  it.each([
    ['saveNoteAction', () => saveNoteAction(makeSaveFormData())],
    ['updateNoteSectionsAction', () => updateNoteSectionsAction(makeUpdateFormData())],
    ['archiveNoteAction', () => archiveNoteAction(NOTE_ID)],
  ])('%s returns internal_error and logs it', async (_name, act) => {
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 100, remaining: 99, reset: 0 });
    mockGetPoolClient.mockRejectedValue(new Error('connect timeout'));

    expect(await act()).toEqual({ success: false, error: 'internal_error' });
    expect(mockLogger.error).toHaveBeenCalledOnce();
  });
});
