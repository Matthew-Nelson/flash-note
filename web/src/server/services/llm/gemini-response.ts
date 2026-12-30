import 'server-only';

import { z } from 'zod';
import { logger } from '@/server/lib/logger';
import {
  ContentBlockedError,
  InvalidRequestError,
  type LLMError,
  OutputTruncatedError,
  ParseError,
  ProviderError,
  RateLimitError,
} from './errors';
import { validatePTNoteOutput, type PTNoteOutput } from './schemas';
import type { LLMUsage, PTNoteResult } from './types';

// Zod schemas for runtime validation of Gemini API responses (Rule 3)
const GeminiErrorSchema = z.object({
  code: z.number().optional(),
  message: z.string().optional(),
  status: z.string().optional(),
});

const GeminiCandidateSchema = z.object({
  content: z.object({
    parts: z.array(z.object({
      text: z.string().optional(),
      audioTranscription: z.object({ text: z.string().optional() }).optional(),
    })).optional(),
  }).optional(),
  finishReason: z.string().optional(),
});

const GeminiUsageSchema = z.object({
  promptTokenCount: z.number().optional(),
  candidatesTokenCount: z.number().optional(),
  thoughtsTokenCount: z.number().optional(),
  totalTokenCount: z.number().optional(),
});

export const GeminiResponseSchema = z.object({
  candidates: z.array(GeminiCandidateSchema).optional(),
  usageMetadata: GeminiUsageSchema.optional(),
  error: GeminiErrorSchema.optional(),
});

export type GeminiResponse = z.infer<typeof GeminiResponseSchema>;

function parseBody(rawJson: unknown): GeminiResponse {
  const parseResult = GeminiResponseSchema.safeParse(rawJson);
  if (!parseResult.success) {
    throw new ParseError('gemini', 'Unexpected Gemini API response structure');
  }
  const data = parseResult.data;

  if (data.error) {
    throw handleApiError(data.error);
  }
  return data;
}

/** The response, once it is known to be whole: not an error, blocked or cut short. */
function parseFinished(rawJson: unknown): GeminiResponse {
  const data = parseBody(rawJson);

  const finishReason = data.candidates?.[0]?.finishReason;

  // Reject any reported nonempty finish reason other than STOP.
  // RECITATION = copyright cutoff, OTHER = unknown, FINISH_REASON_UNSPECIFIED = unknown.
  // All produce unreliable content that must not be returned as a PT note.
  if (finishReason === 'SAFETY') {
    throw new ContentBlockedError('gemini');
  }
  if (finishReason === 'MAX_TOKENS') {
    throw new OutputTruncatedError('gemini');
  }
  if (finishReason && finishReason !== 'STOP') {
    // RECITATION (copyright), OTHER, FINISH_REASON_UNSPECIFIED — all produce
    // unreliable content. Not retryable (deterministic from the same input).
    throw new ContentBlockedError('gemini');
  }
  return data;
}

function readUsage({ usageMetadata }: GeminiResponse): LLMUsage {
  const inputTokens = usageMetadata?.promptTokenCount ?? 0;
  // Google bills thinking tokens as output.
  const outputTokens = (usageMetadata?.candidatesTokenCount ?? 0) + (usageMetadata?.thoughtsTokenCount ?? 0);
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

/** Endings that are about what was said, so the same recording would end that way again. */
const BLOCKED_SPEECH = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'];

/**
 * Audio without speech finishes normally, with no content, so empty text is an answer.
 * Google sends the words in both fields. Reading either keeps speech from passing for silence.
 */
export function parseTranscript(rawJson: unknown): { text: string; usage: LLMUsage } {
  const data = parseBody(rawJson);
  const candidate = data.candidates?.[0];
  const finishReason = candidate?.finishReason ?? '';
  if (BLOCKED_SPEECH.includes(finishReason)) throw new ContentBlockedError('gemini');
  if (finishReason === 'MAX_TOKENS') throw new OutputTruncatedError('gemini');
  // Any other ending is unexplained, and may not be the recording's fault
  if (!candidate || finishReason !== 'STOP') throw new ParseError('gemini', 'No finished transcript in Gemini response');
  const text = (candidate.content?.parts ?? [])
    .map((part) => (part.text || part.audioTranscription?.text)?.trim())
    .filter(Boolean)
    .join(' ');
  return { text, usage: readUsage(data) };
}

export function parseGeminiResponse(rawJson: unknown): PTNoteResult {
  const data = parseFinished(rawJson);

  const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new ParseError('gemini', 'Empty response from Gemini');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (e) {
    throw new ParseError(
      'gemini',
      'Invalid JSON in Gemini response',
      e instanceof Error ? e : undefined,
    );
  }

  let note: PTNoteOutput;
  try {
    note = validatePTNoteOutput(parsed);
  } catch (e) {
    throw new ParseError(
      'gemini',
      'Response does not match expected schema',
      e instanceof Error ? e : undefined,
    );
  }

  return { note, usage: readUsage(data) };
}

function handleApiError(error: NonNullable<GeminiResponse['error']>): LLMError {
  // SECURITY: Never log error message - may contain PHI
  logger.error({ source: 'llm_gemini', errorType: 'api_error', code: error.code, status: error.status }, 'Gemini API error');

  if (error.status === 'RESOURCE_EXHAUSTED') {
    return new RateLimitError('gemini');
  }

  if (error.code === 400) {
    return new InvalidRequestError('gemini', error.status);
  }

  return new ProviderError('gemini', error.code);
}
