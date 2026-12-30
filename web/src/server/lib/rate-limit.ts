import 'server-only';

import { Ratelimit } from '@upstash/ratelimit';

import { logger } from './logger';
import { redis } from './redis';

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
  /** Set when a fail-closed limiter refused because Redis could not answer, not because the limit was reached */
  unavailable?: true;
}

/**
 * What a limiter does when Redis does not answer in time (the library's 5 second default).
 *
 * - `fail-closed`: refuse. For anything that guards a password, token or code,
 *   where an outage would otherwise allow unlimited guesses. A Redis error is refused too.
 * - `fail-open`: allow. A Redis error still throws, but not the original, which can contain the key.
 */
type OutagePolicy = 'fail-closed' | 'fail-open';

interface RateLimiter {
  limit: Ratelimit['limit'];
  name: string;
  onOutage: OutagePolicy;
}

export interface AuthRateLimiter extends RateLimiter {
  /** Allows one per window, so that only the first refusal in it is recorded. See `isFirstRefusal`. */
  firstRefusal: RateLimiter | null;
}

/**
 * Create a rate limiter instance. Returns null when Redis is not configured (dev/test).
 */
function createLimiter(
  tokens: number,
  window: Parameters<typeof Ratelimit.slidingWindow>[1],
  name: string,
  onOutage: OutagePolicy
): RateLimiter | null {
  if (!redis) return null;

  const { limit } = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(tokens, window),
    prefix: `flashnote:${name}`,
  });
  return { limit, name, onOutage };
}

/** A fail-closed limiter whose refusals go to the audit log, at most once per window. */
function createAuthLimiter(
  tokens: number,
  window: Parameters<typeof Ratelimit.slidingWindow>[1],
  name: string
): AuthRateLimiter | null {
  const limiter = createLimiter(tokens, window, name, 'fail-closed');
  return limiter && { ...limiter, firstRefusal: createLimiter(1, window, `${name}_first_refusal`, 'fail-closed') };
}

// --- Auth rate limiters ---
// "Keyed by IP" in this section means ipNetwork(ip), so one IPv6 /64 counts as one visitor.
// The IP:email key uses the full address.

/** 5 requests per 15 min, keyed by IP:email */
export const loginRateLimit = createAuthLimiter(5, '15 m', 'login');

/** 30 requests per 15 min, keyed by IP. Looser because a clinic can share one IP. */
export const loginIpRateLimit = createAuthLimiter(30, '15 m', 'login_ip');

/** 3 requests per 1 hour, keyed by IP */
export const registerRateLimit = createAuthLimiter(3, '1 h', 'register');

/** 3 requests per 1 hour, keyed by IP */
export const verificationResendRateLimit = createAuthLimiter(3, '1 h', 'verification_resend');

/** 10 requests per 15 min, keyed by IP */
export const verificationCompleteRateLimit = createAuthLimiter(10, '15 m', 'verification_complete');

/** 3 requests per 1 hour, keyed by IP */
export const passwordResetRequestRateLimit = createAuthLimiter(3, '1 h', 'password_reset_request');

/** 5 requests per 15 min, keyed by IP */
export const passwordResetCompleteRateLimit = createAuthLimiter(5, '15 m', 'password_reset_complete');

/** 10 requests per 15 min, keyed by IP — generous for read-only page-load validation */
export const passwordResetValidateRateLimit = createAuthLimiter(10, '15 m', 'password_reset_validate');

/** 10 requests per 1 min, keyed by IP */
export const inviteCodeValidateRateLimit = createAuthLimiter(10, '1 m', 'invite_code_validate');

/** 5 requests per 15 min, keyed by IP */
export const orgJoinRateLimit = createLimiter(5, '15 m', 'org_join', 'fail-closed');

// --- Non-auth rate limiters ---

/** 30 requests per 1 min, keyed by userId */
export const generateRateLimit = createLimiter(30, '1 m', 'generate', 'fail-open');

/**
 * 60 requests per 1 min, keyed by userId. A file is about a minute, so this clears an hour's backlog in one.
 * Refuses when Redis can't answer, because each file is billed. The browser keeps the audio and tries again.
 */
export const transcriptionRateLimit = createLimiter(60, '1 m', 'transcription', 'fail-closed');

/** 5 requests per 1 hour, keyed by userId */
export const checkoutRateLimit = createLimiter(5, '1 h', 'checkout', 'fail-open');

/** 10 requests per 1 hour, keyed by userId */
export const portalRateLimit = createLimiter(10, '1 h', 'portal', 'fail-open');

// --- Telemetry rate limiters ---

/** 20 requests per 1 min, keyed by IP */
export const telemetryRateLimit = createLimiter(20, '1 m', 'telemetry', 'fail-open');

// --- Global rate limiter ---

/** 100 requests per 1 min, keyed by IP */
export const apiRateLimit = createLimiter(100, '1 m', 'api', 'fail-open');

/**
 * Check a rate limit. Returns a no-op success when the limiter is null (dev/test without Redis).
 */
export async function checkRateLimit(
  limiter: RateLimiter | null,
  identifier: string
): Promise<RateLimitResult> {
  if (!limiter) {
    return { success: true, limit: 0, remaining: 0, reset: 0 };
  }

  const allowOnOutage = limiter.onOutage === 'fail-open';

  let result: Awaited<ReturnType<RateLimiter['limit']>>;
  try {
    result = await limiter.limit(identifier);
  } catch (error) {
    // Only the error's name, and no cause below: Upstash puts the command in the message, and with
    // it the rate limit key, which can hold an IP and email. Uncaught errors are logged in full.
    logger.error(
      {
        source: 'rate_limit',
        errorType: 'rate_limit_check_failed',
        limiter: limiter.name,
        // A fail-open caller decides for itself what to do with the error
        ...(!allowOnOutage && { requestAllowed: false }),
        errorName: error instanceof Error ? error.name : 'unknown',
      },
      'Rate limit check failed'
    );
    if (allowOnOutage) throw new Error('Rate limit check failed');
    return { success: false, limit: 0, remaining: 0, reset: 0, unavailable: true };
  }

  // The library reports a timeout as a success, so it has to be told apart by its reason
  if (result.reason === 'timeout') {
    logger.error(
      { source: 'rate_limit', errorType: 'rate_limit_timeout', limiter: limiter.name, requestAllowed: allowOnOutage },
      'Rate limit check timed out'
    );
    if (!allowOnOutage) {
      return { success: false, limit: 0, remaining: 0, reset: 0, unavailable: true };
    }
  }

  return {
    success: result.success,
    limit: result.limit,
    remaining: result.remaining,
    reset: result.reset,
  };
}

/**
 * True for one refusal per limiter, network and window, across all instances.
 *
 * Takes the network rather than the key that was refused: a login key holds the email,
 * so one blocked visitor could change the email to be "first" again each time.
 * False when Redis cannot answer, because then nothing bounds the number of rows.
 */
export async function isFirstRefusal(limiter: AuthRateLimiter, network: string): Promise<boolean> {
  return (await checkRateLimit(limiter.firstRefusal, network)).success;
}

/**
 * Build a compound rate limit key.
 * Used for IP:email (login) keys.
 */
export function rateLimitKey(ip: string, identifier?: string): string {
  if (!identifier) return ip;
  return `${ip}:${identifier}`;
}
