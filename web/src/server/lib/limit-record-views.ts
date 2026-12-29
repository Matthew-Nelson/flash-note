import 'server-only';

import { RECORD_VIEW_LIMIT_DIGEST } from '@/lib/record-view-limit';
import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';

/**
 * Call before loading a record whose view is audited. Every view must be recorded and
 * audit rows are kept for good, so past the limit the page fails instead of skipping the row.
 * If the limit cannot be checked the page loads: an outage must not block access to records.
 */
export async function limitRecordViews(userId: string): Promise<void> {
  const rate = await checkRateLimit(apiRateLimit, `record-view:${userId}`).catch(() => null);
  if (rate && !rate.success) {
    throw Object.assign(new Error('Record view limit reached'), { digest: RECORD_VIEW_LIMIT_DIGEST });
  }
}
