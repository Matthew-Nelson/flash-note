import 'server-only';

import { SESSION_UNAVAILABLE_DIGEST } from '@/lib/service-unavailable';

/** The session could not be looked up, so whether the user is signed in is unknown. Deny access. */
export class SessionUnavailableError extends Error {
  readonly digest = SESSION_UNAVAILABLE_DIGEST;

  constructor() {
    super('Session lookup failed');
    this.name = 'SessionUnavailableError';
  }
}
