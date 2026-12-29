import 'server-only';

import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';
import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

type DeniedAccess =
  | { reason: string; resource: string }
  | { noteType: string; errorCode: string }
  | { source: 'new_note'; patientId: string }
  | { source: 'patient_page'; patientId: string }
  | { source: 'note_page'; noteId: string };

/**
 * Record that a signed-in user was refused a record or an action.
 *
 * Audit rows are kept for good, so the limit here is on the row only: past it the caller
 * still refuses, without another row. If the limit cannot be
 * checked the row is written: an outage must not stop access failures being recorded.
 * Not moved to `after()`: Cloud Run can throttle the CPU after a response and lose the row.
 */
export async function auditAccessDenied(userId: string, metadata: DeniedAccess): Promise<void> {
  // Refused actions are counted apart, so they can't use up the rows for unavailable records
  const kind = 'source' in metadata ? 'record' : 'action';
  const rate = await checkRateLimit(apiRateLimit, `access-denied:${kind}:${userId}`).catch(() => null);
  if (rate && !rate.success) return;

  const { ipAddress, userAgent } = await getRequestContext();
  await auditService.log({
    userId,
    action: AuditAction.ACCESS_DENIED,
    status: 'FAILURE',
    metadata,
    ipAddress,
    userAgent,
  });
}
