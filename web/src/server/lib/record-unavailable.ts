import 'server-only';

import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';
import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

type UnavailableRecord =
  | { source: 'patient_page'; patientId: string }
  | { source: 'note_page'; noteId: string };

/**
 * Record that a detail page was asked for a record this user cannot open.
 *
 * Pages have no rate limit and audit rows are kept for good, so the limit here is on the
 * row only: past it the page still answers, without another row. If the limit cannot be
 * checked the row is written, as the `api` limiter allows requests during an outage.
 */
export async function auditRecordUnavailable(userId: string, metadata: UnavailableRecord): Promise<void> {
  const rate = await checkRateLimit(apiRateLimit, `record-unavailable:${userId}`).catch(() => null);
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
