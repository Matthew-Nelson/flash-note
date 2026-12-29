import 'server-only';

import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import type { SessionData } from '@/server/types';

/**
 * One of the checks in `guardAction`. Dashboard pages redirect
 * these testers, but an action can be called without one.
 */
export async function isFictionalOnlyUnconfirmed(session: SessionData, resource: string): Promise<boolean> {
  if (!session.mustConfirmFictionalOnly) return false;

  await auditAccessDenied(session.userId, { reason: 'fictional_only_unconfirmed', resource });
  return true;
}
