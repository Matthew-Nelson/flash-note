'use server';

import { redirect } from 'next/navigation';

import {
  loginSchema,
  registerSchema,
  pilotRegisterSchema,
  confirmFictionalOnlySchema,
  verifyEmailSchema,
  resendVerificationSchema,
  requestPasswordResetSchema,
  fullResetPasswordSchema,
  validateResetTokenSchema,
  validateInviteCodeSchema,
} from '@/lib/schemas/auth';
import { refuseOverLimit, requireSession } from '@/server/lib/action-guard';
import { getRequestContext } from '@/server/lib/request-context';
import { ipNetwork } from '@/server/lib/request-utils';
import { setSessionCookie, clearSessionCookie, getSessionToken, hashSessionToken } from '@/server/lib/session-cookie';
import { sanitizeFieldErrors } from '@/server/lib/validation';
import {
  apiRateLimit,
  checkRateLimit,
  isFirstRefusal,
  rateLimitKey,
  loginIpRateLimit,
  loginRateLimit,
  registerRateLimit,
  verificationCompleteRateLimit,
  verificationResendRateLimit,
  passwordResetRequestRateLimit,
  passwordResetCompleteRateLimit,
  passwordResetValidateRateLimit,
  inviteCodeValidateRateLimit,
  type AuthRateLimiter,
  type RateLimitResult,
} from '@/server/lib/rate-limit';
import { config } from '@/server/db/config';
import { login, register, completePasswordReset, confirmFictionalOnly, verifyEmail } from '@/server/services/auth';
import type { SanitizedUser } from '@/server/services/auth';
import { isTokenValid, findUserIdFromToken, createToken } from '@/server/services/token';
import { sendVerificationEmail, sendPasswordResetEmail } from '@/server/services/email';
import { findUserByEmail, findUserById } from '@/server/dal/users';
import { deleteSession } from '@/server/dal/sessions';
import { findByCode, validateCodeRedeemable } from '@/server/dal/invite-codes';
import { auditService } from '@/server/services/audit';
import { logger } from '@/server/lib/logger';
import { AuditAction } from '@/server/types';
import type { SessionContext } from '@/server/types';
import type { ActionResult } from '@/lib/types/actions';

/**
 * Refusal for a denied rate limit check, so an outage is not reported to the user as too many attempts.
 * Reaching the limit is audited once per window for each network, because anyone can repeat it
 * and audit rows are permanent. The row holds only the IP: nobody has been identified at this point.
 */
async function rateLimitRefusal(
  result: RateLimitResult,
  limiter: AuthRateLimiter | null,
  ipAddress: string | undefined
): Promise<{ success: false; error: string }> {
  if (result.unavailable) return { success: false, error: 'service_unavailable' };

  if (limiter && await isFirstRefusal(limiter, ipNetwork(ipAddress ?? 'unknown'))) {
    await auditService.log({
      userId: null,
      action: AuditAction.AUTH_RATE_LIMITED,
      status: 'FAILURE',
      metadata: { limiter: limiter.name },
      ipAddress,
    });
  }
  return { success: false, error: 'rate_limit_exceeded' };
}

/** `reason` says why the code was refused. The code itself is never recorded. */
async function auditRefusedInviteCode(codeId: string | null, reason: string, context: SessionContext): Promise<void> {
  await auditService.log({
    userId: null,
    action: AuditAction.INVITE_CODE_VALIDATION_FAILED,
    status: 'FAILURE',
    metadata: { codeId, reason },
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });
}

/** Hash of the session token this browser already has. The cookie is untrusted, and only its hash is looked up. */
async function browserSessionHash(): Promise<string | undefined> {
  const token = await getSessionToken();
  return token ? hashSessionToken(token) : undefined;
}

// --- Actions ---

