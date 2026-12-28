import 'server-only';

import { db } from '@/server/db';

/** True if this event was already handled successfully. */
export async function isWebhookProcessed(eventId: string): Promise<boolean> {
  const result = await db.query(
    'SELECT 1 FROM processed_webhook_events WHERE event_id = $1',
    [eventId]
  );
  return result.rows.length > 0;
}

/**
 * Record that an event was handled, so that later deliveries are skipped.
 * Two overlapping deliveries can both get here, so an existing row is not an error.
 */
export async function markWebhookProcessed(
  eventId: string,
  eventType: string
): Promise<void> {
  await db.query(
    `INSERT INTO processed_webhook_events (event_id, event_type)
     VALUES ($1, $2)
     ON CONFLICT (event_id) DO NOTHING`,
    [eventId, eventType]
  );
}

/**
 * Clean up old webhook events.
 * Call periodically to prevent table bloat.
 * Stripe guarantees event delivery for up to 72 hours,
 * so 7 days is a safe retention period.
 */
export async function cleanupOldWebhookEvents(daysToKeep = 7): Promise<number> {
  if (daysToKeep < 1) {
    throw new Error('cleanupOldWebhookEvents: daysToKeep must be >= 1');
  }

  const result = await db.query(
    `DELETE FROM processed_webhook_events
     WHERE processed_at < NOW() - INTERVAL '1 day' * $1`,
    [daysToKeep]
  );

  return result.rowCount ?? 0;
}
