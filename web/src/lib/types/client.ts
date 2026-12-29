/**
 * Reasons for session ending - used by SessionAlert component
 */
export type SessionEndReason =
  | 'session_invalidated' // Password reset, token version mismatch
  | 'session_expired' // Refresh token expired naturally
  | 'session_limit' // Too many devices, oldest session kicked
  | 'session_revoked'; // Admin action or security event