export async function loginAction(formData: FormData): Promise<ActionResult<{ user: SanitizedUser; emailVerificationRequired: boolean }>> {
  const raw = Object.fromEntries(formData);
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['email', 'password']) };
  }

  const { email, password } = parsed.data;
  const context = await getRequestContext();

  const ip = context.ipAddress ?? 'unknown';

  // Rate limit by IP:email (normalize to prevent case-variant bypass)
  const rl = await checkRateLimit(loginRateLimit, rateLimitKey(ip, email.toLowerCase().trim()));
  if (!rl.success) {
    return rateLimitRefusal(rl, loginRateLimit, context.ipAddress);
  }

  // Then by IP alone, which stops one IP trying a password on many accounts. Second, so that
  // retries on one blocked account do not use up the attempts of everyone sharing the IP.
  const ipRl = await checkRateLimit(loginIpRateLimit, ipNetwork(ip));
  if (!ipRl.success) {
    return rateLimitRefusal(ipRl, loginIpRateLimit, context.ipAddress);
  }

  const result = await login(email, password, context, await browserSessionHash());

  if (!result.success) {
    // login() has already audited the failure with the user ID and reason
    return { success: false, error: result.error };
  }

  // Audit successful login (fire-and-forget)
  await auditService.log({
    userId: result.user.id,
    action: AuditAction.LOGIN,
    status: 'SUCCESS',
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });

  await setSessionCookie(result.token);

  return { success: true, data: { user: result.user, emailVerificationRequired: result.emailVerificationRequired } };
}

export async function registerAction(formData: FormData): Promise<ActionResult<{ user: SanitizedUser }>> {
  const raw = Object.fromEntries(formData);
  // FormData values are strings — convert boolean fields before Zod parsing
  const input = {
    ...raw,
    acceptedLegalTerms: raw.acceptedLegalTerms === 'true' ? true : raw.acceptedLegalTerms,
    fictionalOnly: raw.fictionalOnly === 'true' ? true : raw.fictionalOnly,
  };
  const parsed = (config.PILOT_MODE ? pilotRegisterSchema : registerSchema).safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        ['email', 'password', 'confirmPassword', 'acceptedLegalTerms', 'fictionalOnly', 'inviteCode'],
      ),
    };
  }

  const { email, password, inviteCode } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(registerRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, registerRateLimit, context.ipAddress);
  }

  // Registration gating
  if (config.REGISTRATION_MODE === 'closed') {
    return { success: false, error: 'registration_closed' };
  }

  const isInviteMode = config.REGISTRATION_MODE === 'invite';
  const normalizedCode = isInviteMode ? inviteCode?.trim().toUpperCase() : undefined;

  if (isInviteMode && !normalizedCode) {
    return { success: false, error: 'invite_code_required' };
  }

  // Pre-validate invite code (fast fail before expensive bcrypt)
  if (normalizedCode) {
    const code = await findByCode(normalizedCode);
    const invalidReason = code ? validateCodeRedeemable(code) : 'not_found';
    if (invalidReason) {
      await auditRefusedInviteCode(code?.id ?? null, invalidReason, context);
      return { success: false, error: 'invalid_invite_code' };
    }
  }

  const result = await register(email, password, {
    ...context,
    inviteCode: normalizedCode,
  }, await browserSessionHash());

  if (!result.success) {
    // Map email_exists → generic code to prevent email enumeration;
    // pass through actionable errors (invalid_invite_code, no_seats_available)
    const error = result.error === 'email_exists' ? 'registration_failed' : result.error;
    return { success: false, error };
  }

  await setSessionCookie(result.token);

  return { success: true, data: { user: result.user } };
}

/** For pilot accounts created before signup asked for this confirmation. */
export async function confirmFictionalOnlyAction(formData: FormData): Promise<ActionResult> {
  const auth = await requireSession();
  if (!auth.success) return auth;
  const session = auth.data;

  const refusal = await refuseOverLimit(apiRateLimit, `confirm-fictional-only:${session.userId}`);
  if (refusal) return refusal;

  const parsed = confirmFictionalOnlySchema.safeParse({ fictionalOnly: formData.get('fictionalOnly') === 'true' });
  if (!parsed.success) return { success: false, error: 'validation_error' };

  if (!session.mustConfirmFictionalOnly) return { success: true };

  try {
    await confirmFictionalOnly(session.userId, await getRequestContext());
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_confirm_fictional_only', errorType: 'confirmation_failed', userId: session.userId }, 'Failed to record the fictional-only confirmation');
    return { success: false, error: 'internal_error' };
  }
  return { success: true };
}

