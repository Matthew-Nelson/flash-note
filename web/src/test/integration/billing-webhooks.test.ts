import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';

type StripeStatus = 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled' | 'incomplete' | 'incomplete_expired';

// Stripe's own record of each subscription, which can be ahead of the event being delivered.
const stripe = vi.hoisted(() => ({
  statuses: new Map<string, string>(),
  userId: '',
  // Lets a test hold one read after Stripe has answered but before the app sees it.
  afterRead: undefined as (() => Promise<void>) | undefined,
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
        await stripe.afterRead?.();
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

  const send = (type: string, object: unknown) => billing.getBillingService().handleWebhook(
    Buffer.from(JSON.stringify({ id: `evt_${randomUUID()}`, type, data: { object } })), 'signature',
  );
  const checkoutCompleted = (id: string) => send('checkout.session.completed', {
    id: 'cs_test', customer: 'cus_test', subscription: id, metadata: { userId },
  });
  const updated = (id: string, status: StripeStatus) => send('customer.subscription.updated', {
    id, status, metadata: { userId },
  });
  const deleted = (id: string) => send('customer.subscription.deleted', {
    id, status: 'canceled', metadata: { userId },
  });
  const invoice = (type: 'invoice.paid' | 'invoice.payment_failed', id: string) => send(type, {
    id: 'in_test', billing_reason: 'subscription_cycle',
    parent: { subscription_details: { subscription: id } },
  });
  const checkout = () => billing.getBillingService()
    .createCheckoutSession(userId, 'fictional@example.test', 'price_test');

  /** Hold the nth Stripe read. `reached` resolves once that read is waiting. */
  const holdRead = (nth: number) => {
    let reads = 0;
    let release = (): void => undefined;
    let arrive = (): void => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const reached = new Promise<void>((resolve) => { arrive = resolve; });
    stripe.afterRead = async () => {
      reads += 1;
      if (reads !== nth) return;
      arrive();
      await released;
    };
    return { reached, release };
  };

  const advisoryLocks = async (granted: boolean) => {
    const { rows } = await database.pool.query(
      `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted = $1
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [granted],
    );
    return rows.length;
  };

  /** Resolves when the webhook has finished or is waiting for another one's lock. */
  const finishedOrWaiting = async (webhook: Promise<void>) => {
    let finished = false;
    void webhook.then(() => { finished = true; });
    await expect.poll(async () => finished || (await advisoryLocks(false)) > 0).toBe(true);
  };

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
  });

  describe('events handled at the same time', () => {
    it.each([
      ['checkout.session.completed', null, () => checkoutCompleted(newSub), 1],
      ['subscription.updated', 'new', () => updated(newSub, 'active'), 1],
      ['invoice.paid, first read', 'new', () => invoice('invoice.paid', newSub), 1],
      ['invoice.paid, second read', 'new', () => invoice('invoice.paid', newSub), 2],
    ] as const)('ends canceled when the subscription is deleted while %s is reading it', async (_name, id, deliver, read) => {
      await store(id && newSub, id ? 'past_due' : 'trialing');
      const held = holdRead(read);
      const first = deliver();
      await held.reached;
      stripe.statuses.set(newSub, 'canceled');
      const second = deleted(newSub);
      await finishedOrWaiting(second);
      held.release();
      await Promise.all([first, second]);

      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it('ends active when the first payment arrives while checkout is reading an incomplete subscription', async () => {
      stripe.statuses.set(newSub, 'incomplete');
      const held = holdRead(1);
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'active');
      const later = [updated(newSub, 'active'), invoice('invoice.paid', newSub)];
      await Promise.all(later.map(finishedOrWaiting));
      held.release();
      await Promise.all([first, ...later]);

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it.each([1, 2])('ends active when the customer pays during read %i of invoice.payment_failed', async (read) => {
      await store(newSub, 'active');
      stripe.statuses.set(newSub, 'past_due');
      const held = holdRead(read);
      const first = invoice('invoice.payment_failed', newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'active');
      const later = [updated(newSub, 'active'), invoice('invoice.paid', newSub)];
      await Promise.all(later.map(finishedOrWaiting));
      held.release();
      await Promise.all([first, ...later]);

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('does not make sign-in wait while Stripe is answering', async () => {
      const held = holdRead(1);
      const webhook = checkoutCompleted(newSub);
      await held.reached;
      expect(await advisoryLocks(true)).toBe(1);

      const signIn = await database.pool.connect();
      try {
        await signIn.query('BEGIN');
        await signIn.query("SET LOCAL lock_timeout = '1s'");
        expect(await users.lockUserWithPasswordHash(signIn, userId, 'unused')).toBe(true);
        await signIn.query('COMMIT');
      } finally {
        signIn.release();
      }
      held.release();
      await webhook;
    });

    it('releases the lock and fails the webhook when Stripe cannot be reached', async () => {
      stripe.afterRead = () => Promise.reject(new Error('Stripe unavailable'));
      await expect(checkoutCompleted(newSub)).rejects.toThrow('Stripe unavailable');
      expect(await advisoryLocks(true)).toBe(0);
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
      expect(await advisoryLocks(true)).toBe(0);
    });
  });

  describe('conditions in the update statements', () => {
    const setStatus = (id: string, status: 'active' | 'past_due' | 'canceled') =>
      users.withBillingLock(userId, (client) => users.updateSubscriptionStatus(client, userId, id, status));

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
      expect(await users.withBillingLock(userId, (client) =>
        users.updateUserSubscription(client, userId, 'cus_test', newSub, 'active'))).toBe(false);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });
  });
});
