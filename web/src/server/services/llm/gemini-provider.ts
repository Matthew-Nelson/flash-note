import 'server-only';

/**
 * Gemini LLM Provider implementation.
 *
 * Uses Gemini's JSON mode with response schema for structured output.
 * Handles Gemini-specific response formats, error codes, and retry logic.
 */

import { logger } from '@/server/lib/logger';
import { BaseLLMProvider } from './provider';
import type { LLMProviderType, LLMRequestConfig, LLMRetryConfig, LLMUsage, PTNoteResult } from './types';
import {
  LLMError,
  RateLimitError,
  OverloadedError,
  AuthenticationError,
  InvalidRequestError,
  TimeoutError,
  OutOfTimeError,
  NetworkError,
  ProviderError,
  UnreadableAudioError,
} from './errors';
import { getPTNoteJsonSchema } from './schemas';
import { GeminiResponseSchema, parseGeminiResponse, parseTranscript, type GeminiResponse } from './gemini-response';
import { z } from 'zod';

// Schema for GCP metadata server ADC token response
const ADCTokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
  token_type: z.string().optional(),
});

/** The metadata server is local to the Cloud Run instance, so a slow answer means it is unhealthy. */
const ADC_TOKEN_TIMEOUT_MS = 5_000;

/**
 * Explicit Gemini safety settings.
 *
 * Every generateContent request sends this array so Gemini applies the clinician-
 * appropriate threshold instead of its (unstable) defaults. BLOCK_ONLY_HIGH is
 * chosen because BLOCK_MEDIUM_AND_ABOVE false-positives on routine clinical content
 * (pain descriptions, anatomical references, treatment narratives).
 *
 * Rationale: §7.1 of https://github.com/Matthew-Nelson/flash-note/blob/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/.planning/phases/04-phi-storage/04-RESEARCH.md
 *
 * If Vertex AI ever rejects the string literal 'BLOCK_ONLY_HIGH' with a 400
 * Bad Request, switch this constant to the SDK enum form
 * ({ category: HarmCategory.HARM_CATEGORY_*, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH })
 * from @google-cloud/vertexai — DO NOT drop the setting, DO NOT downgrade to
 * 'OFF' or 'BLOCK_NONE'. The threshold must remain BLOCK_ONLY_HIGH (or enum equivalent).
 */
const GEMINI_SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
] as const;

export interface GeminiProviderConfig {
  /** API key for direct Gemini API auth. Required unless useADC is true. */
  apiKey?: string;
  model: string;
  apiUrl: string;
  /**
   * Use Application Default Credentials (ADC) for Vertex AI auth.
   * When true, authenticates via service account bearer token instead of API key.
   * Required for production (Vertex AI on Cloud Run).
   */
  useADC?: boolean;
  retryConfig?: LLMRetryConfig;
}

export interface TranscriptionRequest {
  model: string;
  mimeType: string;
  /** Terms to listen for. */
  vocabulary: readonly string[];
  maxTokens: number;
  timeoutMs: number;
}

/**
 * Convert JSON Schema types to Gemini's OpenAPI-style format.
 *
 * Gemini expects uppercase type names (OBJECT, STRING, etc.)
 * and has specific format requirements.
 */
function convertToGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (typeof schema !== 'object' || schema === null) {
    return schema;
  }

  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') {
      result[key] = value.toUpperCase();
    } else if (key === '$schema' || key === 'additionalProperties' || key === '$ref' || key === 'definitions') {
      continue;
    } else if (typeof value === 'object' && value !== null) {
      if (Array.isArray(value)) {
        result[key] = value.map((item: unknown): unknown =>
          typeof item === 'object' && item !== null
            ? convertToGeminiSchema(item as Record<string, unknown>)
            : item,
        );
      } else {
        result[key] = convertToGeminiSchema(value as Record<string, unknown>);
      }
    } else {
      result[key] = value;
    }
  }

  return result;
}

export class GeminiProvider extends BaseLLMProvider {
  readonly name: LLMProviderType = 'gemini';
  readonly model: string;

  private readonly apiKey: string | undefined;
  private readonly apiUrl: string;
  private readonly useADC: boolean;
  private readonly geminiSchema: Record<string, unknown>;

  constructor(config: GeminiProviderConfig) {
    super(config.retryConfig);
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.apiUrl = config.apiUrl;
    this.useADC = config.useADC ?? false;
    this.geminiSchema = convertToGeminiSchema(getPTNoteJsonSchema());

    if (!this.useADC && !this.apiKey) {
      throw new Error('GeminiProvider requires either apiKey or useADC=true');
    }
  }

