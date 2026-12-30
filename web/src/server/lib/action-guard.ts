import 'server-only';

import type { ActionResult, GuardError, RateLimitErrorCode, SessionError } from '@/lib/types/actions';
import { isFictionalOnlyUnconfirmed } from '@/server/lib/fictional-only';
import { getSession } from '@/server/lib/get-session';
import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import type { SessionData } from '@/server/types';

interface ActionGuardOptions {
  /** Recorded in the audit entry when access is denied */
  resource: 'note' | 'note_generation' | 'transcription' | 'patient' | 'style_preferences';
  /**
   * Actions with the same bucket share one per-user limit. Required, so that
   * going without a limit here is a visible choice: pass null only when the
   * action checks its own.
   */
  rateLimitBucket: string | null;
}

/** The session, or the refusal an action returns to the client in place of a redirect or error page. */
export async function requireSession(): Promise<ActionResult<SessionData, SessionError>> {
  try {
    const session = await getSession();
    return session ? { success: true, data: session } : { success: false, error: 'unauthenticated' };
  } catch (error) {
    // getSession has already logged the cause
    if (error instanceof SessionUnavailableError) return { success: false, error: 'service_unavailable' };
    throw error;
  }
}

/**
 * The refusal for a signed-in user's rate limit, or null to go ahead. A fail-open limit allows a request
 * when Redis is slow, but a Redis error refuses it, so that an action never runs unlimited then.
 */
export async function refuseOverLimit(
  ...args: Parameters<typeof checkRateLimit>
): Promise<{ success: false; error: RateLimitErrorCode } | null> {
  try {
    const rate = await checkRateLimit(...args);
    if (rate.success) return null;
    return { success: false, error: rate.unavailable ? 'service_unavailable' : 'rate_limit_exceeded' };
  } catch {
    // checkRateLimit has already logged the cause
    return { success: false, error: 'service_unavailable' };
  }
}

/**
 * The checks every note, patient and style action needs before it touches data.
 * Return a refusal to the client as it is; on success `data` is the session.
 */
export async function guardAction(options: ActionGuardOptions): Promise<ActionResult<SessionData, GuardError>> {
  const result = await requireSession();
  return result.success ? guardSession(result.data, options) : result;
}

/** The rest of `guardAction`, for a caller that must look at the session before anything is refused. */
export async function guardSession(
  session: SessionData,
  { resource, rateLimitBucket }: ActionGuardOptions,
): Promise<ActionResult<SessionData, GuardError>> {
  if (!session.emailVerified) return { success: false, error: 'email_not_verified' };
  if (await isFictionalOnlyUnconfirmed(session, resource)) {
    return { success: false, error: 'fictional_only_unconfirmed' };
  }

  if (rateLimitBucket !== null) {
    const refusal = await refuseOverLimit(apiRateLimit, `${rateLimitBucket}:${session.userId}`);
    if (refusal) return refusal;
  }

  return { success: true, data: session };
}
