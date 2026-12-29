import 'server-only';

import bcrypt from 'bcryptjs';

import { TransactionAbort, withTransaction } from '@/server/db/transaction';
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
import type { InviteError } from '@/lib/types/actions';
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
  | { success: false; error: 'invalid_credentials' | 'pilot_access_ended' };

type RegisterResult =
  | { success: true; user: SanitizedUser; token: string }
  | { success: false; error: 'email_exists' | InviteError };

type ResetResult =
  | { success: true; userId: string }
  | { success: false; error: string };

class RegistrationAbort extends TransactionAbort {
  constructor(override readonly code: InviteError) {
    super(code);
  }
}

/** A refused invite, with what its audit row records. */
class InviteRefused extends RegistrationAbort {
  constructor(readonly codeId: string | null, readonly reason: string | null) {
    super('invalid_invite_code');
  }
}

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
 * - Every failure after the password check, returned or thrown, writes exactly one LOGIN_FAILED audit row
 * - Only a successful login ends the session named by `replacedTokenHash` (see createSession)
 */
export async function login(
  email: string,
  password: string,
  context: SessionContext,
  replacedTokenHash?: string
): Promise<LoginResult> {
  const user = await findUserByEmail(email);
  const auditFailure = (reason?: string) => auditService.log({
    userId: user?.id ?? null,
    action: AuditAction.LOGIN_FAILED,
    status: 'FAILURE',
    metadata: { emailProvided: true, ...(reason && { reason }) }, // Never log the email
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
    let alreadyLocked = false;
    try {
      ({ alreadyLocked } = await recordFailedAttempt(user?.id ?? null, context));
    } catch (error) {
      logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_auth', errorType: 'lockout_record_failed', audit: true }, 'Lockout service error during failed attempt recording');
    }
    await auditFailure(alreadyLocked ? 'account_locked' : undefined);
    return { success: false, error: 'invalid_credentials' };
  }

  // Check lockout status AFTER password validation (no timing oracle)
  let lockoutStatus;
  try {
    lockoutStatus = await getAccountLockoutStatus(user.id);
  } catch (error) {
    // Fail-secure: can't check lockout → deny access
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_auth', errorType: 'lockout_check_failed', audit: true }, 'Lockout service error during status check');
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
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_auth', errorType: 'lockout_reset_failed', audit: true }, 'Lockout service error during failed attempts reset');
  }

  // Transaction: recheck the password + create session (Rule 1). A reset that finished
  // since the compare has already deleted the user's sessions and would miss this one.
  let token: string | undefined;
  try {
    token = await withTransaction(async (client) => {
      if (!(await lockUserWithPasswordHash(client, user.id, user.passwordHash))) return undefined;
      return (await createSession(user.id, context, client, replacedTokenHash)).token;
    });
  } catch (error) {
    const accessDenied = error instanceof SessionAccessDeniedError;
    await auditFailure(accessDenied ? 'session_access_denied' : 'session_error');
    if (!accessDenied) throw error;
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
 * `replacedTokenHash` names a session that ends with this one's creation (see createSession).
 */
export async function register(
  email: string,
  password: string,
  context: RegisterContext,
  replacedTokenHash?: string
): Promise<RegisterResult> {
  // Check if user exists
  const existing = await findUserByEmail(email);
  if (existing) {
    return { success: false, error: 'email_exists' };
  }

  // Hash password
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  // Transaction: create user + record legal consent + redeem invite code + session
  // Pilot testers accept only the fictional-patients statement, so nothing else is recorded for them.
  const documentVersions = config.PILOT_MODE ? PILOT_DOCUMENT_VERSIONS : LEGAL_DOCUMENT_VERSIONS;
  let registered: { user: User; sessionToken: string; pilotRole?: 'pt' | 'recruiter'; joinedOrganizationId?: string };
  try {
    registered = await withTransaction(async (client) => {
      // If invite code provided, lock and validate inside transaction
      let validatedCode: Awaited<ReturnType<typeof findByCodeForUpdate>> = null;
      if (context.inviteCode) {
        validatedCode = await findByCodeForUpdate(client, context.inviteCode);
        if (!validatedCode) {
          throw new InviteRefused(null, 'not_found');
        }
        const invalidReason = validateCodeRedeemable(validatedCode);
        const pilotReason = validatedCode.invitedEmail
          ? (validatedCode.invitedEmail !== email.trim().toLowerCase() ? 'invite_email_mismatch' : null)
          : (config.PILOT_MODE ? 'pilot_invite_required' : null);
        if (invalidReason || pilotReason) {
          throw new InviteRefused(validatedCode.id, invalidReason ?? pilotReason);
        }
      } else if (config.PILOT_MODE) {
        throw new RegistrationAbort('invalid_invite_code');
      }

      let user = await createUserWithClient(client, email, passwordHash);

      await recordLegalAcceptances(
        client,
        user.id,
        context.ipAddress ?? null,
        context.userAgent ?? null,
        documentVersions
      );

      let joinedOrganizationId: string | undefined;
      // Clinic invite code → auto-join organization
      if (validatedCode?.type === 'clinic') {
        if (!validatedCode.organizationId) {
          throw new InviteRefused(validatedCode.id, 'organization_unavailable');
        }

        const orgRow = await findOrganizationByIdForUpdate(client, validatedCode.organizationId);
        if (!orgRow) {
          throw new InviteRefused(validatedCode.id, 'organization_unavailable');
        }

        const billableSeats = await countBillableSeats(client, validatedCode.organizationId);
        if (billableSeats >= orgRow.maxSeats) {
          throw new RegistrationAbort('no_seats_available');
        }

        await addMember(client, validatedCode.organizationId, user.id, 'member', true);
        await updateUserOrganization(client, user.id, validatedCode.organizationId);

        joinedOrganizationId = validatedCode.organizationId;
        user = { ...user, organizationId: validatedCode.organizationId };
      }

      let pilotRole: 'pt' | 'recruiter' | undefined;
      // Mark invite code as used
      if (validatedCode) {
        await markCodeAsUsed(client, validatedCode.id, user.id);
        if (validatedCode.invitedEmail) {
          pilotRole = await redeemPilotAccess(client, validatedCode.id, user.id);
          if (pilotRole === 'recruiter') await seedRecruiterCases(client, user);
        }
      }

      // Create session within the same transaction
      const session = await createSession(user.id, context, client, replacedTokenHash);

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

      if (validatedCode) {
        await auditService.logWithClient(client, {
          userId: user.id,
          action: AuditAction.INVITE_CODE_REDEEMED,
          status: 'SUCCESS',
          metadata: { codeId: validatedCode.id },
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

      return { user, sessionToken: session.token, pilotRole, joinedOrganizationId };
    });
  } catch (error) {
    // Audited here because a row written inside the transaction would roll back with it.
    if (error instanceof InviteRefused) {
      await auditService.log({
        userId: null,
        action: AuditAction.INVITE_CODE_VALIDATION_FAILED,
        status: 'FAILURE',
        metadata: { codeId: error.codeId, reason: error.reason },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
    }
    if (error instanceof RegistrationAbort) return { success: false, error: error.code };
    // Handle unique constraint violation on email (TOCTOU race between findUserByEmail and INSERT)
    if (isUniqueViolation(error)) {
      return { success: false, error: 'email_exists' };
    }
    throw error;
  }
  const { user, sessionToken, pilotRole, joinedOrganizationId } = registered;

  logger.info(
    { source: 'service_auth', userId: user.id, hasInviteCode: !!context.inviteCode, joinedOrg: !!joinedOrganizationId },
    'Registration successful'
  );

  // Send verification email (non-blocking — user can resend)
  let emailSent = false;
  try {
    const verificationToken = await createToken(user.id, 'email_verification');
    await sendVerificationEmail(email, verificationToken);
    emailSent = true;
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'service_auth', errorType: 'verification_email_failed' }, 'Failed to send verification email');
  }
  await auditService.log({
    userId: user.id,
    action: AuditAction.EMAIL_VERIFICATION_SENT,
    status: emailSent ? 'SUCCESS' : 'FAILURE',
    metadata: emailSent ? undefined : { reason: 'token_or_email_failed' },
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });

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
  await withTransaction(async (client) => {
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
  });
}

/**
 * Verify a user's email address atomically.
 *
 * Transaction: consume token + mark email verified + audit log (Rule 1 + Rule 9).
 * Returns userId on success, null if token is invalid/expired/consumed.
 */
export async function verifyEmail(token: string, context: SessionContext): Promise<string | null> {
  try {
    return await withTransaction(async (client) => {
      const userId = await validateAndConsumeToken(token, 'email_verification', client);
      if (!userId) throw new TransactionAbort('invalid_token');

      await markEmailVerified(userId, client);

      await auditService.logWithClient(client, {
        userId,
        action: AuditAction.EMAIL_VERIFICATION_SUCCESS,
        status: 'SUCCESS',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      return userId;
    });
  } catch (error) {
    if (error instanceof TransactionAbort) return null;
    throw error;
  }
}

/**
 * Complete a password reset flow.
 *
 * Transaction: consume token + update password + delete all sessions + reset lockout +
 * audit log (Rule 1 + Rule 9). If any of them fails, the reset link still works.
 */
export async function completePasswordReset(
  token: string,
  password: string,
  context: SessionContext
): Promise<ResetResult> {
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  try {
    return await withTransaction(async (client) => {
      const userId = await validateAndConsumeToken(token, 'password_reset', client);
      if (!userId) throw new TransactionAbort('invalid_token');

      const rowsUpdated = await updatePassword(userId, passwordHash, client);
      if (rowsUpdated === 0) throw new TransactionAbort('not_found');

      await deleteSessionsByUserId(userId, client);
      await resetLockout(userId, client);

      await auditService.logWithClient(client, {
        userId,
        action: AuditAction.PASSWORD_RESET_SUCCESS,
        status: 'SUCCESS',
        metadata: { sessionsInvalidated: true },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      return { success: true, userId };
    });
  } catch (error) {
    if (error instanceof TransactionAbort) return { success: false, error: error.code };
    throw error;
  }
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
