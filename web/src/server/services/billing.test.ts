import { describe, it, expect, beforeEach } from 'vitest';
import {
  setupBillingService,
  mockStripeCheckoutCreate,
  mockStripeBillingPortalCreate,
  mockStripeSubscriptionsRetrieve,
  mockFindUserById,
  mockLogger,
  stripeClientOptions,
  getBillingService,
  SubscriptionExistsError,
  BillingError,
  billingService,
  makeUser,
  makeSubscription,
} from '@/test/billing-service-setup';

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
  beforeEach(setupBillingService);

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

    it('throws SubscriptionExistsError when user has existing subscription', async () => {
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

    it.each(['active', 'past_due', 'unpaid'])('throws SubscriptionExistsError for %s user with existing subscription', async (subscriptionStatus) => {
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
});
