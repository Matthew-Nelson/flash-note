import 'server-only';

import type { GenerateNoteInput } from '@/lib/schemas/notes';
import type { HallucinationIssue, NoteSection } from '@/lib/types';
import type { SessionContext, SessionData } from '@/server/types';
import type { NoteActionError, NoteActionResult } from '@/lib/types/actions';
import type { BillingSummary, GoalsTracking } from '@/server/services/llm';
import {
  LLMError,
  RateLimitError,
  ContentBlockedError,
  TimeoutError,
  NetworkError,
  OverloadedError,
} from '@/server/services/llm';
import { findTemplateWithUserStyle, findPatientById } from '@/server/dal';
import { config } from '@/server/db/config';
import { PilotGenerationDenied } from '@/server/dal/pilot-generation';
import { UnsupportedTemplateError } from '@/server/services/note-generation/unsupported-template-error';
import { refuseOverLimit } from '@/server/lib/action-guard';
import { logger } from '@/server/lib/logger';
import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import { generateRateLimit } from '@/server/lib/rate-limit';
import { recordGeneration } from '@/server/services/notes';
import { checkSubscriptionAccess } from '@/server/services/subscription';
import { generateNote } from '@/server/services/note-generation';
import { incrementUsage } from '@/server/dal/usage';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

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

export async function generateDraft(
  session: SessionData,
  context: SessionContext,
  input: GenerateNoteInput,
): Promise<NoteActionResult<GenerateNoteResponse>> {
  const { noteType, quickNotes, patientContext, modality, duration, templateId, patientId } = input;

  // Subscription check
  const subscriptionResult = config.PILOT_MODE ? { allowed: true } as const : await checkSubscriptionAccess(session);
  if (!subscriptionResult.allowed) {
    // HIPAA: log ACCESS_DENIED for subscription gate failures
    await auditAccessDenied(session.userId, { reason: subscriptionResult.reason, resource: 'note_generation' });
    return { success: false, error: subscriptionResult.reason };
  }

  // Rate limit
  const refusal = await refuseOverLimit(generateRateLimit, session.userId);
  if (refusal) return refusal;

  // Load template with per-user style overrides.
  // The DAL returns null unless the template is built-in or the user's own.
  // No fallback to another template: a requested template the user can't
  // see must fail, not silently generate from a different one.
  const effectiveTemplateId = templateId ?? DEFAULT_SOAP_TEMPLATE_ID;
  const loadedTemplate = await findTemplateWithUserStyle(effectiveTemplateId, session.userId);
  if (!loadedTemplate) {
    logger.error(
      {
        source: 'service_generate_draft',
        errorType: 'template_unavailable',
        userId: session.userId,
      },
      'Template not found',
    );
    return { success: false, error: 'template_unavailable' };
  }

  // Load patient (if linked) for the server-authoritative context. What is
  // used here is also what the saved note will show.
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

  // Generate note
  logger.info(
    { source: 'service_generate_draft', userId: session.userId, noteType },
    'Note generation started'
  );

  try {
    const result = await generateNote({
      quickNotes,
      noteType,
      template: loadedTemplate,
      patientContext: contextSnapshot,
    }, session.userId);

    // Usage tracking (errors swallowed internally)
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
      { source: 'service_generate_draft', userId: session.userId, noteType, durationMs: result.metadata.generationTimeMs },
      'Note generation completed'
    );

    // Security monitoring — log suspicious patterns synchronously before audit
    if (result.securityMetadata.suspiciousPatternDetected) {
      logger.warn({ source: 'service_generate_draft', errorType: 'suspicious_patterns', audit: true, userId: session.userId, noteType, suspiciousPatternCount: result.securityMetadata.suspiciousPatternCount }, 'Suspicious prompt patterns detected');
    }

    // Audit log (errors swallowed internally by auditService.log)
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
    if (error instanceof PilotGenerationDenied) {
      await auditAccessDenied(session.userId, { noteType, errorCode });
      return { success: false, error: errorCode };
    }
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_generate_draft', errorType: errorCode, userId: session.userId, noteType, isLLMError: error instanceof LLMError }, 'Note generation failed');

    // Audit failure (errors swallowed internally by auditService.log)
    await auditService.log({
      userId: session.userId,
      action: AuditAction.NOTE_GENERATED,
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
function mapLLMErrorCode(error: unknown): NoteActionError {
  if (error instanceof PilotGenerationDenied) return error.code;
  if (error instanceof UnsupportedTemplateError) return 'template_unsupported';
  if (error instanceof RateLimitError) return 'ai_rate_limited';
  if (error instanceof ContentBlockedError) return 'ai_content_blocked';
  if (error instanceof TimeoutError) return 'ai_timeout';
  if (error instanceof NetworkError || error instanceof OverloadedError) return 'ai_unavailable';
  if (error instanceof LLMError) return 'ai_error';
  return 'internal_error';
}
