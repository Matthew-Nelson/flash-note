import { vi } from 'vitest';

// --- vi.hoisted mocks (must be before vi.mock factories) ---

const {
  mockStripeCheckoutCreate,
  mockStripeBillingPortalCreate,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
} = vi.hoisted(() => ({
  mockStripeCheckoutCreate: vi.fn(),
  mockStripeBillingPortalCreate: vi.fn(),
  mockStripeWebhooksConstructEvent: vi.fn(),
  mockStripeSubscriptionsRetrieve: vi.fn(),
}));

const {
  mockFindUserById,
  mockFindSubscription,
  mockChangeVersionUnlessStored,
  mockUpdateUserSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
} = vi.hoisted(() => ({
  mockFindUserById: vi.fn(),
  mockFindSubscription: vi.fn(),
  mockChangeVersionUnlessStored: vi.fn(),
  mockUpdateUserSubscription: vi.fn(),
  mockUpdateSubscriptionStatus: vi.fn(),
  mockClient: { name: 'transaction client' },
}));

const {
  mockIsWebhookProcessed,
  mockMarkWebhookProcessed,
} = vi.hoisted(() => ({
  mockIsWebhookProcessed: vi.fn(),
  mockMarkWebhookProcessed: vi.fn(),
}));

const { mockAuditLog, mockAuditLogWithClient } = vi.hoisted(() => ({
  mockAuditLog: vi.fn(),
  mockAuditLogWithClient: vi.fn(),
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));

// The service is built once, at import, so a mock's calls would be reset before the tests run.
const stripeClientOptions = vi.hoisted((): unknown[] => []);

// Mock Stripe — must use a class to work with `new Stripe()`
vi.mock('stripe', () => ({
  default: class MockStripe {
    constructor(_key: string, options: unknown) {
      stripeClientOptions.push(options);
    }
    checkout = { sessions: { create: mockStripeCheckoutCreate } };
    billingPortal = { sessions: { create: mockStripeBillingPortalCreate } };
    webhooks = { constructEvent: mockStripeWebhooksConstructEvent };
    subscriptions = { retrieve: mockStripeSubscriptionsRetrieve };
  },
}));

// Hoisted so individual tests can unset a field; beforeEach restores it.
const mockConfig = vi.hoisted((): {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  WEB_URL: string;
} => ({
  STRIPE_SECRET_KEY: 'sk_test_mock',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_mock',
  WEB_URL: 'http://localhost:3000',
}));

vi.mock('@/server/db/config', () => ({
  config: mockConfig,
}));

vi.mock('@/server/dal/users', () => ({
  findUserById: mockFindUserById,
  findSubscription: mockFindSubscription,
  changeVersionUnlessStored: mockChangeVersionUnlessStored,
  updateUserSubscription: mockUpdateUserSubscription,
  updateSubscriptionStatus: mockUpdateSubscriptionStatus,
  withBillingTransaction: (work: (client: unknown) => unknown) => work(mockClient),
}));

vi.mock('@/server/dal/webhooks', () => ({
  isWebhookProcessed: mockIsWebhookProcessed,
  markWebhookProcessed: mockMarkWebhookProcessed,
}));

const mockHasRenewalAuditLog = vi.hoisted(() => vi.fn());

vi.mock('@/server/dal/audit-logs', () => ({ hasRenewalAuditLog: mockHasRenewalAuditLog }));

vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog, logWithClient: mockAuditLogWithClient },
}));

vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

vi.mock('@/server/types', () => ({
  AuditAction: {
    SUBSCRIPTION_CREATED: 'SUBSCRIPTION_CREATED',
    SUBSCRIPTION_CANCELLED: 'SUBSCRIPTION_CANCELLED',
    SUBSCRIPTION_RENEWED: 'SUBSCRIPTION_RENEWED',
    PAYMENT_FAILED: 'PAYMENT_FAILED',
    WEBHOOK_PROCESSING_FAILED: 'WEBHOOK_PROCESSING_FAILED',
  },
}));

// Import after mocking
const { getBillingService, WebhookSignatureError, SubscriptionExistsError, BillingError } =
  await import('@/server/services/billing');
const billingService = getBillingService();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Valid UUID required by validateMetadataUserId (z.guid())
const TEST_USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: TEST_USER_ID,
    subscriptionStatus: 'trialing',
    stripeCustomerId: null,
    subscriptionId: null,
    ...overrides,
  };
}

function makeStored(overrides: Record<string, unknown> = {}) {
  return { subscriptionId: 'sub-123', status: 'past_due', version: 'v1', ...overrides };
}

const NOTHING_STORED = makeStored({ subscriptionId: null, status: 'trialing' });

function makeInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-123',
    billing_reason: null,
    parent: {
      subscription_details: {
        subscription: 'sub-123',
      },
    },
    ...overrides,
  };
}

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-123',
    status: 'active',
    metadata: { userId: TEST_USER_ID },
    ...overrides,
  };
}

function makeEvent(type: string, dataObject: unknown): unknown {
  return {
    id: 'evt-123',
    type,
    data: { object: dataObject },
  };
}

export function setupBillingService() {
  mockConfig.STRIPE_WEBHOOK_SECRET = 'whsec_test_mock';
  mockIsWebhookProcessed.mockResolvedValue(false);
  mockMarkWebhookProcessed.mockResolvedValue(undefined);
  mockAuditLog.mockResolvedValue(undefined);
  mockStripeSubscriptionsRetrieve.mockResolvedValue(makeSubscription());
  mockFindUserById.mockResolvedValue(makeUser());
  mockFindSubscription.mockResolvedValue(makeStored());
  mockChangeVersionUnlessStored.mockResolvedValue(true);
}

export {
  mockStripeCheckoutCreate,
  mockStripeBillingPortalCreate,
  mockStripeWebhooksConstructEvent,
  mockStripeSubscriptionsRetrieve,
  mockFindUserById,
  mockFindSubscription,
  mockChangeVersionUnlessStored,
  mockUpdateUserSubscription,
  mockUpdateSubscriptionStatus,
  mockClient,
  mockIsWebhookProcessed,
  mockMarkWebhookProcessed,
  mockAuditLog,
  mockAuditLogWithClient,
  mockLogger,
  stripeClientOptions,
  mockConfig,
  mockHasRenewalAuditLog,
  getBillingService,
  WebhookSignatureError,
  SubscriptionExistsError,
  BillingError,
  billingService,
  TEST_USER_ID,
  makeUser,
  makeStored,
  NOTHING_STORED,
  makeInvoice,
  makeSubscription,
  makeEvent,
};
