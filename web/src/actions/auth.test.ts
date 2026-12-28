import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toFormData } from '@/test/form-data';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import { createMockSession } from '@/test/factories/session-factory';

// --- Mocks (vi.hoisted ensures declarations are available when vi.mock factories run) ---
// Implementations are passed to vi.fn(impl) because mockReset: true wipes anything armed with
// .mockResolvedValue() / .mockReturnValue() before each test.

const mockRedirect = vi.hoisted(() => vi.fn());
const mockLogin = vi.hoisted(() => vi.fn());
const mockRegister = vi.hoisted(() => vi.fn());
const mockCompletePasswordReset = vi.hoisted(() => vi.fn());
const mockConfirmFictionalOnly = vi.hoisted(() => vi.fn());
const mockVerifyEmail = vi.hoisted(() => vi.fn());
const mockIsTokenValid = vi.hoisted(() => vi.fn());
const mockFindUserIdFromToken = vi.hoisted(() => vi.fn());
const mockCreateToken = vi.hoisted(() => vi.fn());
const mockSendVerificationEmail = vi.hoisted(() => vi.fn());
const mockSendPasswordResetEmail = vi.hoisted(() => vi.fn());
const mockSetSessionCookie = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const mockClearSessionCookie = vi.hoisted(() => vi.fn(() => Promise.resolve(undefined)));
const mockGetSessionToken = vi.hoisted(() => vi.fn<() => Promise<string | null>>(() => Promise.resolve(null)));
const mockGetSession = vi.hoisted(() => vi.fn());
const mockFindUserByEmail = vi.hoisted(() => vi.fn());
const mockFindUserById = vi.hoisted(() => vi.fn());
const mockDeleteSession = vi.hoisted(() => vi.fn());
const mockFindByCode = vi.hoisted(() => vi.fn());
const mockValidateCodeRedeemable = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn<(entry: unknown) => Promise<undefined>>(() => Promise.resolve(undefined)));
const mockConfig = vi.hoisted(() => ({
  REGISTRATION_MODE: 'open',
  PILOT_MODE: false,
  WEB_URL: 'http://localhost:3000',
  EMAIL_FROM_NAME: 'FlashNote',
  EMAIL_FROM_ADDRESS: 'noreply@flashnote.test',
  TRUSTED_PROXY_COUNT: 1,
}));

vi.mock('next/navigation', () => ({
  redirect: (...args: unknown[]) => {
    mockRedirect(...args);
    throw new Error('NEXT_REDIRECT');
  },
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(() => Promise.resolve({
    get: (name: string) => {
      if (name === 'x-forwarded-for') return '127.0.0.1';
      if (name === 'user-agent') return 'TestAgent/1.0';
      return null;
    },
  })),
  cookies: vi.fn(() => Promise.resolve({
    set: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  })),
}));

vi.mock('@/server/services/auth', () => ({
  login: mockLogin,
  register: mockRegister,
  completePasswordReset: mockCompletePasswordReset,
  confirmFictionalOnly: mockConfirmFictionalOnly,
  verifyEmail: mockVerifyEmail,
}));

vi.mock('@/server/services/token', () => ({
  isTokenValid: mockIsTokenValid,
  findUserIdFromToken: mockFindUserIdFromToken,
  createToken: mockCreateToken,
}));

vi.mock('@/server/services/email', () => ({
  sendVerificationEmail: mockSendVerificationEmail,
  sendPasswordResetEmail: mockSendPasswordResetEmail,
}));

vi.mock('@/server/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(() => Promise.resolve({ success: true, limit: 0, remaining: 0, reset: 0 })),
  isFirstRefusal: vi.fn(),
  rateLimitKey: (ip: string, id?: string) => id ? `${ip}:${id}` : ip,
  apiRateLimit: null,
  loginIpRateLimit: null,
  loginRateLimit: null,
  registerRateLimit: null,
  verificationCompleteRateLimit: null,
  verificationResendRateLimit: null,
  passwordResetRequestRateLimit: null,
  passwordResetCompleteRateLimit: null,
  passwordResetValidateRateLimit: null,
  inviteCodeValidateRateLimit: null,
}));

