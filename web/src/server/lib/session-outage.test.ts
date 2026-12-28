import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * getSession runs for real here: only the cookie read and the database lookup
 * are replaced, so these show what a failed lookup does to its callers.
 */
const mockFindSessionByTokenHash = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());

vi.mock('@/server/lib/session-cookie', () => ({
  getSessionToken: () => Promise.resolve('raw-token'),
  hashSessionToken: () => 'hashed-token',
}));
vi.mock('@/server/dal/sessions', () => ({
  findSessionByTokenHash: mockFindSessionByTokenHash,
  refreshSessionExpiry: vi.fn(),
}));
vi.mock('@/server/db/config', () => ({
  config: { PILOT_MODE: false },
  SESSION_IDLE_TTL_MS: 60_000,
  SESSION_ABSOLUTE_MAX_MS: 60_000,
  SESSION_REFRESH_THRESHOLD: 0.5,
}));
vi.mock('@/server/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/server/lib/rate-limit', () => ({
  apiRateLimit: 'mock-api-limiter',
  checkRateLimit: mockCheckRateLimit,
}));
vi.mock('@/server/lib/fictional-only', () => ({
  isFictionalOnlyUnconfirmed: () => Promise.resolve(false),
}));
vi.mock('@/components/DashboardShell', () => ({ DashboardShell: () => null }));

const { default: DashboardLayout } = await import('@/app/dashboard/layout');
const { guardAction } = await import('./action-guard');

describe('when the session lookup fails', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((url): never => {
      throw new Error(`NEXT_REDIRECT ${url}`);
    });
    mockFindSessionByTokenHash.mockRejectedValue(new Error('connection lost'));
  });

  it('the dashboard refuses access without sending the user to sign in', async () => {
    await expect(DashboardLayout({ children: null })).rejects.toMatchObject({
      digest: 'SESSION_UNAVAILABLE',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('an action is refused with service_unavailable', async () => {
    expect(await guardAction({ resource: 'note', rateLimitBucket: 'save-note' })).toEqual({
      success: false,
      error: 'service_unavailable',
    });
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });
});

it('an action does not turn any other error into a refusal', async () => {
  mockFindSessionByTokenHash.mockResolvedValue({});
  await expect(guardAction({ resource: 'note', rateLimitBucket: null })).rejects.toThrow(TypeError);
});

describe('when the rate limit check fails', () => {
  beforeEach(() => {
    mockFindSessionByTokenHash.mockResolvedValue({
      id: 'session-1',
      user_id: 'user-1',
      expires_at: new Date(Date.now() + 60_000),
      created_at: new Date(),
      email_verified: true,
    });
  });

  it('an action is refused with service_unavailable', async () => {
    mockCheckRateLimit.mockRejectedValue(new Error('Rate limit check failed'));
    expect(await guardAction({ resource: 'note', rateLimitBucket: 'save-note' })).toEqual({
      success: false,
      error: 'service_unavailable',
    });
  });

  it('an action over its limit is still told so', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 1, remaining: 0, reset: 0 });
    expect(await guardAction({ resource: 'note', rateLimitBucket: 'save-note' })).toEqual({
      success: false,
      error: 'rate_limit_exceeded',
    });
  });
});
