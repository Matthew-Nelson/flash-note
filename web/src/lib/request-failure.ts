import { unstable_rethrow } from 'next/navigation';

import { reportActionFailure } from '@/lib/telemetry';

/** A lost response doesn't say whether the server acted, so claim neither. */
export const SIGN_OUT_UNCONFIRMED_MESSAGE = 'We couldn’t confirm that you’re signed out. Refresh the page and try again.';

/**
 * A Server Action call rejects when no usable response arrives: the connection
 * dropped, or a deploy replaced the action. Uncaught, that reaches the route's
 * error boundary, which unmounts the form and loses what was typed.
 */
export function toRequestFailure<Code extends string>(code: Code) {
  return (error: unknown): { success: false; error: Code; fieldErrors?: Record<string, string[]> } => {
    // An action that redirects also rejects; that one belongs to the router.
    unstable_rethrow(error);
    reportActionFailure(error);
    return { success: false, error: code };
  };
}
