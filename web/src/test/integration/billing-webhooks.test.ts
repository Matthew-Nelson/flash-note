import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

type StripeStatus = 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled' | 'incomplete' | 'incomplete_expired';

// Stripe's own record of each subscription, which can be ahead of the event being delivered.
const stripe = vi.hoisted(() => ({
  statuses: new Map<string, string>(),
  userId: '',
  // Lets a test hold one read after Stripe has answered but before the app sees it.
  afterRead: undefined as ((id: string) => Promise<void>) | undefined,
}));

vi.mock('stripe', () => ({
  default: class {
    checkout = {
      sessions: { create: () => Promise.resolve({ url: 'https://checkout.example.test/session' }) },
    };
    webhooks = { constructEvent: (body: Buffer): unknown => JSON.parse(body.toString()) };
    subscriptions = {
      retrieve: async (id: string) => {
        const answer = { id, status: stripe.statuses.get(id), metadata: { userId: stripe.userId } };
        await stripe.afterRead?.(id);
        return answer;
      },
    };
  },
}));

describe.skipIf(!process.env.DATABASE_URL_TEST)('billing webhooks with PostgreSQL', () => {
  let database: TestDbHandle;
  let billing: typeof import('@/server/services/billing');
  let users: typeof import('@/server/dal/users');
  let userId: string;
  let oldSub: string;
  let newSub: string;

  const store = (subscriptionId: string | null, status: string) => database.pool.query(
    'UPDATE users SET subscription_id = $2, subscription_status = $3 WHERE id = $1',
    [userId, subscriptionId, status],
  );

  const stored = async () => {
    const { rows: [row] } = await database.pool.query<{ id: string | null; status: string }>(
      'SELECT subscription_id AS id, subscription_status AS status FROM users WHERE id = $1', [userId],
    );
    return row;
  };

  const auditActions = async () => {
    const { rows } = await database.pool.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE user_id = $1 ORDER BY created_at', [userId],
    );
    return rows.map((row) => row.action);
  };

  const send = (type: string, object: unknown, eventId = `evt_${randomUUID()}`) => billing.getBillingService().handleWebhook(
    Buffer.from(JSON.stringify({ id: eventId, type, data: { object } })), 'signature',
  );
  const checkoutCompleted = (id: string, eventId?: string) => send('checkout.session.completed', {
    id: 'cs_test', customer: 'cus_test', subscription: id, metadata: { userId },
  }, eventId);
  const updated = (id: string, status: StripeStatus, eventId?: string) => send('customer.subscription.updated', {
    id, status, metadata: { userId },
  }, eventId);
  const deleted = (id: string, eventId?: string) => send('customer.subscription.deleted', {
    id, status: 'canceled', metadata: { userId },
  }, eventId);
  const invoice = (type: 'invoice.paid' | 'invoice.payment_failed', id: string, eventId?: string) => send(type, {
    id: 'in_test', billing_reason: 'subscription_cycle',
    parent: { subscription_details: { subscription: id } },
  }, eventId);
  const checkout = () => billing.getBillingService()
    .createCheckoutSession(userId, 'fictional@example.test', 'price_test');

  /** Hold the nth Stripe read. `reached` resolves once that read is waiting. */
  const holdRead = (nth: number) => {
    let reads = 0;
    let release = (): void => undefined;
    let fail = (_error: Error): void => undefined;
    let arrive = (): void => undefined;
    const released = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
    const reached = new Promise<void>((resolve) => { arrive = resolve; });
    stripe.afterRead = async () => {
      reads += 1;
      if (reads !== nth) return;
      arrive();
      await released;
    };
    return { reached, release, fail };
  };

  const stripeError = (code: string) => Object.assign(new Error('Stripe error'), { code });

  beforeAll(async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fictional');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_fictional');
    database = await (await import('@/test/db-harness')).setupTestDb();
    billing = await import('@/server/services/billing');
    users = await import('@/server/dal/users');
  });

  beforeEach(async () => {
    const { rows: [row] } = await database.pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ($1, 'unused') RETURNING id",
      [`billing-${randomUUID()}@example.test`],
    );
    if (!row) throw new Error('Expected the test user to be created');
    userId = row.id;
    oldSub = `sub_old_${randomUUID()}`;
    newSub = `sub_new_${randomUUID()}`;
    stripe.userId = userId;
    stripe.afterRead = undefined;
    stripe.statuses = new Map([[oldSub, 'canceled'], [newSub, 'active']]);
  });

  afterAll(async () => {
    await database?.cleanup();
    if (billing) await (await import('@/server/db')).db.end();
  });

  it('lets a customer subscribe again after their subscription is deleted', async () => {
    await store(oldSub, 'active');
    await deleted(oldSub);
    expect(await stored()).toEqual({ id: oldSub, status: 'canceled' });

    await expect(checkout()).resolves.toBe('https://checkout.example.test/session');
    await checkoutCompleted(newSub);

    expect(await stored()).toEqual({ id: newSub, status: 'active' });
    await expect(checkout()).rejects.toBeInstanceOf(billing.SubscriptionExistsError);
  });

  it.each(['active', 'trialing', 'past_due', 'unpaid'])('blocks a second checkout while %s', async (status) => {
    await store(oldSub, status);
    stripe.statuses.set(oldSub, status);
    await expect(checkout()).rejects.toBeInstanceOf(billing.SubscriptionExistsError);
  });

  const staleEvents: [string, () => Promise<void>][] = [
    ['subscription.deleted', () => deleted(oldSub)],
    ['subscription.updated to canceled', () => updated(oldSub, 'canceled')],
    ['subscription.updated to past_due', () => updated(oldSub, 'past_due')],
    ['subscription.updated to active', () => updated(oldSub, 'active')],
    ['invoice.paid', () => invoice('invoice.paid', oldSub)],
    ['invoice.payment_failed', () => invoice('invoice.payment_failed', oldSub)],
    ['checkout.session.completed', () => checkoutCompleted(oldSub)],
  ];

  it.each(staleEvents)('keeps the new subscription when a late %s arrives for the old one', async (_name, deliver) => {
    for (const status of ['active', 'past_due']) {
      await store(newSub, status);
      await deliver();
      expect(await stored()).toEqual({ id: newSub, status });
    }
    expect(await auditActions()).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/^SUBSCRIPTION_/),
    ]));
  });

  it.each(staleEvents)('keeps a cancelled subscription cancelled after a late %s', async (_name, deliver) => {
    await store(oldSub, 'canceled');
    await deliver();
    expect(await stored()).toEqual({ id: oldSub, status: 'canceled' });
    await expect(checkout()).resolves.toBeTruthy();
  });

  it.each([
    ['a first subscription', null, 'trialing'],
    ['a replacement subscription', 'old', 'canceled'],
  ])('gives access for %s when its other events arrive before checkout completes', async (_name, previous, status) => {
    const before = { id: previous && oldSub, status };
    await store(before.id, before.status);

    await updated(newSub, 'active');
    await invoice('invoice.paid', newSub);
    expect(await stored()).toEqual(before);
    expect(await auditActions()).toEqual([]);

    await checkoutCompleted(newSub);
    expect(await stored()).toEqual({ id: newSub, status: 'active' });
  });

  it('does not give access when a subscription was deleted before its checkout event arrived', async () => {
    stripe.statuses.set(newSub, 'canceled');
    await deleted(newSub);
    await checkoutCompleted(newSub);

    expect(await stored()).toEqual({ id: null, status: 'trialing' });
    expect(await auditActions()).toEqual([]);
  });

  it.each(['past_due', 'unpaid'])('records %s when payment had already failed before the checkout event arrived', async (status) => {
    stripe.statuses.set(newSub, status);
    await checkoutCompleted(newSub);
    expect(await stored()).toEqual({ id: newSub, status });
  });

  it('keeps access when failure events arrive after the customer has paid', async () => {
    await store(newSub, 'active');
    await invoice('invoice.payment_failed', newSub);
    await updated(newSub, 'past_due');
    expect(await stored()).toEqual({ id: newSub, status: 'active' });
  });

  it.each(['past_due', 'unpaid'])('does not give access when invoice.paid arrives while Stripe reports %s', async (status) => {
    await store(newSub, 'past_due');
    stripe.statuses.set(newSub, status);
    await invoice('invoice.paid', newSub);
    expect(await stored()).toEqual({ id: newSub, status });
  });

  describe.each([
    ['a trial user', null, 'trialing'],
    ['a returning customer', 'old', 'canceled'],
  ])('when the first payment of %s is incomplete at checkout', (_name, previous, status) => {
    beforeEach(async () => {
      await store(previous && oldSub, status);
      stripe.statuses.set(newSub, 'incomplete');
      await checkoutCompleted(newSub);
    });

    it('gives no access and blocks a second checkout while payment is pending', async () => {
      expect(await stored()).toEqual({ id: newSub, status: 'unpaid' });
      await expect(checkout()).rejects.toBeInstanceOf(billing.SubscriptionExistsError);
    });

    it.each<[string, () => Promise<void>]>([
      ['subscription.updated', () => updated(newSub, 'active')],
      ['invoice.paid', () => invoice('invoice.paid', newSub)],
    ])('gives access when %s reports the payment', async (_event, deliver) => {
      stripe.statuses.set(newSub, 'active');
      await deliver();
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('allows a new checkout after the payment expires, and a late event cannot revive it', async () => {
      stripe.statuses.set(newSub, 'incomplete_expired');
      await updated(newSub, 'incomplete_expired');
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
      await invoice('invoice.paid', newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
      await expect(checkout()).resolves.toBeTruthy();
    });

    it('allows a new checkout after the payment expires even if no event arrives', async () => {
      stripe.statuses.set(newSub, 'incomplete_expired');
      await expect(checkout()).resolves.toBeTruthy();

      const retrySub = `sub_retry_${randomUUID()}`;
      stripe.statuses.set(retrySub, 'active');
      await checkoutCompleted(retrySub);
      expect(await stored()).toEqual({ id: retrySub, status: 'active' });
    });
  });

  it('applies events for the stored subscription', async () => {
    await checkoutCompleted(newSub);
    stripe.statuses.set(newSub, 'past_due');
    await invoice('invoice.payment_failed', newSub);
    expect(await stored()).toEqual({ id: newSub, status: 'past_due' });
    await updated(newSub, 'past_due');
    stripe.statuses.set(newSub, 'active');
    await invoice('invoice.paid', newSub);
    expect(await stored()).toEqual({ id: newSub, status: 'active' });
    stripe.statuses.set(newSub, 'canceled');
    await deleted(newSub);
    expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    await expect.poll(auditActions).toEqual(expect.arrayContaining([
      'SUBSCRIPTION_CREATED', 'PAYMENT_FAILED', 'SUBSCRIPTION_RENEWED', 'SUBSCRIPTION_CANCELLED',
    ]));
  });

  describe('a late checkout for another subscription', () => {
    it.each(['active', 'past_due', 'unpaid', 'incomplete'])('does not replace a paid subscription when the late one is %s', async (status) => {
      await store(newSub, 'active');
      stripe.statuses.set(oldSub, status);

      await checkoutCompleted(oldSub);

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
      expect(await auditActions()).toEqual([]);
      stripe.statuses.set(newSub, 'canceled');
      await deleted(newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it('asks Stripe, not the stored status, whether the current subscription is paid', async () => {
      await store(newSub, 'past_due');
      stripe.statuses.set(oldSub, 'active');
      await checkoutCompleted(oldSub);
      expect((await stored())?.id).toBe(newSub);
    });

    it.each(['past_due', 'unpaid', 'incomplete'])('replaces a subscription that is %s with a paid one', async (status) => {
      await store(oldSub, 'unpaid');
      stripe.statuses.set(oldSub, status);
      await checkoutCompleted(newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it.each(['past_due', 'unpaid', 'incomplete'] as const)('keeps a past-due subscription when the late one is %s, so paying it restores access', async (status) => {
      await store(newSub, 'past_due');
      stripe.statuses.set(newSub, 'past_due');
      stripe.statuses.set(oldSub, status);
      await checkoutCompleted(oldSub);
      expect(await stored()).toEqual({ id: newSub, status: 'past_due' });

      stripe.statuses.set(newSub, 'active');
      await invoice('invoice.paid', newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('replaces a stored subscription that Stripe does not know', async () => {
      await store(oldSub, 'past_due');
      stripe.afterRead = (id) => id === oldSub ? Promise.reject(stripeError('resource_missing')) : Promise.resolve();
      await expect(checkout()).rejects.toMatchObject({ code: 'resource_missing' });
      await checkoutCompleted(newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it.each([
      ['another error for the stored subscription', 'old', 'rate_limit'],
      ['an unknown new subscription', 'new', 'resource_missing'],
    ])('fails the webhook on %s', async (_name, failing, code) => {
      await store(oldSub, 'past_due');
      const failingId = failing === 'old' ? oldSub : newSub;
      stripe.afterRead = (id) => id === failingId ? Promise.reject(stripeError(code)) : Promise.resolve();
      await expect(checkoutCompleted(newSub)).rejects.toMatchObject({ code });
      expect(await stored()).toEqual({ id: oldSub, status: 'past_due' });
    });
  });

  describe('events handled at the same time', () => {
    it.each([
      ['checkout.session.completed, first read', null, () => checkoutCompleted(newSub), 1],
      ['checkout.session.completed, second read', null, () => checkoutCompleted(newSub), 2],
      ['subscription.updated, first read', 'new', () => updated(newSub, 'active'), 1],
      ['subscription.updated, second read', 'new', () => updated(newSub, 'active'), 2],
      ['invoice.paid, first read', 'new', () => invoice('invoice.paid', newSub), 1],
      ['invoice.paid, second read', 'new', () => invoice('invoice.paid', newSub), 2],
    ] as const)('ends canceled when the subscription is deleted while %s is reading it', async (_name, id, deliver, read) => {
      await store(id && newSub, id ? 'past_due' : 'trialing');
      const held = holdRead(read);
      const first = deliver();
      await held.reached;
      stripe.statuses.set(newSub, 'canceled');
      await deleted(newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it('ends active when the first payment arrives while checkout is reading an incomplete subscription', async () => {
      stripe.statuses.set(newSub, 'incomplete');
      const held = holdRead(1);
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'active');
      await updated(newSub, 'active');
      await invoice('invoice.paid', newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it.each([1, 2])('ends active when the customer pays during read %i of invoice.payment_failed', async (read) => {
      await store(newSub, 'active');
      stripe.statuses.set(newSub, 'past_due');
      const held = holdRead(read);
      const first = invoice('invoice.payment_failed', newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'active');
      await updated(newSub, 'active');
      await invoice('invoice.paid', newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('records the cancellation when a checkout finds that its subscription just ended', async () => {
      const held = holdRead(1);
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'canceled');
      await deleted(newSub);
      held.release();
      await first;

      expect(await auditActions()).toEqual(['SUBSCRIPTION_CREATED', 'SUBSCRIPTION_CANCELLED']);
    });

    it('records one cancellation when several events report it', async () => {
      await store(newSub, 'active');
      stripe.statuses.set(newSub, 'canceled');
      await updated(newSub, 'canceled');
      await deleted(newSub);
      expect(await auditActions()).toEqual(['SUBSCRIPTION_CANCELLED']);
    });

    it('records the renewal when the payment shows up only in the second read', async () => {
      await store(newSub, 'unpaid');
      stripe.statuses.set(newSub, 'past_due');
      stripe.afterRead = () => {
        stripe.statuses.set(newSub, 'active');
        return Promise.resolve();
      };
      await invoice('invoice.paid', newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
      expect(await auditActions()).toEqual(['SUBSCRIPTION_RENEWED']);
    });

    it('stores one of two paid checkouts that complete together, and reports the other', async () => {
      stripe.statuses.set(oldSub, 'active');
      const held = holdRead(1);
      const first = checkoutCompleted(oldSub);
      await held.reached;
      await checkoutCompleted(newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
      expect(await auditActions()).toEqual(['SUBSCRIPTION_CREATED']);
    });

    it.each([
      ['checkout.session.completed', null, 'trialing', () => checkoutCompleted(newSub)],
      ['subscription.updated', 'new', 'past_due', () => updated(newSub, 'active')],
      ['invoice.paid', 'new', 'past_due', () => invoice('invoice.paid', newSub)],
    ] as const)('repairs a stale status on retry when the second read of %s failed', async (_name, id, status, deliver) => {
      await store(id && newSub, status);
      let reads = 0;
      stripe.afterRead = () => {
        reads += 1;
        stripe.statuses.set(newSub, 'past_due');
        return reads === 2 ? Promise.reject(new Error('Stripe unavailable')) : Promise.resolve();
      };
      await expect(deliver()).rejects.toThrow('Stripe unavailable');
      expect(await stored()).toEqual({ id: newSub, status: 'active' });

      await deliver();
      expect(await stored()).toEqual({ id: newSub, status: 'past_due' });
    });

    it('fails the webhook when the status keeps changing, so that Stripe retries', async () => {
      await store(newSub, 'active');
      stripe.afterRead = (id) => {
        stripe.statuses.set(id, stripe.statuses.get(id) === 'active' ? 'past_due' : 'active');
        return Promise.resolve();
      };
      await expect(updated(newSub, 'active')).rejects.toMatchObject({ code: 'subscription_not_settled' });

      stripe.afterRead = undefined;
      stripe.statuses.set(newSub, 'active');
      await updated(newSub, 'active');
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('holds no database connection while Stripe is answering', async () => {
      const { db } = await import('@/server/db');
      await store(oldSub, 'past_due');
      const inUse: number[] = [];
      stripe.afterRead = () => {
        inUse.push(db.totalCount - db.idleCount);
        return Promise.resolve();
      };
      await checkoutCompleted(newSub);
      await updated(newSub, 'active');
      await invoice('invoice.paid', newSub);
      await invoice('invoice.payment_failed', newSub);
      expect(inUse).toEqual(Array.from({ length: 9 }, () => 0));
    });

    it('handles a burst of 30 customers while Stripe is slow, without blocking other requests', async () => {
      const { rows: customers } = await database.pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash)
         SELECT 'burst-' || gen_random_uuid() || '@example.test', 'unused' FROM generate_series(1, 30) RETURNING id`,
      );
      for (const { id } of customers) stripe.statuses.set(`sub_${id}`, 'active');
      // Longer than the pool's 2-second wait for a connection.
      stripe.afterRead = () => new Promise((resolve) => { setTimeout(resolve, 3000); });

      const burst = Promise.allSettled(customers.map(({ id }) => send('checkout.session.completed', {
        id: 'cs_test', customer: 'cus_test', subscription: `sub_${id}`, metadata: { userId: id },
      })));
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      await expect(users.findUserById(userId)).resolves.toMatchObject({ id: userId });

      expect((await burst).filter(({ status }) => status === 'rejected')).toHaveLength(0);
      const { rows } = await database.pool.query(
        "SELECT 1 FROM users WHERE id = ANY($1) AND subscription_status = 'active'", [customers.map(({ id }) => id)],
      );
      expect(rows).toHaveLength(30);
    }, 30_000);

    it('fails the webhook when Stripe cannot be reached, and works on the retry', async () => {
      stripe.afterRead = () => Promise.reject(new Error('Stripe unavailable'));
      await expect(checkoutCompleted(newSub)).rejects.toThrow('Stripe unavailable');
      expect(await stored()).toEqual({ id: null, status: 'trialing' });

      stripe.afterRead = undefined;
      await checkoutCompleted(newSub);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('undoes the status change when its audit row cannot be written', async () => {
      await store(newSub, 'active');
      await database.pool.query(
        "ALTER TABLE audit_logs ADD CONSTRAINT no_cancellations CHECK (action <> 'SUBSCRIPTION_CANCELLED') NOT VALID",
      );
      try {
        await expect(deleted(newSub)).rejects.toThrow();
      } finally {
        await database.pool.query('ALTER TABLE audit_logs DROP CONSTRAINT no_cancellations');
      }
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });
  });

  describe('an event that Stripe sends again', () => {
    let eventId: string;
    beforeEach(() => { eventId = `evt_${randomUUID()}`; });

    const isMarked = async () => {
      const { rows } = await database.pool.query('SELECT 1 FROM processed_webhook_events WHERE event_id = $1', [eventId]);
      return rows.length === 1;
    };

    const checkoutEvent = {
      name: 'checkout.session.completed', deliver: () => checkoutCompleted(newSub, eventId),
      before: 'trialing', during: 'incomplete', after: 'active',
      audit: ['SUBSCRIPTION_CREATED'], auditIfRunTwice: ['SUBSCRIPTION_CREATED'],
    };
    const updatedEvent = {
      name: 'subscription.updated', deliver: () => updated(newSub, 'past_due', eventId),
      before: 'past_due', during: 'past_due', after: 'active', audit: [], auditIfRunTwice: [],
    };
    const paidEvent = {
      name: 'invoice.paid', deliver: () => invoice('invoice.paid', newSub, eventId),
      before: 'past_due', during: 'past_due', after: 'active',
      audit: ['SUBSCRIPTION_RENEWED'], auditIfRunTwice: ['SUBSCRIPTION_RENEWED'],
    };
    const failedEvent = {
      name: 'invoice.payment_failed', deliver: () => invoice('invoice.payment_failed', newSub, eventId),
      before: 'active', during: 'past_due', after: 'unpaid',
      audit: ['PAYMENT_FAILED'], auditIfRunTwice: ['PAYMENT_FAILED', 'PAYMENT_FAILED'],
    };
    const deletedEvent = {
      name: 'subscription.deleted', deliver: () => deleted(newSub, eventId),
      before: 'active', during: 'canceled', after: 'canceled',
      audit: ['SUBSCRIPTION_CANCELLED'], auditIfRunTwice: ['SUBSCRIPTION_CANCELLED'],
    };
    const readingEvents = [checkoutEvent, updatedEvent, paidEvent, failedEvent];

    const storeBefore = (event: { name: string; before: string }) =>
      store(event.name === checkoutEvent.name ? null : newSub, event.before);

    // The first read comes before the status is stored, the second one after.
    describe.each(readingEvents.flatMap((event) => [{ ...event, read: 1 }, { ...event, read: 2 }]))(
      'while the first attempt at $name waits for read $read',
      (event) => {
        let held: ReturnType<typeof holdRead>;
        let first: Promise<void>;

        beforeEach(async () => {
          await storeBefore(event);
          stripe.statuses.set(newSub, event.during);
          held = holdRead(event.read);
          first = event.deliver();
          await held.reached;
          stripe.statuses.set(newSub, event.after);
          await event.deliver();
        });

        it('is handled by the retry when the first attempt never continues', async () => {
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(event.audit);
          expect(await isMarked()).toBe(true);
        });

        it('keeps the result of the retry when the first attempt then fails', async () => {
          held.fail(new Error('Stripe unavailable'));
          await expect(first).rejects.toThrow('Stripe unavailable');
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(event.audit);
          expect(await isMarked()).toBe(true);
        });

        it('ends with the current status when the first attempt then finishes', async () => {
          held.release();
          await first;
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(event.auditIfRunTwice);
        });
      },
    );

    it('cancels the subscription when a retry overlaps a failing first attempt at subscription.deleted', async () => {
      await store(newSub, 'active');
      const waiting = async () => {
        const { rows } = await database.pool.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' ORDER BY query_start`,
        );
        return rows.map(({ pid }) => pid);
      };
      const blocker = await database.pool.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
        const first = deletedEvent.deliver();
        await expect.poll(waiting).toHaveLength(1);
        const [firstPid] = await waiting();
        const retry = deletedEvent.deliver();
        await expect.poll(waiting).toHaveLength(2);

        await database.pool.query('SELECT pg_cancel_backend($1)', [firstPid]);
        await expect(first).rejects.toThrow('canceling statement');
        await blocker.query('COMMIT');
        await retry;
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
      expect(await auditActions()).toEqual(['SUBSCRIPTION_CANCELLED']);
    });

    describe.each([...readingEvents, deletedEvent])('after $name was handled', (event) => {
      beforeEach(async () => {
        await storeBefore(event);
        stripe.statuses.set(newSub, event.after);
      });

      it('is skipped without reading Stripe or writing anything', async () => {
        await event.deliver();
        const row = async () => {
          const { rows } = await database.pool.query<Record<string, unknown>>('SELECT * FROM users WHERE id = $1', [userId]);
          return rows;
        };
        const before = await row();
        const read = vi.fn(() => Promise.resolve());
        stripe.afterRead = read;

        await event.deliver();

        expect(read).not.toHaveBeenCalled();
        expect(await row()).toEqual(before);
        expect(await auditActions()).toEqual(event.audit);
      });

      it('is handled again when it could not be marked as processed', async () => {
        await database.pool.query('ALTER TABLE processed_webhook_events ADD CONSTRAINT no_marks CHECK (false) NOT VALID');
        try {
          await expect(event.deliver()).rejects.toThrow('no_marks');
        } finally {
          await database.pool.query('ALTER TABLE processed_webhook_events DROP CONSTRAINT no_marks');
        }
        expect(await stored()).toEqual({ id: newSub, status: event.after });
        expect(await isMarked()).toBe(false);

        await event.deliver();
        expect(await stored()).toEqual({ id: newSub, status: event.after });
        expect(await auditActions()).toEqual(event.auditIfRunTwice);
        expect(await isMarked()).toBe(true);
      });
    });
  });

  describe('conditions in the update statements', () => {
    const setStatus = (id: string, status: 'active' | 'past_due' | 'canceled') =>
      users.withBillingTransaction((client) => users.updateSubscriptionStatus(client, userId, id, status));

    const setSubscription = (id: string, expected: string | null) => users.withBillingTransaction((client) =>
      users.updateUserSubscription(client, userId, 'cus_test', id, 'active', expected));

    it.each(['active', 'past_due'] as const)('never moves a canceled subscription to %s', async (status) => {
      await store(newSub, 'canceled');
      expect(await setStatus(newSub, status)).toBe(false);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it('does not update the status for another subscription', async () => {
      await store(newSub, 'active');
      expect(await setStatus(oldSub, 'canceled')).toBe(false);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('does not store the same subscription again', async () => {
      await store(newSub, 'canceled');
      expect(await setSubscription(newSub, newSub)).toBe(false);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it.each([[null, 'new'], ['new', 'old']])('does not replace a subscription stored since the check (expected %s, found %s)', async (expected, found) => {
      const ids = { old: oldSub, new: newSub };
      const foundId = ids[found as 'old' | 'new'];
      await store(foundId, 'active');
      expect(await setSubscription('sub_other', expected && newSub)).toBe(false);
      expect(await stored()).toEqual({ id: foundId, status: 'active' });
    });
  });
});
