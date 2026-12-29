import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFakeRedis, setFakeRedisMode } from '@/test/fake-redis';

/** Runs against the real limiter; only Redis is replaced. */

vi.mock('./redis', async () => ({ redis: (await import('@/test/fake-redis')).fakeRedis }));
vi.mock('./logger', () => ({ logger: { error: vi.fn() } }));

import { limitRecordViews } from './limit-record-views';

describe('limitRecordViews', () => {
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

  it('refuses views past the limit, separately for each user', async () => {
    for (let i = 0; i < 100; i++) await limitRecordViews('user-1');

    await expect(limitRecordViews('user-1')).rejects.toMatchObject({ digest: 'RECORD_VIEW_LIMIT' });
    await expect(limitRecordViews('user-2')).resolves.toBeUndefined();
  });

  it.each(['hang', 'throw'] as const)('lets the view through while Redis is unavailable (%s)', async (mode) => {
    setFakeRedisMode(mode);

    const outcome = Promise.allSettled([limitRecordViews('user-1')]);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await outcome).toEqual([{ status: 'fulfilled', value: undefined }]);
  });
});
