'use server';

import { z } from 'zod';

import { refuseOverLimit, requireSession } from '@/server/lib/action-guard';
import { logger } from '@/server/lib/logger';
import { getBillingService, SubscriptionExistsError } from '@/server/services/billing';
import { checkoutRateLimit, portalRateLimit } from '@/server/lib/rate-limit';
import { config } from '@/server/db/config';
import type { ActionResult, BillingError, CheckoutError } from '@/lib/types/actions';

// Fail-closed price ID validation — computed at module load.
// If no price IDs are configured, ALL checkout attempts are rejected.
const allowedPriceIds: string[] = [
  config.STRIPE_PRICE_MONTHLY,
  config.STRIPE_PRICE_ANNUAL,
].filter((id): id is string => typeof id === 'string' && id.startsWith('price_'));

const checkoutSchema = z.object({
  priceId: z
    .string()
    .min(1)
    .refine(
      (id) => (allowedPriceIds.length === 0 ? false : allowedPriceIds.includes(id)),
      { message: 'Invalid price ID' }
    ),
});

/**
 * Create a Stripe checkout session.
 * Returns the checkout URL for client-side redirect.
 *
 * Security:
 * - Session required (email verified enforced server-side)
 * - Price ID validated against allowlist
 * - Duplicate subscription blocked (in billing service)
 */
export async function createCheckoutAction(
  formData: FormData
): Promise<ActionResult<{ checkoutUrl: string }, CheckoutError>> {
  if (config.PILOT_MODE) return { success: false, error: 'billing_disabled' };
  const auth = await requireSession();
  if (!auth.success) return auth;
  const session = auth.data;
  if (!session.emailVerified) return { success: false, error: 'email_not_verified' };

  const raw = Object.fromEntries(formData);
  const parsed = checkoutSchema.safeParse(raw);
  if (!parsed.success) return { success: false, error: 'invalid_price_id' };

  // Rate limit by userId (authenticated endpoint)
  const refusal = await refuseOverLimit(checkoutRateLimit, session.userId);
  if (refusal) return refusal;

  try {
    const checkoutUrl = await getBillingService().createCheckoutSession(
      session.userId,
      session.email,
      parsed.data.priceId
    );
    return { success: true, data: { checkoutUrl } };
  } catch (error) {
    if (error instanceof SubscriptionExistsError) {
      logger.warn({ source: 'action_checkout', errorType: 'subscription_exists', userId: session.userId }, 'Checkout refused: already subscribed');
      return { success: false, error: 'subscription_exists' };
    }
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_checkout', errorType: 'checkout_failed', userId: session.userId }, 'createCheckoutAction failed');
    return { success: false, error: 'billing_error' };
  }
}

/**
 * Create a Stripe customer portal session.
 * Returns the portal URL for client-side redirect.
 */
export async function createPortalAction(): Promise<ActionResult<{ portalUrl: string }, BillingError>> {
  if (config.PILOT_MODE) return { success: false, error: 'billing_disabled' };
  const auth = await requireSession();
  if (!auth.success) return auth;
  const session = auth.data;
  if (!session.emailVerified) return { success: false, error: 'email_not_verified' };

  const refusal = await refuseOverLimit(portalRateLimit, session.userId);
  if (refusal) return refusal;

  try {
    const portalUrl = await getBillingService().createPortalSession(session.userId);
    return { success: true, data: { portalUrl } };
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_portal', errorType: 'portal_failed', userId: session.userId }, 'createPortalAction failed');
    return { success: false, error: 'billing_error' };
  }
}
