import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  setupBillingService,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
  mockFindSubscription,
  mockUpdateUserSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
  mockIsWebhookProcessed,
  mockMarkWebhookProcessed,
  mockAuditLogWithClient,
  mockLogger,
  mockConfig,
  WebhookSignatureError,
  billingService,
  TEST_USER_ID,
  makeStored,
  NOTHING_STORED,
  makeInvoice,
  makeSubscription,
  makeEvent,
} from '@/test/billing-service-setup';

describe('BillingService', () => {
  beforeEach(setupBillingService);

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

    // The Stripe mock in billing-service-setup.ts stubs constructEvent for wiring tests.
    // These two delegate to the real SDK verifier so the signature check itself runs.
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

    it('logs warn and completes successfully for unknown event types', async () => {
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
});