export async function logoutAction(clipboardNotCleared?: unknown): Promise<void> {
  const auth = await requireSession();
  const context = await getRequestContext();

  if (auth.success) {
    const session = auth.data;
    // Delete current session only (not all sessions)
    let sessionDeleted = false;
    try {
      await deleteSession(session.sessionId);
      sessionDeleted = true;
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_logout', errorType: 'session_delete_failed', audit: true }, 'Failed to delete session during logout');
    }

    // Audit — status reflects whether session was actually deleted (fire-and-forget)
    await auditService.log({
      userId: session.userId,
      action: AuditAction.LOGOUT,
      status: sessionDeleted ? 'SUCCESS' : 'FAILURE',
      metadata: sessionDeleted ? undefined : { reason: 'session_deletion_failed' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  } else if (auth.error === 'service_unavailable') {
    // No user ID to put in an audit row, so this log is the only record that the session row remains
    logger.error({ source: 'action_logout', errorType: 'session_lookup_failed', audit: true }, 'Signed out without deleting the session: its lookup failed');
  }

  await clearSessionCookie();

  // redirect throws internally — must be called last
  redirect(clipboardNotCleared === true ? '/login?notice=clipboard_not_cleared' : '/login');
}

export async function requestPasswordResetAction(formData: FormData): Promise<ActionResult> {
  const raw = Object.fromEntries(formData);
  const parsed = requestPasswordResetSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['email']) };
  }

  const { email } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(passwordResetRequestRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, passwordResetRequestRateLimit, context.ipAddress);
  }

  // Anti-enumeration: always return success regardless of whether user exists
  const user = await findUserByEmail(email);

  if (user) {
    let emailSent = false;
    try {
      const token = await createToken(user.id, 'password_reset');
      await sendPasswordResetEmail(email, token);
      emailSent = true;
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_password_reset', errorType: 'token_email_failed' }, 'Password reset token/email failed');
    }

    // Audit (fire-and-forget)
    await auditService.log({
      userId: user.id,
      action: AuditAction.PASSWORD_RESET_REQUESTED,
      status: emailSent ? 'SUCCESS' : 'FAILURE',
      metadata: emailSent ? undefined : { reason: 'token_or_email_failed' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  return { success: true };
}

export async function resetPasswordAction(formData: FormData): Promise<ActionResult> {
  const raw = Object.fromEntries(formData);
  const parsed = fullResetPasswordSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['token', 'password', 'confirmPassword']) };
  }

  const { token, password } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(passwordResetCompleteRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, passwordResetCompleteRateLimit, context.ipAddress);
  }

  let result: Awaited<ReturnType<typeof completePasswordReset>>;
  try {
    result = await completePasswordReset(token, password, context);
  } catch (error) {
    // A failure here says nothing about the link, so it must not be reported as expired.
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_reset_password', errorType: 'password_reset_failed', audit: true }, 'Password reset failed');
    return { success: false, error: 'service_unavailable' };
  }
  if (!result.success) {
    // Audit with appropriate action based on error type (fire-and-forget)
    const isTokenError = result.error === 'invalid_token';
    await auditService.log({
      userId: null,
      action: isTokenError ? AuditAction.PASSWORD_RESET_TOKEN_INVALID : AuditAction.PASSWORD_RESET_FAILED,
      status: 'FAILURE',
      metadata: { reason: result.error },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return { success: false, error: 'reset_failed' };
  }

  return { success: true };
}

export async function verifyEmailAction(formData: FormData): Promise<ActionResult<{ alreadyVerified?: boolean }>> {
  const raw = Object.fromEntries(formData);
  const parsed = verifyEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['token']) };
  }

  const { token } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(verificationCompleteRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, verificationCompleteRateLimit, context.ipAddress);
  }

  let userId: string | null;
  try {
    userId = await verifyEmail(token, context);
  } catch (error) {
    // A failure here says nothing about the link, so it must not be reported as expired.
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_verify_email', errorType: 'email_verification_failed', audit: true }, 'Email verification failed');
    return { success: false, error: 'service_unavailable' };
  }

  if (!userId) {
    // Token invalid — check if user is already verified (idempotent handling)
    const tokenUserId = await findUserIdFromToken(token, 'email_verification');

    if (tokenUserId) {
      const user = await findUserById(tokenUserId);
      if (user?.emailVerified) {
        return { success: true, data: { alreadyVerified: true } };
      }
    }

    // Audit (fire-and-forget)
    await auditService.log({
      userId: null,
      action: AuditAction.EMAIL_VERIFICATION_FAILED,
      status: 'FAILURE',
      metadata: { reason: 'invalid_or_expired_token' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return { success: false, error: 'invalid_token' };
  }

  return { success: true, data: {} };
}

export async function resendVerificationAction(formData: FormData): Promise<ActionResult> {
  const raw = Object.fromEntries(formData);
  const parsed = resendVerificationSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['email']) };
  }

  const { email } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(verificationResendRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, verificationResendRateLimit, context.ipAddress);
  }

  // Anti-enumeration: always return success
  const user = await findUserByEmail(email);

  if (user && !user.emailVerified) {
    let emailSent = false;
    try {
      const token = await createToken(user.id, 'email_verification');
      await sendVerificationEmail(email, token);
      emailSent = true;
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'action_resend_verification', errorType: 'token_email_failed' }, 'Verification token/email failed');
    }

    // Audit (fire-and-forget)
    await auditService.log({
      userId: user.id,
      action: AuditAction.EMAIL_VERIFICATION_RESENT,
      status: emailSent ? 'SUCCESS' : 'FAILURE',
      metadata: emailSent ? undefined : { reason: 'token_or_email_failed' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  return { success: true };
}

export async function validateResetTokenAction(token: string): Promise<ActionResult<{ valid: boolean }>> {
  const parsed = validateResetTokenSchema.safeParse({ token });
  if (!parsed.success) {
    return { success: true, data: { valid: false } };
  }

  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(passwordResetValidateRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, passwordResetValidateRateLimit, context.ipAddress);
  }

  const valid = await isTokenValid(parsed.data.token, 'password_reset');
  return { success: true, data: { valid } };
}

export async function validateInviteCodeAction(formData: FormData): Promise<ActionResult<{ valid: boolean; type?: string }>> {
  const raw = Object.fromEntries(formData);
  const parsed = validateInviteCodeSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors, ['code']) };
  }

  const { code } = parsed.data;
  const context = await getRequestContext();

  // Rate limit by IP
  const rl = await checkRateLimit(inviteCodeValidateRateLimit, ipNetwork(context.ipAddress ?? 'unknown'));
  if (!rl.success) {
    return rateLimitRefusal(rl, inviteCodeValidateRateLimit, context.ipAddress);
  }

  // Only validate codes when registration is in invite mode
  if (config.REGISTRATION_MODE !== 'invite') {
    return { success: true, data: { valid: false } };
  }

  const uppercased = code.trim().toUpperCase();
  const inviteCode = await findByCode(uppercased);
  const invalidReason = inviteCode ? validateCodeRedeemable(inviteCode) : 'not_found';
  const valid = invalidReason === null;

  // Audit (fire-and-forget)
  if (invalidReason) {
    await auditRefusedInviteCode(inviteCode?.id ?? null, invalidReason, context);
  } else if (inviteCode) {
    await auditService.log({
      userId: null,
      action: AuditAction.INVITE_CODE_VALIDATED,
      status: 'SUCCESS',
      metadata: { codeId: inviteCode.id },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  return { success: true, data: { valid, type: valid ? inviteCode?.type : undefined } };
}