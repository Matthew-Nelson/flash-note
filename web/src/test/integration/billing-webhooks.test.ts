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

// The real functions, with a place to stop just before each one runs, and after a commit.
type Step = 'write' | 'committed' | 'versionChange' | 'mark';
const steps: { before: Partial<Record<Step, () => Promise<void>>> } = vi.hoisted(() => ({ before: {} }));

vi.mock('@/server/dal/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/dal/users')>();
  return {
    ...actual,
    withBillingTransaction: async (work: Parameters<typeof actual.withBillingTransaction>[0]) => {
      await steps.before['write']?.();
      const result = await actual.withBillingTransaction(work);
      await steps.before['committed']?.();
      return result;
    },
    changeVersionUnlessStored: async (user: string, subscription: string) => {
      await steps.before['versionChange']?.();
      return actual.changeVersionUnlessStored(user, subscription);
    },
  };
});

vi.mock('@/server/dal/webhooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/dal/webhooks')>();
  return {
    ...actual,
    markWebhookProcessed: async (eventId: string, eventType: string) => {
      await steps.before['mark']?.();
      return actual.markWebhookProcessed(eventId, eventType);
    },
  };
});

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
  const invoice = (
    type: 'invoice.paid' | 'invoice.payment_failed', id: string, eventId?: string,
    fields: { id?: string; billing_reason?: string } = {},
  ) => send(type, {
    id: 'in_test', billing_reason: 'subscription_cycle', ...fields,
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

  /** Hold the next webhook that gets to this step. Later ones are not held. */
  const holdStep = (step: Step) => {
    let release = (): void => undefined;
    let fail = (_error: Error): void => undefined;
    let arrive = (): void => undefined;
    const released = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
    const reached = new Promise<void>((resolve) => { arrive = resolve; });
    steps.before[step] = async () => {
      steps.before[step] = undefined;
      arrive();
      await released;
    };
    return { reached, release, fail };
  };

  const countReads = () => {
    const read = vi.fn(() => Promise.resolve());
    stripe.afterRead = read;
    return read;
  };

  const signIn = () => users.resetLockout(userId);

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
    steps.before = {};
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

  describe('the record of a paid renewal', () => {
    const renewals = async () => {
      const { rows } = await database.pool.query<{ status: string; metadata: unknown }>(
        "SELECT status, metadata FROM audit_logs WHERE user_id = $1 AND action = 'SUBSCRIPTION_RENEWED' ORDER BY created_at",
        [userId],
      );
      return rows;
    };
    const renewal = (invoiceId: string) => ({ status: 'SUCCESS', metadata: { subscriptionId: newSub, invoiceId } });
    const paid = (invoiceId: string, eventId?: string) => invoice('invoice.paid', newSub, eventId, { id: invoiceId });

    it('is written when the subscription was already active, and leaves it unchanged', async () => {
      await store(newSub, 'active');
      await paid('in_1');
      expect(await renewals()).toEqual([renewal('in_1')]);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('is written when the renewal brings back a lapsed subscription', async () => {
      await store(newSub, 'past_due');
      await paid('in_1');
      expect(await renewals()).toEqual([renewal('in_1')]);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('is written when the subscription is still past due because of another invoice', async () => {
      await store(newSub, 'past_due');
      stripe.statuses.set(newSub, 'past_due');
      await paid('in_1');
      expect(await renewals()).toEqual([renewal('in_1')]);
      expect(await stored()).toEqual({ id: newSub, status: 'past_due' });
    });

    it('is not written for the first invoice of a subscription', async () => {
      await store(newSub, 'active');
      await invoice('invoice.paid', newSub, undefined, { billing_reason: 'subscription_create' });
      expect(await renewals()).toEqual([]);
    });

    it('is written once for each invoice', async () => {
      await store(newSub, 'active');
      await paid('in_1');
      await paid('in_2');
      expect(await renewals()).toEqual([renewal('in_1'), renewal('in_2')]);
    });

    it('is not repeated when Stripe sends the event again, or another event for the invoice', async () => {
      await store(newSub, 'active');
      const eventId = `evt_${randomUUID()}`;
      await paid('in_1', eventId);
      await paid('in_1', eventId);
      await paid('in_1');
      expect(await renewals()).toEqual([renewal('in_1')]);
    });

    it('is not repeated when the first attempt fails after writing it', async () => {
      await store(newSub, 'active');
      const eventId = `evt_${randomUUID()}`;
      const held = holdStep('mark');
      const first = paid('in_1', eventId);
      await held.reached;
      held.fail(new Error('Unavailable'));
      await expect(first).rejects.toThrow('Unavailable');
      await paid('in_1', eventId);
      expect(await renewals()).toEqual([renewal('in_1')]);
    });

    it('is written once when two events for the invoice are handled at the same time', async () => {
      await store(newSub, 'active');
      const held = holdStep('write');
      const first = paid('in_1');
      await held.reached;
      await paid('in_1');
      held.release();
      await first;
      expect(await renewals()).toEqual([renewal('in_1')]);
    });

    it('fails the webhook without changing the status when it cannot be written', async () => {
      await store(newSub, 'past_due');
      await database.pool.query(
        "ALTER TABLE audit_logs ADD CONSTRAINT no_renewals CHECK (action <> 'SUBSCRIPTION_RENEWED') NOT VALID",
      );
      try {
        await expect(paid('in_1')).rejects.toThrow('no_renewals');
      } finally {
        await database.pool.query('ALTER TABLE audit_logs DROP CONSTRAINT no_renewals');
      }
      expect(await stored()).toEqual({ id: newSub, status: 'past_due' });
    });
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
      ['subscription.updated', () => updated(newSub, 'active'), 1],
      ['invoice.paid, first read', () => invoice('invoice.paid', newSub), 1],
      ['invoice.paid, second read', () => invoice('invoice.paid', newSub), 2],
      ['invoice.payment_failed, first read', () => invoice('invoice.payment_failed', newSub), 1],
      ['invoice.payment_failed, second read', () => invoice('invoice.payment_failed', newSub), 2],
      ['a repeated checkout.session.completed', () => checkoutCompleted(newSub), 1],
    ] as const)('ends canceled when the subscription is deleted while %s is reading it', async (_name, deliver, read) => {
      await store(newSub, 'past_due');
      const held = holdRead(read);
      const first = deliver();
      await held.reached;
      stripe.statuses.set(newSub, 'canceled');
      await deleted(newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    // The event finds that the subscription is not stored, so only the version tells the
    // checkout that the status it read is out of date.
    describe.each(['read', 'write'] as const)('while a checkout waits after its Stripe read (%s)', (step) => {
      const hold = () => step === 'read' ? holdRead(1) : holdStep('write');

      it('gives no access when the subscription is deleted', async () => {
        const held = hold();
        const first = checkoutCompleted(newSub);
        await held.reached;
        stripe.statuses.set(newSub, 'canceled');
        await deleted(newSub);
        held.release();
        await first;

        expect(await stored()).toEqual({ id: null, status: 'trialing' });
        expect(await auditActions()).toEqual([]);
      });

      it.each<[string, StripeStatus, StripeStatus, string, () => Promise<void>]>([
        ['subscription.updated', 'incomplete', 'active', 'active', () => updated(newSub, 'active')],
        ['invoice.paid', 'incomplete', 'active', 'active', () => invoice('invoice.paid', newSub)],
        ['subscription.updated', 'active', 'past_due', 'past_due', () => updated(newSub, 'past_due')],
        ['invoice.payment_failed', 'active', 'past_due', 'past_due', () => invoice('invoice.payment_failed', newSub)],
      ])('stores the current status when %s reports %s to %s', async (_event, before, after, expected, deliver) => {
        stripe.statuses.set(newSub, before);
        const held = hold();
        const first = checkoutCompleted(newSub);
        await held.reached;
        stripe.statuses.set(newSub, after);
        await deliver();
        held.release();
        await first;

        expect(await stored()).toEqual({ id: newSub, status: expected });
        expect(await auditActions()).toContain('SUBSCRIPTION_CREATED');
      });
    });

    it.each<[string, StripeStatus, string, () => Promise<void>]>([
      ['subscription.updated', 'active', 'active', () => updated(newSub, 'active')],
      ['invoice.paid', 'active', 'active', () => invoice('invoice.paid', newSub)],
      ['subscription.deleted', 'canceled', 'canceled', () => deleted(newSub)],
    ])('applies %s when checkout stores the subscription just after the event found it missing', async (_name, after, expected, deliver) => {
      stripe.statuses.set(newSub, 'incomplete');
      const checkoutHeld = holdStep('write');
      const completed = checkoutCompleted(newSub);
      await checkoutHeld.reached;
      stripe.statuses.set(newSub, after);
      const eventHeld = holdStep('versionChange');
      const event = deliver();
      await eventHeld.reached;
      checkoutHeld.release();
      await completed;
      expect(await stored()).toEqual({ id: newSub, status: 'unpaid' });
      eventHeld.release();
      await event;

      expect(await stored()).toEqual({ id: newSub, status: expected });
    });

    // The events do not store the new subscription, so the checkout has to notice them.
    it.each([1, 2])('replaces a stored subscription that is deleted during read %i of a checkout that would keep it', async (read) => {
      await store(oldSub, 'active');
      stripe.statuses.set(oldSub, 'active');
      const held = holdRead(read);
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(oldSub, 'canceled');
      await deleted(oldSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it.each([1, 2])('replaces a past-due subscription when the new one is paid during read %i of its checkout', async (read) => {
      await store(oldSub, 'past_due');
      stripe.statuses.set(oldSub, 'past_due');
      stripe.statuses.set(newSub, 'incomplete');
      const held = holdRead(read);
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'active');
      await updated(newSub, 'active');
      await invoice('invoice.paid', newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('keeps the stored subscription when the user only signs in during the checkout', async () => {
      await store(oldSub, 'active');
      stripe.statuses.set(oldSub, 'active');
      let reads = 0;
      stripe.afterRead = async () => {
        reads += 1;
        if (reads === 1) await signIn();
      };
      await checkoutCompleted(newSub);
      expect(await stored()).toEqual({ id: oldSub, status: 'active' });
      expect(reads).toBe(4);
    });

    it('stores a new checkout while late events for the canceled subscription arrive', async () => {
      await store(oldSub, 'canceled');
      const held = holdStep('write');
      const first = checkoutCompleted(newSub);
      await held.reached;
      await updated(oldSub, 'canceled');
      await deleted(oldSub);
      await invoice('invoice.paid', oldSub);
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

    it('records the cancellation when the subscription ends just after checkout stored it', async () => {
      const held = holdStep('mark');
      const first = checkoutCompleted(newSub);
      await held.reached;
      stripe.statuses.set(newSub, 'canceled');
      await deleted(newSub);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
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
      ['subscription.updated', 'new', 'unpaid', () => updated(newSub, 'active')],
      ['invoice.paid', 'new', 'unpaid', () => invoice('invoice.paid', newSub)],
    ] as const)('stores the status of the retry when the first write of %s failed', async (_name, id, status, deliver) => {
      const before = { id: id && newSub, status };
      await store(before.id, before.status);
      await database.pool.query('ALTER TABLE users ADD CONSTRAINT no_writes CHECK (false) NOT VALID');
      try {
        await expect(deliver()).rejects.toThrow('no_writes');
      } finally {
        await database.pool.query('ALTER TABLE users DROP CONSTRAINT no_writes');
      }
      expect(await stored()).toEqual(before);

      stripe.statuses.set(newSub, 'past_due');
      await deliver();
      expect(await stored()).toEqual({ id: newSub, status: 'past_due' });
    });

    it.each([
      ['checkout.session.completed', null, (eventId: string) => checkoutCompleted(newSub, eventId), 1],
      ['a repeated checkout.session.completed', 'new', (eventId: string) => checkoutCompleted(newSub, eventId), 1],
      ['subscription.updated', 'new', (eventId: string) => updated(newSub, 'active', eventId), 1],
      ['invoice.paid', 'new', (eventId: string) => invoice('invoice.paid', newSub, eventId), 2],
    ] as const)('%s allows for unrelated updates of the user, but not without end', async (_name, id, deliver, reads) => {
      await store(id && newSub, 'past_due');
      const before = await stored();
      const eventId = `evt_${randomUUID()}`;
      const read = vi.fn(signIn);
      stripe.afterRead = read;
      await expect(deliver(eventId)).rejects.toMatchObject({ code: 'subscription_not_settled' });
      expect(await stored()).toEqual(before);
      expect(read).toHaveBeenCalledTimes(reads + 2);

      // Two sign-ins during the retry of the same event are not too many.
      let signIns = 0;
      read.mockClear();
      read.mockImplementation(async () => {
        signIns += 1;
        if (signIns <= reads + 1) await signIn();
      });
      await deliver(eventId);
      expect(await stored()).toEqual({ id: newSub, status: 'active' });
      expect(read).toHaveBeenCalledTimes(reads + 2);
    });

    it('keeps an unrelated update that was made during the Stripe read', async () => {
      await store(newSub, 'past_due');
      const held = holdRead(1);
      const first = updated(newSub, 'active');
      await held.reached;
      await users.recordFailedLoginAttempt(userId);
      held.release();
      await first;

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
      expect(await users.findUserById(userId)).toMatchObject({ failedLoginAttempts: 1 });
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
      expect(inUse).toEqual(Array.from({ length: 7 }, () => 0));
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

    const lapsedEvent = {
      name: 'subscription.updated (lapsed)', deliver: () => updated(newSub, 'active', eventId),
      before: 'past_due', during: 'active', after: 'past_due', audit: [], auditIfRunTwice: [],
    };

    const stops: { stop: string; hold: () => ReturnType<typeof holdRead> }[] = [
      { stop: 'its Stripe read', hold: () => holdRead(1) },
      { stop: 'its write', hold: () => holdStep('write') },
      { stop: 'marking the event', hold: () => holdStep('mark') },
    ];
    const secondRead = { stop: 'its second Stripe read', hold: () => holdRead(2) };

    describe.each([
      ...[...readingEvents, lapsedEvent].flatMap((event) => stops.map((stop) => ({ ...event, ...stop }))),
      ...[paidEvent, failedEvent].map((event) => ({ ...event, ...secondRead })),
      ...stops.slice(1).map((stop) => ({ ...deletedEvent, ...stop })),
    ])(
      'while the first attempt at $name waits at $stop',
      (event) => {
        let held: ReturnType<typeof holdRead>;
        let first: Promise<void>;
        const atMark = event.stop === 'marking the event';

        beforeEach(async () => {
          await storeBefore(event);
          stripe.statuses.set(newSub, event.during);
          held = event.hold();
          first = event.deliver();
          await held.reached;
          stripe.statuses.set(newSub, event.after);
          await event.deliver();
        });

        it('is handled by the retry when the first attempt never continues', async () => {
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(atMark ? event.auditIfRunTwice : event.audit);
          expect(await isMarked()).toBe(true);
        });

        it('keeps the result of the retry when the first attempt then fails', async () => {
          held.fail(new Error('Unavailable'));
          await expect(first).rejects.toThrow('Unavailable');
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(atMark ? event.auditIfRunTwice : event.audit);
          expect(await isMarked()).toBe(true);
        });

        it('ends with the current status when the first attempt then finishes', async () => {
          held.release();
          await first;
          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await auditActions()).toEqual(event.auditIfRunTwice);
        });

        it('keeps the result of the retry when the first attempt continues but Stripe is unavailable', async () => {
          stripe.afterRead = () => Promise.reject(new Error('Stripe unavailable'));
          held.release();
          await Promise.allSettled([first]);
          await event.deliver();
          expect(await stored()).toEqual({ id: newSub, status: event.after });
        });
      },
    );

    describe.each([paidEvent, updatedEvent, lapsedEvent, failedEvent])(
      'when the old write of $name lands around the write of the retry',
      (event) => {
        let old: ReturnType<typeof holdStep>;
        let first: Promise<void>;

        beforeEach(async () => {
          await storeBefore(event);
          stripe.statuses.set(newSub, event.during);
          old = holdStep('write');
          first = event.deliver();
          await old.reached;
          stripe.statuses.set(newSub, event.after);
        });

        it.each(['write', 'mark'] as const)('stores the current status when the retry was about to %s', async (step) => {
          const current = holdStep(step);
          const retry = event.deliver();
          await current.reached;

          stripe.afterRead = () => Promise.reject(new Error('Stripe unavailable'));
          old.release();
          await Promise.allSettled([first]);
          stripe.afterRead = undefined;
          current.release();
          await retry;

          expect(await stored()).toEqual({ id: newSub, status: event.after });
          expect(await isMarked()).toBe(true);
        });
      },
    );

    it.each([
      ['subscription.updated', () => updated(newSub, 'active')],
      ['invoice.paid', () => invoice('invoice.paid', newSub)],
      ['a repeated checkout.session.completed', () => checkoutCompleted(newSub)],
    ])('stops an older write even when %s finds nothing to change', async (_name, deliver) => {
      await store(newSub, 'active');
      stripe.statuses.set(newSub, 'past_due');
      const old = holdStep('write');
      const first = updated(newSub, 'past_due');
      await old.reached;
      stripe.statuses.set(newSub, 'active');
      await deliver();
      stripe.afterRead = () => Promise.reject(new Error('Stripe unavailable'));
      old.release();
      await expect(first).rejects.toThrow('Stripe unavailable');

      expect(await stored()).toEqual({ id: newSub, status: 'active' });
    });

    it('records one renewal when two attempts at invoice.paid write at the same time', async () => {
      await store(newSub, 'past_due');
      const held = holdStep('write');
      const first = paidEvent.deliver();
      await held.reached;
      await paidEvent.deliver();
      held.release();
      await first;
      expect(await auditActions()).toEqual(['SUBSCRIPTION_RENEWED']);
    });

    describe('the report of a second live subscription', () => {
      const reports = async () => {
        const { logger } = await import('@/server/lib/logger');
        const error = vi.spyOn(logger, 'error');
        return () => error.mock.calls
          .map(([context]) => context as Record<string, unknown>)
          .filter((context) => context['errorType'] === 'duplicate_subscription');
      };

      beforeEach(async () => {
        await store(oldSub, 'past_due');
        stripe.statuses.set(oldSub, 'past_due');
      });

      it('is not lost when the attempt ends right after the commit', async () => {
        const reported = await reports();
        const held = holdStep('committed');
        const first = checkoutEvent.deliver();
        await held.reached;
        held.fail(new Error('Connection lost'));
        await expect(first).rejects.toThrow('Connection lost');
        await checkoutEvent.deliver();

        expect(await stored()).toEqual({ id: newSub, status: 'active' });
        expect(reported()).toEqual([
          expect.objectContaining({ subscriptionId: newSub, storedSubscriptionId: oldSub, keptSubscriptionId: newSub }),
        ]);
      });

      it('is not made for a write that did not apply', async () => {
        const reported = await reports();
        const held = holdStep('write');
        const first = checkoutEvent.deliver();
        await held.reached;
        stripe.statuses.set(oldSub, 'canceled');
        await deleted(oldSub);
        held.release();
        await first;

        expect(await stored()).toEqual({ id: newSub, status: 'active' });
        expect(reported()).toEqual([]);
      });
    });

    describe('when the retry of a checkout stores nothing', () => {
      let old: ReturnType<typeof holdStep>;
      let first: Promise<void>;

      it.each(['before', 'after'])('gives no access to an ended subscription when its delete event comes %s the old write', async (order) => {
        old = holdStep('write');
        first = checkoutEvent.deliver();
        await old.reached;
        stripe.statuses.set(newSub, 'canceled');
        await checkoutEvent.deliver();
        expect(await isMarked()).toBe(true);

        if (order === 'before') await deleted(newSub);
        old.release();
        await first;
        if (order === 'after') await deleted(newSub);
        expect((await stored())?.status).toBe(order === 'before' ? 'trialing' : 'canceled');
      });

      it('keeps a stored subscription that was paid while the old attempt was about to replace it', async () => {
        await store(oldSub, 'past_due');
        stripe.statuses.set(oldSub, 'past_due');
        old = holdStep('write');
        first = checkoutEvent.deliver();
        await old.reached;
        stripe.statuses.set(oldSub, 'active');
        await updated(oldSub, 'active');
        await checkoutEvent.deliver();
        old.release();
        await first;

        expect(await stored()).toEqual({ id: oldSub, status: 'active' });
        expect(await auditActions()).toEqual([]);
      });
    });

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

  describe('events that do not apply', () => {
    const deliveries: [string, number, () => Promise<void>][] = [
      ['subscription.updated', 0, () => updated(newSub, 'active')],
      ['subscription.deleted', 0, () => deleted(newSub)],
      ['invoice.paid', 1, () => invoice('invoice.paid', newSub)],
      ['invoice.payment_failed', 1, () => invoice('invoice.payment_failed', newSub)],
    ];

    it.each(deliveries)('%s for another subscription finishes after %i Stripe reads', async (_name, reads, deliver) => {
      await store(oldSub, 'active');
      const read = countReads();
      await deliver();
      expect(read).toHaveBeenCalledTimes(reads);
      expect(await stored()).toEqual({ id: oldSub, status: 'active' });
    });

    it.each(deliveries)('%s for a canceled subscription finishes after %i Stripe reads', async (_name, reads, deliver) => {
      await store(newSub, 'canceled');
      const read = countReads();
      await deliver();
      expect(read).toHaveBeenCalledTimes(reads);
      expect(await stored()).toEqual({ id: newSub, status: 'canceled' });
    });

    it.each(deliveries)('%s finishes after %i Stripe reads when the user is deleted meanwhile', async (_name, reads, deliver) => {
      const read = countReads();
      const held = holdStep('versionChange');
      const event = deliver();
      await held.reached;
      await database.pool.query('UPDATE users SET is_deleted = TRUE WHERE id = $1', [userId]);
      held.release();
      await event;
      expect(read).toHaveBeenCalledTimes(reads);
    });
  });

  describe('conditions in the update statements', () => {
    const version = async () => {
      const row = await users.findSubscription(userId);
      if (!row) throw new Error('Expected the test user to exist');
      return row.version;
    };
    const setStatus = (at: string, status: 'active' | 'past_due') =>
      users.withBillingTransaction((client) => users.updateSubscriptionStatus(client, userId, at, status));
    const setSubscription = (at: string) => users.withBillingTransaction((client) =>
      users.updateUserSubscription(client, userId, at, 'cus_test', newSub, 'active'));

    it.each([
      ['updateSubscriptionStatus', () => version().then((at) => setStatus(at, 'past_due'))],
      ['updateUserSubscription', () => version().then(setSubscription)],
      ['changeVersionUnlessStored', () => users.changeVersionUnlessStored(userId, 'sub_other')],
      ['a sign-in', signIn],
      ['a failed sign-in', () => users.recordFailedLoginAttempt(userId)],
    ])('refuses an older write after %s', async (_name, change) => {
      await store(oldSub, 'past_due');
      const old = await version();
      await change();
      const after = await stored();
      expect(await version()).not.toBe(old);

      expect(await setStatus(old, 'active')).toBe(false);
      expect(await setSubscription(old)).toBe(false);
      expect(await stored()).toEqual(after);
    });

    it('accepts a version with microseconds, and only that one', async () => {
      await store(newSub, 'past_due');
      await database.pool.query("UPDATE users SET updated_at = '2026-01-02 03:04:05.123456+00' WHERE id = $1", [userId]);
      expect(await setStatus('2026-01-02 03:04:05.123+00', 'active')).toBe(false);
      expect(await setStatus('2026-01-02 03:04:05.123457+00', 'active')).toBe(false);
      expect(await setStatus(await version(), 'active')).toBe(true);
    });

    it('gives a new version to a write whose transaction started before the last one', async () => {
      await store(newSub, 'active');
      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        const { rows: [started] } = await client.query<{ now: string }>('SELECT NOW()::text AS now');
        await setStatus(await version(), 'past_due');
        const last = await version();
        expect(await users.updateSubscriptionStatus(client, userId, last, 'active')).toBe(true);
        await client.query('COMMIT');
        expect([last, started?.now]).not.toContain(await version());
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('does not change the version for an event about the stored subscription', async () => {
      await store(newSub, 'active');
      const before = await version();
      expect(await users.changeVersionUnlessStored(userId, newSub)).toBe(false);
      expect(await version()).toBe(before);
    });

    it('does not write to a deleted user', async () => {
      const at = await version();
      await database.pool.query('UPDATE users SET is_deleted = TRUE WHERE id = $1', [userId]);
      expect(await setStatus(at, 'active')).toBe(false);
      expect(await setSubscription(at)).toBe(false);
      expect(await users.changeVersionUnlessStored(userId, newSub)).toBe(false);
      expect(await users.findSubscription(userId)).toBeNull();
    });
  });
});
