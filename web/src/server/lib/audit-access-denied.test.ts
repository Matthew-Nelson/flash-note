import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFakeRedis, setFakeRedisMode } from '@/test/fake-redis';

/** Runs against the real limiter; only Redis is replaced. */

const mockAuditLog = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('./redis', async () => ({ redis: (await import('@/test/fake-redis')).fakeRedis }));
vi.mock('./logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('./request-context', () => ({
  getRequestContext: () => Promise.resolve({ ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' }),
}));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog } }));

import { auditAccessDenied } from './audit-access-denied';

const metadata = { source: 'patient_page', patientId: 'patient-1' } as const;

describe('auditAccessDenied', () => {
  let now = Date.parse('2026-01-01T00:00:00Z');

  beforeEach(() => {
    // The limiter remembers blocked keys in memory between tests; an hour later those blocks are over
    now += 60 * 60 * 1000;
    vi.useFakeTimers({ now });
    resetFakeRedis();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the denied access', async () => {
    await auditAccessDenied('user-1', metadata);

    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
      userId: 'user-1', action: 'ACCESS_DENIED', status: 'FAILURE', metadata,
      ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0',
    });
  });

  it('stops recording at the limit, separately for each user', async () => {
    for (let i = 0; i < 120; i++) await auditAccessDenied('user-1', metadata);
    expect(mockAuditLog).toHaveBeenCalledTimes(100);

    await auditAccessDenied('user-2', metadata);
    expect(mockAuditLog).toHaveBeenCalledTimes(101);

    await auditAccessDenied('user-1', { reason: 'trial_expired', resource: 'note_generation' });
    expect(mockAuditLog).toHaveBeenCalledTimes(102);
  });

  it.each(['hang', 'throw'] as const)('still records, and does not throw, while Redis is unavailable (%s)', async (mode) => {
    setFakeRedisMode(mode);

    const outcome = Promise.allSettled([auditAccessDenied('user-1', metadata)]);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await outcome).toEqual([{ status: 'fulfilled', value: undefined }]);
    expect(mockAuditLog).toHaveBeenCalledTimes(1);
  });
});
