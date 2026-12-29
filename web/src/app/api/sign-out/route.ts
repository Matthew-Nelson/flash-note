import type { NextRequest } from 'next/server';

import { SIGN_OUT_HEADER } from '@/lib/sign-out';
import { deleteSession } from '@/server/dal/sessions';
import { requireSession } from '@/server/lib/action-guard';
import { logger } from '@/server/lib/logger';
import { getRequestContext } from '@/server/lib/request-context';
import { clearSessionCookie } from '@/server/lib/session-cookie';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

/**
 * Sign out of the current session. See `signOut` for why this is not a Server Action.
 *
 * Without the framework's CSRF check, the header stops another site from signing a
 * user out, on top of the SameSite cookie.
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!request.headers.has(SIGN_OUT_HEADER)) return new Response(null, { status: 403 });

  const auth = await requireSession();

  if (auth.success) {
    const session = auth.data;
    const context = await getRequestContext();
    // Delete current session only (not all sessions)
    let sessionDeleted = false;
    try {
      await deleteSession(session.sessionId);
      sessionDeleted = true;
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'route_sign_out', errorType: 'session_delete_failed', audit: true }, 'Failed to delete session during logout');
    }

    // Audit — status reflects whether session was actually deleted (fire-and-forget)
    await auditService.log({
      userId: session.userId,
      action: AuditAction.LOGOUT,
      status: sessionDeleted ? 'SUCCESS' : 'FAILURE',
      metadata: sessionDeleted ? undefined : { reason: 'session_deletion_failed' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  } else if (auth.error === 'service_unavailable') {
    // No user ID to put in an audit row, so this log is the only record that the session row remains
    logger.error({ source: 'route_sign_out', errorType: 'session_lookup_failed', audit: true }, 'Signed out without deleting the session: its lookup failed');
  }

  await clearSessionCookie();
  return new Response(null, { status: 204 });
}
