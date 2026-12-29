import { describe, it, expect, vi } from 'vitest';
import {
  mockLogger,
  mockAuditLog,
  mockGetAccountLockoutStatus,
  mockRecordFailedAttempt,
  mockResetFailedAttempts,
  context,
} from '@/test/auth-service-setup';
import {
  mockDbQuery,
  mockClientQuery,
  mockGetPoolClient,
  setupMockClient,
  createMockUserRow,
} from '@/test/dal-helpers';
import bcrypt from 'bcryptjs';
import { login } from './auth';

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
      // The audit row identifies the account by ID and never carries the email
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
      // Verify the audit trail is still complete (HIPAA requirement).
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
});
