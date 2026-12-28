# Stripe Integration Reference

**Last Updated:** 2026-12-28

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
- Webhook idempotency: an event is recorded in `processed_webhook_events` only after its handler succeeds, so Stripe's retry finishes an attempt that failed or stopped partway (see [Repeated deliveries](#repeated-deliveries))
- Raw body parsing for webhook signature verification (`POST` in `web/src/app/api/webhooks/stripe/route.ts`)
- Price validation (`checkoutSchema` in `web/src/actions/billing.ts` validates against `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_ANNUAL`)
- Structured logging for webhook processing failures
- Subscription gate for note generation: `checkSubscriptionAccess` (`web/src/server/services/subscription.ts`), called from `generateNoteAction` in `web/src/actions/notes.ts`. Allows an active subscription or an unexpired trial, falls back to the organization's subscription, and otherwise denies with `trial_expired`, `subscription_required`, or `clinic_subscription_expired`
- One subscription at a time: `createCheckoutSession` refuses a user who has a subscription that has not ended. A canceled customer can subscribe again and keeps the same Stripe customer. If the stored status is not `canceled`, it asks Stripe before refusing, so a missed event cannot block someone for good. If Stripe does not know the stored subscription, checkout fails and `stored_subscription_missing` is logged as an error

### What each webhook does

The handlers are in `web/src/server/services/billing.ts`. Stripe can deliver events late, out of order, or at the same time, so a handler that stores a status reads the current one from Stripe instead of trusting the event. `handleSubscriptionDelete` reads nothing, because `canceled` is final.

Two handlers for one customer can overlap, so an older answer from Stripe could replace a newer one. To prevent that, each handler:

1. Reads the user's subscription and `updated_at`, which serves as the version of the row (`findSubscription` in `web/src/server/dal/users.ts`).
2. Reads Stripe.
3. Stores the status only if the row still has that version. The write always changes the version, even if the status stays the same.
4. If the row has changed, starts again. After three rounds it fails the webhook, so that Stripe sends it again.

An event for a subscription that the user does not have changes only the version (`changeVersionUnlessStored`). Without that, a checkout that read Stripe just before the event could still store the older status. Any other update of the user, such as a sign-in, also changes the version and costs one more round.

A checkout that keeps the stored subscription instead of the new one also checks the version before it finishes, and starts again if it has changed. Events for the new subscription are ignored while it is not stored, so nothing would correct that decision later. Nothing needs checking when the subscription of an event or a checkout is already `canceled`, because that is final.

This works only if every update of `users` that changes the subscription also sets `updated_at` to a new value. `updated_at` is read as text, because a JavaScript `Date` drops the microseconds.

Limits of this approach:

