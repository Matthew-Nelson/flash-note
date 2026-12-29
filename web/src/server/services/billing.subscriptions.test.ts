import { describe, it, expect, beforeEach } from 'vitest';
import {
  setupBillingService,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
  mockFindSubscription,
  mockChangeVersionUnlessStored,
  mockUpdateUserSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
  mockMarkWebhookProcessed,
  mockAuditLog,
  mockAuditLogWithClient,
  mockLogger,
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
});
