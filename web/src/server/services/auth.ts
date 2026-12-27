import 'server-only';

import bcrypt from 'bcryptjs';

import { getPoolClient } from '@/server/db';
import { logger } from '@/server/lib/logger';
import { BCRYPT_ROUNDS, config, LEGAL_DOCUMENT_VERSIONS } from '@/server/db/config';
import { findUserByEmail, createUserWithClient, lockUserWithPasswordHash, updatePassword, resetLockout, updateUserOrganization, markEmailVerified } from '@/server/dal/users';
import { createSession, deleteSessionsByUserId, SessionAccessDeniedError } from '@/server/dal/sessions';
import { redeemPilotAccess } from '@/server/dal/pilot-access';
import { recordLegalAcceptances } from '@/server/dal/legal-acceptances';
import { findByCodeForUpdate, markCodeAsUsed, validateCodeRedeemable } from '@/server/dal/invite-codes';
import { findOrganizationByIdForUpdate } from '@/server/dal/organizations';
import { addMember, countBillableSeats } from '@/server/dal/organization-members';
import { getAccountLockoutStatus, recordFailedAttempt, resetFailedAttempts } from './lockout';
import { createToken, validateAndConsumeToken } from './token';
import { sendPilotInviteRedeemedEmail, sendVerificationEmail } from './email';
import { seedRecruiterCases } from './recruiter-cases';
import { auditService } from './audit';
import { FICTIONAL_ONLY } from '@/lib/pilot';
import { AuditAction } from '@/server/types';
import type { User, SessionContext } from '@/server/types';

// SECURITY: Dummy hash for timing-safe password comparison when user doesn't exist.
// Prevents timing attacks that could reveal whether an email is registered.
// Generated with bcrypt.hashSync('dummy_password_never_matches', 12)
const DUMMY_HASH = '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/X4.VTtYq1IpHBBUGK';

const PILOT_DOCUMENT_VERSIONS = { [FICTIONAL_ONLY.documentType]: FICTIONAL_ONLY.version };

// --- Result types ---

export interface SanitizedUser {
  id: string;
  email: string;
  subscriptionStatus: string;
  trialEndsAt: Date;
  emailVerified: boolean;
  organizationId: string | null;
}

type LoginResult =
  | { success: true; user: SanitizedUser; token: string; emailVerificationRequired: boolean }
  | { success: false; error: string };

type RegisterResult =
  | { success: true; user: SanitizedUser; token: string }
  | { success: false; error: string };

type ResetResult =
  | { success: true; userId: string }
  | { success: false; error: string };

interface RegisterContext extends SessionContext {
  inviteCode?: string;
}

// --- Auth functions ---

/**
 * Authenticate a user with email and password.
 *
 * Security patterns:
 * - Timing-safe: always runs bcrypt compare (DUMMY_HASH for missing users)
 * - Fail-secure: lockout check errors → deny access
 * - Fail-soft: lockout reset errors → allow login (user has valid credentials)
 * - Same error for invalid credentials and locked account (no lockout reveal)
 * - Every failure returned from here writes exactly one LOGIN_FAILED audit row
 */
export async function login(
  email: string,
  password: string,
  context: SessionContext
): Promise<LoginResult> {
  const user = await findUserByEmail(email);
  const auditFailure = (reason?: string) => auditService.log({
    userId: user?.id ?? null,
    action: AuditAction.LOGIN_FAILED,
    status: 'FAILURE',
    metadata: { emailProvided: true, ...(reason && { reason }) }, // H-4: never log the email
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });

  // Timing-safe: always compare, even when user doesn't exist
  const hashToCompare = user?.passwordHash ?? DUMMY_HASH;
  const validPassword = await bcrypt.compare(password, hashToCompare);

  if (!user || !validPassword) {
    // Timing equalization: always call recordFailedAttempt regardless of whether
    // the user exists. When user is null, recordFailedAttempt executes the same
    // primary DB round-trip against a nil UUID (no rows match) to equalize the
    // dominant cost of both paths.
    try {
      await recordFailedAttempt(user?.id ?? null, context);
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'dal_auth', errorType: 'lockout_record_failed', audit: true }, 'Lockout service error during failed attempt recording');
    }
    await auditFailure();
    return { success: false, error: 'invalid_credentials' };
  }

  // Check lockout status AFTER password validation (no timing oracle)
  let lockoutStatus;
  try {
    lockoutStatus = await getAccountLockoutStatus(user.id);
  } catch (error) {
    // Fail-secure: can't check lockout → deny access
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'dal_auth', errorType: 'lockout_check_failed', audit: true }, 'Lockout service error during status check');
    await auditFailure('lockout_check_failed');
    return { success: false, error: 'invalid_credentials' };
  }

  if (lockoutStatus.isLocked) {
    await auditFailure('account_locked');
    // Don't reveal that the password was correct
    return { success: false, error: 'invalid_credentials' };
  }

  // Reset failed attempts (fail-soft: don't block login if reset fails)
  try {
    await resetFailedAttempts(user.id);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'dal_auth', errorType: 'lockout_reset_failed', audit: true }, 'Lockout service error during failed attempts reset');
  }

  // Transaction: recheck the password + create session (Rule 1). A reset that finished
  // since the compare has already deleted the user's sessions and would miss this one.
  const client = await getPoolClient();
  let token: string | undefined;
  let accessDenied = false;
  try {
    await client.query('BEGIN');
    if (await lockUserWithPasswordHash(client, user.id, user.passwordHash)) {
      ({ token } = await createSession(user.id, context, client));
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    if (!(error instanceof SessionAccessDeniedError)) throw error;
    accessDenied = true;
  } finally {
    client.release();
  }

  if (accessDenied) {
    await auditFailure('session_access_denied');
    return { success: false, error: 'pilot_access_ended' };
  }
  if (!token) {
    await auditFailure('credentials_changed');
    return { success: false, error: 'invalid_credentials' };
  }

  logger.info(
    { source: 'service_auth', userId: user.id, emailVerified: user.emailVerified },
    'Login successful'
  );

  return {
    success: true,
    user: sanitizeUser(user),
    token,
    emailVerificationRequired: !user.emailVerified,
  };
}

