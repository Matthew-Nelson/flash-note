import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionData } from '@/server/types';
import { toFormData } from '@/test/form-data';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import { createMockSession } from '@/test/factories/session-factory';

// --- vi.hoisted mocks ---

const mockGetSession = vi.hoisted(() => vi.fn());
const mockCreateCheckoutSession = vi.hoisted(() => vi.fn());
const mockCreatePortalSession = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());

// Hoist the error classes so they're available in both the mock factory and test assertions.
// These are real classes (not mocked) so instanceof checks work correctly.
const { SubscriptionExistsError } = vi.hoisted(() => {
  class SubscriptionExistsError extends Error {
    constructor() {
      super('User already has an active subscription');
      this.name = 'SubscriptionExistsError';
    }
  }
  return { SubscriptionExistsError };
});

vi.mock('@/server/lib/get-session', () => ({
  getSession: mockGetSession,
}));

vi.mock('@/server/services/billing', () => ({
  getBillingService: () => ({
    createCheckoutSession: mockCreateCheckoutSession,
    createPortalSession: mockCreatePortalSession,
  }),
  SubscriptionExistsError,
}));

const mockConfig = vi.hoisted(() => ({
  PILOT_MODE: false,
  STRIPE_PRICE_MONTHLY: 'price_monthly_test',
  STRIPE_PRICE_ANNUAL: 'price_annual_test',
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: vi.fn() } }));

vi.mock('@/server/lib/rate-limit', () => ({
  checkRateLimit: mockCheckRateLimit,
  checkoutRateLimit: 'mock-checkout-limiter',
  portalRateLimit: 'mock-portal-limiter',
}));

// Import actions after all mocks are set
const { createCheckoutAction, createPortalAction } = await import('./billing');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createSession(overrides: Partial<SessionData> = {}): SessionData {
  return createMockSession({ userId: 'user-1', email: 'test@example.com', ...overrides });
}

function makeFormData(overrides: Record<string, string> = {}): FormData {
  return toFormData({ priceId: 'price_monthly_test', ...overrides });
}

// ---------------------------------------------------------------------------
// createCheckoutAction tests
// ---------------------------------------------------------------------------

