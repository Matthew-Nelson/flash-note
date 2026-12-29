import { describe, it, expect, beforeEach } from 'vitest';
import {
  setupBillingService,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
  mockFindSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
  mockAuditLog,
  mockAuditLogWithClient,
  mockLogger,
  mockHasRenewalAuditLog,
  billingService,
  TEST_USER_ID,
  makeStored,
  makeInvoice,
  makeSubscription,
  makeEvent,
} from '@/test/billing-service-setup';

describe('BillingService', () => {
  beforeEach(setupBillingService);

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

    it('does NOT reactivate canceled subscriptions', async () => {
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
    it('sets status to past_due and calls auditService.log with PAYMENT_FAILED', async () => {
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
