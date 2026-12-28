import 'server-only';

import Stripe from 'stripe';
import { z } from 'zod';

import { hasRenewalAuditLog } from '@/server/dal/audit-logs';
import { config } from '@/server/db/config';
import { logger } from '@/server/lib/logger';
import {
  changeVersionUnlessStored,
  findSubscription,
  findUserById,
  updateUserSubscription,
  updateSubscriptionStatus,
  withBillingTransaction,
} from '@/server/dal/users';
import type { StoredSubscription } from '@/server/dal/users';
import { isWebhookProcessed, markWebhookProcessed } from '@/server/dal/webhooks';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';
import type { SubscriptionStatus } from '@/server/types';

// ---------------------------------------------------------------------------
// Typed billing errors — use instanceof in callers, never string matching
// ---------------------------------------------------------------------------

/**
 * Thrown when Stripe webhook signature verification fails.
 * Route handler catches this and returns 400 (tells Stripe not to retry).
 */
export class WebhookSignatureError extends Error {
  constructor() {
    super('Webhook signature verification failed');
    this.name = 'WebhookSignatureError';
  }
}

/**
 * Thrown when a user attempts to create a checkout session but already has
 * an active subscription. Action catches this and returns 'subscription_exists'.
 */
export class SubscriptionExistsError extends Error {
  constructor() {
    super('User already has an active subscription');
    this.name = 'SubscriptionExistsError';
  }
}

/**
 * General billing error for unexpected failures.
 * Carries a machine-readable code for structured logging.
 */
export class BillingError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BillingError';
    this.code = code;
  }
}

/**
 * Map Stripe's status to the one we store. Only 'active' gives access, so anything
 * unrecognized is stored as 'unpaid': no access, but a later event can restore it.
 */
function toStoredStatus(subscription: Stripe.Subscription): SubscriptionStatus {
  switch (subscription.status) {
    // A Stripe trial counts as active. Our own 'trialing' is the signup trial, which
    // ends at trial_ends_at and may already be over.
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
      return 'past_due';
    // Not paid for yet, but still able to become active in Stripe.
    case 'incomplete':
    case 'paused':
    case 'unpaid':
      return 'unpaid';
    // Ended for good, so the customer needs a new checkout.
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    default:
      logger.error({ source: 'billing_webhook', errorType: 'unknown_subscription_status', subscriptionId: subscription.id, status: subscription.status }, 'Unknown Stripe subscription status received');
      return 'unpaid';
  }
}

const STRIPE_TIMEOUT_MS = 10_000;
const MAX_ROUNDS = 3;

/** True when Stripe has no object with the requested ID, for example a test-mode ID in live mode. */
function isMissingInStripe(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'resource_missing';
}

// ---------------------------------------------------------------------------
// Billing service
// ---------------------------------------------------------------------------

class BillingService {
  private stripe: Stripe;

  constructor() {
    const key = config.STRIPE_SECRET_KEY;
    if (!key) throw new BillingError('missing_stripe_key', 'STRIPE_SECRET_KEY not configured');
    this.stripe = new Stripe(key, {
      // IMPORTANT: Pin API version to match Dashboard webhook endpoint (cannot be changed after creation)
      // SDK types expect a newer version but our webhook is locked to 2025-12-15.clover
      // @ts-expect-error stripe-version-2025-12-15 — webhook locked to this version
      apiVersion: '2025-12-15.clover',
      timeout: STRIPE_TIMEOUT_MS,
    });
  }

