import type { SessionEndReason } from '@/lib/types';

// ReadonlySet<string> so .has() accepts untrusted strings from URL params;
// satisfies ensures only valid SessionEndReason values are in the set.
const SESSION_END_REASONS: ReadonlySet<string> = new Set([
  'session_invalidated',
  'session_expired',
  'session_limit',
  'session_revoked',
] satisfies readonly SessionEndReason[]);

export function isSessionEndReason(value: string | null): value is SessionEndReason {
  return value !== null && SESSION_END_REASONS.has(value);
}