vi.mock('@/server/lib/session-cookie', () => ({
  setSessionCookie: mockSetSessionCookie,
  clearSessionCookie: mockClearSessionCookie,
  getSessionToken: mockGetSessionToken,
  hashSessionToken: (token: string) => `hash of ${token}`,
}));

vi.mock('@/server/lib/get-session', () => ({
  getSession: mockGetSession,
}));

vi.mock('@/server/dal/users', () => ({
  findUserByEmail: mockFindUserByEmail,
  findUserById: mockFindUserById,
}));

vi.mock('@/server/dal/sessions', () => ({
  deleteSession: mockDeleteSession,
}));

vi.mock('@/server/dal/invite-codes', () => ({
  findByCode: mockFindByCode,
  validateCodeRedeemable: mockValidateCodeRedeemable,
}));

vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog },
}));

vi.mock('@/server/db/config', () => ({
  config: mockConfig,
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

import {
  loginAction,
  registerAction,
  confirmFictionalOnlyAction,
  logoutAction,
  requestPasswordResetAction,
  resetPasswordAction,
  verifyEmailAction,
  resendVerificationAction,
  validateResetTokenAction,
  validateInviteCodeAction,
} from './auth';

import { checkRateLimit } from '@/server/lib/rate-limit';

/** The whole refusal for a form in which exactly these fields are invalid. */
const invalidFields = (...fields: string[]) => ({
  success: false,
  error: 'validation_error',
  fieldErrors: Object.fromEntries(fields.map((field) => [field, ['Validation failed']])),
});

describe('auth actions', () => {
  beforeEach(() => {
    mockConfig.REGISTRATION_MODE = 'open';
    mockConfig.PILOT_MODE = false;
  });

  describe('validation errors name the invalid fields with a generic message', () => {
    const passwords = { password: 'Password1', confirmPassword: 'Password1' };
    const signup = { ...passwords, email: 'a@b.com', acceptedLegalTerms: 'true' };

    it.each([
      ['loginAction', ['email'], loginAction, { email: 'bad', password: 'x' }],
      ['loginAction', ['password'], loginAction, { email: 'a@b.com', password: '' }],
      ['registerAction', ['confirmPassword'], registerAction, { ...signup, confirmPassword: 'Password2' }],
      ['registerAction', ['inviteCode'], registerAction, { ...signup, inviteCode: 'A'.repeat(21) }],
      ['requestPasswordResetAction', ['email'], requestPasswordResetAction, { email: 'bad' }],
      ['resetPasswordAction', ['token', 'password', 'confirmPassword'], resetPasswordAction, {}],
      ['resetPasswordAction', ['confirmPassword'], resetPasswordAction, { ...passwords, token: 't', confirmPassword: 'Password2' }],
      ['verifyEmailAction', ['token'], verifyEmailAction, { token: '' }],
      ['resendVerificationAction', ['email'], resendVerificationAction, { email: 'bad' }],
      ['validateInviteCodeAction', ['code'], validateInviteCodeAction, { code: '' }],
    ])('%s: %j', async (_name, invalid, action, fields) => {
      expect(await action(toFormData(fields))).toEqual(invalidFields(...invalid));
      expect(checkRateLimit).not.toHaveBeenCalled();
    });
  });

  describe('loginAction', () => {
    it('rejects invalid input', async () => {
      const result = await loginAction(toFormData({ email: 'not-an-email', password: '' }));

      expect(result).toEqual(invalidFields('email', 'password'));
      expect(mockLogin).not.toHaveBeenCalled();
    });

    it('returns rate_limit_exceeded when rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        success: false, limit: 5, remaining: 0, reset: Date.now(),
      });

      const result = await loginAction(toFormData({ email: 'a@b.com', password: 'pass' }));

      expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expect(mockLogin).not.toHaveBeenCalled();
    });

    it('sets cookie on successful login', async () => {
      mockLogin.mockResolvedValueOnce({
        success: true,
        user: { id: 'u-1', email: 'a@b.com', subscriptionStatus: 'trialing', trialEndsAt: new Date(), emailVerified: true, organizationId: null },
        token: 'session-token',
        emailVerificationRequired: false,
      });

      const result = await loginAction(toFormData({ email: 'a@b.com', password: 'pass' }));

      expect(result).toMatchObject({ success: true, data: { emailVerificationRequired: false } });
      expect(mockSetSessionCookie).toHaveBeenCalledWith('session-token');
    });

    it('returns error code on failed login', async () => {
      mockLogin.mockResolvedValueOnce({ success: false, error: 'invalid_credentials' });

      const result = await loginAction(toFormData({ email: 'a@b.com', password: 'wrong' }));

      expect(result).toEqual({ success: false, error: 'invalid_credentials' });
    });

    it('normalizes email in rate limit key to prevent case-variant bypass', async () => {
      mockLogin.mockResolvedValue({ success: false, error: 'invalid_credentials' });

      await loginAction(toFormData({ email: 'User@Example.COM', password: 'pass' }));

      expect(checkRateLimit).toHaveBeenCalledWith(
        null, // loginRateLimit mock
        '127.0.0.1:user@example.com'
      );
    });

    it('leaves the LOGIN_FAILED audit to the login service so a failure is recorded once', async () => {
      mockLogin.mockResolvedValueOnce({ success: false, error: 'invalid_credentials' });

      await loginAction(toFormData({ email: 'a@b.com', password: 'wrong' }));

      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });

  describe('registerAction', () => {
    it('rejects invalid input', async () => {
      const result = await registerAction(toFormData({ email: 'bad', password: 'x' }));

      expect(result).toEqual(invalidFields('email', 'password', 'confirmPassword', 'acceptedLegalTerms'));
      expect(mockRegister).not.toHaveBeenCalled();
    });

    it('sets cookie on successful registration', async () => {
      mockRegister.mockResolvedValueOnce({
        success: true,
        user: { id: 'u-1', email: 'a@b.com', subscriptionStatus: 'trialing', trialEndsAt: new Date(), emailVerified: false, organizationId: null },
        token: 'new-session-token',
      });

      const result = await registerAction(toFormData({
        email: 'a@b.com',
        password: 'Password1',
        confirmPassword: 'Password1',
        acceptedLegalTerms: 'true',
      }));

      expect(result).toMatchObject({ success: true, data: { user: { id: 'u-1' } } });
      expect(mockSetSessionCookie).toHaveBeenCalledWith('new-session-token');
    });

    it('maps email_exists to generic registration_failed (anti-enumeration)', async () => {
      mockRegister.mockResolvedValueOnce({ success: false, error: 'email_exists' });

      const result = await registerAction(toFormData({
        email: 'a@b.com',
        password: 'Password1',
        confirmPassword: 'Password1',
        acceptedLegalTerms: 'true',
      }));

      expect(result).toEqual({ success: false, error: 'registration_failed' });
    });

    it('passes through actionable error codes (invalid_invite_code)', async () => {
      mockRegister.mockResolvedValueOnce({ success: false, error: 'invalid_invite_code' });

      const result = await registerAction(toFormData({
        email: 'a@b.com',
        password: 'Password1',
        confirmPassword: 'Password1',
        acceptedLegalTerms: 'true',
      }));

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
    });

    it('passes through actionable error codes (no_seats_available)', async () => {
      mockRegister.mockResolvedValueOnce({ success: false, error: 'no_seats_available' });

      const result = await registerAction(toFormData({
        email: 'a@b.com',
        password: 'Password1',
        confirmPassword: 'Password1',
        acceptedLegalTerms: 'true',
      }));

      expect(result).toEqual({ success: false, error: 'no_seats_available' });
    });

    it('returns rate_limit_exceeded when rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        success: false, limit: 3, remaining: 0, reset: Date.now(),
      });

      const result = await registerAction(toFormData({
        email: 'a@b.com',
        password: 'Password1',
        confirmPassword: 'Password1',
        acceptedLegalTerms: 'true',
      }));

      expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
      // Verify service was NOT called (rate limit fires before auth service)
      expect(mockRegister).not.toHaveBeenCalled();
    });
  });

  describe('with a session cookie already in the browser', () => {
    const context = { ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' };
    const signup = { email: 'a@b.com', password: 'Password1', confirmPassword: 'Password1', acceptedLegalTerms: 'true' };

    it.each([
      ['the hash of its token', 'old-token', 'hash of old-token'],
      ['nothing when there is none', null, undefined],
    ])('passes on %s, so that its session is replaced', async (_case, cookie, hash) => {
      mockGetSessionToken.mockResolvedValue(cookie);
      mockLogin.mockResolvedValueOnce({ success: false, error: 'invalid_credentials' });
      mockRegister.mockResolvedValueOnce({ success: false, error: 'email_exists' });

      await loginAction(toFormData({ email: 'a@b.com', password: 'pass' }));
      await registerAction(toFormData(signup));

      expect(mockLogin).toHaveBeenCalledWith('a@b.com', 'pass', context, hash);
      expect(mockRegister).toHaveBeenCalledWith('a@b.com', 'Password1', { ...context, inviteCode: undefined }, hash);
    });
  });

  describe('registerAction in pilot mode', () => {
    const signup = { email: 'a@b.com', password: 'Password1', confirmPassword: 'Password1', inviteCode: 'ABCD-1234' };

    beforeEach(() => {
      mockConfig.PILOT_MODE = true;
      mockConfig.REGISTRATION_MODE = 'invite';
      mockFindByCode.mockResolvedValue({ id: 'code-1' });
      mockValidateCodeRedeemable.mockReturnValue(null);
      mockRegister.mockResolvedValue({ success: true, user: { id: 'u-1' }, token: 'new-session-token' });
    });

    it.each([
      ['nothing', {}],
      ['an unticked box', { fictionalOnly: 'false' }],
      ['only the agreement used outside the pilot', { acceptedLegalTerms: 'true' }],
    ])('refuses a signup that sends %s', async (_label, fields) => {
      const result = await registerAction(toFormData({ ...signup, ...fields }));

      expect(result).toEqual(invalidFields('fictionalOnly'));
      expect(mockRegister).not.toHaveBeenCalled();
      expect(mockSetSessionCookie).not.toHaveBeenCalled();
    });

    it('accepts a signup that confirms fictional patients only', async () => {
      expect(await registerAction(toFormData({ ...signup, fictionalOnly: 'true' }))).toMatchObject({ success: true });
      expect(mockRegister).toHaveBeenCalledTimes(1);
    });
  });

  describe('registerAction with an invite code it refuses', () => {
    const signup = { email: 'a@b.com', password: 'Password1', confirmPassword: 'Password1', acceptedLegalTerms: 'true' };

    beforeEach(() => {
      mockConfig.REGISTRATION_MODE = 'invite';
    });

    it.each([
      ['not_found', null],
      ['already_used', { id: 'code-1' }],
      ['inactive', { id: 'code-1' }],
      ['expired', { id: 'code-1' }],
    ])('records one refusal with the reason %s and not the submitted code', async (reason, code) => {
      mockFindByCode.mockResolvedValueOnce(code);
      mockValidateCodeRedeemable.mockReturnValueOnce(reason);

      expect(await registerAction(toFormData({ ...signup, inviteCode: 'ABCD-1234' }))).toEqual({
        success: false, error: 'invalid_invite_code',
      });

      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: code?.id ?? null, reason },
        ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0',
      });
      expect(JSON.stringify(mockAuditLog.mock.calls)).not.toMatch(/ABCD|a@b\.com/);
      expect(mockRegister).not.toHaveBeenCalled();
    });

    it('leaves a refusal inside the signup transaction to the service, so it is recorded once', async () => {
      mockFindByCode.mockResolvedValueOnce({ id: 'code-1' });
      mockValidateCodeRedeemable.mockReturnValueOnce(null);
      mockRegister.mockResolvedValueOnce({ success: false, error: 'invalid_invite_code' });

      await registerAction(toFormData({ ...signup, inviteCode: 'ABCD-1234' }));

      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('records nothing when no code was submitted', async () => {
      expect(await registerAction(toFormData(signup))).toEqual({ success: false, error: 'invite_code_required' });
      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });

  it('does not accept the pilot confirmation in place of the legal terms outside pilot mode', async () => {
    const result = await registerAction(toFormData({
      email: 'a@b.com', password: 'Password1', confirmPassword: 'Password1', fictionalOnly: 'true',
    }));

    expect(result).toEqual(invalidFields('acceptedLegalTerms'));
    expect(mockRegister).not.toHaveBeenCalled();
  });

  describe('confirmFictionalOnlyAction', () => {
    const confirmed = () => toFormData({ fictionalOnly: 'true' });

    beforeEach(() => {
      mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1', mustConfirmFictionalOnly: true }));
    });

    it('records the confirmation for the signed-in user', async () => {
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: true });
      expect(mockConfirmFictionalOnly).toHaveBeenCalledWith('user-1', { ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' });
    });

    it('requires a session', async () => {
      mockGetSession.mockResolvedValue(null);
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: false, error: 'unauthenticated' });
      expect(mockConfirmFictionalOnly).not.toHaveBeenCalled();
    });

    it.each([
      ['the session lookup', () => mockGetSession.mockRejectedValue(new SessionUnavailableError())],
      ['the rate limit check', () => vi.mocked(checkRateLimit).mockRejectedValueOnce(new Error('Rate limit check failed'))],
    ])('records nothing and returns service_unavailable when %s fails', async (_name, arrange) => {
      arrange();
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: false, error: 'service_unavailable' });
      expect(mockConfirmFictionalOnly).not.toHaveBeenCalled();
    });

    it('refuses an unticked box', async () => {
      expect(await confirmFictionalOnlyAction(new FormData())).toEqual({ success: false, error: 'validation_error' });
      expect(mockConfirmFictionalOnly).not.toHaveBeenCalled();
    });

    it('is rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({ success: false, limit: 1, remaining: 0, reset: 0 });
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expect(mockConfirmFictionalOnly).not.toHaveBeenCalled();
    });

    it('records nothing when no confirmation is needed, as always outside pilot mode', async () => {
      mockGetSession.mockResolvedValue(createMockSession());
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: true });
      expect(mockConfirmFictionalOnly).not.toHaveBeenCalled();
    });

    it('returns a generic error when recording fails', async () => {
      mockConfirmFictionalOnly.mockRejectedValue(new Error('db down'));
      expect(await confirmFictionalOnlyAction(confirmed())).toEqual({ success: false, error: 'internal_error' });
    });
  });

  describe('logoutAction', () => {
    it('deletes current session only and clears cookie', async () => {
      mockGetSession.mockResolvedValueOnce(createMockSession({
        sessionId: 'session-1',
        userId: 'user-1',
        email: 'a@b.com',
      }));
      mockDeleteSession.mockResolvedValueOnce(undefined);

      // redirect throws, so catch it
      await expect(logoutAction()).rejects.toThrow('NEXT_REDIRECT');

      // Deletes the specific session, not all sessions
      expect(mockDeleteSession).toHaveBeenCalledWith('session-1');
      expect(mockClearSessionCookie).toHaveBeenCalled();
      expect(mockRedirect).toHaveBeenCalledWith('/login');
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'LOGOUT',
          status: 'SUCCESS',
        })
      );
    });

    it('still clears cookie and redirects when deleteSession fails, audits FAILURE', async () => {
      mockGetSession.mockResolvedValueOnce(createMockSession({
        sessionId: 'session-1',
        userId: 'user-1',
        email: 'a@b.com',
      }));
      mockDeleteSession.mockRejectedValueOnce(new Error('db error'));

      await expect(logoutAction()).rejects.toThrow('NEXT_REDIRECT');

      expect(mockClearSessionCookie).toHaveBeenCalled();
      expect(mockRedirect).toHaveBeenCalledWith('/login');
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'LOGOUT',
          status: 'FAILURE',
          metadata: { reason: 'session_deletion_failed' },
        })
      );
    });

    it('clears the cookie and logs that the session row remains when the session lookup fails', async () => {
      mockGetSession.mockRejectedValueOnce(new SessionUnavailableError());

      await expect(logoutAction()).rejects.toThrow('NEXT_REDIRECT');

      expect(mockClearSessionCookie).toHaveBeenCalled();
      expect(mockRedirect).toHaveBeenCalledWith('/login');
      expect(mockLogger.error).toHaveBeenCalledWith(
        { source: 'action_logout', errorType: 'session_lookup_failed', audit: true },
        'Signed out without deleting the session: its lookup failed'
      );
    });

    it('carries a failed clipboard clear to the login page as a fixed code', async () => {
      mockGetSession.mockResolvedValueOnce(null);

      await expect(logoutAction(true)).rejects.toThrow('NEXT_REDIRECT');

      expect(mockRedirect).toHaveBeenCalledWith('/login?notice=clipboard_not_cleared');
    });

    // The argument comes from the client, so only a real `true` counts.
    it.each([false, 'true', '/elsewhere', {}])('redirects to plain /login for %o', async (value) => {
      mockGetSession.mockResolvedValueOnce(null);

      await expect(logoutAction(value)).rejects.toThrow('NEXT_REDIRECT');

      expect(mockRedirect).toHaveBeenCalledWith('/login');
    });

    it('just clears cookie and redirects when no session', async () => {
      mockGetSession.mockResolvedValueOnce(null);

      await expect(logoutAction()).rejects.toThrow('NEXT_REDIRECT');

      expect(mockDeleteSession).not.toHaveBeenCalled();
      expect(mockClearSessionCookie).toHaveBeenCalled();
    });
  });

  describe('requestPasswordResetAction', () => {
    it('always returns success (anti-enumeration)', async () => {
      // User exists
      mockFindUserByEmail.mockResolvedValueOnce({ id: 'u-1' });
      mockCreateToken.mockResolvedValueOnce('reset-token');
      mockSendPasswordResetEmail.mockResolvedValueOnce(undefined);

      const result = await requestPasswordResetAction(toFormData({ email: 'a@b.com' }));
      expect(result).toEqual({ success: true });
      expect(mockSendPasswordResetEmail).toHaveBeenCalledWith('a@b.com', 'reset-token');
    });

    it('returns success even when user does not exist', async () => {
      mockFindUserByEmail.mockResolvedValueOnce(null);

      const result = await requestPasswordResetAction(toFormData({ email: 'nobody@b.com' }));
      expect(result).toEqual({ success: true });
      expect(mockCreateToken).not.toHaveBeenCalled();
      expect(mockSendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('audits FAILURE when sendPasswordResetEmail throws', async () => {
      mockFindUserByEmail.mockResolvedValueOnce({ id: 'u-1' });
      mockCreateToken.mockResolvedValueOnce('reset-token');
      mockSendPasswordResetEmail.mockRejectedValueOnce(new Error('email error'));

      const result = await requestPasswordResetAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: true }); // anti-enumeration
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_REQUESTED',
          status: 'FAILURE',
          metadata: { reason: 'token_or_email_failed' },
        })
      );
    });

    it('audits FAILURE when createToken throws', async () => {
      mockFindUserByEmail.mockResolvedValueOnce({ id: 'u-1' });
      mockCreateToken.mockRejectedValueOnce(new Error('db error'));

      const result = await requestPasswordResetAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: true }); // anti-enumeration
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_REQUESTED',
          status: 'FAILURE',
          metadata: { reason: 'token_or_email_failed' },
        })
      );
    });

    it('returns rate_limit_exceeded when rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        success: false, limit: 3, remaining: 0, reset: Date.now(),
      });

      const result = await requestPasswordResetAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expect(mockFindUserByEmail).not.toHaveBeenCalled();
    });
  });

  describe('resetPasswordAction', () => {
    it('returns reset_failed for invalid token', async () => {
      mockCompletePasswordReset.mockResolvedValueOnce({ success: false, error: 'invalid_token' });

      const result = await resetPasswordAction(toFormData({
        token: 'expired',
        password: 'NewPass123',
        confirmPassword: 'NewPass123',
      }));

      expect(result).toEqual({ success: false, error: 'reset_failed' });
      // Audit with TOKEN_INVALID action for token errors
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_TOKEN_INVALID',
          status: 'FAILURE',
          metadata: { reason: 'invalid_token' },
        })
      );
    });

    it('returns reset_failed and audits PASSWORD_RESET_FAILED when service returns not_found', async () => {
      mockCompletePasswordReset.mockResolvedValueOnce({ success: false, error: 'not_found' });

      const result = await resetPasswordAction(toFormData({
        token: 'valid-token',
        password: 'NewPass123',
        confirmPassword: 'NewPass123',
      }));

      expect(result).toEqual({ success: false, error: 'reset_failed' });
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_FAILED',
          status: 'FAILURE',
          metadata: { reason: 'not_found' },
        })
      );
    });

    it('passes token directly to completePasswordReset', async () => {
      mockCompletePasswordReset.mockResolvedValueOnce({ success: true, userId: 'user-1' });

      await resetPasswordAction(toFormData({
        token: 'my-token',
        password: 'NewPass123',
        confirmPassword: 'NewPass123',
      }));

      expect(mockCompletePasswordReset).toHaveBeenCalledWith(
        'my-token',
        'NewPass123',
        expect.objectContaining({ ipAddress: '127.0.0.1' })
      );
    });

    it('returns service_unavailable, not reset_failed, when the reset fails on our side', async () => {
      mockCompletePasswordReset.mockRejectedValueOnce(new Error('db down'));

      const result = await resetPasswordAction(toFormData({
        token: 'valid-token',
        password: 'NewPass123',
        confirmPassword: 'NewPass123',
      }));

      expect(result).toEqual({ success: false, error: 'service_unavailable' });
      expect(mockAuditLog).not.toHaveBeenCalled();
    });

    it('completes password reset for valid token', async () => {
      mockCompletePasswordReset.mockResolvedValueOnce({ success: true, userId: 'user-1' });

      const result = await resetPasswordAction(toFormData({
        token: 'valid-token',
        password: 'NewPass123',
        confirmPassword: 'NewPass123',
      }));

      expect(result).toEqual({ success: true });
    });
  });

  describe('verifyEmailAction', () => {
    it('verifies email for valid token via verifyEmail service', async () => {
      mockVerifyEmail.mockResolvedValueOnce('user-1');

      const result = await verifyEmailAction(toFormData({ token: 'valid' }));

      expect(result).toEqual({ success: true, data: {} });
      expect(mockVerifyEmail).toHaveBeenCalledWith('valid', expect.objectContaining({ ipAddress: '127.0.0.1' }));
    });

    it('returns alreadyVerified for used token if user is verified', async () => {
      mockVerifyEmail.mockResolvedValueOnce(null); // token consumed/invalid
      mockFindUserIdFromToken.mockResolvedValueOnce('user-1');
      mockFindUserById.mockResolvedValueOnce({ emailVerified: true });

      const result = await verifyEmailAction(toFormData({ token: 'used' }));

      expect(result).toEqual({ success: true, data: { alreadyVerified: true } });
    });

    it('returns invalid_token for truly invalid token', async () => {
      mockVerifyEmail.mockResolvedValueOnce(null);
      mockFindUserIdFromToken.mockResolvedValueOnce(null);

      const result = await verifyEmailAction(toFormData({ token: 'garbage' }));

      expect(result).toEqual({ success: false, error: 'invalid_token' });
    });

    it('returns service_unavailable, not invalid_token, when the verification fails on our side', async () => {
      mockVerifyEmail.mockRejectedValueOnce(new Error('db down'));

      const result = await verifyEmailAction(toFormData({ token: 'valid' }));

      expect(result).toEqual({ success: false, error: 'service_unavailable' });
      expect(mockFindUserIdFromToken).not.toHaveBeenCalled();
    });
  });

  describe('resendVerificationAction', () => {
    it('always returns success (anti-enumeration)', async () => {
      mockFindUserByEmail.mockResolvedValueOnce(null);

      const result = await resendVerificationAction(toFormData({ email: 'nobody@b.com' }));
      expect(result).toEqual({ success: true });
      expect(mockSendVerificationEmail).not.toHaveBeenCalled();
    });

    it('sends email for unverified user', async () => {
      mockFindUserByEmail.mockResolvedValueOnce({ id: 'u-1', emailVerified: false });
      mockCreateToken.mockResolvedValueOnce('verify-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await resendVerificationAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: true });
      expect(mockSendVerificationEmail).toHaveBeenCalledWith('a@b.com', 'verify-token');
    });

    it('audits FAILURE when sendVerificationEmail throws', async () => {
      mockFindUserByEmail.mockResolvedValueOnce({ id: 'u-1', emailVerified: false });
      mockCreateToken.mockResolvedValueOnce('verify-token');
      mockSendVerificationEmail.mockRejectedValueOnce(new Error('email error'));

      const result = await resendVerificationAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: true }); // anti-enumeration
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'EMAIL_VERIFICATION_RESENT',
          status: 'FAILURE',
          metadata: { reason: 'token_or_email_failed' },
        })
      );
    });

    it('returns rate_limit_exceeded when rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        success: false, limit: 3, remaining: 0, reset: Date.now(),
      });

      const result = await resendVerificationAction(toFormData({ email: 'a@b.com' }));

      expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expect(mockFindUserByEmail).not.toHaveBeenCalled();
    });
  });

  describe('validateResetTokenAction', () => {
    it('returns valid: true for valid token', async () => {
      mockIsTokenValid.mockResolvedValueOnce(true);

      const result = await validateResetTokenAction('valid-token');

      expect(result).toEqual({ success: true, data: { valid: true } });
    });

    it('returns valid: false for invalid token', async () => {
      mockIsTokenValid.mockResolvedValueOnce(false);

      const result = await validateResetTokenAction('bad-token');

      expect(result).toEqual({ success: true, data: { valid: false } });
    });

    it('returns valid: false for empty token', async () => {
      const result = await validateResetTokenAction('');

      expect(result).toEqual({ success: true, data: { valid: false } });
      expect(mockIsTokenValid).not.toHaveBeenCalled();
    });

    it('returns rate_limit_exceeded when rate limited', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        success: false, limit: 5, remaining: 0, reset: Date.now(),
      });

      const result = await validateResetTokenAction('some-token');

      expect(result).toEqual({ success: false, error: 'rate_limit_exceeded' });
      expect(mockIsTokenValid).not.toHaveBeenCalled();
    });
  });

  describe('validateInviteCodeAction', () => {
    it('returns valid: false when not in invite mode', async () => {
      // mockConfig.REGISTRATION_MODE is 'open' (reset in beforeEach)
      const result = await validateInviteCodeAction(toFormData({ code: 'ABC123' }));

      expect(result).toEqual({ success: true, data: { valid: false } });
      expect(mockFindByCode).not.toHaveBeenCalled();
    });

    it('returns valid: true for a redeemable code in invite mode', async () => {
      mockConfig.REGISTRATION_MODE = 'invite';
      mockFindByCode.mockResolvedValueOnce({ id: 'code-1', type: 'personal', organizationId: null });
      mockValidateCodeRedeemable.mockReturnValueOnce(null); // null = redeemable

      const result = await validateInviteCodeAction(toFormData({ code: ' valid1 ' }));

      expect(result).toEqual({ success: true, data: { valid: true, type: 'personal' } });
      // Code is trimmed and upper-cased before lookup
      expect(mockFindByCode).toHaveBeenCalledWith('VALID1');
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'INVITE_CODE_VALIDATED' })
      );
    });

    it('returns valid: false for an expired code in invite mode', async () => {
      mockConfig.REGISTRATION_MODE = 'invite';
      mockFindByCode.mockResolvedValueOnce({ id: 'code-2', type: 'personal', organizationId: null });
      mockValidateCodeRedeemable.mockReturnValueOnce('expired'); // non-null = not redeemable

      const result = await validateInviteCodeAction(toFormData({ code: 'EXPIRED' }));

      expect(result).toEqual({ success: true, data: { valid: false } });
      expect(mockAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'INVITE_CODE_VALIDATION_FAILED' })
      );
    });

    it('returns valid: false for a nonexistent code in invite mode', async () => {
      mockConfig.REGISTRATION_MODE = 'invite';
      mockFindByCode.mockResolvedValueOnce(null);

      const result = await validateInviteCodeAction(toFormData({ code: 'NOPE00' }));

      expect(result).toEqual({ success: true, data: { valid: false } });
    });
  });
});
