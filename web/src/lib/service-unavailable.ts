/** Shown wherever a request was refused because the database or the rate limiter could not answer. */
export const SERVICE_UNAVAILABLE_MESSAGE =
  "FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes.";

/**
 * Production hides a server error's message from the browser but keeps a digest
 * set in advance, so the error pages recognise a failed session lookup by this.
 */
export const SESSION_UNAVAILABLE_DIGEST = 'SESSION_UNAVAILABLE';
