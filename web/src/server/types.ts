import 'server-only';

import type { SubscriptionStatus, OrgRole, NoteType } from '@/lib/types';

// Re-export shared types for convenience in server code
export type { SubscriptionStatus, OrgRole, NoteType };

export type TokenType = 'email_verification' | 'password_reset';

/**
 * Full server-side User type (camelCase).
 * Carries sensitive fields (passwordHash, lockout state), so it must never reach the client.
 */
export interface User {
  id: string;
  email: string;
  passwordHash: string;
  stripeCustomerId: string | null;
  subscriptionId: string | null;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: Date;
  createdAt: Date;
  updatedAt: Date;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  lastFailedLoginAt: Date | null;
  emailVerified: boolean;
  emailVerifiedAt: Date | null;
  organizationId: string | null;
  isDeleted: boolean;
  deletedAt: Date | null;
}

export interface OrgMembership {
  organizationId: string;
  role: OrgRole;
  isBillable: boolean;
}

export interface MonthlyUsageStats {
  notesGenerated: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

// Audit types. Some values are reserved: nothing writes them yet.
// docs/compliance/AUDIT_LOGGING_REQUIREMENTS.md lists which.
export enum AuditAction {
  LOGIN = 'LOGIN',
  LOGIN_FAILED = 'LOGIN_FAILED',
  LOGOUT = 'LOGOUT',
  REGISTER = 'REGISTER',
  NOTE_GENERATED = 'NOTE_GENERATED',
  AUDIO_TRANSCRIBED = 'AUDIO_TRANSCRIBED',
  SUBSCRIPTION_CREATED = 'SUBSCRIPTION_CREATED',
  SUBSCRIPTION_CANCELLED = 'SUBSCRIPTION_CANCELLED',
  SUBSCRIPTION_RENEWED = 'SUBSCRIPTION_RENEWED',
  PAYMENT_FAILED = 'PAYMENT_FAILED',
  AUTH_FAILED = 'AUTH_FAILED',
  AUTH_RATE_LIMITED = 'AUTH_RATE_LIMITED',
  ACCESS_DENIED = 'ACCESS_DENIED',
  CSRF_FAILED = 'CSRF_FAILED',
  ACCOUNT_LOCKED = 'ACCOUNT_LOCKED',
  ACCOUNT_UNLOCKED = 'ACCOUNT_UNLOCKED',
  LOGIN_BLOCKED_LOCKED = 'LOGIN_BLOCKED_LOCKED',
  EMAIL_VERIFICATION_SENT = 'EMAIL_VERIFICATION_SENT',
  EMAIL_VERIFICATION_SUCCESS = 'EMAIL_VERIFICATION_SUCCESS',
  EMAIL_VERIFICATION_FAILED = 'EMAIL_VERIFICATION_FAILED',
  EMAIL_VERIFICATION_RESENT = 'EMAIL_VERIFICATION_RESENT',
  PASSWORD_RESET_REQUESTED = 'PASSWORD_RESET_REQUESTED',
  PASSWORD_RESET_SUCCESS = 'PASSWORD_RESET_SUCCESS',
  PASSWORD_RESET_FAILED = 'PASSWORD_RESET_FAILED',
  PASSWORD_RESET_TOKEN_INVALID = 'PASSWORD_RESET_TOKEN_INVALID',
  SESSION_DEVICE_CHANGE = 'SESSION_DEVICE_CHANGE',
  SESSION_LIMIT_EXCEEDED = 'SESSION_LIMIT_EXCEEDED',
  WEBHOOK_PROCESSING_FAILED = 'WEBHOOK_PROCESSING_FAILED',
  LEGAL_CONSENT_ACCEPTED = 'LEGAL_CONSENT_ACCEPTED',
  INVITE_CODE_REDEEMED = 'INVITE_CODE_REDEEMED',
  INVITE_CODE_VALIDATED = 'INVITE_CODE_VALIDATED',
  INVITE_CODE_VALIDATION_FAILED = 'INVITE_CODE_VALIDATION_FAILED',
  ORG_CREATED = 'ORG_CREATED',
  ORG_SUBSCRIPTION_CHANGED = 'ORG_SUBSCRIPTION_CHANGED',
  ORG_MEMBER_JOINED = 'ORG_MEMBER_JOINED',
  ORG_MEMBER_REMOVED = 'ORG_MEMBER_REMOVED',
  ORG_MEMBER_LEFT = 'ORG_MEMBER_LEFT',
  ORG_MEMBER_ROLE_CHANGED = 'ORG_MEMBER_ROLE_CHANGED',
  ORG_OWNERSHIP_TRANSFERRED = 'ORG_OWNERSHIP_TRANSFERRED',
  INVITE_CODE_GENERATED = 'INVITE_CODE_GENERATED',
  INVITE_CODE_REVOKED = 'INVITE_CODE_REVOKED',
  PILOT_ACCESS_DISABLED = 'PILOT_ACCESS_DISABLED',
  PILOT_ACCESS_ENABLED = 'PILOT_ACCESS_ENABLED',
  PILOT_ACCESS_EXTENDED = 'PILOT_ACCESS_EXTENDED',
  PILOT_GENERATION_CHANGED = 'PILOT_GENERATION_CHANGED',
  // ------------------------------------------------------------------
  // PHI Storage audit actions.
  // Existing values above MUST NOT be removed
  // or reordered — external audit log queries depend on the string values.
  // ------------------------------------------------------------------
  PATIENT_CREATED = 'PATIENT_CREATED',
  PATIENT_UPDATED = 'PATIENT_UPDATED',
  PATIENT_ARCHIVED = 'PATIENT_ARCHIVED',
  PATIENT_VIEWED = 'PATIENT_VIEWED',
  NOTE_SAVED = 'NOTE_SAVED',
  NOTE_UPDATED = 'NOTE_UPDATED',
  NOTE_ARCHIVED = 'NOTE_ARCHIVED',
  NOTE_VIEWED = 'NOTE_VIEWED',
  NOTE_HISTORY_VIEWED = 'NOTE_HISTORY_VIEWED',
  USER_PREFERENCES_UPDATED = 'USER_PREFERENCES_UPDATED',
}

export interface AuditLogEntry {
  userId: string | null;
  action: AuditAction;
  status: 'SUCCESS' | 'FAILURE' | 'WARNING';
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

export interface SessionData {
  sessionId: string;
  userId: string;
  email: string;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: Date;
  emailVerified: boolean;
  organizationId: string | null;
  /** Pilot mode only: the user has not accepted the current fictional-patients statement. */
  mustConfirmFictionalOnly: boolean;
}

export interface SessionContext {
  ipAddress?: string;
  userAgent?: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: ApiError;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}