  /**
   * Read a subscription during a webhook. We ask for no retries, because Stripe waits
   * for our response and sends a failed webhook again.
   */
  private readSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.retrieve(subscriptionId, {}, { maxNetworkRetries: 0 });
  }

  private async readStatus(subscriptionId: string): Promise<SubscriptionStatus> {
    return toStoredStatus(await this.readSubscription(subscriptionId));
  }

  /**
   * Store a status, and the audit rows that go with it, if `stored` is still current.
   * `renewalInvoiceId` is set when a renewal invoice was paid.
   */
  private writeStatus(
    userId: string,
    subscriptionId: string,
    stored: StoredSubscription,
    status: SubscriptionStatus,
    renewalInvoiceId?: string
  ): Promise<boolean> {
    return withBillingTransaction(async (client) => {
      const applied = await updateSubscriptionStatus(client, userId, stored.version, status);
      if (!applied) return false;
      if (status === 'canceled' && stored.status !== 'canceled') {
        await auditService.logWithClient(client, {
          userId,
          action: AuditAction.SUBSCRIPTION_CANCELLED,
          status: 'SUCCESS',
          metadata: { subscriptionId },
        });
      }
      // The update above locks the user's row until commit, so another delivery for this
      // invoice cannot add its row between this check and the insert.
      if (renewalInvoiceId && !(await hasRenewalAuditLog(client, userId, renewalInvoiceId))) {
        await auditService.logWithClient(client, {
          userId,
          action: AuditAction.SUBSCRIPTION_RENEWED,
          status: 'SUCCESS',
          metadata: { subscriptionId, invoiceId: renewalInvoiceId },
        });
      }
      return true;
    });
  }

  /**
   * Store the current status of a subscription, or report why it does not apply.
   *
   * Webhooks for one customer can overlap, so an older answer from Stripe could replace a
   * newer one. To prevent that, read the row before Stripe, and write only if the row has
   * not changed since. Every call changes the row's version, even if the status stays the
   * same, so that a webhook that asked Stripe earlier has to ask again. The exception is a
   * stored subscription that is already canceled, because that is final.
   */
  private async storeStatus(
    userId: string,
    subscriptionId: string,
    readStatus: () => Promise<SubscriptionStatus>,
    renewalInvoiceId?: string
  ): Promise<'stored' | 'user_not_found' | 'other_subscription' | 'already_canceled'> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const stored = await findSubscription(userId);
      if (!stored) return 'user_not_found';
      if (stored.subscriptionId !== subscriptionId) {
        if (await changeVersionUnlessStored(userId, subscriptionId)) return 'other_subscription';
        continue;
      }
      // Final in Stripe, so no webhook can be about to store anything else for it.
      if (stored.status === 'canceled') return 'already_canceled';

      const status = await readStatus();
      if (await this.writeStatus(userId, subscriptionId, stored, status, renewalInvoiceId)) return 'stored';
    }
    throw new BillingError('subscription_not_settled', 'User kept changing while a subscription was read');
  }

  /**
   * Validate that metadata.userId is a valid UUID string.
   * Rule 3: validate external data (webhook metadata) at runtime after signature verification.
   * Returns the validated userId string, or null if invalid/missing.
   */
  private validateMetadataUserId(
    userId: unknown,
    eventType: string,
    context: Record<string, unknown>
  ): string | null {
    if (typeof userId !== 'string') {
      this.logMissingUserIdError(eventType, context);
      return null;
    }
    const parsed = z.guid().safeParse(userId);
    if (!parsed.success) {
      this.logMissingUserIdError(eventType, { ...context, invalidUserId: '[REDACTED]' });
      return null;
    }
    return parsed.data;
  }

  /**
   * Create a Stripe checkout session.
   * Returns the checkout URL for client-side redirect.
   *
   * H-2 guard: blocks checkout if user already has a subscription that has not ended.
   */
  async createCheckoutSession(
    userId: string,
    email: string,
    priceId: string
  ): Promise<string> {
    const user = await findUserById(userId);
    if (!user) throw new BillingError('user_not_found', 'User not found');

    // H-2 guard: Block checkout if user already has a Stripe subscription.
    // Checking subscriptionId (not just 'active' status) prevents duplicate
    // subscriptions for users in 'past_due' or 'unpaid' states who already
    // have a billing relationship with Stripe. A canceled subscription has ended
    // in Stripe and cannot be resumed, so a new checkout is the only way back.
    if (user.subscriptionId && user.subscriptionStatus !== 'canceled') {
      // Confirm with Stripe before refusing: if the event that ended the subscription
      // never reached us, the customer would otherwise be blocked for good.
      let subscription: Stripe.Subscription;
      try {
        subscription = await this.stripe.subscriptions.retrieve(user.subscriptionId);
      } catch (error) {
        // Still refused: this points to wrong data or a wrong key, not an ended subscription.
        if (isMissingInStripe(error)) {
          logger.error({ source: 'billing_checkout', errorType: 'stored_subscription_missing', userId, subscriptionId: user.subscriptionId }, 'Stored subscription does not exist in Stripe');
        }
        throw error;
      }
      if (toStoredStatus(subscription) !== 'canceled') throw new SubscriptionExistsError();
    }

    // Reuse existing Stripe customer to avoid orphaned Customer records
    const customerParam: { customer: string } | { customer_email: string } =
      user.stripeCustomerId
        ? { customer: user.stripeCustomerId }
        : { customer_email: email };

    const session = await this.stripe.checkout.sessions.create({
      ...customerParam,
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${config.WEB_URL}/dashboard?success=true&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.WEB_URL}/pricing?canceled=true`,
      allow_promotion_codes: true,
      metadata: { userId },
      subscription_data: {
        metadata: { userId },
      },
    });

    if (!session.url) {
      throw new BillingError('billing_error', 'Failed to create checkout session');
    }

    return session.url;
  }

  /**
   * Create a Stripe customer portal session.
   * Returns the portal URL for client-side redirect.
   */
  async createPortalSession(userId: string): Promise<string> {
    const user = await findUserById(userId);
    if (!user?.stripeCustomerId) {
      throw new BillingError('billing_error', 'No billing account found');
    }

    const session = await this.stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${config.WEB_URL}/dashboard`,
    });

    return session.url;
  }

  /**
   * Handle an incoming Stripe webhook event.
   *
   * CRITICAL: body must be the raw request bytes (not parsed/modified).
   * Stripe signs the raw bytes — any transformation breaks verification.
   */
  async handleWebhook(body: Buffer, signature: string): Promise<void> {
    const webhookSecret = config.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new BillingError('missing_webhook_secret', 'STRIPE_WEBHOOK_SECRET not configured');
    }

    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(
        body,
        signature,
        webhookSecret
      );
    } catch {
      throw new WebhookSignatureError();
    }

    // Marked only once handled, so that Stripe's retry can finish an attempt that stopped
    // partway. This means a handler can run more than once for the same event, even at the
    // same time, and has to reach the same status each time.
    try {
      if (await isWebhookProcessed(event.id)) {
        logger.info({ source: 'billing_webhook', eventId: event.id }, 'Skipping duplicate webhook event');
        return;
      }

      switch (event.type) {
        case 'checkout.session.completed': {
          await this.handleCheckoutComplete(event.data.object);
          break;
        }

        case 'customer.subscription.updated': {
          await this.handleSubscriptionUpdate(event.data.object);
          break;
        }

        case 'customer.subscription.deleted': {
          await this.handleSubscriptionDelete(event.data.object);
          break;
        }

        case 'invoice.paid': {
          await this.handleInvoicePaid(event.data.object);
          break;
        }

        case 'invoice.payment_failed': {
          await this.handleInvoicePaymentFailed(event.data.object);
          break;
        }

        default: {
          logger.warn({ source: 'billing_webhook', eventType: event.type, eventId: event.id }, 'Unhandled Stripe webhook event type');
          break;
        }
      }

      // If this fails, Stripe retries an event that was handled. That is safe, and it gives
      // audit rows written outside a transaction a second chance if the database was down.
      await markWebhookProcessed(event.id, event.type);
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'billing_webhook', errorType: 'webhook_handler_failed', eventType: event.type, eventId: event.id }, 'Webhook handler failed');

      // Re-throw so Stripe receives 500 and schedules a retry
      throw error;
    }
  }

  private async handleCheckoutComplete(session: Stripe.Checkout.Session): Promise<void> {
    const userId = this.validateMetadataUserId(
      session.metadata?.userId,
      'checkout.session.completed',
      { sessionId: session.id }
    );
    if (!userId) return;

    // Rule 3: Validate external data at runtime — session.customer and
    // session.subscription can be null or expanded objects.
    const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
    const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
    if (!customerId || !subscriptionId) {
      logger.error({ source: 'billing_webhook', errorType: 'missing_checkout_ids', sessionId: session.id, hasCustomer: !!session.customer, hasSubscription: !!session.subscription }, 'checkout.session.completed missing customer or subscription ID');
      return;
    }

    // Same approach as storeStatus: act only on a row that has not changed since it was read.
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const stored = await findSubscription(userId);
      if (!stored) {
        // Error level: this can be a payment from someone whose account no longer exists.
        logger.error({ source: 'billing_webhook', errorType: 'checkout_not_applied', userId, subscriptionId, sessionId: session.id }, 'checkout.session.completed received for non-existent user');
        return;
      }

      // An earlier attempt can have stored this subscription already.
      const alreadyStored = stored.subscriptionId === subscriptionId;
      if (alreadyStored && stored.status === 'canceled') return;

      // Events that arrived before this one were ignored because the ID was not
      // stored yet, so ask Stripe whether the subscription has since ended or lapsed.
      const status = await this.readStatus(subscriptionId);

      if (alreadyStored) {
        if (await this.writeStatus(userId, subscriptionId, stored, status)) return;
        continue;
      }

      // Final whatever the row says, so there is no need to check the version.
      if (status === 'canceled') {
        this.logIgnoredEvent('checkout.session.completed', userId, subscriptionId);
        return;
      }

      let isDuplicate = false;
      let replace = true;
      if (stored.subscriptionId && stored.status !== 'canceled') {
        const storedStatus = await this.readReplacedStatus(userId, stored.subscriptionId);
        isDuplicate = storedStatus !== 'canceled';
        replace = !isDuplicate || (status === 'active' && storedStatus !== 'active');
      }

      const logDuplicate = (keptSubscriptionId: string | null) => {
        logger.error({ source: 'billing_webhook', errorType: 'duplicate_subscription', userId, subscriptionId, storedSubscriptionId: stored.subscriptionId, keptSubscriptionId, sessionId: session.id }, 'Customer has two subscriptions that have not ended');
      };

      if (replace) {
        const applied = await withBillingTransaction(async (client) => {
          const updated = await updateUserSubscription(client, userId, stored.version, customerId, subscriptionId, status);
          if (updated) {
            await auditService.logWithClient(client, {
              userId,
              action: AuditAction.SUBSCRIPTION_CREATED,
              status: 'SUCCESS',
              metadata: { subscriptionId, customerId },
            });
            // Before the commit: once the new subscription is stored, a retry no longer
            // sees the old one. If the commit fails, the retry decides and logs again.
            if (isDuplicate) logDuplicate(subscriptionId);
          }
          return updated;
        });
        if (applied) return;
      } else {
        // Events for the new subscription are ignored while it is not stored, so nothing
        // would correct this decision later. Decide again if one arrived meanwhile.
        const current = await findSubscription(userId);
        if (current?.version === stored.version) {
          logDuplicate(stored.subscriptionId);
          return;
        }
      }
    }
    throw new BillingError('subscription_not_settled', 'User kept changing while a checkout was handled');
  }

  /**
   * Status of the subscription that a completed checkout would replace. One that does
   * not exist in Stripe counts as ended, or the paid checkout would fail on every retry.
   */
  private async readReplacedStatus(userId: string, subscriptionId: string): Promise<SubscriptionStatus> {
    try {
      return await this.readStatus(subscriptionId);
    } catch (error) {
      if (!isMissingInStripe(error)) throw error;
      logger.warn({ source: 'billing_webhook', errorType: 'stored_subscription_missing', userId, subscriptionId }, 'Replacing a stored subscription that does not exist in Stripe');
      return 'canceled';
    }
  }

  private async handleSubscriptionUpdate(subscription: Stripe.Subscription): Promise<void> {
    const userId = this.validateMetadataUserId(
      subscription.metadata.userId,
      'customer.subscription.updated',
      { subscriptionId: subscription.id }
    );
    if (!userId) return;

    // Stripe does not deliver events in order, so an older event could lock out a
    // customer who has since paid. Use the current status, not the event's.
    const result = await this.storeStatus(userId, subscription.id, () => this.readStatus(subscription.id));
    if (result !== 'stored') this.logIgnoredEvent('customer.subscription.updated', userId, subscription.id);
  }

  private async handleSubscriptionDelete(subscription: Stripe.Subscription): Promise<void> {
    const userId = this.validateMetadataUserId(
      subscription.metadata.userId,
      'customer.subscription.deleted',
      { subscriptionId: subscription.id }
    );
    if (!userId) return;

    // No need to ask Stripe: canceled is final.
    const result = await this.storeStatus(userId, subscription.id, () => Promise.resolve('canceled'));
    if (result !== 'stored') this.logIgnoredEvent('customer.subscription.deleted', userId, subscription.id);
  }

  private async handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
    const subscriptionId = this.getSubscriptionIdFromInvoice(invoice);
    if (!subscriptionId) {
      return;
    }

    // Only for the userId, which the invoice does not carry. The status has to be read
    // again after the user row.
    const subscription = await this.readSubscription(subscriptionId);
    const userId = this.validateMetadataUserId(
      subscription.metadata.userId,
      'invoice.paid',
      { subscriptionId: subscription.id, invoiceId: invoice.id }
    );
    if (!userId) return;

    // A renewal is a payment for a new period. The first payment is not one:
    // checkout.session.completed records that.
    const renewalInvoiceId = invoice.billing_reason === 'subscription_cycle' ? invoice.id : undefined;

    // One paid invoice does not mean the subscription is paid up: another can be open.
    // H-3: this never reactivates a canceled subscription, which needs a new checkout.
    const result = await this.storeStatus(userId, subscription.id, () => this.readStatus(subscription.id), renewalInvoiceId);

    if (result === 'user_not_found') {
      logger.error({ source: 'billing_webhook', errorType: 'invoice_user_not_found', customerId: subscription.customer, subscriptionId: subscription.id, invoiceId: invoice.id }, 'invoice.paid received for non-existent user');
      await auditService.log({
        userId,
        action: AuditAction.WEBHOOK_PROCESSING_FAILED,
        status: 'FAILURE',
        metadata: {
          reason: 'user_not_found',
          eventType: 'invoice.paid',
          subscriptionId: subscription.id,
          invoiceId: invoice.id,
        },
      });
      return;
    }

    if (result === 'other_subscription') {
      this.logIgnoredEvent('invoice.paid', userId, subscription.id);
      return;
    }

    if (result === 'already_canceled') {
      logger.error({ source: 'billing_webhook', errorType: 'invoice_canceled_subscription', subscriptionId: subscription.id, invoiceId: invoice.id }, 'invoice.paid received for canceled subscription');
      await auditService.log({
        userId,
        action: AuditAction.WEBHOOK_PROCESSING_FAILED,
        status: 'FAILURE',
        metadata: {
          reason: 'invoice_paid_canceled_subscription',
          eventType: 'invoice.paid',
          subscriptionId: subscription.id,
          invoiceId: invoice.id,
        },
      });
    }
  }

  private async handleInvoicePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
    const subscriptionId = this.getSubscriptionIdFromInvoice(invoice);
    if (!subscriptionId) {
      return;
    }

    const subscription = await this.readSubscription(subscriptionId);
    const userId = this.validateMetadataUserId(
      subscription.metadata.userId,
      'invoice.payment_failed',
      { subscriptionId: subscription.id, invoiceId: invoice.id }
    );
    if (!userId) return;

    // Not always 'past_due': a late event can describe a payment that has since succeeded.
    const result = await this.storeStatus(userId, subscription.id, () => this.readStatus(subscription.id));
    if (result !== 'stored') this.logIgnoredEvent('invoice.payment_failed', userId, subscription.id);

    // Recorded even when the status stays the same: the payment itself did fail.
    await auditService.log({
      userId,
      action: AuditAction.PAYMENT_FAILED,
      status: 'FAILURE',
      metadata: {
        subscriptionId: subscription.id,
        invoiceId: invoice.id,
        reason: 'payment_failed',
      },
    });
  }

  /**
   * Extract subscription ID from invoice.
   * In API version 2025-12-15.clover, subscription is nested in parent.subscription_details.
   */
  private getSubscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
    // In API version 2025-12-15.clover, subscription is nested in parent.subscription_details.
    // The Stripe SDK types (pinned to the newer API) don't expose parent.subscription_details
    // on the Invoice type yet — use a typed intermediary to avoid unsafe `any` access.
    interface InvoiceWithParent {
      parent?: {
        subscription_details?: {
          subscription?: string | { id: string } | null;
        } | null;
      } | null;
    }
    const invoiceWithParent = invoice as unknown as InvoiceWithParent;
    const sub = invoiceWithParent.parent?.subscription_details?.subscription;
    if (!sub) return null;
    if (typeof sub === 'string') return sub;
    return sub.id;
  }

  /**
   * Log an event that did not change the user's subscription. Expected when Stripe
   * delivers events late or before checkout completes; worth checking if it repeats.
   */
  private logIgnoredEvent(eventType: string, userId: string, subscriptionId: string): void {
    logger.warn({ source: 'billing_webhook', errorType: 'subscription_event_ignored', eventType, userId, subscriptionId }, 'Webhook did not apply to the current subscription');
  }

  /**
   * Log missing or invalid userId in webhook metadata.
   * This happens when a subscription wasn't created through our checkout flow
   * (e.g., created manually in Stripe Dashboard) or when metadata.userId is malformed.
   */
  private logMissingUserIdError(
    eventType: string,
    context: Record<string, unknown>
  ): void {
    logger.error({ source: 'billing_webhook', errorType: 'missing_user_metadata', eventType, ...context }, 'Webhook missing or invalid userId in metadata');

    // Fire-and-forget — auditService.log swallows errors internally (never rejects).
    void auditService.log({
      userId: null,
      action: AuditAction.WEBHOOK_PROCESSING_FAILED,
      status: 'FAILURE',
      metadata: {
        reason: 'missing_user_metadata',
        eventType,
        subscriptionId: context['subscriptionId'],
        sessionId: context['sessionId'],
        invoiceId: context['invoiceId'],
      },
    });
  }
}

// Lazy singleton — deferred to first use so the module can be imported in
// dev/test environments where STRIPE_SECRET_KEY is absent (config makes it
// optional outside production). Eager `new BillingService()` would throw at
// import time and crash the process.
let _billingService: BillingService | null = null;

export function getBillingService(): BillingService {
  if (!_billingService) {
    _billingService = new BillingService();
  }
  return _billingService;
}