  protected async doGeneratePTNote(
    systemPrompt: string,
    userPrompt: string,
    config: LLMRequestConfig,
    deadline: number,
  ): Promise<PTNoteResult> {
    const headers = await this.authHeaders(deadline);

    // Checked before beforeAttempt, which spends one of a pilot user's attempts.
    this.assertTimeForAttempt(deadline);
    if (config.beforeAttempt) {
      const latestStartMs = deadline - this.retryConfig.minAttemptMs;
      const reserved = await this.withinDeadline(config.beforeAttempt(latestStartMs), deadline);
      if (reserved === false) {
        throw new OutOfTimeError(this.name, this.retryConfig.totalBudgetMs);
      }
      // A slow commit can return too late. That attempt is already committed,
      // so it stays counted.
      this.assertTimeForAttempt(deadline);
    }
    const timeoutMs = Math.min(config.timeoutMs, deadline - Date.now());
    return parseGeminiResponse(await this.post(this.model, headers, {
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          // Vertex AI rejects a turn without a role. The direct Gemini API allows it.
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        maxOutputTokens: config.maxTokens,
        responseMimeType: 'application/json',
        responseSchema: this.geminiSchema,
        ...(config.thinkingLevel && { thinkingConfig: { thinkingLevel: config.thinkingLevel } }),
      },
      // Explicit safety thresholds — top-level sibling per Vertex AI spec.
      safetySettings: GEMINI_SAFETY_SETTINGS,
    }, timeoutMs));
  }

  /** Turn speech into text. Tries once: the browser holds the audio and does the retrying. */
  async transcribe(
    audio: Uint8Array,
    { model, mimeType, vocabulary, maxTokens, timeoutMs }: TranscriptionRequest,
  ): Promise<{ text: string; usage: LLMUsage }> {
    const deadline = Date.now() + timeoutMs;
    const headers = await this.authHeaders(deadline);
    return parseTranscript(await this.post(model, headers, {
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: Buffer.from(audio).toString('base64') } }] }],
      generationConfig: {
        maxOutputTokens: maxTokens,
        audioTranscriptionConfig: { languageCodes: ['en-US'], customVocabulary: vocabulary },
      },
      safetySettings: GEMINI_SAFETY_SETTINGS,
    }, deadline - Date.now()));
  }

  private async authHeaders(deadline: number): Promise<Record<string, string>> {
    return {
      'Content-Type': 'application/json',
      ...(this.useADC
        ? { Authorization: `Bearer ${await this.getADCToken(deadline)}` }
        : { 'x-goog-api-key': this.apiKey! }),
    };
  }

  private async post(
    model: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.apiUrl}/models/${model}:generateContent`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        // A proxy can answer 429/5xx with HTML. The status decides the error type.
        const errorBody = GeminiResponseSchema.safeParse(await response.json().catch(() => null));
        throw this.handleHttpError(response.status, response.headers, errorBody.data ?? {});
      }

      return await response.json();
    } catch (error) {
      if (error instanceof LLMError) {
        throw error;
      }

      if (error instanceof Error) {
        if (error.name === 'AbortError') {
          throw new TimeoutError(this.name, timeoutMs);
        }
        throw new NetworkError(this.name, error);
      }

      throw new NetworkError(this.name);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Fetch an access token via Application Default Credentials (ADC).
   *
   * On Cloud Run, this hits the instance metadata server to get a short-lived
   * OAuth2 token from the service account. The token is cached and refreshed
   * 60 seconds before expiry.
   */
  private adcTokenCache: { token: string; expiresAt: number } | null = null;

  private async getADCToken(deadline: number): Promise<string> {
    const now = Date.now();
    if (this.adcTokenCache && this.adcTokenCache.expiresAt > now + 60_000) {
      return this.adcTokenCache.token;
    }

    const metadataUrl =
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

    const timeoutMs = Math.min(ADC_TOKEN_TIMEOUT_MS, deadline - now);
    let rawToken: unknown;
    try {
      const response = await fetch(metadataUrl, {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        // Busy or briefly down, which is worth another try, unlike a refusal
        if (response.status === 429 || response.status >= 500) throw new ProviderError(this.name, response.status);
        throw new AuthenticationError(this.name);
      }
      rawToken = await response.json();
    } catch (error) {
      if (error instanceof LLMError) throw error;
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TimeoutError(this.name, timeoutMs);
      }
      throw new NetworkError(this.name, error instanceof Error ? error : undefined);
    }

    const tokenData = ADCTokenResponseSchema.safeParse(rawToken);
    if (!tokenData.success) {
      throw new AuthenticationError(this.name);
    }

    this.adcTokenCache = {
      token: tokenData.data.access_token,
      expiresAt: now + tokenData.data.expires_in * 1000,
    };

    return this.adcTokenCache.token;
  }

  private handleHttpError(status: number, headers: Headers, data: GeminiResponse): LLMError {
    // SECURITY: Never log raw error body - may echo back PHI from request
    logger.error({ source: 'llm_gemini', errorType: 'http_error', status }, 'Gemini API HTTP error');

    const retryAfter = this.parseRetryAfter(headers.get('retry-after'));

    switch (status) {
      case 400:
        // Only Google's wording tells a bad file from a request it rejects. If that changes,
        // a bad file counts as a rejected request, and its audio is kept.
        if (data.error?.message?.includes('malformed or corrupted')) return new UnreadableAudioError(this.name);
        return new InvalidRequestError(this.name, data.error?.status);
      case 404:
        // The model or address is gone, for example after Google retires it
        return new InvalidRequestError(this.name, data.error?.status);
      case 401:
      case 403:
        return new AuthenticationError(this.name);
      case 429:
        return new RateLimitError(this.name, retryAfter);
      case 503:
        return new OverloadedError(this.name, retryAfter);
      case 500:
      case 502:
        return new ProviderError(this.name, status);
      default:
        return new ProviderError(this.name, status);
    }
  }

}
