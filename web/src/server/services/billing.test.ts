import { describe, it, expect, beforeEach, vi } from 'vitest';

// --- vi.hoisted mocks (must be before vi.mock factories) ---

const {
  mockStripeCheckoutCreate,
  mockStripeBillingPortalCreate,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
} = vi.hoisted(() => ({
  mockStripeCheckoutCreate: vi.fn(),
  mockStripeBillingPortalCreate: vi.fn(),
  mockStripeWebhooksConstructEvent: vi.fn(),
  mockStripeSubscriptionsRetrieve: vi.fn(),
}));

const {
  mockFindUserById,
  mockFindSubscription,
  mockChangeVersionUnlessStored,
  mockUpdateUserSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
} = vi.hoisted(() => ({
  mockFindUserById: vi.fn(),
  mockFindSubscription: vi.fn(),
  mockChangeVersionUnlessStored: vi.fn(),
  mockUpdateUserSubscription: vi.fn(),
  mockUpdateSubscriptionStatus: vi.fn(),
  mockClient: { name: 'transaction client' },
}));

const {
  mockIsWebhookProcessed,
  mockMarkWebhookProcessed,
} = vi.hoisted(() => ({
  mockIsWebhookProcessed: vi.fn(),
  mockMarkWebhookProcessed: vi.fn(),
}));

const { mockAuditLog, mockAuditLogWithClient } = vi.hoisted(() => ({
  mockAuditLog: vi.fn(),
  mockAuditLogWithClient: vi.fn(),
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));

// The service is built once, at import, so a mock's calls would be reset before the tests run.
const stripeClientOptions = vi.hoisted((): unknown[] => []);

// Mock Stripe — must use a class to work with `new Stripe()`
vi.mock('stripe', () => ({
  default: class MockStripe {
    constructor(_key: string, options: unknown) {
      stripeClientOptions.push(options);
    }
    checkout = { sessions: { create: mockStripeCheckoutCreate } };
    billingPortal = { sessions: { create: mockStripeBillingPortalCreate } };
    webhooks = { constructEvent: mockStripeWebhooksConstructEvent };
    subscriptions = { retrieve: mockStripeSubscriptionsRetrieve };
  },
}));

// Hoisted so individual tests can unset a field; beforeEach restores it.
const mockConfig = vi.hoisted((): {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  WEB_URL: string;
} => ({
  STRIPE_SECRET_KEY: 'sk_test_mock',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_mock',
  WEB_URL: 'http://localhost:3000',
}));

vi.mock('@/server/db/config', () => ({
  config: mockConfig,
}));

vi.mock('@/server/dal/users', () => ({
  findUserById: mockFindUserById,
  findSubscription: mockFindSubscription,
  changeVersionUnlessStored: mockChangeVersionUnlessStored,
  updateUserSubscription: mockUpdateUserSubscription,
  updateSubscriptionStatus: mockUpdateSubscriptionStatus,
  withBillingTransaction: (work: (client: unknown) => unknown) => work(mockClient),
}));

vi.mock('@/server/dal/webhooks', () => ({
  isWebhookProcessed: mockIsWebhookProcessed,
  markWebhookProcessed: mockMarkWebhookProcessed,
}));

const mockHasRenewalAuditLog = vi.hoisted(() => vi.fn());

vi.mock('@/server/dal/audit-logs', () => ({ hasRenewalAuditLog: mockHasRenewalAuditLog }));

vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog, logWithClient: mockAuditLogWithClient },
}));

vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

vi.mock('@/server/types', () => ({
  AuditAction: {
    SUBSCRIPTION_CREATED: 'SUBSCRIPTION_CREATED',
    SUBSCRIPTION_CANCELLED: 'SUBSCRIPTION_CANCELLED',
    SUBSCRIPTION_RENEWED: 'SUBSCRIPTION_RENEWED',
    PAYMENT_FAILED: 'PAYMENT_FAILED',
    WEBHOOK_PROCESSING_FAILED: 'WEBHOOK_PROCESSING_FAILED',
  },
}));

// Import after mocking
const { getBillingService, WebhookSignatureError, SubscriptionExistsError, BillingError } =
  await import('./billing');
const billingService = getBillingService();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Valid UUID required by validateMetadataUserId (z.guid())
const TEST_USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: TEST_USER_ID,
    subscriptionStatus: 'trialing',
    stripeCustomerId: null,
    subscriptionId: null,
    ...overrides,
  };
}

function makeStored(overrides: Record<string, unknown> = {}) {
  return { subscriptionId: 'sub-123', status: 'past_due', version: 'v1', ...overrides };
}

const NOTHING_STORED = makeStored({ subscriptionId: null, status: 'trialing' });

function makeInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-123',
    billing_reason: null,
    parent: {
      subscription_details: {
        subscription: 'sub-123',
      },
    },
    ...overrides,
  };
}

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-123',
    status: 'active',
    metadata: { userId: TEST_USER_ID },
    ...overrides,
  };
}

