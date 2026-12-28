import { describe, it, expect, vi } from 'vitest';

// Mock config before importing (config.ts calls process.exit without DATABASE_URL)
vi.mock('@/server/db/config', () => ({}));

import { mockDbQuery } from '@/test/dal-helpers';

// Mock audit service
const mockAuditLog = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog },
}));

import {
  getAccountLockoutStatus,
  recordFailedAttempt,
  resetFailedAttempts,
  unlockAccount,
} from './lockout';

describe('lockout service', () => {
  describe('getAccountLockoutStatus', () => {
    it('returns unlocked for user with no failed attempts', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ failed_login_attempts: 0, locked_until: null }],
      });

      const status = await getAccountLockoutStatus('user-1');

      expect(status.isLocked).toBe(false);
      expect(status.failedAttempts).toBe(0);
    });

    it('returns unlocked when user not found', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const status = await getAccountLockoutStatus('nonexistent');

      expect(status.isLocked).toBe(false);
      expect(status.failedAttempts).toBe(0);
    });

    it('returns time-locked when locked_until is in the future', async () => {
      const futureDate = new Date(Date.now() + 15 * 60 * 1000);
      mockDbQuery.mockResolvedValueOnce({
        rows: [{
          failed_login_attempts: 5,
          locked_until: futureDate,
        }],
      });

      const status = await getAccountLockoutStatus('user-1');

      expect(status.isLocked).toBe(true);
      expect(status.lockedUntil).toBe(futureDate);
    });

    it('returns unlocked when locked_until is in the past', async () => {
      const pastDate = new Date(Date.now() - 1000);
      mockDbQuery.mockResolvedValueOnce({
        rows: [{
          failed_login_attempts: 5,
          locked_until: pastDate,
        }],
      });

      const status = await getAccountLockoutStatus('user-1');

      expect(status.isLocked).toBe(false);
    });

    it('returns unlocked for a row left without an expiry by the old permanent lock', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ failed_login_attempts: 20, locked_until: null }],
      });

      const status = await getAccountLockoutStatus('user-1');

      expect(status).toEqual({ isLocked: false, lockedUntil: null, failedAttempts: 20 });
    });
  });

  describe('recordFailedAttempt', () => {
    const context = { ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' };

    it('does not audit a lock below the first threshold', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ failed_login_attempts: 4, locked_until: null }],
      });

      expect(await recordFailedAttempt('user-1', context)).toEqual({ alreadyLocked: false });

      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    // Past a threshold too: a counted attempt means the previous lock had expired.
    it.each([
      [5, 15], [7, 15], [10, 60], [15, 1440], [20, 1440], [21, 1440],
    ])('audits the lock started by counted attempt %i as %i minutes', async (attempts, minutes) => {
      const lockedUntil = new Date(Date.now() + minutes * 60 * 1000);
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ failed_login_attempts: attempts, locked_until: lockedUntil }],
      });

      // The attempt that starts a lock was itself checked and counted
      expect(await recordFailedAttempt('user-1', context)).toEqual({ alreadyLocked: false });

      expect(mockAuditLog).toHaveBeenCalledTimes(1);
      expect(mockAuditLog).toHaveBeenCalledWith({
        userId: 'user-1',
        action: 'ACCOUNT_LOCKED',
        status: 'SUCCESS',
        metadata: {
          failedAttempts: attempts,
          lockoutMinutes: minutes,
          expiresAt: lockedUntil.toISOString(),
        },
        ...context,
      });
    });

    it('reports an attempt that was not counted as already locked, without auditing a lock', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      expect(await recordFailedAttempt('user-1', context)).toEqual({ alreadyLocked: true });

      expect(mockDbQuery).toHaveBeenCalledTimes(1);
      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('executes the same DB round-trip when userId is null (timing equalization)', async () => {
      mockDbQuery.mockResolvedValue({ rows: [] }); // neither UPDATE matches a row

      expect(await recordFailedAttempt(null, context)).toEqual({ alreadyLocked: false });
      await recordFailedAttempt('user-1', context);

      expect(mockDbQuery).toHaveBeenCalledTimes(2);
      const [[nilSql, nilParams], [realSql]] = mockDbQuery.mock.calls;
      expect(nilParams).toEqual(['00000000-0000-0000-0000-000000000000']);
      expect(nilSql).toBe(realSql);
      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });

  describe('resetFailedAttempts', () => {
    it('calls resetLockout DAL function', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await resetFailedAttempts('user-1');

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining('failed_login_attempts = 0'),
        ['user-1']
      );
    });
  });

  describe('unlockAccount', () => {
    it('resets lockout and fires audit log', async () => {
      // getAccountLockoutStatus query
      mockDbQuery.mockResolvedValueOnce({
        rows: [{
          failed_login_attempts: 20,
          locked_until: null,
        }],
      });
      // resetLockout query
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const context = { ipAddress: '127.0.0.1', userAgent: 'Admin/1.0' };
      await unlockAccount('user-1', context);

      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ACCOUNT_UNLOCKED',
          metadata: expect.objectContaining({
            previousFailedAttempts: 20,
          }),
        })
      );
    });

  });
});
