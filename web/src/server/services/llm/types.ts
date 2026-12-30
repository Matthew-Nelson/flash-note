import 'server-only';

/**
 * Unified LLM types for provider-agnostic LLM abstraction layer.
 *
 * These types normalize an LLM provider's response format into a consistent
 * interface.
 */

// Provider types
export type LLMProviderType = 'gemini';

// Token usage tracking
export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

// Configuration for LLM requests
export interface LLMRequestConfig {
  maxTokens: number;
  timeoutMs: number;
  /** Gemini 3 and later only. Earlier Gemini models reject it. */
  thinkingLevel?: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  /**
   * Runs before each model call. Resolves false, having reserved nothing, when
   * it could not finish by latestStartMs.
   */
  beforeAttempt?: (latestStartMs?: number) => Promise<boolean | void>;
}

// Retry configuration
export interface LLMRetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Bounds a whole generation, however many attempts it takes. */
  totalBudgetMs: number;
  /** Less time than this is not worth another attempt. */
  minAttemptMs: number;
  retryableErrors: readonly LLMErrorCode[];
}

// Error codes for LLM operations
export type LLMErrorCode =
  | 'rate_limited' // 429 - retryable
  | 'overloaded' // 503 - retryable
  | 'auth_error' // 401 - not retryable
  | 'invalid_request' // 400 - not retryable
  | 'unreadable_audio' // 400 for a file that can't be decoded - not retryable
  | 'content_blocked' // Safety filter - not retryable
  | 'output_truncated' // MAX_TOKENS - not retryable but warning
  | 'timeout' // Client timeout - retryable
  | 'network_error' // Connection issues - retryable
  | 'provider_error' // 500 - retryable
  | 'parse_error'; // JSON parsing failed - not retryable

// Default retry configuration
export const DEFAULT_RETRY_CONFIG: LLMRetryConfig = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  totalBudgetMs: 60000,
  minAttemptMs: 10000,
  retryableErrors: [
    'rate_limited',
    'overloaded',
    'network_error',
    'timeout',
    'provider_error',
  ] as const,
};

// Result type for structured PT note generation
// Wraps PTNoteOutput with usage metadata
import type { PTNoteOutput } from './schemas';

export interface PTNoteResult {
  /** The generated PT note content */
  note: PTNoteOutput;
  /** Token usage for this request */
  usage: LLMUsage;
}
