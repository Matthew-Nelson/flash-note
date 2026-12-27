# Stripe Integration Reference

**Last Updated:** 2026-12-27

Reference documentation for the Stripe payment integration — architecture, dashboard config, test cards, and security notes.

> See [GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) for task status and the [launch checklist](./LAUNCH_CHECKLIST.md#payments) for payment release gates.

---

## What's Implemented

- Checkout session creation with subscription mode
- Customer billing portal sessions
- Webhook signature verification + handlers for five events (see [What each webhook does](#what-each-webhook-does))
- User metadata propagation (userId in subscription metadata)
- Audit logging for subscription events
- Promotion codes support (`allow_promotion_codes: true`)
- Webhook idempotency (database-backed, atomic INSERT); the idempotency row is deleted and the error rethrown when a handler fails, so Stripe's retry is processed (`handleWebhook` in `web/src/server/services/billing.ts`)
- Raw body parsing for webhook signature verification (`POST` in `web/src/app/api/webhooks/stripe/route.ts`)
- Price validation (`checkoutSchema` in `web/src/actions/billing.ts` validates against `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_ANNUAL`)
- Structured logging for webhook processing failures
- Subscription gate for note generation: `checkSubscriptionAccess` (`web/src/server/services/subscription.ts`), called from `generateNoteAction` in `web/src/actions/notes.ts`. Allows an active subscription or an unexpired trial, falls back to the organization's subscription, and otherwise denies with `trial_expired`, `subscription_required`, or `clinic_subscription_expired`
- One subscription at a time: `createCheckoutSession` refuses a user who has a subscription that has not ended. A canceled customer can subscribe again and keeps the same Stripe customer. If the stored status is not `canceled`, it asks Stripe before refusing, so a missed event cannot block someone for good

### What each webhook does

The handlers are in `web/src/server/services/billing.ts`. Stripe can deliver events late or out of order, so a handler that stores a status reads the current one from Stripe instead of trusting the event. `handleSubscriptionDelete` always stores `canceled`, and `handleInvoicePaid` stores nothing when the row is already `active` or `canceled`.

Each handler does this inside `withBillingLock` (`web/src/server/dal/users.ts`), which handles one webhook per user at a time, so an older answer from Stripe cannot overwrite a newer one. The lock holds a database connection during the Stripe request, which times out after 10 seconds without a response and is not retried. If it fails, the webhook fails and Stripe sends it again. Sign-in does not wait for this lock.

`toStoredStatus` maps the status:

| Stripe status | Stored status | Subscription gives access |
|---|---|---|
| `active`, `trialing` | `active` | Yes |
| `past_due` | `past_due` | No |
| `unpaid`, `incomplete`, `paused`, or unknown (also logged as an error) | `unpaid` | No |
| `canceled`, `incomplete_expired` | `canceled` | No; a new checkout is allowed |

| Event | Handler | Effect |
|---|---|---|
| `checkout.session.completed` | `handleCheckoutComplete` | Stores the customer ID, subscription ID, and status, and writes `SUBSCRIPTION_CREATED`. Ignored if the subscription has already ended. If the user has a different subscription that Stripe reports as paid, that one is kept and `duplicate_subscription` is logged as an error, so an operator can cancel or refund the extra one. If no user changes, it logs `checkout_not_applied` as an error |
| `customer.subscription.updated` | `handleSubscriptionUpdate` | Stores the status |
| `customer.subscription.deleted` | `handleSubscriptionDelete` | Stores `canceled`, keeps the subscription ID, and writes `SUBSCRIPTION_CANCELLED` |
| `invoice.paid` | `handleInvoicePaid` | Stores the status, unless it is already `active`. Writes `SUBSCRIPTION_RENEWED` when a renewal invoice makes it `active`. For a canceled subscription it changes nothing and writes `WEBHOOK_PROCESSING_FAILED` |
| `invoice.payment_failed` | `handleInvoicePaymentFailed` | Stores the status and always writes `PAYMENT_FAILED`. It does not send an email |

Only `checkout.session.completed` can change which subscription a user has. The other events apply only to the stored subscription ID and never move it out of `canceled` (`updateSubscriptionStatus` in `web/src/server/dal/users.ts`). Events that do not apply are logged as `subscription_event_ignored` warnings; a few are normal for a new subscription, whose other events can arrive before checkout completes.

---

## Operations

### Webhook Event Cleanup Job

**Status:** Endpoint exists; nothing schedules it.

The `processed_webhook_events` table stores event IDs to prevent duplicate processing and grows without cleanup.

- Route Handler: `POST /api/cleanup/webhook-events` (`web/src/app/api/cleanup/webhook-events/route.ts`). Requires `Authorization: Bearer <CLEANUP_SECRET>` and deletes events older than 7 days.
- DAL: `cleanupOldWebhookEvents(daysToKeep = 7)` in `web/src/server/dal/webhooks.ts`.
- Scheduling: the route's comment says it is called by Cloud Scheduler, but no scheduler is defined. A search of `infra/` and `.github/` finds only the `CLEANUP_SECRET` secret wiring (`infra/secrets.tf`, `infra/cloudrun-service.tf`). A scheduled caller still has to be created.

**Retention:** 7 days is safe (Stripe retries for up to 72 hours).

---

## Environment Variables

### Required for Production

```bash
# Stripe API Keys (get from Stripe Dashboard → Developers → API keys)
STRIPE_SECRET_KEY=sk_live_xxx  # Live secret key
STRIPE_WEBHOOK_SECRET=whsec_xxx  # From production webhook endpoint

# Allowed checkout price IDs (checkout is rejected if neither is set)
STRIPE_PRICE_MONTHLY=price_xxx
STRIPE_PRICE_ANNUAL=price_xxx

# Pricing page (client-visible price IDs passed to checkout)
NEXT_PUBLIC_STRIPE_PRICE_MONTHLY=price_xxx
NEXT_PUBLIC_STRIPE_PRICE_ANNUAL=price_xxx

# Webhook event cleanup endpoint auth
CLEANUP_SECRET=xxx
```

---

## Local Webhook Testing

Use the Stripe CLI to forward test-mode events to the dev server:

```bash
brew install stripe/stripe-cli/stripe
stripe login
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

`stripe listen` prints a signing secret (`whsec_...`). Set it as `STRIPE_WEBHOOK_SECRET` in your local env file (see `web/.env.example`) and keep the listener running while you test.

---

## Test Cards
| Card Number | Scenario |
|-------------|----------|
| 4242 4242 4242 4242 | Success |
| 4000 0000 0000 0341 | Attaches but fails on first charge attempt |
| 4000 0000 0000 9995 | Decline (insufficient funds) |
| 4000 0000 0000 0002 | Decline (generic) |

---

## Security Considerations

1. **Webhook Signature Verification** - ✅ Implemented
   - Always verify `stripe-signature` header
   - Use raw body (not parsed JSON)

2. **Metadata Integrity** - ✅ Implemented
   - userId stored in subscription metadata, not just session
   - Prevents metadata loss on subscription lifecycle events

3. **Idempotency** - ✅ Implemented
   - Database-backed with `processed_webhook_events` table
   - Atomic `INSERT ... ON CONFLICT DO NOTHING` prevents race conditions
   - Survives server restarts and works across multiple instances
   - See Operations section for cleanup job status

4. **HTTPS Only** - ✅ Required by Stripe
   - Production webhook must use HTTPS

5. **Price Validation** - ✅ Implemented
   - Zod schema validates priceId against `STRIPE_PRICE_MONTHLY` and `STRIPE_PRICE_ANNUAL`
   - Fail-closed: if neither env var is set, all checkout attempts are rejected (`allowedPriceIds` in `web/src/actions/billing.ts`)
   - Prevents arbitrary price ID attacks

6. **Error Handling** - ✅ Implemented
   - Signature failures throw `WebhookSignatureError` without the underlying error (`handleWebhook`)
   - Handler failures are logged with structured context (`webhook_handler_failed`)
   - Audit trail via `WEBHOOK_PROCESSING_FAILED` action

---

## Architecture Notes

### Webhook Flow
```
Stripe → webhook endpoint → signature verification → event routing → database update → audit log
```

### Current Limitations

1. **Retries rely on Stripe** - If a handler fails, `handleWebhook` deletes the idempotency row and rethrows so Stripe receives a 500 and redelivers. If that row deletion also fails, the event stays marked processed and will not be reprocessed (logged as `idempotency_cleanup_failed`)
2. **No dead letter queue** - Failed events are logged but not queued for manual review
3. **Single price per checkout** - UI would need update for quantity or multiple products

### Future Considerations

1. **Metered billing** - If adding usage-based pricing later
2. **Multiple subscriptions** - Current schema assumes one subscription per user
3. **Coupons/discounts** - Promotion codes enabled but no UI for applying
4. **Invoices** - No invoice download UI (available in Stripe portal)

---

## Related Documentation

- [Launch checklist](./LAUNCH_CHECKLIST.md#payments) for payment release gates, including failed-payment email
