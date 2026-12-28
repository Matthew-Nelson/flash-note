'use server';

import {
  generateNoteSchema,
  saveNoteSchema,
  updateNoteSectionsSchema,
  noteIdSchema,
  noteListSearchSchema,
} from '@/lib/schemas/notes';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toNoteListItem } from '@/lib/utils/list-items';
import type { ActionResult } from '@/lib/types/actions';
import type { BillingSummary, GoalsTracking } from '@/server/services/llm';
import {
  LLMError,
  RateLimitError,
  ContentBlockedError,
  TimeoutError,
  NetworkError,
  OverloadedError,
} from '@/server/services/llm';
import {
  findTemplateWithUserStyle,
  findPatientById,
  findClinicalNotesByScope,
  findRecentWork,
} from '@/server/dal';
import { config } from '@/server/db/config';
import { TransactionAbort } from '@/server/db/transaction';
import { PilotGenerationDenied } from '@/server/dal/pilot-generation';
import { UnsupportedTemplateError } from '@/server/services/note-generation/unsupported-template-error';
import { guardAction, refuseOverLimit } from '@/server/lib/action-guard';
import { logger } from '@/server/lib/logger';
import { getRequestContext } from '@/server/lib/request-context';
import {
  rateLimitKey,
  generateRateLimit,
} from '@/server/lib/rate-limit';
import { checkSubscriptionAccess } from '@/server/services/subscription';
import { generateNote } from '@/server/services/note-generation';
import { archiveNote, recordGeneration, saveNote, updateNoteSections } from '@/server/services/notes';
import { incrementUsage } from '@/server/dal/usage';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';
import { sanitizeFieldErrors } from '@/server/lib/validation';
import type { ClinicalNote, HallucinationIssue, ListSearchPage, NoteListItem, NoteSection } from '@/lib/types';

export interface GenerateNoteResponse {
  /** The template the note was generated from; saveNoteAction needs it. */
  templateId: string;
  /** One entry per template section, in template order. */
  content: NoteSection[];
  /** Sent back unchanged with the save, to prove that `content` is the AI's text. */
  draft: { generationId: string; salt: string };
  /** The context the AI was given. Sent back with the save, and checked the same way. */
  patientContext: string | null;
  billing?: BillingSummary;
  goals?: GoalsTracking;
  alerts?: string[];
  uncertainAreas?: string[];
  /** Numbers in the note that are not in the input. Contains note content (PHI). */
  hallucinationIssues: HallucinationIssue[];
  metadata: {
    generationTimeMs: number;
    modality?: 'in_person' | 'telehealth';
    duration?: number;
  };
}

/**
 * Default SOAP template UUID (seeded in migration 002). The generate form
 * doesn't send a templateId, so every generation uses this template today.
 */
const DEFAULT_SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';

