import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { resetFakeRedis, setFakeRedisMode } from '@/test/fake-redis';
import { toFormData } from '@/test/form-data';

/**
 * Runs the credential actions against the real limiters and the real IP
 * extraction. Only Redis and the code behind the limits are replaced.
 */

const mockLogin = vi.hoisted(() => vi.fn());
const mockRegister = vi.hoisted(() => vi.fn());
const mockCompletePasswordReset = vi.hoisted(() => vi.fn());
const mockVerifyEmail = vi.hoisted(() => vi.fn());
const mockIsTokenValid = vi.hoisted(() => vi.fn());
const mockFindUserByEmail = vi.hoisted(() => vi.fn());
const mockFindByCode = vi.hoisted(() => vi.fn());
const mockLoggerError = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn<(entry: unknown) => Promise<void>>(() => Promise.resolve()));
const request = vi.hoisted(() => ({ ip: null as string | null }));

vi.mock('@/server/lib/redis', async () => ({ redis: (await import('@/test/fake-redis')).fakeRedis }));
vi.mock('@/server/lib/logger', () => ({ logger: { error: mockLoggerError } }));
vi.mock('@/server/lib/get-session', () => ({ getSession: vi.fn() }));
vi.mock('@/server/db/config', () => ({ config: { REGISTRATION_MODE: 'invite', PILOT_MODE: false, TRUSTED_PROXY_COUNT: 0 } }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog } }));
vi.mock('@/server/services/email', () => ({ sendVerificationEmail: vi.fn(), sendPasswordResetEmail: vi.fn() }));
vi.mock('@/server/services/auth', () => ({
  login: mockLogin,
  register: mockRegister,
  completePasswordReset: mockCompletePasswordReset,
  confirmFictionalOnly: vi.fn(),
  verifyEmail: mockVerifyEmail,
}));
vi.mock('@/server/services/token', () => ({ isTokenValid: mockIsTokenValid, findUserIdFromToken: vi.fn(), createToken: vi.fn() }));
vi.mock('@/server/dal/users', () => ({ findUserByEmail: mockFindUserByEmail, findUserById: vi.fn() }));
vi.mock('@/server/dal/sessions', () => ({ deleteSession: vi.fn() }));
vi.mock('@/server/dal/invite-codes', () => ({ findByCode: mockFindByCode, validateCodeRedeemable: vi.fn() }));
vi.mock('next/headers', () => ({
  headers: vi.fn(() => Promise.resolve({ get: (name: string) => (name === 'x-forwarded-for' ? request.ip : null) })),
  cookies: vi.fn(),
}));

import {
  loginAction,
  registerAction,
  requestPasswordResetAction,
  resetPasswordAction,
  resendVerificationAction,
  validateInviteCodeAction,
  validateResetTokenAction,
  verifyEmailAction,
} from './auth';

const EMAIL = 'pt@example.com';
const LIMITED = { success: false, error: 'rate_limit_exceeded' };
const REFUSED_CREDENTIALS = { success: false, error: 'invalid_credentials' };

const attemptLogin = (email: string) => loginAction(toFormData({ email, password: 'Password1' }));

