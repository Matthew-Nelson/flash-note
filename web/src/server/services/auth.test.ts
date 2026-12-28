import { describe, it, expect, vi } from 'vitest';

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

import {
  mockDbQuery,
  mockClientQuery,
  mockGetPoolClient,
  setupMockClient,
  createMockUserRow,
} from '@/test/dal-helpers';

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

vi.mock('./lockout', () => ({
  getAccountLockoutStatus: mockGetAccountLockoutStatus,
  recordFailedAttempt: mockRecordFailedAttempt,
  resetFailedAttempts: mockResetFailedAttempts,
}));

const mockValidateAndConsumeToken = vi.hoisted(() => vi.fn());

vi.mock('./token', () => ({
  createToken: mockCreateToken,
  validateAndConsumeToken: mockValidateAndConsumeToken,
}));

vi.mock('./email', () => ({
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

import bcrypt from 'bcryptjs';

import { login, register, completePasswordReset, verifyEmail, sanitizeUser } from './auth';
import type { User } from '@/server/types';

// Helper to build a User object from a mock row
function buildUser(overrides: Partial<User> = {}): User {
  const row = createMockUserRow();
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    stripeCustomerId: row.stripe_customer_id,
    subscriptionId: row.subscription_id,
    subscriptionStatus: row.subscription_status as User['subscriptionStatus'],
    trialEndsAt: row.trial_ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    failedLoginAttempts: row.failed_login_attempts,
    lockedUntil: row.locked_until,
    lastFailedLoginAt: row.last_failed_login_at,
    emailVerified: row.email_verified,
    emailVerifiedAt: row.email_verified_at,
    organizationId: row.organization_id,
    isDeleted: row.is_deleted,
    deletedAt: row.deleted_at,
    ...overrides,
  };
}

const context = { ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' };

describe('auth service', () => {
  describe('login', () => {
    it('returns user and token on successful login', async () => {
      const userRow = createMockUserRow({ email_verified: true });
      // findUserByEmail
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: false, failedAttempts: 0, lockedUntil: null,
      });
      mockResetFailedAttempts.mockResolvedValueOnce(undefined);

      const mockClient = setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] })  // Lock user, password unchanged
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })  // COUNT sessions
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })  // INSERT session
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const result = await login('test@example.com', 'password123', context);

      expect(result).toMatchObject({
        success: true,
        user: { id: 'test-user-id', email: 'test@example.com' },
        token: expect.any(String),
        emailVerificationRequired: false,
      });
      expect(mockClientQuery.mock.calls[0][0]).toBe('BEGIN');
      expect(mockClientQuery.mock.calls[4][0]).toBe('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('issues no session when the password changed after it was checked', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({ isLocked: false });
      const mockClient = setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] })  // Lock user: hash no longer matches
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await expect(login('test@example.com', 'Password1', context)).resolves.toEqual({
        success: false, error: 'invalid_credentials',
      });
      expect(mockClientQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO sessions'), expect.anything(),
      );
      expect(mockClient.release).toHaveBeenCalled();
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: 'test-user-id', action: 'LOGIN_FAILED',
        metadata: { emailProvided: true, reason: 'credentials_changed' },
      }));
    });

    it.each([true, false])('handles session denial=%s without issuing a token', async (denied) => {
      const failure = new Error('Database unavailable');
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({ isLocked: false });
      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] });
      if (denied) {
        mockClientQuery.mockResolvedValueOnce({ rows: [{ count: '0', pilot_access_denied: true }] });
        await expect(login('test@example.com', 'Password1', context)).resolves.toEqual({
          success: false, error: 'pilot_access_ended',
        });
        expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          userId: 'test-user-id', action: 'LOGIN_FAILED',
          metadata: { emailProvided: true, reason: 'session_access_denied' },
        }));
      } else {
        mockClientQuery.mockRejectedValueOnce(failure);
        await expect(login('test@example.com', 'Password1', context)).rejects.toBe(failure);
        expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
          userId: 'test-user-id', action: 'LOGIN_FAILED', status: 'FAILURE',
          metadata: { emailProvided: true, reason: 'session_error' }, ...context,
        });
      }
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
    });

    it('uses DUMMY_HASH when user does not exist (timing safety)', async () => {
      // findUserByEmail returns null
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);
      mockRecordFailedAttempt.mockResolvedValueOnce({ alreadyLocked: false });

      const result = await login('nobody@example.com', 'password123', context);

      expect(result.success).toBe(false);
      // bcrypt.compare should still be called (with DUMMY_HASH)
      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
      expect(vi.mocked(bcrypt.compare).mock.calls[0][1]).toBe(
        '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/X4.VTtYq1IpHBBUGK'
      );
      // recordFailedAttempt MUST be called even for non-existent user (timing equalization)
      expect(mockRecordFailedAttempt).toHaveBeenCalledWith(null, context);
      expect(mockRecordFailedAttempt).toHaveBeenCalledTimes(1);
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'LOGIN_FAILED', metadata: { emailProvided: true },
      }));
    });

    it('returns invalid_credentials on wrong password', async () => {
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);
      mockRecordFailedAttempt.mockResolvedValueOnce({ alreadyLocked: false });

      const result = await login('test@example.com', 'wrong', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      // recordFailedAttempt called with real user ID (not null) when user exists
      expect(mockRecordFailedAttempt).toHaveBeenCalledWith('test-user-id', context);
      // H-4: the audit row identifies the account by ID and never carries the email
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'LOGIN_FAILED', status: 'FAILURE',
        metadata: { emailProvided: true }, ...context,
      });
    });

    it('records why a wrong password was refused during a lock, with no extra lookup', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);
      mockRecordFailedAttempt.mockResolvedValueOnce({ alreadyLocked: true });

      expect(await login('test@example.com', 'wrong', context)).toEqual({ success: false, error: 'invalid_credentials' });

      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'LOGIN_FAILED', status: 'FAILURE',
        metadata: { emailProvided: true, reason: 'account_locked' }, ...context,
      });
      expect(mockDbQuery).toHaveBeenCalledTimes(1);
      expect(mockGetAccountLockoutStatus).not.toHaveBeenCalled();
    });

    it('returns invalid_credentials for locked account (no lockout reveal)', async () => {
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: true, failedAttempts: 5,
        lockedUntil: new Date(Date.now() + 15 * 60 * 1000),
      });

      const result = await login('test@example.com', 'password123', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      // A locked account must not reach session creation or reset its counter
      expect(mockGetPoolClient).not.toHaveBeenCalled();
      expect(mockResetFailedAttempts).not.toHaveBeenCalled();
    });

    it('fails secure when lockout check throws', async () => {
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockRejectedValueOnce(new Error('db error'));

      const result = await login('test@example.com', 'password123', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: 'test-user-id', action: 'LOGIN_FAILED',
        metadata: { emailProvided: true, reason: 'lockout_check_failed' },
      }));
      // Fail-secure: no session may be created when lockout state is unknown
      expect(mockGetPoolClient).not.toHaveBeenCalled();
      expect(mockResetFailedAttempts).not.toHaveBeenCalled();
    });

    it('still allows login if recordFailedAttempt throws (for valid user, wrong password)', async () => {
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);
      mockRecordFailedAttempt.mockRejectedValueOnce(new Error('lockout db error'));

      const result = await login('test@example.com', 'wrong', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'service_auth', errorType: 'lockout_record_failed' }),
        'Lockout service error during failed attempt recording'
      );
    });

    it('fires LOGIN_FAILED audit when locked account submits correct password', async () => {
      // User exists with correct password, but account is locked.
      // The normal recordFailedAttempt path is bypassed when password is valid.
      // Verify the audit trail is still complete (Fix 6 / HIPAA requirement).
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never); // correct password
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: true, failedAttempts: 5,
        lockedUntil: new Date(Date.now() + 15 * 60 * 1000),
      });

      const result = await login('test@example.com', 'correct-password', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      // Verify LOGIN_FAILED audit fired with reason: account_locked
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          userId: 'test-user-id',
          action: 'LOGIN_FAILED',
          status: 'FAILURE',
          metadata: expect.objectContaining({ reason: 'account_locked' }),
        })
      );
    });

    it('resets failed attempts on successful login', async () => {
      const userRow = createMockUserRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: false, failedAttempts: 3, lockedUntil: null,
      });
      mockResetFailedAttempts.mockResolvedValueOnce(undefined);

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await login('test@example.com', 'password123', context);

      expect(mockResetFailedAttempts).toHaveBeenCalledWith('test-user-id');
    });

    it('logs successful login at info level', async () => {
      const userRow = createMockUserRow({ email_verified: true });
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: false, failedAttempts: 0, lockedUntil: null,
      });
      mockResetFailedAttempts.mockResolvedValueOnce(undefined);

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const result = await login('test@example.com', 'password123', context);
      expect(result.success).toBe(true);
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'service_auth', userId: expect.any(String) }),
        'Login successful'
      );
    });

    it('still completes login when resetFailedAttempts fails, and logs an audit-flagged error', async () => {
      const userRow = createMockUserRow({ email_verified: true });
      mockDbQuery.mockResolvedValueOnce({ rows: [userRow] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: false, failedAttempts: 2, lockedUntil: null,
      });
      const resetErr = new Error('lockout db unavailable');
      mockResetFailedAttempts.mockRejectedValueOnce(resetErr);

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const result = await login('test@example.com', 'password123', context);

      expect(result).toMatchObject({
        success: true,
        user: { id: 'test-user-id' },
        token: expect.any(String),
      });
      expect(mockLogger.error).toHaveBeenCalledWith(
        { err: resetErr, source: 'service_auth', errorType: 'lockout_reset_failed', audit: true },
        'Lockout service error during failed attempts reset'
      );
    });

    it('wraps a non-Error thrown by resetFailedAttempts before logging', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockResolvedValueOnce({
        isLocked: false, failedAttempts: 0, lockedUntil: null,
      });
      mockResetFailedAttempts.mockRejectedValueOnce('redis timeout');

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'test-user-id' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await login('test@example.com', 'password123', context);

      expect(result.success).toBe(true);
      const [logContext] = mockLogger.error.mock.calls[0] as [{ err: unknown; errorType: string }];
      expect(logContext.errorType).toBe('lockout_reset_failed');
      expect(logContext.err).toBeInstanceOf(Error);
      expect((logContext.err as Error).message).toBe('redis timeout');
    });

    it('logs an audit-flagged error when recordFailedAttempt throws a non-Error', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);
      mockRecordFailedAttempt.mockRejectedValueOnce('connection reset');

      const result = await login('test@example.com', 'wrong', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      const [logContext] = mockLogger.error.mock.calls[0] as [Record<string, unknown>];
      expect(logContext).toMatchObject({ source: 'service_auth', errorType: 'lockout_record_failed', audit: true });
      expect((logContext.err as Error).message).toBe('connection reset');
    });

    it('fails secure and logs an audit-flagged error when the lockout check throws a non-Error', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });
      vi.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockGetAccountLockoutStatus.mockRejectedValueOnce('query cancelled');

      const result = await login('test@example.com', 'password123', context);

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
      // Fail-secure: no session may be created when lockout state is unknown
      expect(mockGetPoolClient).not.toHaveBeenCalled();
      expect(mockResetFailedAttempts).not.toHaveBeenCalled();
      const [logContext] = mockLogger.error.mock.calls[0] as [Record<string, unknown>];
      expect(logContext).toMatchObject({ source: 'service_auth', errorType: 'lockout_check_failed', audit: true });
      expect((logContext.err as Error).message).toBe('query cancelled');
    });
  });

  describe('register', () => {
    it('creates user, session, legal acceptances in transaction', async () => {
      // findUserByEmail returns null (no existing user)
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })  // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })  // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })  // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })  // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })  // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })  // session insert
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', context);

      // Email comes from the mocked user row, not the request
      expect(result).toMatchObject({
        success: true,
        user: { email: 'test@example.com' },
        token: expect.any(String),
      });
      expect(mockClient.release).toHaveBeenCalled();
      // All writes ride one transaction: BEGIN first, COMMIT last
      expect(mockClientQuery.mock.calls[0][0]).toBe('BEGIN');
      expect(mockClientQuery.mock.calls[7][0]).toBe('COMMIT');
    });

    it('returns email_exists when user already registered', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });

      const result = await register('existing@example.com', 'Password1', context);

      expect(result).toEqual({ success: false, error: 'email_exists' });
    });

    it('rolls back transaction on failure', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockRejectedValueOnce(new Error('insert failed'))  // createUserWithClient
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      await expect(register('new@example.com', 'Password1', context))
        .rejects.toThrow('insert failed');
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns email_exists on unique constraint violation (TOCTOU race)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail — no user (race window)

      const mockClient = setupMockClient();
      const pgError = new Error('duplicate key value violates unique constraint');
      Object.assign(pgError, { code: '23505' });

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockRejectedValueOnce(pgError)       // createUserWithClient — unique violation
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await register('race@example.com', 'Password1', context);

      expect(result).toEqual({ success: false, error: 'email_exists' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('fires audit logs inside the transaction via logWithClient (Rule 9)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      await register('new@example.com', 'Password1', context);

      // REGISTER and LEGAL_CONSENT_ACCEPTED should both be called via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ action: 'REGISTER' })
      );
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ action: 'LEGAL_CONSENT_ACCEPTED' })
      );
    });

    it('does not fail registration if verification email fails', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      mockCreateToken.mockRejectedValueOnce(new Error('token creation failed'));

      const result = await register('new@example.com', 'Password1', context);

      // Registration should still succeed, and no email is sent without a token
      expect(result).toMatchObject({ success: true });
      expect(mockSendVerificationEmail).not.toHaveBeenCalled();
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'EMAIL_VERIFICATION_SENT', status: 'FAILURE',
        metadata: { reason: 'token_or_email_failed' }, ...context,
      });
    });

    it('logs verification email failures (including non-Error rejections) without failing registration', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [createMockUserRow()] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockRejectedValueOnce('resend 503');

      const result = await register('new@example.com', 'Password1', context);

      expect(result.success).toBe(true);
      expect(mockSendVerificationEmail).toHaveBeenCalledWith('new@example.com', 'verification-token');
      const [logContext, message] = mockLogger.error.mock.calls[0] as [Record<string, unknown>, string];
      expect(message).toBe('Failed to send verification email');
      expect(logContext).toMatchObject({ source: 'service_auth', errorType: 'verification_email_failed' });
      expect((logContext.err as Error).message).toBe('resend 503');
      // PII: the email address must not appear in the log context or the audit row
      expect(JSON.stringify(logContext)).not.toContain('new@example.com');
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ action: 'EMAIL_VERIFICATION_SENT', status: 'FAILURE' })
      );
      expect(JSON.stringify(mockAuditLog.mock.calls)).not.toContain('new@example.com');
    });

    it('records legal acceptances with null IP and user agent when the request context lacks them', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [createMockUserRow()] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });
      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', {});

      expect(result.success).toBe(true);
      const legalInserts = mockClientQuery.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO legal_acceptances')
      );
      expect(legalInserts).toHaveLength(3);
      for (const [, params] of legalInserts) {
        const [userId, , , ip, userAgent] = params as unknown[];
        expect(userId).toBe('test-user-id');
        expect(ip).toBeNull();
        expect(userAgent).toBeNull();
      }
    });

    it('logs successful registration at info level', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })  // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', context);
      expect(result.success).toBe(true);
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'service_auth', userId: expect.any(String) }),
        'Registration successful'
      );
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'EMAIL_VERIFICATION_SENT', status: 'SUCCESS', metadata: undefined, ...context,
      });
      expect(mockSendVerificationEmail).toHaveBeenCalledBefore(mockAuditLog);
    });

    it.each([null, 'new@example.com'])('redeems a beta invite bound to %s and audits redemption', async (invitedEmail) => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const inviteCodeRow = {
        id: 'code-1',
        code: 'ABCD1234',
        type: 'beta' as const,
        invited_email: invitedEmail,
        organization_id: null,
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [inviteCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] });                   // markCodeAsUsed
      if (invitedEmail) mockClientQuery.mockResolvedValueOnce({ rows: [{ tester_role: 'pt' }] });
      mockClientQuery
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })    // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] }) // session insert
        .mockResolvedValueOnce({ rows: [] });                  // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);
      mockSendPilotInviteRedeemedEmail.mockRejectedValueOnce(new Error('email unavailable'));

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'ABCD1234',
      });

      // The operator notice is sent for pilot invites only, and its failure must not fail signup.
      expect(result.success).toBe(true);
      if (invitedEmail) {
        expect(mockSendPilotInviteRedeemedEmail).toHaveBeenCalledExactlyOnceWith('pt', userRow.id);
      } else {
        expect(mockSendPilotInviteRedeemedEmail).not.toHaveBeenCalled();
      }
      expect(mockClient.release).toHaveBeenCalled();

      // Verify markCodeAsUsed was called (7th client query = UPDATE invite_codes)
      expect(mockClientQuery.mock.calls[6][0]).toContain('UPDATE invite_codes');
      if (invitedEmail) {
        expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE pilot_access'), [
          'code-1', userRow.id,
        ]);
      }
      // Only recruiters get the demo cases.
      expect(mockClientQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO patients'), expect.anything(),
      );

      // Verify INVITE_CODE_REDEEMED audit was logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'INVITE_CODE_REDEEMED',
          metadata: { codeId: 'code-1' },
        })
      );
    });

    describe('with a recruiter invite', () => {
      function arrangeRecruiterSignup(failingNoteType?: string) {
        mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail
        const mockClient = setupMockClient();
        const userRow = createMockUserRow();
        mockClientQuery.mockImplementation((...args) => {
          const [sql, params] = args as [string, unknown[]];
          if (sql.includes('FROM invite_codes')) {
            return Promise.resolve({ rows: [{
              id: 'code-1', code: 'ABCD1234', type: 'beta', invited_email: 'new@example.com',
              organization_id: null, created_by: 'admin-user', used_by: null, used_at: null,
              expires_at: new Date(Date.now() + 86_400_000), is_active: true, created_at: new Date(),
            }] });
          }
          if (sql.includes('INSERT INTO users')) return Promise.resolve({ rows: [userRow] });
          if (sql.includes('UPDATE pilot_access')) return Promise.resolve({ rows: [{ tester_role: 'recruiter' }] });
          if (sql.includes('INSERT INTO clinical_notes')) {
            const [, , , , noteType, content, , , modality] = params as string[];
            if (noteType === failingNoteType) return Promise.reject(new Error('insert failed'));
            return Promise.resolve({ rows: [{
              id: `note-${noteType}`, note_type: noteType, content: JSON.parse(content) as unknown, modality,
            }] });
          }
          return Promise.resolve({ rows: [{ id: 'row-1', count: '0' }] });
        });
        return { mockClient, userRow };
      }
      const statements = () => mockClientQuery.mock.calls.map(([sql]) => sql as string);

      it('seeds both demo cases before commit and audits them as system actions', async () => {
        const { mockClient, userRow } = arrangeRecruiterSignup();

        const result = await register('new@example.com', 'Password1', { ...context, inviteCode: 'ABCD1234' });

        expect(result.success).toBe(true);
        expect(statements().filter((sql) => sql.includes('INSERT INTO clinical_notes'))).toHaveLength(2);
        expect(statements().at(-1)).toBe('COMMIT');
        const provenance = { source: 'recruiter_demo_seed', targetUserId: userRow.id };
        expect(mockAuditLogWithClient).toHaveBeenCalledWith(mockClient, {
          userId: null, action: 'PATIENT_CREATED', status: 'SUCCESS',
          metadata: { ...provenance, patientId: 'row-1' },
        });
        for (const noteType of ['initial_eval', 'progress_note']) {
          expect(mockAuditLogWithClient).toHaveBeenCalledWith(mockClient, {
            userId: null, action: 'NOTE_SAVED', status: 'SUCCESS',
            metadata: expect.objectContaining({ ...provenance, noteType, noteId: `note-${noteType}` }) as unknown,
          });
        }
      });

      it('rolls the signup back when seeding fails', async () => {
        arrangeRecruiterSignup('progress_note');

        await expect(
          register('new@example.com', 'Password1', { ...context, inviteCode: 'ABCD1234' }),
        ).rejects.toThrow('insert failed');

        expect(statements()).not.toContain('COMMIT');
        expect(statements().at(-1)).toBe('ROLLBACK');
        expect(mockSendVerificationEmail).not.toHaveBeenCalled();
      });
    });

    it('registers with clinic invite code, joins org, fires ORG_MEMBER_JOINED audit', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-2',
        code: 'CLIN5678',
        type: 'clinic' as const,
        organization_id: 'org-1',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ max_seats: 10, name: 'Test Clinic' }] }) // findOrganizationByIdForUpdate
        .mockResolvedValueOnce({ rows: [{ count: '3' }] })    // countBillableSeats
        .mockResolvedValueOnce({ rows: [] })                   // addMember
        .mockResolvedValueOnce({ rows: [] })                   // updateUserOrganization
        .mockResolvedValueOnce({ rows: [] })                   // markCodeAsUsed
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })    // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] }) // session insert
        .mockResolvedValueOnce({ rows: [] });                  // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'CLIN5678',
      });

      expect(result).toMatchObject({ success: true, user: { organizationId: 'org-1' } });
      expect(mockClient.release).toHaveBeenCalled();

      // Verify addMember was called (9th client query = INSERT INTO organization_members)
      expect(mockClientQuery.mock.calls[8][0]).toContain('INSERT INTO organization_members');

      // Verify updateUserOrganization was called (10th client query = UPDATE users SET organization_id)
      expect(mockClientQuery.mock.calls[9][0]).toContain('organization_id');

      // Verify ORG_MEMBER_JOINED audit was logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'ORG_MEMBER_JOINED',
          metadata: { organizationId: 'org-1', source: 'registration' },
        })
      );

      // Verify INVITE_CODE_REDEEMED audit was also logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'INVITE_CODE_REDEEMED',
          metadata: { codeId: 'code-2' },
        })
      );
    });

    it('returns invalid_invite_code when code not found in transaction', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] })  // findByCodeForUpdate — not found
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'BADCODE1',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: null, reason: 'not_found' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns no_seats_available when org is full', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-3',
        code: 'FULL1234',
        type: 'clinic' as const,
        organization_id: 'org-full',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ max_seats: 5, name: 'Full Clinic' }] }) // findOrganizationByIdForUpdate
        .mockResolvedValueOnce({ rows: [{ count: '5' }] })    // countBillableSeats — at limit
        .mockResolvedValueOnce({ rows: [] });                  // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'FULL1234',
      });

      expect(result).toEqual({ success: false, error: 'no_seats_available' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(
        mockClientQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO organization_members'))
      ).toBe(false);
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns invalid_invite_code when code is expired (validateCodeRedeemable fails)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const expiredCodeRow = {
        id: 'code-expired',
        code: 'EXPIRED1',
        type: 'beta' as const,
        organization_id: null,
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() - 1000), // expired
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                 // BEGIN
        .mockResolvedValueOnce({ rows: [expiredCodeRow] })   // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [] });                // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'EXPIRED1',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: 'INVITE_CODE_VALIDATION_FAILED',
          metadata: { codeId: 'code-expired', reason: 'expired' },
        })
      );
      expect(mockClient.release).toHaveBeenCalledBefore(mockAuditLog);
    });

    it('returns invalid_invite_code when clinic code has no organizationId', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeNoOrg = {
        id: 'code-no-org',
        code: 'NOORG123',
        type: 'clinic' as const,
        organization_id: null, // clinic code missing org
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                  // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeNoOrg] })   // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })           // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })   // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })   // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })   // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] });                 // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'NOORG123',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: 'code-no-org', reason: 'organization_unavailable' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns invalid_invite_code when clinic code org not found', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-bad-org',
        code: 'BADORG12',
        type: 'clinic' as const,
        organization_id: 'org-gone',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                  // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })     // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })           // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })   // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })   // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })   // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] })                  // findOrganizationByIdForUpdate — not found
        .mockResolvedValueOnce({ rows: [] });                 // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'BADORG12',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: 'code-bad-org', reason: 'organization_unavailable' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

  });

  describe('verifyEmail', () => {
    it('consumes token and marks email verified in a single transaction', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] })  // markEmailVerified
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const userId = await verifyEmail('valid-token', context);

      expect(userId).toBe('user-1');
      expect(mockClient.release).toHaveBeenCalled();

      // Verify transaction sequence
      expect(mockClientQuery.mock.calls[0][0]).toBe('BEGIN');
      // markEmailVerified updates users table
      expect(mockClientQuery.mock.calls[1][0]).toContain('email_verified = TRUE');
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ userId: 'user-1', action: 'EMAIL_VERIFICATION_SUCCESS', status: 'SUCCESS' })
      );
      expect(mockClientQuery.mock.calls[2][0]).toBe('COMMIT');
    });

    it('returns null for invalid/expired/consumed token', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce(null);
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const userId = await verifyEmail('bad-token', context);

      expect(userId).toBeNull();
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('rolls back if markEmailVerified fails', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockRejectedValueOnce(new Error('db error'))  // markEmailVerified fails
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      await expect(verifyEmail('valid-token', context)).rejects.toThrow('db error');
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('passes client to validateAndConsumeToken for transaction atomicity', async () => {
      setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] })  // markEmailVerified
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await verifyEmail('valid-token', context);

      // validateAndConsumeToken should receive the client as 3rd arg
      expect(mockValidateAndConsumeToken).toHaveBeenCalledWith(
        'valid-token',
        'email_verification',
        expect.objectContaining({ query: mockClientQuery })
      );
    });

    it('returns null when password_reset token submitted to email verification (type confusion)', async () => {
      // verifyEmail calls validateAndConsumeToken with type='email_verification'.
      // If a password_reset token is submitted, consumeToken returns null due to
      // the token_type mismatch enforced by SQL WHERE clause (Gap 3 coverage).
      // This tests that the type parameter is correctly passed through the service layer.
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce(null); // type mismatch → null
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await verifyEmail('password-reset-token-value', context);

      expect(result).toBeNull();
      // Verify verifyEmail always passes 'email_verification' as the token type
      expect(mockValidateAndConsumeToken).toHaveBeenCalledWith(
        'password-reset-token-value',
        'email_verification',
        expect.anything()
      );
      expect(mockClient.release).toHaveBeenCalled();
    });
  });

  describe('completePasswordReset', () => {
    it('consumes token, updates password, deletes sessions, resets lockout in transaction', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })              // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // updatePassword — 1 row affected
        .mockResolvedValueOnce({ rows: [] })              // deleteSessionsByUserId
        .mockResolvedValueOnce({ rows: [] })              // resetLockout
        .mockResolvedValueOnce({ rows: [] });             // COMMIT

      const result = await completePasswordReset('valid-token', 'NewPass1', context);

      expect(result).toEqual({ success: true, userId: 'user-1' });
      expect(mockClient.release).toHaveBeenCalled();

      // Verify transaction sequence
      expect(mockClientQuery.mock.calls[0][0]).toBe('BEGIN');
      expect(mockClientQuery.mock.calls[1][0]).toContain('UPDATE users');
      expect(mockClientQuery.mock.calls[2][0]).toContain('DELETE FROM sessions');
      expect(mockClientQuery.mock.calls[3][0]).toContain('failed_login_attempts = 0');
      expect(mockClientQuery.mock.calls[4][0]).toBe('COMMIT');
      expect(mockDbQuery).not.toHaveBeenCalled();
    });

    it('returns invalid_token when token is invalid/expired/consumed', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce(null);
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await completePasswordReset('bad-token', 'NewPass1', context);

      expect(result).toEqual({ success: false, error: 'invalid_token' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('writes the audit row on the transaction client', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })              // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // updatePassword
        .mockResolvedValueOnce({ rows: [] })              // deleteSessionsByUserId
        .mockResolvedValueOnce({ rows: [] })              // resetLockout
        .mockResolvedValueOnce({ rows: [] });             // COMMIT

      await completePasswordReset('valid-token', 'NewPass1', context);

      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'PASSWORD_RESET_SUCCESS',
          metadata: { sessionsInvalidated: true },
        })
      );
    });

    it('returns not_found when user does not exist or is deleted', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })              // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // updatePassword — 0 rows affected
        .mockResolvedValueOnce({ rows: [] });             // ROLLBACK

      const result = await completePasswordReset('valid-token', 'NewPass1', context);

      expect(result).toEqual({ success: false, error: 'not_found' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('rolls back on transaction failure', async () => {
      const mockClient = setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                    // BEGIN
        .mockRejectedValueOnce(new Error('update failed'))      // updatePassword fails
        .mockResolvedValueOnce({ rows: [] });                   // ROLLBACK

      await expect(completePasswordReset('valid-token', 'NewPass1', context))
        .rejects.toThrow('update failed');
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('passes client to validateAndConsumeToken for transaction atomicity', async () => {
      setupMockClient();
      mockValidateAndConsumeToken.mockResolvedValueOnce('user-1');
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })              // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // updatePassword
        .mockResolvedValueOnce({ rows: [] })              // deleteSessionsByUserId
        .mockResolvedValueOnce({ rows: [] })              // resetLockout
        .mockResolvedValueOnce({ rows: [] });             // COMMIT

      await completePasswordReset('valid-token', 'NewPass1', context);

      expect(mockValidateAndConsumeToken).toHaveBeenCalledWith(
        'valid-token',
        'password_reset',
        expect.objectContaining({ query: mockClientQuery })
      );
    });
  });

  describe('sanitizeUser', () => {
    it('strips sensitive fields', () => {
      const user = buildUser();
      const sanitized = sanitizeUser(user);

      expect(sanitized).toEqual({
        id: user.id,
        email: user.email,
        subscriptionStatus: user.subscriptionStatus,
        trialEndsAt: user.trialEndsAt,
        emailVerified: user.emailVerified,
        organizationId: user.organizationId,
      });

      // Sensitive fields should not be present
      expect(sanitized).not.toHaveProperty('passwordHash');
      expect(sanitized).not.toHaveProperty('failedLoginAttempts');
      expect(sanitized).not.toHaveProperty('lockedUntil');
      expect(sanitized).not.toHaveProperty('lastFailedLoginAt');
    });
  });
});