/**
 * Register a new user account.
 *
 * Transaction: user + legal acceptances + invite code redemption + recruiter demo cases + org join + session + audit logs (Rule 9).
 * Verification email is non-blocking (try-catch, user can resend).
 */
export async function register(
  email: string,
  password: string,
  context: RegisterContext
): Promise<RegisterResult> {
  // Check if user exists
  const existing = await findUserByEmail(email);
  if (existing) {
    return { success: false, error: 'email_exists' };
  }

  // Hash password
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  // Transaction: create user + record legal consent + redeem invite code + session
  const client = await getPoolClient();
  let user: User;
  let sessionToken: string;
  let redeemedCodeId: string | undefined;
  let pilotRole: 'pt' | 'recruiter' | undefined;
  let joinedOrganizationId: string | undefined;
  // Pilot testers accept only the fictional-patients statement, so nothing else is recorded for them.
  const documentVersions = config.PILOT_MODE ? PILOT_DOCUMENT_VERSIONS : LEGAL_DOCUMENT_VERSIONS;
  try {
    await client.query('BEGIN');

    // If invite code provided, lock and validate inside transaction
    let validatedCode: Awaited<ReturnType<typeof findByCodeForUpdate>> = null;
    if (context.inviteCode) {
      validatedCode = await findByCodeForUpdate(client, context.inviteCode);
      if (!validatedCode) {
        await client.query('ROLLBACK');
        return { success: false, error: 'invalid_invite_code' };
      }
      const invalidReason = validateCodeRedeemable(validatedCode);
      const pilotReason = validatedCode.invitedEmail
        ? (validatedCode.invitedEmail !== email.trim().toLowerCase() ? 'invite_email_mismatch' : null)
        : (config.PILOT_MODE ? 'pilot_invite_required' : null);
      if (invalidReason || pilotReason) {
        await client.query('ROLLBACK');
        await auditService.log({
          userId: null,
          action: AuditAction.INVITE_CODE_VALIDATION_FAILED,
          status: 'FAILURE',
          metadata: { codeId: validatedCode.id, reason: invalidReason ?? pilotReason },
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        });
        return { success: false, error: 'invalid_invite_code' };
      }
    } else if (config.PILOT_MODE) {
      await client.query('ROLLBACK');
      return { success: false, error: 'invalid_invite_code' };
    }

    user = await createUserWithClient(client, email, passwordHash);

    await recordLegalAcceptances(
      client,
      user.id,
      context.ipAddress ?? null,
      context.userAgent ?? null,
      documentVersions
    );

    // Clinic invite code → auto-join organization
    if (validatedCode?.type === 'clinic') {
      if (!validatedCode.organizationId) {
        await client.query('ROLLBACK');
        return { success: false, error: 'invalid_invite_code' };
      }

      const orgRow = await findOrganizationByIdForUpdate(client, validatedCode.organizationId);
      if (!orgRow) {
        await client.query('ROLLBACK');
        return { success: false, error: 'invalid_invite_code' };
      }

      const billableSeats = await countBillableSeats(client, validatedCode.organizationId);
      if (billableSeats >= orgRow.maxSeats) {
        await client.query('ROLLBACK');
        return { success: false, error: 'no_seats_available' };
      }

      await addMember(client, validatedCode.organizationId, user.id, 'member', true);
      await updateUserOrganization(client, user.id, validatedCode.organizationId);

      joinedOrganizationId = validatedCode.organizationId;
      user = { ...user, organizationId: validatedCode.organizationId };
    }

    // Mark invite code as used
    if (validatedCode) {
      await markCodeAsUsed(client, validatedCode.id, user.id);
      if (validatedCode.invitedEmail) {
        pilotRole = await redeemPilotAccess(client, validatedCode.id, user.id);
        if (pilotRole === 'recruiter') await seedRecruiterCases(client, user);
      }
      redeemedCodeId = validatedCode.id;
    }

    // Create session within the same transaction
    const session = await createSession(user.id, context, client);
    sessionToken = session.token;

    // Audit logs INSIDE the transaction (Rule 9: atomic with the action they document)
    await auditService.logWithClient(client, {
      userId: user.id,
      action: AuditAction.REGISTER,
      status: 'SUCCESS',
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    await auditService.logWithClient(client, {
      userId: user.id,
      action: AuditAction.LEGAL_CONSENT_ACCEPTED,
      status: 'SUCCESS',
      metadata: { documentVersions },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    if (redeemedCodeId) {
      await auditService.logWithClient(client, {
        userId: user.id,
        action: AuditAction.INVITE_CODE_REDEEMED,
        status: 'SUCCESS',
        metadata: { codeId: redeemedCodeId },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }

    if (joinedOrganizationId) {
      await auditService.logWithClient(client, {
        userId: user.id,
        action: AuditAction.ORG_MEMBER_JOINED,
        status: 'SUCCESS',
        metadata: { organizationId: joinedOrganizationId, source: 'registration' },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }

    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    // Handle unique constraint violation on email (TOCTOU race between findUserByEmail and INSERT)
    if (isUniqueViolation(error)) {
      return { success: false, error: 'email_exists' };
    }
    throw error;
  } finally {
    client.release();
  }

  logger.info(
    { source: 'service_auth', userId: user.id, hasInviteCode: !!context.inviteCode, joinedOrg: !!joinedOrganizationId },
    'Registration successful'
  );

  // Send verification email (non-blocking — user can resend)
  try {
    const verificationToken = await createToken(user.id, 'email_verification');
    await sendVerificationEmail(email, verificationToken);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'dal_auth', errorType: 'verification_email_failed' }, 'Failed to send verification email');
  }

  // The redemption is already committed and audited, so a failed notice must not fail signup.
  if (pilotRole) {
    try {
      await sendPilotInviteRedeemedEmail(pilotRole, user.id);
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_auth', errorType: 'pilot_alert_email_failed', userId: user.id }, 'Failed to send pilot invite notice');
    }
  }

  return {
    success: true,
    user: sanitizeUser(user),
    token: sessionToken,
  };
}

/**
 * Record that an existing pilot account accepted the fictional-patients statement.
 * The acceptance and its audit row share one transaction (Rule 9).
 */
export async function confirmFictionalOnly(userId: string, context: SessionContext): Promise<void> {
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    await recordLegalAcceptances(
      client,
      userId,
      context.ipAddress ?? null,
      context.userAgent ?? null,
      PILOT_DOCUMENT_VERSIONS
    );
    await auditService.logWithClient(client, {
      userId,
      action: AuditAction.LEGAL_CONSENT_ACCEPTED,
      status: 'SUCCESS',
      metadata: { documentVersions: PILOT_DOCUMENT_VERSIONS },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Verify a user's email address atomically.
 *
 * Transaction: consume token + mark email verified (Rule 1).
 * Returns userId on success, null if token is invalid/expired/consumed.
 */
export async function verifyEmail(token: string): Promise<string | null> {
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');

    const userId = await validateAndConsumeToken(token, 'email_verification', client);
    if (!userId) {
      await client.query('ROLLBACK');
      return null;
    }

    await markEmailVerified(userId, client);

    await client.query('COMMIT');
    return userId;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Complete a password reset flow.
 *
 * Transaction: consume token + update password + delete all sessions + reset lockout (Rule 1).
 * Audit log fires AFTER commit (try-catch, error-level on failure).
 */
export async function completePasswordReset(
  token: string,
  password: string,
  context: SessionContext
): Promise<ResetResult> {
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const client = await getPoolClient();
  let userId: string;
  try {
    await client.query('BEGIN');

    const resolvedUserId = await validateAndConsumeToken(token, 'password_reset', client);
    if (!resolvedUserId) {
      await client.query('ROLLBACK');
      return { success: false, error: 'invalid_token' };
    }
    userId = resolvedUserId;

    const rowsUpdated = await updatePassword(userId, passwordHash, client);
    if (rowsUpdated === 0) {
      await client.query('ROLLBACK');
      return { success: false, error: 'not_found' };
    }

    await deleteSessionsByUserId(userId, client);
    await resetLockout(userId, client);

    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }

  // Audit outside transaction (fire-and-forget)
  await auditService.log({
    userId,
    action: AuditAction.PASSWORD_RESET_SUCCESS,
    status: 'SUCCESS',
    metadata: { sessionsInvalidated: true },
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });

  return { success: true, userId };
}

/**
 * Strip sensitive fields from a User for client consumption.
 */
export function sanitizeUser(user: User): SanitizedUser {
  return {
    id: user.id,
    email: user.email,
    subscriptionStatus: user.subscriptionStatus,
    trialEndsAt: user.trialEndsAt,
    emailVerified: user.emailVerified,
    organizationId: user.organizationId,
  };
}

// --- Internal helpers ---

/**
 * Check if an error is a PostgreSQL unique constraint violation (code 23505).
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as { code: string }).code === '23505'
  );
}
