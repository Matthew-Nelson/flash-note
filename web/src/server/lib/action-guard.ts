import 'server-only';

import type { ActionResult } from '@/lib/types/actions';
import { isFictionalOnlyUnconfirmed } from '@/server/lib/fictional-only';
import { getSession } from '@/server/lib/get-session';
import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';
import type { SessionData } from '@/server/types';

interface ActionGuardOptions {
  /** Recorded in the audit entry when access is denied */
  resource: 'note' | 'note_generation' | 'patient' | 'style_preferences';
  /**
   * Actions with the same bucket share one per-user limit. Required, so that
   * going without a limit here is a visible choice: pass null only when the
   * action checks its own.
   */
  rateLimitBucket: string | null;
}

/**
 * The checks every note, patient and style action needs before it touches data.
 * Return a refusal to the client as it is; on success `data` is the session.
 */
export async function guardAction({
  resource,
  rateLimitBucket,
}: ActionGuardOptions): Promise<ActionResult<SessionData>> {
  const session = await getSession();
  if (!session) return { success: false, error: 'unauthenticated' };
  if (!session.emailVerified) return { success: false, error: 'email_not_verified' };
  if (await isFictionalOnlyUnconfirmed(session, resource)) {
    return { success: false, error: 'fictional_only_unconfirmed' };
  }

  if (rateLimitBucket !== null) {
    const rate = await checkRateLimit(apiRateLimit, `${rateLimitBucket}:${session.userId}`);
    if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };
  }

  return { success: true, data: session };
}