export async function generateNoteAction(
  formData: FormData
): Promise<ActionResult<GenerateNoteResponse>> {
  // 1. Validate input
  const raw = Object.fromEntries(formData);
  const parsed = generateNoteSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors) };
  }

  const { noteType, quickNotes, patientContext, modality, duration, templateId, patientId } = parsed.data;

  // 2–3. Access checks. No bucket: this action's limit has to follow the subscription check
  const guard = await guardAction({ resource: 'note_generation', rateLimitBucket: null });
  if (!guard.success) return guard;
  const session = guard.data;

  // Get request context early — needed for audit logging and rate limiting
  const context = await getRequestContext();

  // 4. Subscription check
  const subscriptionResult = config.PILOT_MODE ? { allowed: true } as const : await checkSubscriptionAccess(session);
  if (!subscriptionResult.allowed) {
    // HIPAA: log ACCESS_DENIED for subscription gate failures
    await auditService.log({
      userId: session.userId,
      action: AuditAction.ACCESS_DENIED,
      status: 'FAILURE',
      metadata: { reason: subscriptionResult.reason, resource: 'note_generation' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return { success: false, error: subscriptionResult.reason };
  }

  // 5. Rate limit (context already obtained above)
  const refusal = await refuseOverLimit(
    generateRateLimit,
    rateLimitKey(context.ipAddress ?? 'unknown', session.userId)
  );
  if (refusal) return refusal;

  // 6. Load template with per-user style overrides (Plan 04-03 / PROMPT-03).
  //    The DAL returns null unless the template is built-in or the user's own.
  //    No fallback to another template: a requested template the user can't
  //    see must fail, not silently generate from a different one.
  const effectiveTemplateId = templateId ?? DEFAULT_SOAP_TEMPLATE_ID;
  const loadedTemplate = await findTemplateWithUserStyle(effectiveTemplateId, session.userId);
  if (!loadedTemplate) {
    logger.error(
      {
        source: 'action_generate_note',
        errorType: 'template_unavailable',
        userId: session.userId,
      },
      'Template not found',
    );
    return { success: false, error: 'template_unavailable' };
  }

  // 6b. Load patient (if linked) for the server-authoritative context. What is
  //     used here is also what the saved note will show.
  let contextSnapshot: string | null = patientContext ?? null;
  if (patientId) {
    const patient = await findPatientById(
      { type: 'user', userId: session.userId },
      patientId,
    );
    if (!patient) {
      return { success: false, error: 'patient_not_found' };
    }
    contextSnapshot = patient.context ?? contextSnapshot;
  }

  // 7. Generate note
  logger.info(
    { source: 'action_generate_note', userId: session.userId, noteType },
    'Note generation started'
  );

  try {
    const result = await generateNote({
      quickNotes,
      noteType,
      template: loadedTemplate,
      patientContext: contextSnapshot,
    }, session.userId);

    // 8. Usage tracking (errors swallowed internally)
    await incrementUsage(
      session.userId,
      result.metadata.inputTokens,
      result.metadata.outputTokens
    );

    // A draft without a stored fingerprint could never be saved, so this must not fail quietly.
    const draft = await recordGeneration(session.userId, result.metadata.model, {
      noteType,
      templateId: loadedTemplate.id,
      patientId: patientId ?? null,
      quickNotes,
      patientContext: contextSnapshot,
      sections: result.content,
    });

    logger.info(
      { source: 'action_generate_note', userId: session.userId, noteType, durationMs: result.metadata.generationTimeMs },
      'Note generation completed'
    );

    // 9. Security monitoring — log suspicious patterns synchronously before audit
    if (result.securityMetadata.suspiciousPatternDetected) {
      logger.warn({ source: 'action_generate_note', errorType: 'suspicious_patterns', audit: true, userId: session.userId, noteType, suspiciousPatternCount: result.securityMetadata.suspiciousPatternCount }, 'Suspicious prompt patterns detected');
    }

    // 10. Audit log (errors swallowed internally by auditService.log)
    await auditService.log({
      userId: session.userId,
      action: AuditAction.NOTE_GENERATED,
      status: 'SUCCESS',
      metadata: {
        noteType,
        modality,
        duration,
        templateId: loadedTemplate.id,
        patientId: patientId ?? null,
        inputTokens: result.metadata.inputTokens,
        outputTokens: result.metadata.outputTokens,
        generationTimeMs: result.metadata.generationTimeMs,
        suspiciousPatternDetected: result.securityMetadata.suspiciousPatternDetected,
        sectionCount: result.content.length,
        hallucinationCount: result.hallucinationIssues.length,
      },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return {
      success: true,
      data: {
        templateId: loadedTemplate.id,
        content: result.content,
        draft,
        patientContext: contextSnapshot,
        billing: result.billing,
        goals: result.goals,
        alerts: result.alerts,
        uncertainAreas: result.uncertainAreas,
        hallucinationIssues: result.hallucinationIssues,
        metadata: {
          generationTimeMs: result.metadata.generationTimeMs,
          modality,
          duration,
        },
      },
    };
  } catch (error) {
    // Map LLM errors to error codes
    const errorCode = mapLLMErrorCode(error);

    // Log with structured context (no PHI — never log quickNotes, patientContext, or raw error messages)
    if (!(error instanceof PilotGenerationDenied)) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_generate_note', errorType: errorCode, userId: session.userId, noteType, isLLMError: error instanceof LLMError }, 'Note generation failed');
    }

    // Audit failure (errors swallowed internally by auditService.log)
    await auditService.log({
      userId: session.userId,
      action: error instanceof PilotGenerationDenied ? AuditAction.ACCESS_DENIED : AuditAction.NOTE_GENERATED,
      status: 'FAILURE',
      metadata: { noteType, errorCode },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return { success: false, error: errorCode };
  }
}

/**
 * Map error to a client-safe error code.
 * SECURITY: Never expose raw error messages (Rule 7).
 */
function mapLLMErrorCode(error: unknown): string {
  if (error instanceof PilotGenerationDenied) return error.code;
  if (error instanceof UnsupportedTemplateError) return 'template_unsupported';
  if (error instanceof RateLimitError) return 'ai_rate_limited';
  if (error instanceof ContentBlockedError) return 'ai_content_blocked';
  if (error instanceof TimeoutError) return 'ai_timeout';
  if (error instanceof NetworkError || error instanceof OverloadedError) return 'ai_unavailable';
  if (error instanceof LLMError) return 'ai_error';
  return 'internal_error';
}

// ---------------------------------------------------------------------------
// Plan 04-03 Task 3 — save / update / archive note Server Actions.
// Rule 1 transactions with Rule 9 in-transaction audit.
// ---------------------------------------------------------------------------

/**
 * Allowed field names for saveNoteAction fieldErrors (Rule 2 — preserve field
 * mapping, strip Zod messages). Content is validated as a JSON array; its
 * inner section errors are collapsed under the `content` key.
 */
const SAVE_NOTE_FORM_FIELDS = [
  'templateId',
  'patientId',
  'noteType',
  'visitDate',
  'content',
  'draft',
  'attempt',
  'quickNotes',
  'modality',
  'durationMinutes',
  'generationTimeMs',
] as const;

const UPDATE_NOTE_SECTIONS_FORM_FIELDS = [
  'noteId',
  'expectedUpdatedAt',
  'sections',
] as const;

/**
 * Parse FormData entries, JSON-decoding `content` / `draft` / `sections` payloads that
 * arrive as strings from the client. Returns the decoded record or throws a
 * `SyntaxError` which the caller maps to `validation_error`.
 */
function parseJsonField(
  raw: Record<string, unknown>,
  field: 'content' | 'draft' | 'sections',
): Record<string, unknown> {
  const value = raw[field];
  if (typeof value === 'string') {
    raw[field] = JSON.parse(value) as unknown;
  }
  return raw;
}

/**
 * M-2 (PHI-in-logs guard): catch-block logs ONLY err + userId + source. Never
 * logs quickNotes, content, patientContext, patient fields, or FormData values.
 */
export async function saveNoteAction(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'save-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const raw = Object.fromEntries(formData) as Record<string, unknown>;
  try {
    parseJsonField(raw, 'content');
    parseJsonField(raw, 'draft');
  } catch {
    return { success: false, error: 'validation_error' };
  }

  const parsed = saveNoteSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...SAVE_NOTE_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const note = await saveNote(session, ctx, parsed.data);
    return { success: true, data: { id: note.id } };
  } catch (err) {
    if (err instanceof TransactionAbort) {
      // The form sends back what it was given, so this is a bug or a forged request.
      if (err.code === 'draft_unverified') {
        logger.error(
          {
            source: 'action_save_note',
            errorType: 'draft_unverified',
            userId: session.userId,
            generationId: parsed.data.draft.generationId,
          },
          'Saved text did not match its generated draft',
        );
      }
      return { success: false, error: err.code };
    }
    // M-2: NEVER log PHI — only err + userId + source + errorType.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_save_note',
        errorType: 'save_note_failed',
        userId: session.userId,
      },
      'Save note failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

/**
 * M-1 UNIQUE-violation handling: if a concurrent edit makes the note_versions
 * INSERT collide on (note_id, section_id, version) (pg error code 23505), we
 * surface `conflict` — same error code as the optimistic-lock path so clients
 * have one recovery UX.
 *
 * M-2: no PHI in logs.
 */
export async function updateNoteSectionsAction(
  formData: FormData,
): Promise<ActionResult<{ note: ClinicalNote }>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'update-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const raw = Object.fromEntries(formData) as Record<string, unknown>;
  try {
    parseJsonField(raw, 'sections');
  } catch {
    return { success: false, error: 'validation_error' };
  }

  const parsed = updateNoteSectionsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...UPDATE_NOTE_SECTIONS_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const note = await updateNoteSections(session, ctx, parsed.data);
    return { success: true, data: { note } };
  } catch (err) {
    if (err instanceof TransactionAbort) return { success: false, error: err.code };
    // M-1: UNIQUE violation on (note_id, section_id, version) → treat as conflict.
    const pgCode = (err as { code?: string } | null | undefined)?.code;
    if (pgCode === '23505') {
      return { success: false, error: 'conflict' };
    }
    // M-2: no PHI in logs.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_update_note_sections',
        errorType: 'update_note_sections_failed',
        userId: session.userId,
        noteId: parsed.data.noteId,
      },
      'Update note sections failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

/** M-2: no PHI in logs; the error context contains only IDs. */
export async function archiveNoteAction(
  noteId: string,
): Promise<ActionResult<void>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'archive-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const parsedId = noteIdSchema.safeParse(noteId);
  if (!parsedId.success) return { success: false, error: 'validation_error' };

  const ctx = await getRequestContext();
  try {
    await archiveNote(session, ctx, parsedId.data);
    return { success: true };
  } catch (err) {
    if (err instanceof TransactionAbort) return { success: false, error: err.code };
    // M-2: no PHI in logs.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_archive_note',
        errorType: 'archive_note_failed',
        userId: session.userId,
        noteId: parsedId.data,
      },
      'Archive note failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

export async function loadRecentWork(): Promise<ActionResult<Awaited<ReturnType<typeof findRecentWork>>>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'recent' });
  if (!guard.success) return guard;
  const { userId } = guard.data;

  const data = await findRecentWork(userId);
  const { ipAddress, userAgent } = await getRequestContext();
  const audit = { userId, ipAddress, userAgent, status: 'SUCCESS' } as const;
  const patientIds = new Set(data.patients.map(patient => patient.id));
  for (const note of data.notes) {
    if (note.patientId) patientIds.add(note.patientId);
  }
  await auditService.log({
    ...audit, action: AuditAction.PATIENT_VIEWED,
    metadata: { source: 'dashboard', patientIds: [...patientIds] },
  });
  await auditService.log({
    ...audit, action: AuditAction.NOTE_VIEWED,
    metadata: { source: 'dashboard', noteIds: data.notes.map(note => note.id) },
  });
  return { success: true, data };
}

/**
 * Search behind /dashboard/notes, within the page's own filters. Like the
 * unsearched list, it writes no audit entry; opening a note does.
 */
export async function searchNoteList(
  form: FormData,
): Promise<ActionResult<ListSearchPage<NoteListItem>>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'search-notes' });
  if (!guard.success) return guard;
  const { userId } = guard.data;
  const parsed = noteListSearchSchema.safeParse(form instanceof FormData ? Object.fromEntries(form) : null);
  if (!parsed.success) return { success: false, error: 'validation_error' };

  const { query, page, noteType, patientId } = parsed.data;
  try {
    const { notes, total } = await findClinicalNotesByScope(
      { type: 'user', userId },
      { patientId, noteType, search: query, limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE },
    );
    // The term is deliberately NOT logged, and the parsed input is never spread
    // in here. It is matched against note content, so it is PHI by construction:
    // a patient name, a diagnosis, a body part. Same for the patient id: a boolean
    // is enough to debug the filter path.
    logger.info(
      {
        source: 'action_search_notes',
        userId,
        page,
        noteType,
        filteredByPatient: patientId !== undefined,
        resultCount: notes.length,
      },
      'Notes list searched',
    );
    return { success: true, data: { items: notes.map(toNoteListItem), total } };
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_search_notes',
        errorType: 'search_notes_failed',
        userId,
      },
      'Note search failed',
    );
    return { success: false, error: 'internal_error' };
  }
}
