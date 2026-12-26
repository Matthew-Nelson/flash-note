import 'server-only';

import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';
import type { SessionData } from '@/server/types';

/**
 * For actions that create or change patients and notes. The dashboard layout
 * already redirects these testers, but an action can be called without it.
 */
export async function isFictionalOnlyUnconfirmed(session: SessionData, resource: string): Promise<boolean> {
  if (!session.mustConfirmFictionalOnly) return false;

  const { ipAddress, userAgent } = await getRequestContext();
  await auditService.log({
    userId: session.userId,
    action: AuditAction.ACCESS_DENIED,
    status: 'FAILURE',
    metadata: { reason: 'fictional_only_unconfirmed', resource },
    ipAddress,
    userAgent,
  });
  return true;
}
