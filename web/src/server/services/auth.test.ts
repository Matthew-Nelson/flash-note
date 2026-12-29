import { describe, it, expect } from 'vitest';
import { mockAuditLogWithClient, mockValidateAndConsumeToken, context } from '@/test/auth-service-setup';
import { mockDbQuery, mockClientQuery, setupMockClient, createMockUserRow } from '@/test/dal-helpers';
import { completePasswordReset, verifyEmail, sanitizeUser } from './auth';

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

describe('auth service', () => {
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
      // the token_type mismatch enforced by SQL WHERE clause.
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
