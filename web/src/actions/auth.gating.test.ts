import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toFormData } from '@/test/form-data';
import {
  registerAction,
  requestPasswordResetAction,
  resetPasswordAction,
  verifyEmailAction,
  resendVerificationAction,
  validateResetTokenAction,
  validateInviteCodeAction,
} from './auth';
import { checkRateLimit } from '@/server/lib/rate-limit';

const mocks = vi.hoisted(() => ({
  config: { REGISTRATION_MODE: 'open', PILOT_MODE: false },
  register: vi.fn(),
  completePasswordReset: vi.fn(),
  verifyEmail: vi.fn(),
  isTokenValid: vi.fn(),
  findUserIdFromToken: vi.fn(),
  createToken: vi.fn(),
  findUserByEmail: vi.fn(),
  findUserById: vi.fn(),
  findByCode: vi.fn(),
  validateCodeRedeemable: vi.fn(),
  auditLog: vi.fn(),
}));

vi.mock('@/server/db/config', () => ({ config: mocks.config }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: vi.fn(() => Promise.resolve({ ipAddress: undefined, userAgent: undefined })),
}));
vi.mock('@/server/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(() => Promise.resolve({ success: true })),
  isFirstRefusal: vi.fn(() => Promise.resolve(false)),
  registerRateLimit: 'registerRateLimit',
  verificationCompleteRateLimit: 'verificationCompleteRateLimit',
  verificationResendRateLimit: 'verificationResendRateLimit',
  passwordResetRequestRateLimit: 'passwordResetRequestRateLimit',
  passwordResetCompleteRateLimit: 'passwordResetCompleteRateLimit',
  passwordResetValidateRateLimit: 'passwordResetValidateRateLimit',
  inviteCodeValidateRateLimit: 'inviteCodeValidateRateLimit',
}));
vi.mock('@/server/lib/session-cookie', () => ({}));
vi.mock('@/server/services/auth', () => ({
  register: mocks.register,
  completePasswordReset: mocks.completePasswordReset,
  verifyEmail: mocks.verifyEmail,
}));
vi.mock('@/server/services/token', () => ({
  isTokenValid: mocks.isTokenValid,
  findUserIdFromToken: mocks.findUserIdFromToken,
  createToken: mocks.createToken,
}));
vi.mock('@/server/services/email', () => ({}));
vi.mock('@/server/dal/users', () => ({
  findUserByEmail: mocks.findUserByEmail,
  findUserById: mocks.findUserById,
}));
vi.mock('@/server/dal/sessions', () => ({}));
vi.mock('@/server/dal/invite-codes', () => ({
  findByCode: mocks.findByCode,
  validateCodeRedeemable: mocks.validateCodeRedeemable,
}));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mocks.auditLog } }));
vi.mock('@/server/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

const signup = (overrides: Record<string, string> = {}) => toFormData({
  email: 'new@example.test',
  password: 'Fictional1',
  confirmPassword: 'Fictional1',
  acceptedLegalTerms: 'true',
  ...overrides,
});

beforeEach(() => {
  mocks.config.REGISTRATION_MODE = 'open';
});

describe('registration gating', () => {
  it('creates no account while registration is closed', async () => {
    mocks.config.REGISTRATION_MODE = 'closed';

    expect(await registerAction(signup())).toEqual({ success: false, error: 'registration_closed' });
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it.each([undefined, '   '])('requires an invite code in invite mode (got %j)', async (code) => {
    mocks.config.REGISTRATION_MODE = 'invite';

    const result = await registerAction(signup(code === undefined ? {} : { inviteCode: code }));

    expect(result).toMatchObject({ success: false, error: 'invite_code_required' });
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown', null, null, 'not_found'],
    ['unredeemable', { id: 'code-1' }, 'expired', 'expired'],
  ])('refuses and audits an %s invite code before creating anything', async (_name, code, refusal, reason) => {
    mocks.config.REGISTRATION_MODE = 'invite';
    mocks.findByCode.mockResolvedValue(code);
    mocks.validateCodeRedeemable.mockReturnValue(refusal);

    const result = await registerAction(signup({ inviteCode: ' abc123 ' }));

    expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
    expect(mocks.findByCode).toHaveBeenCalledWith('ABC123');
    expect(mocks.register).not.toHaveBeenCalled();
    expect(mocks.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
      metadata: { codeId: code?.id ?? null, reason },
    }));
  });
});

describe('invalid input', () => {
  it.each([
    ['requestPasswordResetAction', () => requestPasswordResetAction(toFormData({ email: 'nope' }))],
    ['resetPasswordAction', () => resetPasswordAction(toFormData({ token: '', password: 'weak' }))],
    ['verifyEmailAction', () => verifyEmailAction(new FormData())],
    ['resendVerificationAction', () => resendVerificationAction(toFormData({ email: 'nope' }))],
    ['validateInviteCodeAction', () => validateInviteCodeAction(new FormData())],
  ])('%s refuses it before spending a rate limit attempt or reading data', async (_name, call) => {
    expect(await call()).toMatchObject({ success: false, error: 'validation_error' });
    for (const untouched of [
      checkRateLimit, mocks.findUserByEmail, mocks.completePasswordReset, mocks.verifyEmail, mocks.findByCode,
    ]) {
      expect(untouched).not.toHaveBeenCalled();
    }
  });

  it('reports a malformed reset token as invalid without looking it up', async () => {
    expect(await validateResetTokenAction('')).toEqual({ success: true, data: { valid: false } });
    expect(mocks.isTokenValid).not.toHaveBeenCalled();
  });
});

describe('a request with no client IP', () => {
  it.each([
    ['registerAction', 'registerRateLimit', () => registerAction(signup())],
    ['requestPasswordResetAction', 'passwordResetRequestRateLimit', () => requestPasswordResetAction(toFormData({ email: 'a@example.test' }))],
    ['resetPasswordAction', 'passwordResetCompleteRateLimit', () => resetPasswordAction(toFormData({ token: 'a'.repeat(64), password: 'Fictional1', confirmPassword: 'Fictional1' }))],
    ['verifyEmailAction', 'verificationCompleteRateLimit', () => verifyEmailAction(toFormData({ token: 'a'.repeat(64) }))],
    ['resendVerificationAction', 'verificationResendRateLimit', () => resendVerificationAction(toFormData({ email: 'a@example.test' }))],
    ['validateResetTokenAction', 'passwordResetValidateRateLimit', () => validateResetTokenAction('a'.repeat(64))],
    ['validateInviteCodeAction', 'inviteCodeValidateRateLimit', () => validateInviteCodeAction(toFormData({ code: 'ABC123' }))],
  ])('%s is still limited, in one shared bucket', async (_name, limiter, call) => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ success: false, limit: 1, remaining: 0, reset: 0 });

    expect(await call()).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(checkRateLimit).toHaveBeenCalledWith(limiter, 'unknown');
  });
});

describe('a spent verification link', () => {
  it('is refused when its owner is still unverified', async () => {
    mocks.verifyEmail.mockResolvedValue(null);
    mocks.findUserIdFromToken.mockResolvedValue('user-1');
    mocks.findUserById.mockResolvedValue({ emailVerified: false });

    const result = await verifyEmailAction(toFormData({ token: 'a'.repeat(64) }));

    expect(result).toEqual({ success: false, error: 'invalid_token' });
    expect(mocks.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'EMAIL_VERIFICATION_FAILED', status: 'FAILURE',
    }));
  });
});
