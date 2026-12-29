import { describe, it, expect, beforeEach } from 'vitest';
import {
  mockConfig,
  mockGetSession,
  mockGetRequestContext,
  mockCheckRateLimit,
  mockCheckSubscriptionAccess,
  mockGenerateNote,
  mockIncrementUsage,
  mockAuditLog,
  mockFindTemplateWithUserStyle,
  mockFindPatientById,
  mockCreateNoteGeneration,
  mockLogger,
  makeFormData,
  createSession,
  SOAP_TEMPLATE_ID,
  SUB_ID,
  OBJ_ID,
  ASS_ID,
  PLA_ID,
  now,
} from '@/test/notes-action-setup';
import { generateNoteAction } from './notes';
import type { GeneratedNoteResult } from '@/server/services/note-generation';
import { toFormData } from '@/test/form-data';
import { PilotGenerationDenied } from '@/server/dal/pilot-generation';
import { fingerprintDraft } from '@/server/services/draft-fingerprint';

const soapTemplate = {
  id: SOAP_TEMPLATE_ID,
  userId: null,
  organizationId: null,
  name: 'SOAP Note',
  isBuiltin: true,
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
  sections: [
    { id: SUB_ID, templateId: SOAP_TEMPLATE_ID, title: 'Subjective', sortOrder: 1, verbosity: 'concise' as const, styling: 'paragraph' as const, promptInstructions: '…', includeInCopyAll: true, createdAt: now, updatedAt: now },
    { id: OBJ_ID, templateId: SOAP_TEMPLATE_ID, title: 'Objective', sortOrder: 2, verbosity: 'detailed' as const, styling: 'paragraph' as const, promptInstructions: '…', includeInCopyAll: true, createdAt: now, updatedAt: now },
    { id: ASS_ID, templateId: SOAP_TEMPLATE_ID, title: 'Assessment', sortOrder: 3, verbosity: 'concise' as const, styling: 'paragraph' as const, promptInstructions: '…', includeInCopyAll: true, createdAt: now, updatedAt: now },
    { id: PLA_ID, templateId: SOAP_TEMPLATE_ID, title: 'Plan', sortOrder: 4, verbosity: 'concise' as const, styling: 'bullets' as const, promptInstructions: '…', includeInCopyAll: true, createdAt: now, updatedAt: now },
  ],
};

function createGenerateResult(overrides: Partial<GeneratedNoteResult> = {}): GeneratedNoteResult {
  return {
    content: [
      { sectionId: SUB_ID, title: 'Subjective', content: 'Patient reports pain 4/10.' },
      { sectionId: OBJ_ID, title: 'Objective', content: 'ROM: Flexion 60°.' },
      { sectionId: ASS_ID, title: 'Assessment', content: 'Progressing well.' },
      { sectionId: PLA_ID, title: 'Plan', content: 'Continue PT 2x/week.' },
    ],
    billing: { suggestedCodes: [{ cptCode: '97110', description: 'Therapeutic Exercise' }] },
    alerts: ['Check billing codes.'],
    hallucinationIssues: [],
    metadata: {
      model: 'gemini-2.5-flash',
      inputTokens: 100,
      outputTokens: 200,
      totalTokens: 300,
      generationTimeMs: 1500,
    },
    securityMetadata: {
      suspiciousPatternDetected: false,
      suspiciousPatternCount: 0,
    },
    ...overrides,
  };
}

