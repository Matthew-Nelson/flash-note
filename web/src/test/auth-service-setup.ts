import { vi } from 'vitest';

// Import this setup before the auth service so its dependencies are mocked.
// Mock config before importing (config.ts calls process.exit without DATABASE_URL)
vi.mock('@/server/db/config', () => ({
  config: { PILOT_MODE: false },
  BCRYPT_ROUNDS: 12,
  LEGAL_DOCUMENT_VERSIONS: { baa: '0.1', terms_of_service: '0.1', privacy_policy: '0.1' },
  EMAIL_VERIFICATION_TOKEN_EXPIRY_HOURS: 24,
  PASSWORD_RESET_TOKEN_EXPIRY_MINUTES: 15,
  SESSION_IDLE_TTL_MS: 24 * 60 * 60 * 1000,
  SESSION_ABSOLUTE_MAX_MS: 7 * 24 * 60 * 60 * 1000,
  SESSION_REFRESH_THRESHOLD: 0.5,
  MAX_SESSIONS_PER_USER: 5,
  SESSION_COOKIE_MAX_AGE_SECONDS: 7 * 24 * 60 * 60,
  isProduction: false,
}));

// --- Mocks (vi.hoisted ensures declarations are available when vi.mock factories run) ---

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

const mockAuditLog = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const mockAuditLogWithClient = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const mockGetAccountLockoutStatus = vi.hoisted(() => vi.fn());
const mockRecordFailedAttempt = vi.hoisted(() => vi.fn());
const mockResetFailedAttempts = vi.hoisted(() => vi.fn());
const mockCreateToken = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());
const mockSendPilotInviteRedeemedEmail = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog, logWithClient: mockAuditLogWithClient },
}));

vi.mock('@/server/services/lockout', () => ({
  getAccountLockoutStatus: mockGetAccountLockoutStatus,
  recordFailedAttempt: mockRecordFailedAttempt,
  resetFailedAttempts: mockResetFailedAttempts,
}));

const mockValidateAndConsumeToken = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/token', () => ({
  createToken: mockCreateToken,
  validateAndConsumeToken: mockValidateAndConsumeToken,
}));

vi.mock('@/server/services/email', () => ({
  sendPilotInviteRedeemedEmail: mockSendPilotInviteRedeemedEmail,
  sendVerificationEmail: mockSendVerificationEmail,
}));

// Mock bcrypt — keep compare functional for testing
vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn(),
    hash: vi.fn(() => Promise.resolve('$2a$12$hashedvalue')),
  },
}));

export {
  mockLogger,
  mockAuditLog,
  mockAuditLogWithClient,
  mockGetAccountLockoutStatus,
  mockRecordFailedAttempt,
  mockResetFailedAttempts,
  mockCreateToken,
  mockSendVerificationEmail,
  mockSendPilotInviteRedeemedEmail,
  mockValidateAndConsumeToken,
};

export const context = { ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' };
