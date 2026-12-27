import { describe, it, expect } from 'vitest';
import { mockDbQuery } from '@/test/dal-helpers';
import { isWebhookProcessed, markWebhookProcessed, cleanupOldWebhookEvents } from './webhooks';

describe('Webhook Queries', () => {
  describe('isWebhookProcessed', () => {
    it.each([
      [true, [{ '?column?': 1 }]],
      [false, []],
    ])('returns %s when the event lookup finds %j', async (expected, rows) => {
      mockDbQuery.mockResolvedValueOnce({ rows, rowCount: rows.length });

      expect(await isWebhookProcessed('evt_123')).toBe(expected);
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining('FROM processed_webhook_events WHERE event_id = $1'),
        ['evt_123']
      );
    });
  });

  describe('markWebhookProcessed', () => {
    it('inserts the event, and accepts one that is already there', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      await expect(markWebhookProcessed('evt_123', 'invoice.paid')).resolves.toBeUndefined();

      const [query, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(query).toContain('INSERT INTO processed_webhook_events (event_id, event_type)');
      expect(query).toContain('ON CONFLICT (event_id) DO NOTHING');
      expect(params).toEqual(['evt_123', 'invoice.paid']);
    });
  });

  describe('cleanupOldWebhookEvents', () => {
    it('should delete events older than default 7 days', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: 5 });

      const result = await cleanupOldWebhookEvents();

      expect(result).toBe(5);
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM processed_webhook_events'),
        [7]
      );
    });

    it('should accept custom retention period', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: 10 });

      const result = await cleanupOldWebhookEvents(30);

      expect(result).toBe(10);
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM processed_webhook_events'),
        [30]
      );
    });

    it('should return 0 when no events deleted', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const result = await cleanupOldWebhookEvents();

      expect(result).toBe(0);
    });

    it('should handle null rowCount (returns 0)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: undefined });

      const result = await cleanupOldWebhookEvents();

      expect(result).toBe(0);
    });

    it('should reject daysToKeep less than 1', async () => {
      await expect(cleanupOldWebhookEvents(0)).rejects.toThrow(
        'cleanupOldWebhookEvents: daysToKeep must be >= 1'
      );
      await expect(cleanupOldWebhookEvents(-5)).rejects.toThrow(
        'cleanupOldWebhookEvents: daysToKeep must be >= 1'
      );
    });

    it('should use interval calculation for date comparison', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      await cleanupOldWebhookEvents(14);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("processed_at < NOW() - INTERVAL '1 day' * $1"),
        [14]
      );
    });
  });
});
