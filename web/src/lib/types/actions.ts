/**
 * Discriminated union for Server Action results.
 *
 * Used by all Server Actions to return either:
 * - { success: true }             — operation succeeded (when T = void)
 * - { success: true, data: T }    — operation succeeded with data (when T ≠ void)
 * - { success: false, error: string, fieldErrors?: ... } — expected error (validation, auth, etc.)
 *
 * Unexpected errors throw and are caught by error.tsx boundaries.
 */
export type ActionResult<T = void, Code extends string = string> =
  | ([T] extends [void] ? { success: true } : { success: true; data: T })
  | { success: false; error: Code; fieldErrors?: Record<string, string[]> };

export type SessionError = 'unauthenticated' | 'service_unavailable';
export type RateLimitErrorCode = 'rate_limit_exceeded' | 'service_unavailable';
export type GuardError =
  | SessionError
  | RateLimitErrorCode
  | 'email_not_verified'
  | 'fictional_only_unconfirmed';

type CommonActionError =
  | GuardError
  | 'validation_error'
  | 'internal_error'
  | 'patient_not_found'
  | 'archive_failed';

export type PatientActionError = CommonActionError | 'context_save_failed';

export type PilotGenerationError =
  | 'pilot_access_required'
  | 'pilot_generation_paused'
  | 'pilot_generation_limit';

export type NoteActionError =
  | CommonActionError
  | PilotGenerationError
  | 'subscription_required'
  | 'trial_expired'
  | 'clinic_subscription_expired'
  | 'note_not_found'
  | 'template_unavailable'
  | 'template_unsupported'
  | 'conflict'
  | 'invalid_section_id'
  | 'style_prefs_save_failed'
  | 'ai_rate_limited'
  | 'ai_content_blocked'
  | 'ai_timeout'
  | 'ai_unavailable'
  | 'ai_error'
  | 'draft_unverified'
  | 'draft_conflict';

export type PatientActionResult<T> = ActionResult<T, PatientActionError>;
export type NoteActionResult<T> = ActionResult<T, NoteActionError>;

// Auth and billing pages handle different subsets of errors per action.
export type AuthFormError = RateLimitErrorCode | 'validation_error';
export type LoginError = AuthFormError | 'invalid_credentials' | 'pilot_access_ended';
export type InviteError = 'invalid_invite_code' | 'no_seats_available';
export type RegistrationError =
  | AuthFormError
  | InviteError
  | 'registration_failed'
  | 'registration_closed'
  | 'invite_code_required';
export type ConfirmationError = AuthFormError | SessionError | 'internal_error';
export type ResetPasswordError = AuthFormError | 'reset_failed';
export type VerifyEmailError = AuthFormError | 'invalid_token';

export type BillingError =
  | SessionError
  | RateLimitErrorCode
  | 'email_not_verified'
  | 'billing_disabled'
  | 'billing_error';
export type CheckoutError = BillingError | 'invalid_price_id' | 'subscription_exists';