function makeEvent(type: string, dataObject: unknown): unknown {
  return {
    id: 'evt-123',
    type,
    data: { object: dataObject },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('getBillingService', () => {
  it('returns the same instance on every call (lazy singleton)', () => {
    expect(getBillingService()).toBe(billingService);
    expect(getBillingService()).toBe(getBillingService());
  });

  it('limits how long a Stripe request can go without an answer to 10 seconds', () => {
    expect(stripeClientOptions).toEqual([expect.objectContaining({ timeout: 10_000 })]);
  });
});

describe('BillingService', () => {
  beforeEach(() => {
    mockConfig.STRIPE_WEBHOOK_SECRET = 'whsec_test_mock';
    mockIsWebhookProcessed.mockResolvedValue(false);
    mockMarkWebhookProcessed.mockResolvedValue(undefined);
    mockAuditLog.mockResolvedValue(undefined);
    mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
    mockFindUserById.mockResolvedValue(makeUser());
    mockFindSubscription.mockResolvedValue(makeStored());
    mockChangeVersionUnlessStored.mockResolvedValue(true);
  });

  // -------------------------------------------------------------------------
  // createCheckoutSession
  // -------------------------------------------------------------------------

  describe('createCheckoutSession', () => {
    beforeEach(() => {
      mockFindUserById.mockResolvedValue(makeUser());
    });

    it('creates a checkout session and returns the URL', async () => {
      mockStripeCheckoutCreate.mockResolvedValueOnce({
        url: 'https://checkout.stripe.com/session123',
      });

      const url = await billingService.createCheckoutSession(
        'user-123',
        'test@example.com',
        'price_monthly'
      );

      expect(url).toBe('https://checkout.stripe.com/session123');
    });

    it('passes correct parameters when no existing customer', async () => {
      mockStripeCheckoutCreate.mockResolvedValueOnce({
        url: 'https://checkout.stripe.com/session123',
      });

      await billingService.createCheckoutSession(
        'user-123',
        'test@example.com',
        'price_monthly'
      );

      expect(mockStripeCheckoutCreate).toHaveBeenCalledWith({
        customer_email: 'test@example.com',
        mode: 'subscription',
        line_items: [{ price: 'price_monthly', quantity: 1 }],
        success_url: expect.stringContaining('/dashboard?success=true'),
        cancel_url: expect.stringContaining('/pricing?canceled=true'),
        allow_promotion_codes: true,
        metadata: { userId: 'user-123' },
        subscription_data: { metadata: { userId: 'user-123' } },
      });
    });

    it('uses existing Stripe customer when stripeCustomerId present', async () => {
      mockFindUserById.mockResolvedValue(
        makeUser({ stripeCustomerId: 'cus_existing' })
      );
      mockStripeCheckoutCreate.mockResolvedValueOnce({
        url: 'https://checkout.stripe.com/session123',
      });

      await billingService.createCheckoutSession(
        'user-123',
        'test@example.com',
        'price_monthly'
      );

      expect(mockStripeCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({ customer: 'cus_existing' })
      );
      expect(mockStripeCheckoutCreate).not.toHaveBeenCalledWith(
        expect.objectContaining({ customer_email: expect.anything() })
      );
    });

    it('throws BillingError when user not found', async () => {
      mockFindUserById.mockResolvedValue(null);

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow(BillingError);
    });

    it('throws BillingError with user_not_found code when user not found', async () => {
      mockFindUserById.mockResolvedValue(null);

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toMatchObject({ code: 'user_not_found' });
    });

    it('throws SubscriptionExistsError when user has existing subscription (H-2)', async () => {
      mockFindUserById.mockResolvedValue(makeUser({ subscriptionId: 'sub_existing' }));

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow(SubscriptionExistsError);
      expect(mockStripeCheckoutCreate).not.toHaveBeenCalled();
    });

    it('allows checkout after a subscription is canceled, reusing the customer', async () => {
      mockFindUserById.mockResolvedValue(makeUser({
        subscriptionStatus: 'canceled',
        subscriptionId: 'sub_old',
        stripeCustomerId: 'cus_existing',
      }));
      mockStripeCheckoutCreate.mockResolvedValueOnce({ url: 'https://checkout.stripe.com/session123' });

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).resolves.toBe('https://checkout.stripe.com/session123');
      expect(mockStripeCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({ customer: 'cus_existing' })
      );
    });

    it.each(['active', 'past_due', 'unpaid'])('throws SubscriptionExistsError for %s user with existing subscription (H-2)', async (subscriptionStatus) => {
      mockFindUserById.mockResolvedValue(makeUser({
        subscriptionStatus,
        subscriptionId: 'sub_existing',
      }));

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow(SubscriptionExistsError);
      expect(mockStripeCheckoutCreate).not.toHaveBeenCalled();
    });

    it.each(['canceled', 'incomplete_expired'])('allows checkout when Stripe reports the stored subscription as %s', async (status) => {
      mockFindUserById.mockResolvedValue(makeUser({ subscriptionStatus: 'unpaid', subscriptionId: 'sub_old' }));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ id: 'sub_old', status }));
      mockStripeCheckoutCreate.mockResolvedValueOnce({ url: 'https://checkout.stripe.com/session123' });

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).resolves.toBe('https://checkout.stripe.com/session123');
      expect(mockStripeSubscriptionsRetrieve).toHaveBeenCalledWith('sub_old');
    });

    it('refuses checkout and logs its own error when the stored subscription does not exist in Stripe', async () => {
      mockFindUserById.mockResolvedValue(makeUser({ subscriptionStatus: 'unpaid', subscriptionId: 'sub_old' }));
      mockStripeSubscriptionsRetrieve.mockRejectedValue(
        Object.assign(new Error('No such subscription'), { code: 'resource_missing' })
      );

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow('No such subscription');
      expect(mockStripeCheckoutCreate).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        { source: 'billing_checkout', errorType: 'stored_subscription_missing', userId: 'user-123', subscriptionId: 'sub_old' },
        expect.any(String)
      );
    });

    it('does not start a checkout when Stripe cannot confirm that the stored subscription ended', async () => {
      mockFindUserById.mockResolvedValue(makeUser({ subscriptionStatus: 'unpaid', subscriptionId: 'sub_old' }));
      mockStripeSubscriptionsRetrieve.mockRejectedValue(new Error('Stripe unavailable'));

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow('Stripe unavailable');
      expect(mockStripeCheckoutCreate).not.toHaveBeenCalled();
    });

    it('throws BillingError when Stripe returns no URL', async () => {
      mockStripeCheckoutCreate.mockResolvedValueOnce({ url: null });

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow(BillingError);
    });

    it('propagates Stripe API errors', async () => {
      mockStripeCheckoutCreate.mockRejectedValueOnce(new Error('Stripe error'));

      await expect(
        billingService.createCheckoutSession('user-123', 'test@example.com', 'price_monthly')
      ).rejects.toThrow('Stripe error');
    });
  });

  // -------------------------------------------------------------------------
  // createPortalSession
  // -------------------------------------------------------------------------

  describe('createPortalSession', () => {
    it('creates portal session and returns URL', async () => {
      mockFindUserById.mockResolvedValue(makeUser({ stripeCustomerId: 'cus_123' }));
      mockStripeBillingPortalCreate.mockResolvedValueOnce({
        url: 'https://billing.stripe.com/portal123',
      });

      const url = await billingService.createPortalSession('user-123');

      expect(url).toBe('https://billing.stripe.com/portal123');
      expect(mockStripeBillingPortalCreate).toHaveBeenCalledWith({
        customer: 'cus_123',
        return_url: 'http://localhost:3000/dashboard',
      });
    });

    it('throws BillingError when no stripeCustomerId', async () => {
      mockFindUserById.mockResolvedValue(makeUser({ stripeCustomerId: null }));

      await expect(
        billingService.createPortalSession('user-123')
      ).rejects.toThrow(BillingError);
    });

    it('throws BillingError when user not found', async () => {
      mockFindUserById.mockResolvedValue(null);

      await expect(
        billingService.createPortalSession('user-123')
      ).rejects.toThrow(BillingError);
    });
  });

  // -------------------------------------------------------------------------
  // handleWebhook — signature verification
  // -------------------------------------------------------------------------

  describe('handleWebhook — signature verification', () => {
    it('throws BillingError with missing_webhook_secret when STRIPE_WEBHOOK_SECRET not configured', async () => {
      mockConfig.STRIPE_WEBHOOK_SECRET = undefined;

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'sig')
      ).rejects.toMatchObject({ code: 'missing_webhook_secret' });
      // Fail closed: no payload is verified or processed without a secret
      expect(mockStripeWebhooksConstructEvent).not.toHaveBeenCalled();
    });

    it('throws WebhookSignatureError when signature invalid (Rule 6)', async () => {
      mockStripeWebhooksConstructEvent.mockImplementation(() => {
        throw new Error('Invalid signature');
      });

      const body = Buffer.from('{"type":"test"}');
      await expect(
        billingService.handleWebhook(body, 'bad-signature')
      ).rejects.toBeInstanceOf(WebhookSignatureError);
      // Raw bytes, header, and secret must reach the Stripe verifier unmodified
      expect(mockStripeWebhooksConstructEvent).toHaveBeenCalledWith(body, 'bad-signature', 'whsec_test_mock');
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    });

    // The Stripe mock above stubs constructEvent for the wiring tests. These two
    // delegate to the real SDK verifier so the signature check itself runs.
    it('rejects a payload signed with a different secret (real Stripe verification, Rule 6)', async () => {
      const actual = await vi.importActual<typeof import('stripe')>('stripe');
      const realWebhooks = new actual.default('sk_test_mock').webhooks;
      mockStripeWebhooksConstructEvent.mockImplementation(
        (payload: Buffer, header: string, secret: string) =>
          realWebhooks.constructEvent(payload, header, secret)
      );
      const payload = JSON.stringify({ id: 'evt-123', type: 'charge.dispute.created', data: { object: {} } });
      const header = realWebhooks.generateTestHeaderString({ payload, secret: 'whsec_attacker' });

      await expect(
        billingService.handleWebhook(Buffer.from(payload), header)
      ).rejects.toBeInstanceOf(WebhookSignatureError);
      // Verification fails before the event is looked up or marked
      expect(mockIsWebhookProcessed).not.toHaveBeenCalled();
      expect(mockMarkWebhookProcessed).not.toHaveBeenCalled();
    });

    it('accepts a payload signed with the configured secret (real Stripe verification control)', async () => {
      const actual = await vi.importActual<typeof import('stripe')>('stripe');
      const realWebhooks = new actual.default('sk_test_mock').webhooks;
      mockStripeWebhooksConstructEvent.mockImplementation(
        (payload: Buffer, header: string, secret: string) =>
          realWebhooks.constructEvent(payload, header, secret)
      );
      const payload = JSON.stringify({ id: 'evt-123', type: 'charge.dispute.created', data: { object: {} } });
      const header = realWebhooks.generateTestHeaderString({ payload, secret: 'whsec_test_mock' });

      await billingService.handleWebhook(Buffer.from(payload), header);

      expect(mockMarkWebhookProcessed).toHaveBeenCalledWith('evt-123', 'charge.dispute.created');
    });

    it('WebhookSignatureError is discriminated with instanceof (Rule 6)', async () => {
      mockStripeWebhooksConstructEvent.mockImplementation(() => {
        throw new Error('No signatures found matching the expected signature');
      });

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'bad-sig')
      ).rejects.toBeInstanceOf(WebhookSignatureError);
    });
  });

  // -------------------------------------------------------------------------
  // handleWebhook — idempotency
  // -------------------------------------------------------------------------

  describe('handleWebhook — idempotency', () => {
    it('skips an event that is already marked as processed', async () => {
      const event = makeEvent('checkout.session.completed', {});
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockIsWebhookProcessed.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.info).toHaveBeenCalledWith(expect.objectContaining({ source: 'billing_webhook' }), expect.stringContaining('duplicate'));
    });
  });

  // -------------------------------------------------------------------------
  // handleWebhook — event routing
  // -------------------------------------------------------------------------

  describe('handleWebhook — event routing', () => {
    it('routes checkout.session.completed to handleCheckoutComplete', async () => {
      const session = {
        id: 'cs_123',
        customer: 'cus_123',
        subscription: 'sub_123',
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockFindSubscription.mockResolvedValue(NOTHING_STORED);
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledWith(
        mockClient, TEST_USER_ID, 'v1', 'cus_123', 'sub_123', 'active'
      );
    });

    it('routes customer.subscription.updated to handleSubscriptionUpdate', async () => {
      const subscription = makeSubscription({ status: 'past_due' });
      const event = makeEvent('customer.subscription.updated', subscription);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'past_due');
    });

    it('routes customer.subscription.deleted to handleSubscriptionDelete', async () => {
      const subscription = makeSubscription({ status: 'canceled' });
      const event = makeEvent('customer.subscription.deleted', subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'canceled');
    });

    it('routes invoice.paid to handleInvoicePaid', async () => {
      const invoice = makeInvoice({ billing_reason: 'subscription_cycle' });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
    });

    it('routes invoice.payment_failed to handleInvoicePaymentFailed', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.payment_failed', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'past_due');
    });

    it('on handler failure: does not mark the event as processed, and re-throws', async () => {
      const subscription = makeSubscription({ status: 'past_due' });
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', subscription));
      mockUpdateSubscriptionStatus.mockRejectedValue(new Error('DB error'));

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'sig')
      ).rejects.toThrow('DB error');

      expect(mockMarkWebhookProcessed).not.toHaveBeenCalled();
    });

    it.each([
      ['the lookup', mockIsWebhookProcessed],
      ['the handler', mockUpdateSubscriptionStatus],
      ['marking the event', mockMarkWebhookProcessed],
    ])('when %s fails: logs at error level, wrapping a non-Error value, and re-throws the original', async (_step, mock) => {
      const subscription = makeSubscription({ status: 'past_due' });
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', subscription));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);
      mock.mockRejectedValue('pg: terminating connection');

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'sig')
      ).rejects.toBe('pg: terminating connection');

      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      const [context, message] = mockLogger.error.mock.calls[0] as [Record<string, unknown>, string];
      expect(message).toBe('Webhook handler failed');
      expect(context).toMatchObject({
        source: 'billing_webhook',
        errorType: 'webhook_handler_failed',
        eventType: 'customer.subscription.updated',
        eventId: 'evt-123',
      });
      expect((context.err as Error).message).toBe('pg: terminating connection');
    });

    it('logs warn and completes successfully for unknown event types (BUG-10)', async () => {
      const event = makeEvent('charge.dispute.created', { id: 'ch_123' });
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      // Should not throw, should not call any handler
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockStripeSubscriptionsRetrieve).not.toHaveBeenCalled();

      // Should log at warn level with structured context
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'billing_webhook',
          eventType: 'charge.dispute.created',
          eventId: 'evt-123',
        }),
        expect.stringContaining('Unhandled Stripe webhook event type')
      );

      // Should still mark as processed (idempotency)
      expect(mockMarkWebhookProcessed).toHaveBeenCalledWith('evt-123', 'charge.dispute.created');
    });
  });

  // -------------------------------------------------------------------------
  // handleCheckoutComplete
  // -------------------------------------------------------------------------

  describe('handleCheckoutComplete', () => {
    beforeEach(() => { mockFindSubscription.mockResolvedValue(NOTHING_STORED); });

    it('updates subscription and calls auditService.log with SUBSCRIPTION_CREATED', async () => {
      const session = {
        id: 'cs_123',
        customer: 'cus_123',
        subscription: 'sub_123',
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledWith(
        mockClient, TEST_USER_ID, 'v1', 'cus_123', 'sub_123', 'active'
      );
      // Fire-and-forget — called (not awaited), verify it was scheduled
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient, expect.objectContaining({ action: 'SUBSCRIPTION_CREATED', status: 'SUCCESS' })
      );
    });

    it('skips when userId missing from metadata', async () => {
      const session = { id: 'cs_123', customer: 'cus_123', metadata: {} };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata' }),
        expect.stringContaining('userId')
      );
    });

    it('skips when userId in metadata is not a valid UUID (Rule 3 — validateMetadataUserId)', async () => {
      const session = {
        id: 'cs_123',
        customer: 'cus_123',
        subscription: 'sub_123',
        metadata: { userId: 'invalid-not-a-uuid' },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata' }),
        expect.stringContaining('userId')
      );
    });

    it('skips when customer is null (Rule 3 — runtime validation)', async () => {
      const session = {
        id: 'cs_123',
        customer: null,
        subscription: 'sub_123',
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_checkout_ids' }),
        expect.stringContaining('missing customer or subscription')
      );
    });

    it('skips when subscription is null (Rule 3 — runtime validation)', async () => {
      const session = {
        id: 'cs_123',
        customer: 'cus_123',
        subscription: null,
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_checkout_ids' }),
        expect.stringContaining('missing customer or subscription')
      );
    });

    it('extracts ID from expanded customer object (Rule 3)', async () => {
      const session = {
        id: 'cs_123',
        customer: { id: 'cus_expanded' },
        subscription: 'sub_123',
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledWith(
        mockClient, TEST_USER_ID, 'v1', 'cus_expanded', 'sub_123', 'active'
      );
    });

    it('extracts ID from expanded subscription object (Rule 3)', async () => {
      const session = {
        id: 'cs_123',
        customer: 'cus_123',
        subscription: { id: 'sub_expanded' },
        metadata: { userId: TEST_USER_ID },
      };
      const event = makeEvent('checkout.session.completed', session);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledWith(
        mockClient, TEST_USER_ID, 'v1', 'cus_123', 'sub_expanded', 'active'
      );
    });
  });

  // -------------------------------------------------------------------------
  // Events that do not change the stored subscription
  // -------------------------------------------------------------------------

  describe('ignored events', () => {
    const expectIgnored = (eventType: string) => {
      expect(mockLogger.warn).toHaveBeenCalledWith(
        {
          source: 'billing_webhook',
          errorType: 'subscription_event_ignored',
          eventType,
          userId: TEST_USER_ID,
          subscriptionId: 'sub-123',
        },
        expect.any(String)
      );
    };
    const checkoutSession = {
      id: 'cs_123', customer: 'cus_123', subscription: 'sub-123', metadata: { userId: TEST_USER_ID },
    };

    beforeEach(() => {
      mockFindSubscription.mockResolvedValue(NOTHING_STORED);
      mockUpdateSubscriptionStatus.mockResolvedValue(false);
      mockUpdateUserSubscription.mockResolvedValue(false);
    });

    it.each(['customer.subscription.updated', 'customer.subscription.deleted'])(
      'logs %s without an audit row, and changes only the version, when it does not apply', async (eventType) => {
        mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent(eventType, makeSubscription()));

        await billingService.handleWebhook(Buffer.from('{}'), 'sig');

        expectIgnored(eventType);
        expect(mockChangeVersionUnlessStored).toHaveBeenCalledExactlyOnceWith(TEST_USER_ID, 'sub-123');
        expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
        expect(mockAuditLog).not.toHaveBeenCalled();
        expect(mockAuditLogWithClient).not.toHaveBeenCalled();
      }
    );

    it('does not report invoice.paid for another subscription as a failure', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('invoice.paid', makeInvoice()));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-other', status: 'canceled' }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expectIgnored('invoice.paid');
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('does not audit a renewal when another subscription was stored after invoice.paid read the row', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(
        makeEvent('invoice.paid', makeInvoice({ billing_reason: 'subscription_cycle' }))
      );
      mockFindSubscription
        .mockResolvedValueOnce(makeStored())
        .mockResolvedValue(makeStored({ subscriptionId: 'sub-other', version: 'v2' }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledExactlyOnceWith(mockClient, TEST_USER_ID, 'v1', 'active');
      expectIgnored('invoice.paid');
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it.each(['active', 'trialing'])('keeps a customer who is %s in Stripe when invoice.payment_failed is late, and records the failure', async (status) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('invoice.payment_failed', makeInvoice()));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status }));
      mockFindSubscription.mockResolvedValue(makeStored({ status: 'active' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'PAYMENT_FAILED' }));
    });

    it('records invoice.payment_failed for a subscription that is not stored, and changes only the version', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('invoice.payment_failed', makeInvoice()));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expectIgnored('invoice.payment_failed');
      expect(mockChangeVersionUnlessStored).toHaveBeenCalledExactlyOnceWith(TEST_USER_ID, 'sub-123');
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'PAYMENT_FAILED' }));
    });

    it('does nothing when the checkout of a stored, canceled subscription is repeated', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ status: 'canceled' }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    });

    it('uses the current Stripe status when subscription.updated is out of date', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(
        makeEvent('customer.subscription.updated', makeSubscription({ status: 'past_due' }))
      );
      mockFindSubscription.mockResolvedValue(makeStored());
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it.each(['canceled', 'incomplete_expired'])('does not store a completed checkout whose subscription is already %s', async (status) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expectIgnored('checkout.session.completed');
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('logs an error, not a new subscription, when the user of a completed checkout is gone', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(null);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errorType: 'checkout_not_applied', userId: TEST_USER_ID }),
        expect.any(String)
      );
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it.each(['active', 'trialing'])('keeps a stored subscription that is %s in Stripe and reports the extra one', async (status) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-paid', status: 'past_due' }));
      mockStripeSubscriptionsRetrieve.mockImplementation((id: string) =>
        Promise.resolve(makeSubscription({ id, status: id === 'sub-paid' ? status : 'active' }))
      );

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
        {
          source: 'billing_webhook',
          errorType: 'duplicate_subscription',
          userId: TEST_USER_ID,
          subscriptionId: 'sub-123',
          storedSubscriptionId: 'sub-paid',
          keptSubscriptionId: 'sub-paid',
          sessionId: 'cs_123',
        },
        expect.any(String)
      );
    });

    it.each([
      ['active', 'past_due', 'sub-123'],
      ['past_due', 'past_due', 'sub-stored'],
      ['incomplete', 'unpaid', 'sub-stored'],
    ])('reports two live subscriptions (new %s, stored %s) and which one it kept', async (status, storedStatus, kept) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-stored', status: 'past_due' }));
      mockStripeSubscriptionsRetrieve.mockImplementation((id: string) =>
        Promise.resolve(makeSubscription({ id, status: id === 'sub-stored' ? storedStatus : status }))
      );
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ errorType: 'duplicate_subscription', keptSubscriptionId: kept }),
        expect.any(String)
      );
      expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(kept === 'sub-123' ? 1 : 0);
    });

    it('does not report a duplicate when the stored subscription does not exist in Stripe', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-stored', status: 'past_due' }));
      mockStripeSubscriptionsRetrieve.mockImplementation((id: string) =>
        id === 'sub-stored'
          ? Promise.reject(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }))
          : Promise.resolve(makeSubscription({ id }))
      );
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledWith(
        mockClient, TEST_USER_ID, 'v1', 'cus_123', 'sub-123', 'active'
      );
      expect(mockLogger.error).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ errorType: 'stored_subscription_missing', subscriptionId: 'sub-stored' }),
        expect.any(String)
      );
    });

    it('fails a completed checkout for a retry when the stored subscription keeps changing', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'sig')
      ).rejects.toMatchObject({ code: 'subscription_not_settled' });

      expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(3);
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
      expect(mockMarkWebhookProcessed).not.toHaveBeenCalled();
    });

    it('reports a duplicate once when the first write did not apply', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-stored' }));
      mockStripeSubscriptionsRetrieve.mockImplementation((id: string) =>
        Promise.resolve(makeSubscription({ id, status: id === 'sub-stored' ? 'past_due' : 'active' }))
      );
      mockUpdateUserSubscription.mockResolvedValueOnce(false).mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateUserSubscription).toHaveBeenCalledTimes(2);
      expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ errorType: 'duplicate_subscription' }), expect.any(String)
      );
    });

    it('decides again, and reports one duplicate, when the row changed before a checkout kept the stored subscription', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription
        .mockResolvedValueOnce(makeStored({ subscriptionId: 'sub-stored', version: 'v1' }))
        .mockResolvedValue(makeStored({ subscriptionId: 'sub-stored', version: 'v2' }));
      mockStripeSubscriptionsRetrieve.mockImplementation((id: string) => Promise.resolve(makeSubscription({ id })));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve).toHaveBeenCalledTimes(4);
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ errorType: 'duplicate_subscription', keptSubscriptionId: 'sub-stored' }),
        expect.any(String)
      );
    });

    it('reads the row and Stripe again when the row changed before the write', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', makeSubscription()));
      mockFindSubscription
        .mockResolvedValueOnce(makeStored({ version: 'v1' }))
        .mockResolvedValue(makeStored({ version: 'v2' }));
      mockStripeSubscriptionsRetrieve
        .mockResolvedValueOnce(makeSubscription({ status: 'active' }))
        .mockResolvedValue(makeSubscription({ status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValueOnce(false).mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus.mock.calls.map((call) => call.slice(2) as unknown)).toEqual([
        ['v1', 'active'], ['v2', 'past_due'],
      ]);
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('stops when another webhook has canceled the subscription before the write', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', makeSubscription()));
      mockFindSubscription
        .mockResolvedValueOnce(makeStored())
        .mockResolvedValue(makeStored({ status: 'canceled', version: 'v2' }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledTimes(1);
      expectIgnored('customer.subscription.updated');
    });

    it.each(['customer.subscription.updated', 'customer.subscription.deleted'])('fails %s for a retry after three rounds', async (eventType) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent(eventType, makeSubscription()));
      mockFindSubscription.mockResolvedValue(makeStored());

      await expect(
        billingService.handleWebhook(Buffer.from('{}'), 'sig')
      ).rejects.toMatchObject({ code: 'subscription_not_settled' });
      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledTimes(3);
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
      expect(mockMarkWebhookProcessed).not.toHaveBeenCalled();
    });

    it('checks the status again when a checkout that is already stored is retried', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'active' }));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'past_due');
      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
    });

    it('does not ask the SDK to retry Stripe requests made by a webhook', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockUpdateUserSubscription.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve.mock.calls).toEqual([
        ['sub-123', {}, { maxNetworkRetries: 0 }],
      ]);
    });

    it('leaves a completed checkout for Stripe to retry when its status cannot be read', async () => {
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', checkoutSession));
      mockStripeSubscriptionsRetrieve.mockRejectedValue(new Error('Stripe unavailable'));

      await expect(billingService.handleWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow('Stripe unavailable');

      expect(mockUpdateUserSubscription).not.toHaveBeenCalled();
      expect(mockMarkWebhookProcessed).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Stripe status mapping
  // -------------------------------------------------------------------------

  describe('stored status for each Stripe status', () => {
    const mapping: [string, string][] = [
      ['active', 'active'],
      ['trialing', 'active'],
      ['past_due', 'past_due'],
      ['unpaid', 'unpaid'],
      ['incomplete', 'unpaid'],
      ['paused', 'unpaid'],
      ['a_status_added_later', 'unpaid'],
      ['canceled', 'canceled'],
      ['incomplete_expired', 'canceled'],
    ];

    it.each(mapping)('subscription.updated stores %s as %s', async (status, expected) => {
      const subscription = makeSubscription({ status });
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', subscription));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', expected);
    });

    it.each(mapping.filter(([, expected]) => expected !== 'canceled'))(
      'checkout.session.completed stores %s as %s', async (status, expected) => {
        mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('checkout.session.completed', {
          id: 'cs_123', customer: 'cus_123', subscription: 'sub-123', metadata: { userId: TEST_USER_ID },
        }));
        mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status }));
        mockFindSubscription.mockResolvedValue(NOTHING_STORED);
        mockUpdateUserSubscription.mockResolvedValue(true);

        await billingService.handleWebhook(Buffer.from('{}'), 'sig');

        expect(mockUpdateUserSubscription).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'cus_123', 'sub-123', expected);
      }
    );

    it('logs an error for a status it does not know', async () => {
      const subscription = makeSubscription({ status: 'a_status_added_later' });
      mockStripeWebhooksConstructEvent.mockReturnValue(makeEvent('customer.subscription.updated', subscription));
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'unknown_subscription_status' }),
        expect.stringContaining('Unknown Stripe subscription status')
      );
    });

    it.each(['past_due', 'unpaid'])('invoice.paid records the paid renewal but gives no access while Stripe reports %s', async (status) => {
      mockStripeWebhooksConstructEvent.mockReturnValue(
        makeEvent('invoice.paid', makeInvoice({ billing_reason: 'subscription_cycle' }))
      );
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status }));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', status);
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).toHaveBeenCalledExactlyOnceWith(mockClient, expect.objectContaining({
        action: 'SUBSCRIPTION_RENEWED', metadata: { subscriptionId: 'sub-123', invoiceId: 'inv-123' },
      }));
    });
  });

  // -------------------------------------------------------------------------
  // handleSubscriptionUpdate
  // -------------------------------------------------------------------------

  describe('handleSubscriptionUpdate', () => {
    it('skips when userId missing', async () => {
      const subscription = makeSubscription({ metadata: {} });
      const event = makeEvent('customer.subscription.updated', subscription);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
    });

    it('skips when userId in metadata is not a valid UUID (Rule 3 — validateMetadataUserId)', async () => {
      // Non-UUID userId in metadata should be rejected
      const subscription = makeSubscription({ metadata: { userId: 'not-a-valid-uuid' } });
      const event = makeEvent('customer.subscription.updated', subscription);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata' }),
        expect.stringContaining('userId')
      );
    });

    it('proceeds when userId is a valid UUID (validateMetadataUserId passes)', async () => {
      const validUuid = '550e8400-e29b-41d4-a716-446655440000';
      const subscription = makeSubscription({ status: 'active', metadata: { userId: validUuid } });
      const event = makeEvent('customer.subscription.updated', subscription);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, validUuid, 'v1', 'active');
    });
  });

  // -------------------------------------------------------------------------
  // handleSubscriptionDelete
  // -------------------------------------------------------------------------

  describe('handleSubscriptionDelete', () => {
    it('sets status to canceled and calls auditService.log with SUBSCRIPTION_CANCELLED', async () => {
      const subscription = makeSubscription();
      const event = makeEvent('customer.subscription.deleted', subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'canceled');
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient, expect.objectContaining({ action: 'SUBSCRIPTION_CANCELLED', status: 'SUCCESS' })
      );
    });

    it('does not cancel anything and records a WEBHOOK_PROCESSING_FAILED audit when userId metadata is missing', async () => {
      const subscription = makeSubscription({ id: 'sub-orphan', metadata: {} });
      const event = makeEvent('customer.subscription.deleted', subscription);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).not.toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ action: 'SUBSCRIPTION_CANCELLED' })
      );
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: null,
          action: 'WEBHOOK_PROCESSING_FAILED',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'missing_user_metadata',
            eventType: 'customer.subscription.deleted',
            subscriptionId: 'sub-orphan',
          }),
        })
      );
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata', subscriptionId: 'sub-orphan' }),
        expect.any(String)
      );
    });
  });

  // -------------------------------------------------------------------------
  // handleInvoicePaid
  // -------------------------------------------------------------------------

  describe('handleInvoicePaid', () => {
    it('reactivates from past_due to active', async () => {
      const invoice = makeInvoice({ billing_reason: null });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
    });

    it('reactivates from trialing to active', async () => {
      const invoice = makeInvoice({ billing_reason: null });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'trialing' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
    });

    it('reactivates from unpaid to active', async () => {
      const invoice = makeInvoice({ billing_reason: null });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'unpaid' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
    });

    it('does NOT reactivate canceled subscriptions (H-3)', async () => {
      const invoice = makeInvoice({ billing_reason: null });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'canceled' }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'invoice_canceled_subscription' }),
        expect.stringContaining('canceled subscription')
      );
    });

    it('writes a new version for an already-active user, and records the renewal', async () => {
      const invoice = makeInvoice({ billing_reason: 'subscription_cycle' });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'active' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledExactlyOnceWith(mockClient, TEST_USER_ID, 'v1', 'active');
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockAuditLogWithClient).toHaveBeenCalledExactlyOnceWith(mockClient, {
        userId: TEST_USER_ID,
        action: 'SUBSCRIPTION_RENEWED',
        status: 'SUCCESS',
        metadata: { subscriptionId: 'sub-123', invoiceId: 'inv-123' },
      });
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('does not record a renewal invoice that is already in the audit log', async () => {
      const event = makeEvent('invoice.paid', makeInvoice({ billing_reason: 'subscription_cycle' }));
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockFindSubscription.mockResolvedValue(makeStored({ status: 'active' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);
      mockHasRenewalAuditLog.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockHasRenewalAuditLog).toHaveBeenCalledExactlyOnceWith(mockClient, TEST_USER_ID, 'inv-123');
      expect(mockAuditLogWithClient).not.toHaveBeenCalled();
    });

    it('resolves the subscription ID from an expanded subscription object on the invoice', async () => {
      const invoice = makeInvoice({
        parent: { subscription_details: { subscription: { id: 'sub-expanded' } } },
      });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ id: 'sub-expanded' }));
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-expanded', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve).toHaveBeenCalledWith('sub-expanded', {}, { maxNetworkRetries: 0 });
      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'active');
    });

    it('calls auditService.log with SUBSCRIPTION_RENEWED for subscription_cycle billing', async () => {
      const invoice = makeInvoice({ billing_reason: 'subscription_cycle' });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient, expect.objectContaining({ action: 'SUBSCRIPTION_RENEWED', status: 'SUCCESS' })
      );
    });

    it('skips when no subscription ID in invoice', async () => {
      const invoice = { id: 'inv-123', billing_reason: null, parent: null };
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
    });

    it('skips and logs when userId missing from subscription metadata', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ metadata: {} }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
    });

    it('skips when userId in subscription metadata is not a valid UUID (validateMetadataUserId)', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(
        makeSubscription({ metadata: { userId: 'not-a-uuid-string' } })
      );

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata' }),
        expect.stringContaining('userId')
      );
    });

    it('skips and logs when user not found', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(null);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'invoice_user_not_found' }),
        expect.stringContaining('non-existent user')
      );
    });

    it('does not call auditService.log with SUBSCRIPTION_RENEWED for non-cycle billing', async () => {
      const invoice = makeInvoice({ billing_reason: 'subscription_create' });
      const event = makeEvent('invoice.paid', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
      mockFindSubscription.mockResolvedValue(makeStored({ subscriptionId: 'sub-123', status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockAuditLogWithClient).not.toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ action: 'SUBSCRIPTION_RENEWED' })
      );
    });
  });

  // -------------------------------------------------------------------------
  // handleInvoicePaymentFailed
  // -------------------------------------------------------------------------

  describe('handleInvoicePaymentFailed', () => {
    it('sets status to past_due and calls auditService.log with PAYMENT_FAILED (L-11)', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.payment_failed', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ status: 'past_due' }));
      mockUpdateSubscriptionStatus.mockResolvedValue(true);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).toHaveBeenCalledWith(mockClient, TEST_USER_ID, 'v1', 'past_due');
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'PAYMENT_FAILED', status: 'FAILURE' })
      );
    });

    it('skips when no subscription ID in invoice', async () => {
      const invoice = { id: 'inv-123', billing_reason: null, parent: null };
      const event = makeEvent('invoice.payment_failed', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockStripeSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
    });

    it('skips when userId missing from subscription metadata', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.payment_failed', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription({ metadata: {} }));

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
    });

    it('skips when userId in subscription metadata is not a valid UUID (validateMetadataUserId)', async () => {
      const invoice = makeInvoice();
      const event = makeEvent('invoice.payment_failed', invoice);
      mockStripeWebhooksConstructEvent.mockReturnValue(event);
      mockStripeSubscriptionsRetrieve.mockResolvedValue(
        makeSubscription({ metadata: { userId: 'not-a-uuid-string' } })
      );

      await billingService.handleWebhook(Buffer.from('{}'), 'sig');

      expect(mockUpdateSubscriptionStatus).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_webhook', errorType: 'missing_user_metadata' }),
        expect.stringContaining('userId')
      );
    });
  });
});