describe('generateNoteAction', () => {
  it('uses pilot access in place of a subscription and audits quota denial', async () => {
    mockConfig.PILOT_MODE = true;
    try {
      mockGenerateNote.mockRejectedValueOnce(new PilotGenerationDenied('pilot_generation_limit'));
      expect(await generateNoteAction(makeFormData())).toEqual({ success: false, error: 'pilot_generation_limit' });
      expect(mockCheckSubscriptionAccess).not.toHaveBeenCalled();
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ACCESS_DENIED', status: 'FAILURE',
        metadata: expect.objectContaining({ errorCode: 'pilot_generation_limit' }),
      }));
    } finally {
      mockConfig.PILOT_MODE = false;
    }
  });

  beforeEach(() => {
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 30, remaining: 29, reset: 0 });
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: true });
    mockGenerateNote.mockResolvedValue(createGenerateResult());
    mockIncrementUsage.mockResolvedValue(undefined);
    mockCreateNoteGeneration.mockResolvedValue('generation-1');
    mockAuditLog.mockResolvedValue(undefined);
    mockFindTemplateWithUserStyle.mockResolvedValue(soapTemplate);
    mockFindPatientById.mockResolvedValue(null);
  });

  // --- Validation ---

  it('returns validation_error with fieldErrors for invalid input', async () => {
    const result = await generateNoteAction(makeFormData({ quickNotes: 'short' }));
    // Field names preserved, Zod messages replaced by the generic string (Rule 2)
    expect(result).toEqual({
      success: false,
      error: 'validation_error',
      fieldErrors: { quickNotes: ['Validation failed'] },
    });
  });

  it('returns validation_error with fieldErrors for missing noteType', async () => {
    const fd = new FormData();
    fd.set('quickNotes', 'pt reports pain 5/10, ROM improving');
    const result = await generateNoteAction(fd);
    expect(result).toEqual({
      success: false,
      error: 'validation_error',
      fieldErrors: { noteType: ['Validation failed'] },
    });
  });

  it('returns validation_error with fieldErrors for invalid noteType', async () => {
    const result = await generateNoteAction(makeFormData({ noteType: 'invalid_type' }));
    expect(result).toEqual({
      success: false,
      error: 'validation_error',
      fieldErrors: { noteType: ['Validation failed'] },
    });
  });

  it('rejects whitespace-only input for quickNotes', async () => {
    const result = await generateNoteAction(makeFormData({ quickNotes: '     ' }));
    expect(result).toEqual({
      success: false,
      error: 'validation_error',
      fieldErrors: { quickNotes: ['Validation failed'] },
    });
  });

  it('accepts patientContext after trimming', async () => {
    const result = await generateNoteAction(makeFormData({
      patientContext: '  65 y/o female  ',
      quickNotes: 'valid text with more than ten characters'
    }));
    expect(result).toMatchObject({ success: true });
    expect(mockGenerateNote).toHaveBeenCalledWith(
      expect.objectContaining({
        quickNotes: 'valid text with more than ten characters',
        noteType: 'daily_note',
        patientContext: '65 y/o female',  // Should be trimmed
        template: expect.objectContaining({ id: SOAP_TEMPLATE_ID }),
      }),
      'user-1',
    );
  });

  it('accepts quickNotes after trimming', async () => {
    const result = await generateNoteAction(makeFormData({
      quickNotes: '  pt reports improvement in strength and balance  '
    }));
    expect(result).toMatchObject({ success: true });
    // Verify the trimmed value was passed to generateNote
    expect(mockGenerateNote).toHaveBeenCalledWith(
      expect.objectContaining({
        quickNotes: 'pt reports improvement in strength and balance',  // Trimmed
        noteType: 'daily_note',
        patientContext: null,
        template: expect.objectContaining({ id: SOAP_TEMPLATE_ID }),
      }),
      'user-1',
    );
  });

  // --- Auth ---

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValue(null);
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
    expect(mockFindTemplateWithUserStyle).not.toHaveBeenCalled();
  });

  it('returns email_not_verified when email not verified', async () => {
    mockGetSession.mockResolvedValue(createSession({ emailVerified: false }));
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'email_not_verified' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  // --- Subscription ---

  it('returns trial_expired when subscription check fails', async () => {
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: false, reason: 'trial_expired' });
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'trial_expired' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('returns subscription_required when no subscription', async () => {
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: false, reason: 'subscription_required' });
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'subscription_required' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('returns clinic_subscription_expired for org denial', async () => {
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: false, reason: 'clinic_subscription_expired' });
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'clinic_subscription_expired' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('logs ACCESS_DENIED audit when trial is expired (HIPAA)', async () => {
    mockGetSession.mockResolvedValueOnce(createSession({
      subscriptionStatus: 'trialing',
      trialEndsAt: new Date(0),
    }));
    mockGetRequestContext.mockResolvedValueOnce({ ipAddress: '127.0.0.1', userAgent: 'TestAgent' });
    mockCheckSubscriptionAccess.mockResolvedValueOnce({ allowed: false, reason: 'trial_expired' });

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'trial_expired' });
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ACCESS_DENIED',
        status: 'FAILURE',
        metadata: expect.objectContaining({ reason: 'trial_expired', resource: 'note_generation' }),
      })
    );
  });

  // --- Rate limiting ---

  it.each([false, true])('refuses with service_unavailable when the rate limit check fails (pilot=%s)', async (pilotMode) => {
    mockConfig.PILOT_MODE = pilotMode;
    mockCheckRateLimit.mockRejectedValue(new Error('Rate limit check failed'));

    try {
      expect(await generateNoteAction(makeFormData())).toEqual({ success: false, error: 'service_unavailable' });
      expect(mockGenerateNote).not.toHaveBeenCalled();
    } finally {
      mockConfig.PILOT_MODE = false;
    }
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 30, remaining: 0, reset: 0 });
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('limits by user, whatever address the request comes from', async () => {
    await generateNoteAction(makeFormData());
    expect(mockCheckRateLimit).toHaveBeenCalledWith('mock-limiter', 'user-1');
  });

  // --- Successful generation ---

  it('logs note generation start at info level', async () => {
    const result = await generateNoteAction(makeFormData());
    expect(result).toMatchObject({ success: true });
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'service_generate_draft', userId: expect.any(String), noteType: expect.any(String) }),
      'Note generation started'
    );
  });

  it('logs note generation completion at info level', async () => {
    const result = await generateNoteAction(makeFormData());
    expect(result).toMatchObject({ success: true });
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'service_generate_draft', userId: expect.any(String), durationMs: expect.any(Number) }),
      'Note generation completed'
    );
  });

  it('returns the generated sections in template order with the template id', async () => {
    const result = await generateNoteAction(makeFormData());

    expect(result).toMatchObject({
      success: true,
      data: {
        templateId: SOAP_TEMPLATE_ID,
        content: [
          { sectionId: SUB_ID, title: 'Subjective', content: 'Patient reports pain 4/10.' },
          { sectionId: OBJ_ID, title: 'Objective', content: 'ROM: Flexion 60°.' },
          { sectionId: ASS_ID, title: 'Assessment', content: 'Progressing well.' },
          { sectionId: PLA_ID, title: 'Plan', content: 'Continue PT 2x/week.' },
        ],
      },
    });
  });

  it('includes billing, alerts, and metadata in response', async () => {
    const result = await generateNoteAction(makeFormData());

    expect(result).toMatchObject({
      success: true,
      data: {
        billing: { suggestedCodes: [{ cptCode: '97110', description: 'Therapeutic Exercise' }] },
        alerts: ['Check billing codes.'],
        metadata: { generationTimeMs: 1500 },
      },
    });
  });

  it('stores a fingerprint of the draft for the session user, without its salt or text', async () => {
    const result = await generateNoteAction(makeFormData());
    if (!result.success) throw new Error('Expected a draft');
    const { salt } = result.data.draft;

    expect(result.data.draft).toEqual({ generationId: 'generation-1', salt: expect.stringMatching(/^[\w-]{43}$/) });
    expect(mockCreateNoteGeneration).toHaveBeenCalledExactlyOnceWith('user-1', {
      digest: fingerprintDraft(salt, {
        noteType: 'daily_note',
        templateId: SOAP_TEMPLATE_ID,
        patientId: null,
        quickNotes: 'pt reports pain 5/10, ROM improving, strength getting better',
        patientContext: null,
        sections: result.data.content,
      }),
      model: 'gemini-2.5-flash',
      appVersion: 'unknown',
    });
    expect(JSON.stringify([mockAuditLog.mock.calls, mockLogger.info.mock.calls])).not.toContain(salt);
  });

  it('fails the generation when the fingerprint cannot be stored', async () => {
    mockCreateNoteGeneration.mockRejectedValue(new Error('db down'));
    expect(await generateNoteAction(makeFormData())).toEqual({ success: false, error: 'internal_error' });
    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'NOTE_GENERATED', status: 'FAILURE' }));
    expect(mockIncrementUsage).toHaveBeenCalledOnce();
  });

  it('strips model and token counts from response (security)', async () => {
    const result = await generateNoteAction(makeFormData());

    // metadata is matched exactly, so model/tokens can't hide there; objectContaining
    // on data would let them through at the top level, hence the explicit checks.
    expect(result).toEqual({
      success: true,
      data: expect.objectContaining({ metadata: { generationTimeMs: 1500 } }),
    });
    for (const key of ['model', 'inputTokens', 'outputTokens']) {
      expect(result.success && result.data).not.toHaveProperty(key);
    }
  });

  it('passes patientContext to generateNote when provided', async () => {
    await generateNoteAction(makeFormData({ patientContext: '65 y/o female' }));

    expect(mockGenerateNote).toHaveBeenCalledWith(
      expect.objectContaining({
        noteType: 'daily_note',
        patientContext: '65 y/o female',
      }),
      'user-1',
    );
  });

  // --- Usage tracking ---

  it('calls incrementUsage with correct token counts', async () => {
    await generateNoteAction(makeFormData());

    expect(mockIncrementUsage).toHaveBeenCalledWith('user-1', 100, 200);
  });

  // --- Audit logging ---

  it('logs audit entry with non-PHI metadata on success', async () => {
    await generateNoteAction(makeFormData());

    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        action: 'NOTE_GENERATED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({
          noteType: 'daily_note',
          inputTokens: 100,
          outputTokens: 200,
          generationTimeMs: 1500,
          suspiciousPatternDetected: false,
        }),
        ipAddress: '127.0.0.1',
        userAgent: 'TestAgent/1.0',
      })
    );
  });

  it('logs audit entry with FAILURE status on generation error', async () => {
    mockGenerateNote.mockRejectedValueOnce(new Error('LLM down'));

    await generateNoteAction(makeFormData());

    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        action: 'NOTE_GENERATED',
        status: 'FAILURE',
        metadata: expect.objectContaining({
          noteType: 'daily_note',
          errorCode: 'internal_error',
        }),
        ipAddress: '127.0.0.1',
        userAgent: 'TestAgent/1.0',
      })
    );
  });

  it('logs warn when suspicious patterns detected', async () => {
    mockGenerateNote.mockResolvedValue(createGenerateResult({
      securityMetadata: { suspiciousPatternDetected: true, suspiciousPatternCount: 3 },
    }));

    await generateNoteAction(makeFormData());

    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({
      source: 'service_generate_draft',
      audit: true,
      userId: 'user-1',
      noteType: 'daily_note',
      suspiciousPatternCount: 3,
    }), 'Suspicious prompt patterns detected');
  });

  it('does not log warn when no suspicious patterns detected', async () => {
    await generateNoteAction(makeFormData());

    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('audit metadata never contains PHI (quickNotes, patientContext, note content)', async () => {
    await generateNoteAction(makeFormData({ patientContext: 'PHI_PATIENT_DATA' }));

    const auditEntry = mockAuditLog.mock.calls[0][0];
    const metadataStr = JSON.stringify(auditEntry.metadata);
    expect(metadataStr).not.toContain('PHI_PATIENT_DATA');
    expect(metadataStr).not.toContain('pt reports');
    expect(metadataStr).not.toContain('Progressing well');
  });

  // --- LLM error mapping ---

  it('maps RateLimitError to ai_rate_limited', async () => {
    const { RateLimitError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new RateLimitError('gemini'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_rate_limited' });
  });

  it('maps ContentBlockedError to ai_content_blocked', async () => {
    const { ContentBlockedError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new ContentBlockedError('gemini'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_content_blocked' });
  });

  it('maps TimeoutError to ai_timeout', async () => {
    const { TimeoutError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new TimeoutError('gemini', 30000));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_timeout' });
  });

  it('maps NetworkError to ai_unavailable', async () => {
    const { NetworkError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new NetworkError('gemini'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_unavailable' });
  });

  it('maps OverloadedError to ai_unavailable', async () => {
    const { OverloadedError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new OverloadedError('gemini'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_unavailable' });
  });

  it('maps generic LLMError to ai_error', async () => {
    const { LLMError } = await import('@/server/services/llm');
    mockGenerateNote.mockRejectedValueOnce(new LLMError('parse_error', 'Parse failed', 'gemini'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'ai_error' });
  });

  it('maps a template the generator cannot fill to template_unsupported', async () => {
    const { UnsupportedTemplateError } = await import(
      '@/server/services/note-generation/unsupported-template-error'
    );
    mockGenerateNote.mockRejectedValueOnce(new UnsupportedTemplateError());

    const result = await generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: 'pt feels better' }));

    expect(result).toEqual({ success: false, error: 'template_unsupported' });
  });

  it('maps unknown errors to internal_error', async () => {
    mockGenerateNote.mockRejectedValueOnce(new Error('unexpected'));

    const result = await generateNoteAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'internal_error' });
  });

  it('logs structured error context on failure (no PHI)', async () => {
    mockGenerateNote.mockRejectedValueOnce(new Error('db connection lost'));

    await generateNoteAction(makeFormData());

    expect(mockLogger.error).toHaveBeenCalledWith(expect.objectContaining({
      err: expect.any(Error),
      source: 'service_generate_draft',
      errorType: 'internal_error',
      userId: 'user-1',
      noteType: 'daily_note',
    }), 'Note generation failed');
    // Verify no PHI in the log
    const loggedContext = mockLogger.error.mock.calls[0][0] as Record<string, unknown>;
    expect(JSON.stringify(loggedContext)).not.toContain('pt reports');
    // Verify error object is included (not raw message string)
    expect(loggedContext.err).toBeInstanceOf(Error);
  });

  // --- Order of operations ---

  it('validates input before checking session', async () => {
    const result = await generateNoteAction(makeFormData({ quickNotes: '' }));
    expect(result).toMatchObject({ success: false, error: 'validation_error' });
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('checks session before subscription', async () => {
    mockGetSession.mockResolvedValue(null);
    await generateNoteAction(makeFormData());
    expect(mockCheckSubscriptionAccess).not.toHaveBeenCalled();
  });

  it('checks subscription before rate limit', async () => {
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: false, reason: 'trial_expired' });
    await generateNoteAction(makeFormData());
    expect(mockCheckRateLimit).not.toHaveBeenCalledWith('mock-limiter', expect.anything());
  });

  // --- Modality and duration fields ---

  it('includes modality in response metadata', async () => {
    const result = await generateNoteAction(makeFormData({ modality: 'in_person' }));
    expect(result).toMatchObject({ success: true, data: { metadata: { modality: 'in_person' } } });
  });

  it('includes duration in response metadata', async () => {
    const result = await generateNoteAction(makeFormData({ duration: '45' }));
    expect(result).toMatchObject({ success: true, data: { metadata: { duration: 45 } } });
  });

  it('includes modality and duration in audit metadata', async () => {
    await generateNoteAction(makeFormData({ modality: 'telehealth', duration: '60' }));

    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'NOTE_GENERATED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({
          modality: 'telehealth',
          duration: 60,
        }),
      })
    );
  });

  it('accepts submission without modality and duration', async () => {
    const result = await generateNoteAction(makeFormData());
    expect(result).toEqual({
      success: true,
      data: expect.objectContaining({ metadata: { generationTimeMs: 1500 } }),
    });
  });

  // --- findTemplateWithUserStyle + findPatientById wiring ---

  it('prefers findTemplateWithUserStyle for the template load (user style overlay)', async () => {
    await generateNoteAction(makeFormData());
    expect(mockFindTemplateWithUserStyle).toHaveBeenCalledWith(SOAP_TEMPLATE_ID, 'user-1');
  });

  it('returns template_unavailable when the template is not visible to the user, without substituting another', async () => {
    const OTHER_USERS_TEMPLATE_ID = '22222222-2222-2222-2222-222222222222';
    mockFindTemplateWithUserStyle.mockResolvedValueOnce(null);

    const result = await generateNoteAction(
      makeFormData({ templateId: OTHER_USERS_TEMPLATE_ID }),
    );

    expect(result).toEqual({ success: false, error: 'template_unavailable' });
    expect(mockFindTemplateWithUserStyle).toHaveBeenCalledWith(OTHER_USERS_TEMPLATE_ID, 'user-1');
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('loads patient and passes patient.context as generation-time snapshot when patientId supplied', async () => {
    const PATIENT_ID = '11111111-1111-1111-1111-111111111111';
    mockFindPatientById.mockResolvedValueOnce({
      id: PATIENT_ID,
      firstName: 'P',
      lastName: 'Z',
      context: 'SERVER_DB_PATIENT_CONTEXT',
    });

    // userId in the form is client-supplied; the patient lookup must use the session user.
    const result = await generateNoteAction(makeFormData({ patientId: PATIENT_ID, userId: 'user-2' }));

    expect(result).toMatchObject({ success: true, data: { patientContext: 'SERVER_DB_PATIENT_CONTEXT' } });

    expect(mockFindPatientById).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1' },
      PATIENT_ID,
    );
    expect(mockGenerateNote).toHaveBeenCalledWith(
      expect.objectContaining({ patientContext: 'SERVER_DB_PATIENT_CONTEXT' }),
      'user-1',
    );
  });

  it('returns patient_not_found when patientId supplied but DAL returns null', async () => {
    mockFindPatientById.mockResolvedValueOnce(null);
    const result = await generateNoteAction(
      makeFormData({ patientId: '11111111-1111-1111-1111-111111111111' }),
    );
    expect(result).toEqual({ success: false, error: 'patient_not_found' });
    expect(mockGenerateNote).not.toHaveBeenCalled();
  });

  it('includes templateId + patientId in NOTE_GENERATED audit metadata', async () => {
    const PATIENT_ID = '22222222-2222-2222-2222-222222222222';
    mockFindPatientById.mockResolvedValueOnce({ id: PATIENT_ID, firstName: 'P', lastName: 'Z', context: 'ctx' });
    await generateNoteAction(makeFormData({ patientId: PATIENT_ID }));
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'NOTE_GENERATED',
        metadata: expect.objectContaining({
          templateId: SOAP_TEMPLATE_ID,
          patientId: PATIENT_ID,
          sectionCount: 4,
          hallucinationCount: 0,
        }),
      }),
    );
  });
});

describe('generateNoteAction — unsupported numbers', () => {
  it('returns the issues, and audits and logs only their count', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 30, remaining: 29, reset: 0 });
    mockCheckSubscriptionAccess.mockResolvedValue({ allowed: true });
    mockFindTemplateWithUserStyle.mockResolvedValue(soapTemplate);
    const issue = { kind: 'rom_degrees' as const, value: '137', text: '137°', sectionTitle: 'Objective' };
    mockGenerateNote.mockResolvedValue(createGenerateResult({ hallucinationIssues: [issue] }));

    const result = await generateNoteAction(makeFormData());

    expect(result).toMatchObject({ success: true, data: { hallucinationIssues: [issue] } });
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ hallucinationCount: 1 }) }),
    );
    expect(JSON.stringify([mockAuditLog.mock.calls, mockLogger.info.mock.calls, mockLogger.warn.mock.calls, mockLogger.error.mock.calls])).not.toContain('137');
  });
});
