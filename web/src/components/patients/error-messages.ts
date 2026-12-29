import type { PatientActionError } from '@/lib/types/actions';
import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/service-unavailable';

type PatientMessageCode =
  | PatientActionError
  | 'session_expired'
  | 'request_failed'
  | 'save_unconfirmed';

/**
 * Curated client-facing strings for patient Server Action error codes.
 *
 * CLAUDE.md Rule 2: never display server `err.message`. Always map by code.
 * Unknown codes fall back to the generic `internal_error` copy so the UI
 * never leaks server internals.
 */
export const PATIENT_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Please sign in to continue.',
  session_expired: 'Your session has expired. Please sign in again.',
  email_not_verified: 'Please verify your email to continue.',
  fictional_only_unconfirmed:
    'Please confirm that you’ll use fictional patients first. Open the dashboard in a new tab to do that, then try again here.',
  validation_error: 'Please check the highlighted fields and try again.',
  patient_not_found:
    "This patient no longer exists or you don't have access to it.",
  archive_failed: "We couldn't archive this patient. Please try again.",
  context_save_failed: "We couldn't save the patient context. Please try again.",
  rate_limit_exceeded: 'Too many requests. Please wait a moment and try again.',
  service_unavailable: SERVICE_UNAVAILABLE_MESSAGE,
  internal_error: 'Something went wrong. Please try again.',
  request_failed:
    'We couldn’t confirm that the change was saved. Copy anything you’ve typed, then refresh and check before trying again.',
  // The server may have created the patient before the response was lost
  save_unconfirmed:
    'We couldn’t confirm that the patient was saved. Your entries are still here. Check your patient list in another tab before you save again.',
} satisfies Record<PatientMessageCode, string>;

export const PATIENT_ERROR_FALLBACK = 'Something went wrong. Please try again.';

/** Map an error code to a curated client string; fall back for unknown codes. */
export function mapPatientError(code: string | undefined | null): string {
  if (!code || !Object.hasOwn(PATIENT_ERROR_MESSAGES, code)) return PATIENT_ERROR_FALLBACK;
  return PATIENT_ERROR_MESSAGES[code];
}