- **It covers one live subscription per customer.** If a customer has two and one is kept, the other is not picked up when the kept one ends, and its events are ignored. When `duplicate_subscription` is logged, an operator has to cancel the subscription that was not kept: the log has both IDs and `keptSubscriptionId`. The same pair can be logged more than once, because the line is written before the change is committed and a retry can log it again. If the lines disagree, the latest one is right. [#238](https://github.com/Matthew-Nelson/flash-note/issues/238) tracks preventing this.
- **It assumes that Stripe is up to date.** A read made after an event arrives has to show at least the state that the event reports.
- **Updates during the Stripe reads can use up the three rounds.** A round is lost if the user row changes between the handler's first read of it and its write. Other events for the same customer count, and so do unrelated updates such as sign-ins, so slow answers from Stripe make it more likely. That is safe, because Stripe sends the event again, but it is logged as `webhook_handler_failed` and access can be delayed until then.

| Handler | Stripe reads in one round | Most reads |
|---|---|---|
| `handleCheckoutComplete` | 1. 2 if the user has another subscription that is not stored as `canceled`. 0 if this one is already stored as `canceled` | 6 |
| `handleSubscriptionUpdate` | 1. 0 if the event does not apply | 3 |
| `handleInvoicePaid`, `handleInvoicePaymentFailed` | 2: one for the user ID and, after reading the row, one for the status. 1 if the event does not apply | 4 |
| `handleSubscriptionDelete` | 0 | 0 |

No database connection is held during a Stripe request, so slow answers cannot use up the connection pool. A request times out after 10 seconds without any network activity, so one that sends data slowly can take longer. At 10 seconds each, the most reads take about 60 seconds for a checkout, 30 seconds for `customer.subscription.updated`, and 40 seconds for the invoice events, plus any wait for the database. Webhook requests set `maxNetworkRetries` to 0, but the SDK still retries once if the connection is closed. If a request fails, the webhook fails and Stripe sends it again.

`toStoredStatus` maps the status:

| Stripe status | Stored status | Subscription gives access |
|---|---|---|
| `active`, `trialing` | `active` | Yes |
| `past_due` | `past_due` | No |
| `unpaid`, `incomplete`, `paused`, or unknown (also logged as an error) | `unpaid` | No |
| `canceled`, `incomplete_expired` | `canceled` | No; a new checkout is allowed |

| Event | Handler | Effect |
|---|---|---|
| `checkout.session.completed` | `handleCheckoutComplete` | Stores the customer ID, subscription ID, and status, and writes `SUBSCRIPTION_CREATED`. Ignored if the subscription has already ended. If the user has a different subscription that has not ended in Stripe, `duplicate_subscription` is logged as an error, so an operator can cancel or refund one. The new one replaces it only if the new one gives access and the stored one does not. A stored subscription that Stripe does not know counts as ended. If the user does not exist, it logs `checkout_not_applied` as an error |
| `customer.subscription.updated` | `handleSubscriptionUpdate` | Stores the status |
| `customer.subscription.deleted` | `handleSubscriptionDelete` | Stores `canceled` and keeps the subscription ID |
| `invoice.paid` | `handleInvoicePaid` | Stores the status. Records a paid renewal invoice (see [Renewal records](#renewal-records)). For a canceled subscription it changes nothing and writes `WEBHOOK_PROCESSING_FAILED` |
| `invoice.payment_failed` | `handleInvoicePaymentFailed` | Stores the status and always writes `PAYMENT_FAILED`. It does not send an email |

Whichever event first stores `canceled` writes `SUBSCRIPTION_CANCELLED`, in the same transaction. It is not written for an old subscription that ended in Stripe if a checkout replaces it before its delete event is handled: the late event no longer matches the stored ID and is only logged as ignored.

Only `checkout.session.completed` can change which subscription a user has. The other events apply only to the stored subscription ID and never move it out of `canceled` (`storeStatus`). Events that do not apply are logged as `subscription_event_ignored` warnings; a few are normal for a new subscription, whose other events can arrive before checkout completes.

### Renewal records

`invoice.paid` writes `SUBSCRIPTION_RENEWED` once for each paid invoice whose `billing_reason` is `subscription_cycle`, which Stripe sets when a subscription moves into a new period. It is written whether the subscription was already `active` or had lapsed, and also when the status stays `past_due` because another invoice is open. An invoice that was marked as paid outside Stripe, or that had nothing to charge, is also paid and is recorded. Invoices with any other `billing_reason` are not recorded: the first one (`subscription_create`) is covered by `SUBSCRIPTION_CREATED`.

The row is written in the transaction that stores the status, and `metadata` holds only `subscriptionId` and `invoiceId`. Before inserting, the handler looks for a row with the same user and invoice. The status update locks the user's row first, so two deliveries cannot both insert.

A paid renewal gets no `SUBSCRIPTION_RENEWED` row when the event does not apply:

- The subscription is already stored as `canceled`. `WEBHOOK_PROCESSING_FAILED` with the invoice ID is written instead.
- The user has a different subscription stored, for example a duplicate one, or none. Only a `subscription_event_ignored` warning is logged.
- The user does not exist. `WEBHOOK_PROCESSING_FAILED` is written if the database accepts it.
- The subscription's `metadata.userId` is missing or malformed. An error is logged and `WEBHOOK_PROCESSING_FAILED` is written without a user.

### Repeated deliveries

`handleWebhook` skips an event that is already in `processed_webhook_events`, without reading Stripe. Otherwise it runs the handler and then records the event. If the lookup, the handler, or the recording fails, it logs `webhook_handler_failed` and Stripe gets a 500 and sends the event again. If only the recording failed, the retry repeats work that was done, which is safe. It also gives audit rows that are written outside a transaction a second chance, because their own failures are only logged.

A handler can therefore run more than once for one event: after a failure, after the process stopped, or while another attempt is still running. The status stays right because a run can store only an answer that it read from Stripe after the last change to the row. An old attempt that continues after its retry finds that the row has changed and asks Stripe again. Audit rows can repeat:

| Audit row | Can it repeat for one event? |
|---|---|
| `SUBSCRIPTION_CANCELLED` | No. It is written in the transaction that changes the status to `canceled`, which is final |
| `SUBSCRIPTION_CREATED` | Not while the subscription stays stored, because it is written in the transaction that stores it. It repeats if another checkout replaced the subscription and the retry then puts it back |
| `SUBSCRIPTION_RENEWED` | No. There is one row for each invoice, also if another event reports the same invoice (see [Renewal records](#renewal-records)) |
| `PAYMENT_FAILED` | Yes, once for each run that reaches the end. The rows have the same `invoiceId` |
| `WEBHOOK_PROCESSING_FAILED` | Yes, once for each run that finds the problem. A retry of `invoice.paid` can also write one if the subscription was canceled after an earlier attempt stored the payment |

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
   - Events are recorded after they are handled, and handlers are safe to repeat (see [Repeated deliveries](#repeated-deliveries))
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

1. **Retries rely on Stripe** - A failed or interrupted event is handled only if Stripe sends it again. Once Stripe stops retrying, someone has to resend it from the Stripe Dashboard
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