describe('credential action rate limits', () => {
  let now = Date.parse('2026-01-01T00:00:00Z');

  beforeEach(() => {
    // The limiters remember blocked keys in memory between tests; an hour later those blocks are over
    now += 60 * 60 * 1000;
    vi.useFakeTimers({ now });
    resetFakeRedis();
    request.ip = '203.0.113.7';
    mockLogin.mockResolvedValue(REFUSED_CREDENTIALS);
    mockCompletePasswordReset.mockResolvedValue({ success: false, error: 'invalid_token' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('login', () => {
    it.each([
      ['a known IP', '203.0.113.7'],
      ['an unknown IP', null],
    ])('stops %s from trying a password on more than 30 accounts', async (_label, ip) => {
      request.ip = ip;
      for (let i = 0; i < 30; i++) {
        expect(await attemptLogin(`user${i}@example.com`)).toEqual(REFUSED_CREDENTIALS);
      }

      expect(await attemptLogin('user30@example.com')).toEqual(LIMITED);
      expect(mockLogin).toHaveBeenCalledTimes(30);

      request.ip = '198.51.100.9';
      expect(await attemptLogin('user30@example.com')).toEqual(REFUSED_CREDENTIALS);
    });

    it('counts a whole IPv6 /64 as one visitor, and other /64s separately', async () => {
      for (let i = 0; i < 30; i++) {
        request.ip = `2001:db8:0:1::${(i + 1).toString(16)}`;
        expect(await attemptLogin(`user${i}@example.com`)).toEqual(REFUSED_CREDENTIALS);
      }

      request.ip = '2001:db8:0:1:ffff:ffff:ffff:ffff';
      expect(await attemptLogin('user30@example.com')).toEqual(LIMITED);
      expect(mockLogin).toHaveBeenCalledTimes(30);

      request.ip = '2001:db8:0:2::1';
      expect(await attemptLogin('user30@example.com')).toEqual(REFUSED_CREDENTIALS);
    });

    it('still allows only 5 attempts on one account from one IP, whatever the email casing', async () => {
      for (let i = 0; i < 5; i++) {
        expect(await attemptLogin(EMAIL)).toEqual(REFUSED_CREDENTIALS);
      }

      expect(await attemptLogin('PT@Example.com')).toEqual(LIMITED);
      expect(mockLogin).toHaveBeenCalledTimes(5);
    });

    it('does not let one blocked account use up the attempts of others on the same IP', async () => {
      for (let i = 0; i < 40; i++) await attemptLogin(EMAIL);
      expect(mockLogin).toHaveBeenCalledTimes(5);

      // 5 of the shared 30 are gone, not all of them
      for (let i = 0; i < 25; i++) {
        expect(await attemptLogin(`colleague${i}@example.com`)).toEqual(REFUSED_CREDENTIALS);
      }
      expect(await attemptLogin('colleague25@example.com')).toEqual(LIMITED);
    });
  });

  const ipLimitedActions: [name: string, limit: number, act: () => Promise<unknown>, guarded: Mock][] = [
    [
      'register',
      3,
      () => registerAction(toFormData({ email: EMAIL, password: 'Password1', confirmPassword: 'Password1', acceptedLegalTerms: 'true', inviteCode: 'ABCD-1234' })),
      mockFindByCode,
    ],
    ['password reset request', 3, () => requestPasswordResetAction(toFormData({ email: EMAIL })), mockFindUserByEmail],
    [
      'password reset complete',
      5,
      () => resetPasswordAction(toFormData({ token: 'token', password: 'Password1', confirmPassword: 'Password1' })),
      mockCompletePasswordReset,
    ],
    ['password reset validate', 10, () => validateResetTokenAction('token'), mockIsTokenValid],
    ['verification complete', 10, () => verifyEmailAction(toFormData({ token: 'token' })), mockVerifyEmail],
    ['verification resend', 3, () => resendVerificationAction(toFormData({ email: EMAIL })), mockFindUserByEmail],
    ['invite code validate', 10, () => validateInviteCodeAction(toFormData({ code: 'ABCD-1234' })), mockFindByCode],
  ];

  it.each(ipLimitedActions)('%s allows a whole IPv6 /64 only %i requests', async (_name, limit, act, guarded) => {
    for (let i = 0; i < limit; i++) {
      request.ip = `2001:db8:0:1::${(i + 1).toString(16)}`;
      expect(await act()).not.toEqual(LIMITED);
    }

    request.ip = '2001:db8:0:1:ffff:ffff:ffff:ffff';
    expect(await act()).toEqual(LIMITED);
    expect(guarded).toHaveBeenCalledTimes(limit);

    request.ip = '2001:db8:0:2::1';
    expect(await act()).not.toEqual(LIMITED);
  });

  it('records refused invite codes only for the signups the rate limit lets through', async () => {
    mockFindByCode.mockResolvedValue(null);
    for (let i = 0; i < 10; i++) {
      await registerAction(toFormData({
        email: `user${i}@example.com`, password: 'Password1', confirmPassword: 'Password1',
        acceptedLegalTerms: 'true', inviteCode: `ABCD-${1000 + i}`,
      }));
    }

    const refusals = mockAuditLog.mock.calls.filter(([entry]) =>
      (entry as { action: string }).action === 'INVITE_CODE_VALIDATION_FAILED');
    expect(refusals).toHaveLength(3);
  });

  describe.each([
    ['login', 5, () => attemptLogin(EMAIL), mockLogin] satisfies (typeof ipLimitedActions)[number],
    ...ipLimitedActions,
  ])('%s while Redis is unavailable', (_name, _limit, act, guarded) => {
    it.each(['hang', 'throw'] as const)('is refused with service_unavailable (%s)', async (mode) => {
      setFakeRedisMode(mode);

      // Settled either way, so an escaping error shows up as a failed assertion below
      const outcome = Promise.allSettled([act()]);
      await vi.advanceTimersByTimeAsync(5000);

      expect(await outcome).toEqual([{ status: 'fulfilled', value: { success: false, error: 'service_unavailable' } }]);
      expect(guarded).not.toHaveBeenCalled();

      expect(mockLoggerError).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(mockLoggerError.mock.calls);
      expect(logged).not.toContain(EMAIL);
      expect(logged).not.toContain('203.0.113.7');
    });
  });
});
