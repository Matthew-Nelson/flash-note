import { inspect } from 'node:util';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetFakeRedis, setFakeRedisMode } from '@/test/fake-redis';

const mockLoggerError = vi.hoisted(() => vi.fn());

vi.mock('./redis', async () => ({ redis: (await import('@/test/fake-redis')).fakeRedis }));
vi.mock('./logger', () => ({ logger: { error: mockLoggerError } }));

import {
  apiRateLimit,
  checkRateLimit,
  checkoutRateLimit,
  generateRateLimit,
  loginRateLimit,
  portalRateLimit,
  telemetryRateLimit,
} from './rate-limit';

const KEY = '203.0.113.7:pt@example.com';

/** Past the library's 5 second timeout. */
async function checkDuringTimeout(limiter: Parameters<typeof checkRateLimit>[0]) {
  setFakeRedisMode('hang');
  const pending = checkRateLimit(limiter, KEY);
  await vi.advanceTimersByTimeAsync(5000);
  return pending;
}

describe('rate limits while Redis is unavailable', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    resetFakeRedis();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['generate', generateRateLimit],
    ['api', apiRateLimit],
    ['telemetry', telemetryRateLimit],
    ['checkout', checkoutRateLimit],
    ['portal', portalRateLimit],
  ])('%s allows the request on a timeout and logs it', async (name, limiter) => {
    expect(await checkDuringTimeout(limiter)).toMatchObject({ success: true });

    expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
      { source: 'rate_limit', errorType: 'rate_limit_timeout', limiter: name, requestAllowed: true },
      expect.any(String)
    );
  });

  it('a fail-closed limiter refuses the request on a timeout and logs it', async () => {
    expect(await checkDuringTimeout(loginRateLimit)).toMatchObject({ success: false, unavailable: true });

    expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
      { source: 'rate_limit', errorType: 'rate_limit_timeout', limiter: 'login', requestAllowed: false },
      expect.any(String)
    );
  });

  it('a fail-closed limiter refuses the request on a Redis error, without logging the key', async () => {
    setFakeRedisMode('throw');

    expect(await checkRateLimit(loginRateLimit, KEY)).toMatchObject({ success: false, unavailable: true });

    expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
      { source: 'rate_limit', errorType: 'rate_limit_check_failed', limiter: 'login', requestAllowed: false, errorName: 'Error' },
      expect.any(String)
    );
  });

  it('a fail-open limiter still throws on a Redis error, without the key in the error or the log', async () => {
    setFakeRedisMode('throw');

    const thrown: unknown = await checkRateLimit(apiRateLimit, KEY).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    // inspect covers the stack and any cause, which is what the logger would serialize
    expect(inspect(thrown)).toContain('Rate limit check failed');
    expect(inspect(thrown)).not.toContain(KEY);
    expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
      { source: 'rate_limit', errorType: 'rate_limit_check_failed', limiter: 'api', requestAllowed: false, errorName: 'Error' },
      expect.any(String)
    );
    expect(JSON.stringify(mockLoggerError.mock.calls)).not.toContain(KEY);
  });

  it('does not report a limit that was really reached as unavailable', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await checkRateLimit(loginRateLimit, KEY)).success).toBe(true);
    }

    const blocked = await checkRateLimit(loginRateLimit, KEY);
    expect(blocked.success).toBe(false);
    expect(blocked.unavailable).toBeUndefined();
    expect(mockLoggerError).not.toHaveBeenCalled();
  });
});
