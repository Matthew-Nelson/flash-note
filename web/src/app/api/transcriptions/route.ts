import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { AUDIO_TYPES, RECORDING_USER_HEADER, type TranscriptionError } from '@/lib/audio/transcription-api';
import { assertPilotOpen, PilotGenerationDenied } from '@/server/dal/pilot-generation';
import { config } from '@/server/db/config';
import { guardSession, refuseOverLimit, requireSession } from '@/server/lib/action-guard';
import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import { logger } from '@/server/lib/logger';
import { transcriptionRateLimit } from '@/server/lib/rate-limit';
import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import { LLMError, type LLMErrorCode } from '@/server/services/llm';
import { checkSubscriptionAccess } from '@/server/services/subscription';
import { isTranscriptionAvailable, matchesAudioType, readAudio, transcribe } from '@/server/services/transcription';
import { AuditAction, type SessionData } from '@/server/types';

// The recorder retries 429 and 5xx, holds the audio after 401 and 403, and skips the file after 400.
const STATUS: Record<TranscriptionError, number> = {
  validation_error: 400,
  unauthenticated: 401,
  email_not_verified: 403,
  fictional_only_unconfirmed: 403,
  subscription_required: 403,
  trial_expired: 403,
  clinic_subscription_expired: 403,
  pilot_access_required: 403,
  pilot_generation_paused: 403,
  transcription_unavailable: 403,
  recording_user_changed: 409,
  rate_limit_exceeded: 429,
  internal_error: 500,
  service_unavailable: 503,
};

/**
 * Failures that trying again would only repeat, at a cost. A file is skipped only when it is
 * known to be the cause. Otherwise the browser stops and holds the audio, since the next file
 * would fail too. Anything not listed is worth another try.
 */
const PERMANENT: Partial<Record<LLMErrorCode, TranscriptionError>> = {
  unreadable_audio: 'validation_error',
  content_blocked: 'validation_error',
  output_truncated: 'validation_error',
  invalid_request: 'transcription_unavailable',
  parse_error: 'transcription_unavailable',
  auth_error: 'transcription_unavailable',
};

const NO_STORE = { 'Cache-Control': 'no-store' };
const refuse = (error: TranscriptionError) => Response.json({ error }, { status: STATUS[error], headers: NO_STORE });

async function findAccessRefusal(session: SessionData): Promise<TranscriptionError | null> {
  if (!config.PILOT_MODE) {
    const access = await checkSubscriptionAccess(session);
    return access.allowed ? null : access.reason;
  }
  try {
    await assertPilotOpen(session.userId);
    return null;
  } catch (error) {
    if (error instanceof PilotGenerationDenied && error.code !== 'pilot_generation_limit') return error.code;
    throw error;
  }
}

/** The refusal if this user has no access, or an operator has paused the pilot or turned dictation off. */
async function refuseIfClosed(session: SessionData): Promise<Response | null> {
  const refusal = await findAccessRefusal(session);
  if (refusal) {
    await auditAccessDenied(session.userId, { reason: refusal, resource: 'transcription' });
    return refuse(refusal);
  }
  return (await isTranscriptionAvailable()) ? null : refuse('transcription_unavailable');
}

/**
 * Turn one recorded file into text. A Route Handler because Server Actions run one at a
 * time, so an upload would hold up "Generate". Stores neither the audio nor the text.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const recordingUser = z.guid().safeParse(request.headers.get(RECORDING_USER_HEADER));
  if (!recordingUser.success) return new Response(null, { status: 403 });

  const signedIn = await requireSession();
  if (!signedIn.success) return refuse(signedIn.error);
  const { userId } = signedIn.data;
  // Before any refusal that would have the browser hold the audio for a retry
  if (recordingUser.data !== userId) {
    await auditAccessDenied(userId, { reason: 'recording_user_changed', resource: 'transcription' });
    return refuse('recording_user_changed');
  }

  // Any limit is checked below, after access, as for note generation
  const guard = await guardSession(signedIn.data, { resource: 'transcription', rateLimitBucket: null });
  if (!guard.success) return refuse(guard.error);

  const context = await getRequestContext();
  const startedAt = Date.now();
  try {
    const closed = await refuseIfClosed(guard.data);
    if (closed) return closed;

    const limited = await refuseOverLimit(transcriptionRateLimit, userId);
    if (limited) return refuse(limited.error);

    const type = z.enum(AUDIO_TYPES).safeParse(request.headers.get('content-type')?.split(';')[0]);
    if (!type.success) return refuse('validation_error');
    const audio = await readAudio(request.body);
    if (!audio || !matchesAudioType(audio, type.data)) return refuse('validation_error');

    // Again, because a slow connection can take a minute to send the file
    const closedSince = await refuseIfClosed(guard.data);
    if (closedSince) return closedSince;

    const { text, usage } = await transcribe(audio, type.data);

    await auditService.log({
      userId,
      action: AuditAction.AUDIO_TRANSCRIBED,
      status: 'SUCCESS',
      metadata: {
        bytes: audio.byteLength,
        durationMs: Date.now() - startedAt,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      },
      ...context,
    });
    return Response.json({ text }, { headers: NO_STORE });
  } catch (error) {
    const errorCode = error instanceof LLMError ? error.code : undefined;
    // The name and code only: a provider's message could repeat what was said
    logger.error({
      source: 'route_transcriptions',
      errorType: 'transcription_failed',
      errorName: error instanceof Error ? error.name : 'unknown',
      errorCode,
      userId,
      durationMs: Date.now() - startedAt,
    }, 'Transcription failed');
    await auditService.log({
      userId,
      action: AuditAction.AUDIO_TRANSCRIBED,
      status: 'FAILURE',
      metadata: { durationMs: Date.now() - startedAt },
      ...context,
    });
    return refuse((errorCode && PERMANENT[errorCode]) ?? 'internal_error');
  }
}