describe('createCheckoutAction', () => {
  it('blocks both Stripe actions in pilot mode even with valid Stripe prices', async () => {
    mockConfig.PILOT_MODE = true;
    try {
      const formData = new FormData();
      formData.set('priceId', 'price_monthly_test');
      expect(await createCheckoutAction(formData)).toEqual({ success: false, error: 'billing_disabled' });
      expect(await createPortalAction()).toEqual({ success: false, error: 'billing_disabled' });
      expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
      expect(mockCreatePortalSession).not.toHaveBeenCalled();
    } finally {
      mockConfig.PILOT_MODE = false;
    }
  });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
  });

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValue(null);

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns email_not_verified when email not verified', async () => {
    mockGetSession.mockResolvedValue(createSession({ emailVerified: false }));

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'email_not_verified' });
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns invalid_price_id for empty priceId', async () => {
    mockGetSession.mockResolvedValue(createSession());

    const result = await createCheckoutAction(makeFormData({ priceId: '' }));

    expect(result).toEqual({ success: false, error: 'invalid_price_id' });
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns invalid_price_id for price ID not in allowlist', async () => {
    mockGetSession.mockResolvedValue(createSession());

    const result = await createCheckoutAction(makeFormData({ priceId: 'price_bogus' }));

    expect(result).toEqual({ success: false, error: 'invalid_price_id' });
    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns success with checkoutUrl on success', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.com/sess');

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({
      success: true,
      data: { checkoutUrl: 'https://checkout.stripe.com/sess' },
    });
  });

  it('calls billingService with session userId, not a client-supplied one', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.com/sess');

    await createCheckoutAction(makeFormData({ priceId: 'price_annual_test', userId: 'attacker-user' }));

    expect(mockCreateCheckoutSession).toHaveBeenCalledWith(
      'user-1',
      'test@example.com',
      'price_annual_test'
    );
  });

  it('returns subscription_exists when SubscriptionExistsError thrown (instanceof check)', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockRejectedValue(new SubscriptionExistsError());

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'subscription_exists' });
  });

  it('returns billing_error for generic billing service errors', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockRejectedValue(new Error('Stripe API error'));

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'billing_error' });
  });

  it('logs an existing subscription at warn, not error', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
    mockCreateCheckoutSession.mockRejectedValue(new SubscriptionExistsError());

    await createCheckoutAction(makeFormData());

    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'action_checkout', errorType: 'subscription_exists', userId: 'user-1' }),
      expect.any(String),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('logs a failed checkout at error', async () => {
    const failure = new Error('Stripe API error');
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
    mockCreateCheckoutSession.mockRejectedValue(failure);

    await createCheckoutAction(makeFormData());

    expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ err: failure, errorType: 'checkout_failed', userId: 'user-1' }),
      expect.any(String),
    );
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 5, remaining: 0, reset: 0 });

    const result = await createCheckoutAction(makeFormData());

    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
  });

  it('calls checkRateLimit with checkout limiter and userId', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.com/sess');

    await createCheckoutAction(makeFormData());

    expect(mockCheckRateLimit).toHaveBeenCalledWith('mock-checkout-limiter', 'user-1');
  });

  it('does not call billing service when rate limited', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 5, remaining: 0, reset: 0 });

    await createCheckoutAction(makeFormData());

    expect(mockCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('checks rate limit after validation (does not rate-limit invalid requests)', async () => {
    mockGetSession.mockResolvedValue(createSession());

    await createCheckoutAction(makeFormData({ priceId: '' }));

    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createPortalAction tests
// ---------------------------------------------------------------------------

describe('createPortalAction', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
  });

  it('returns unauthenticated when no session', async () => {
    mockGetSession.mockResolvedValue(null);

    const result = await createPortalAction();

    expect(result).toEqual({ success: false, error: 'unauthenticated' });
    expect(mockCreatePortalSession).not.toHaveBeenCalled();
  });

  it('returns email_not_verified when email not verified', async () => {
    mockGetSession.mockResolvedValue(createSession({ emailVerified: false }));

    const result = await createPortalAction();

    expect(result).toEqual({ success: false, error: 'email_not_verified' });
    expect(mockCreatePortalSession).not.toHaveBeenCalled();
  });

  it('returns success with portalUrl on success', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreatePortalSession.mockResolvedValue('https://billing.stripe.com/portal');

    const result = await createPortalAction();

    expect(result).toEqual({
      success: true,
      data: { portalUrl: 'https://billing.stripe.com/portal' },
    });
  });

  it('calls billingService.createPortalSession with userId', async () => {
    const session = createSession();
    mockGetSession.mockResolvedValue(session);
    mockCreatePortalSession.mockResolvedValue('https://billing.stripe.com/portal');

    await createPortalAction();

    expect(mockCreatePortalSession).toHaveBeenCalledWith('user-1');
  });

  it('returns billing_error when service throws', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreatePortalSession.mockRejectedValue(new Error('Portal error'));

    const result = await createPortalAction();

    expect(result).toEqual({ success: false, error: 'billing_error' });
  });

  it('returns rate_limit_exceeded when rate limited', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 10, remaining: 0, reset: 0 });

    const result = await createPortalAction();

    expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
  });

  it('calls checkRateLimit with portal limiter and userId', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreatePortalSession.mockResolvedValue('https://billing.stripe.com/portal');

    await createPortalAction();

    expect(mockCheckRateLimit).toHaveBeenCalledWith('mock-portal-limiter', 'user-1');
  });

  it('does not call billing service when rate limited', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockResolvedValue({ success: false, limit: 10, remaining: 0, reset: 0 });

    await createPortalAction();

    expect(mockCreatePortalSession).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// H-1: price ID allowlist behavior
// ---------------------------------------------------------------------------

describe('H-1: price ID allowlist', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCheckRateLimit.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
  });

  it('accepts STRIPE_PRICE_MONTHLY from config', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.com/sess');

    const result = await createCheckoutAction(makeFormData({ priceId: 'price_monthly_test' }));

    expect(result).toEqual({
      success: true,
      data: { checkoutUrl: 'https://checkout.stripe.com/sess' },
    });
  });

  it('accepts STRIPE_PRICE_ANNUAL from config', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCreateCheckoutSession.mockResolvedValue('https://checkout.stripe.com/sess');

    const result = await createCheckoutAction(makeFormData({ priceId: 'price_annual_test' }));

    expect(result).toEqual({
      success: true,
      data: { checkoutUrl: 'https://checkout.stripe.com/sess' },
    });
  });

  it('rejects price IDs not in allowlist', async () => {
    mockGetSession.mockResolvedValue(createSession());

    const result = await createCheckoutAction(makeFormData({ priceId: 'price_unknown' }));

    expect(result).toEqual({ success: false, error: 'invalid_price_id' });
  });
});

describe.each([
  ['createCheckoutAction', () => createCheckoutAction(makeFormData()), mockCreateCheckoutSession],
  ['createPortalAction', () => createPortalAction(), mockCreatePortalSession],
])('%s during an outage', (_name, act, stripeCall) => {
  it('returns service_unavailable without calling Stripe when the session lookup fails', async () => {
    mockGetSession.mockRejectedValue(new SessionUnavailableError());

    expect(await act()).toEqual({ success: false, error: 'service_unavailable' });
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
    expect(stripeCall).not.toHaveBeenCalled();
  });

  it('returns service_unavailable without calling Stripe when the rate limit check fails', async () => {
    mockGetSession.mockResolvedValue(createSession());
    mockCheckRateLimit.mockRejectedValue(new Error('Rate limit check failed'));

    expect(await act()).toEqual({ success: false, error: 'service_unavailable' });
    expect(stripeCall).not.toHaveBeenCalled();
  });
});
