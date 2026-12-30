import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GeminiProvider } from './gemini-provider';
import {
  RateLimitError,
  AuthenticationError,
  ContentBlockedError,
  TimeoutError,
  ParseError,
  InvalidRequestError,
  ProviderError,
  OverloadedError,
  OutputTruncatedError,
  NetworkError,
} from './errors';
import { DEFAULT_RETRY_CONFIG, type LLMRequestConfig, type LLMRetryConfig } from './types';

// Mock logger
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

const mockFetch = vi.fn();

// Fast retry config for tests
const FAST_RETRY_CONFIG: LLMRetryConfig = {
  maxRetries: 3,
  baseDelayMs: 10,
  maxDelayMs: 50,
  totalBudgetMs: 60_000,
  minAttemptMs: 10_000,
  retryableErrors: ['rate_limited', 'overloaded', 'network_error', 'timeout', 'provider_error'] as const,
};

describe('GeminiProvider', () => {
  let provider: GeminiProvider;

  const requestConfig: LLMRequestConfig = {
    maxTokens: 2000,
    timeoutMs: 30000,
  };

  const validPTNoteResponse = {
    subjective: 'Patient reports pain 4/10.',
    objective: 'ROM: Knee flexion 110 degrees.',
    assessment: 'Good progress.',
    plan: 'Continue PT 2x/week.',
  };

  beforeEach(() => {
    // unstubGlobals clears the stub before each test, so it must be re-armed here
    vi.stubGlobal('fetch', mockFetch);
    provider = new GeminiProvider({
      apiKey: 'test-api-key',
      model: 'gemini-2.5-flash',
      apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      retryConfig: FAST_RETRY_CONFIG,
    });
  });

  describe('generatePTNote', () => {
    it('should generate a structured PT note successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify(validPTNoteResponse) }],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 50, totalTokenCount: 100 },
          }),
      });

      const result = await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      expect(result.note.subjective).toBe(validPTNoteResponse.subjective);
      expect(result.note.objective).toBe(validPTNoteResponse.objective);
      expect(result.note.assessment).toBe(validPTNoteResponse.assessment);
      expect(result.note.plan).toBe(validPTNoteResponse.plan);
      expect(result.usage.totalTokens).toBe(100);
    });

    it('should include billing information when provided', async () => {
      const responseWithBilling = {
        ...validPTNoteResponse,
        billing: {
          charges: [{ cptCode: '97110', description: 'Therapeutic Exercise', minutes: 23, units: 2 }],
          totalTimedMinutes: 23,
          totalUnits: 2,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(responseWithBilling) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      const result = await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      expect(result.note.billing).toBeDefined();
      expect(result.note.billing!.charges).toHaveLength(1);
    });

    it('should throw ParseError for invalid JSON response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: 'not valid json' }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ParseError,
      );
    });

    it('should throw ParseError for response not matching schema', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify({ invalid: 'schema' }) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ParseError,
      );
    });

    it('should throw ContentBlockedError for SAFETY finish reason', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: '' }] },
                finishReason: 'SAFETY',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ContentBlockedError,
      );
    });

    it('should throw RateLimitError for 429 response after retries exhausted', async () => {
      const errorResponse = {
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'RESOURCE_EXHAUSTED' } }),
      };
      mockFetch.mockResolvedValue(errorResponse);

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        RateLimitError,
      );
    });

    it.each([
      [429, 'rate_limited', 0],
      [503, 'overloaded', 0],
    ])('should classify a %i with an HTML body by its status', async (status, code, retryAfterMs) => {
      mockFetch.mockImplementation(() => Promise.resolve(
        new Response('<html>busy</html>', { status, headers: { 'retry-after': '0' } }),
      ));

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toMatchObject({ code, retryAfterMs });
    });

    it('should throw AuthenticationError for 401 response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'UNAUTHENTICATED' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        AuthenticationError,
      );
    });

    it('should throw OverloadedError for 503 response after retries exhausted', async () => {
      const errorResponse = {
        ok: false,
        status: 503,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'SERVICE_UNAVAILABLE' } }),
      };
      mockFetch.mockResolvedValue(errorResponse);

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        OverloadedError,
      );
    });

    it('should throw TimeoutError on abort after retries exhausted', async () => {
      const abortError = new Error('Aborted');
      abortError.name = 'AbortError';
      mockFetch.mockRejectedValue(abortError);

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        TimeoutError,
      );
    });

    it('should use API key in header, not URL', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).not.toContain('test-api-key');
      expect((options as { headers: Record<string, string> }).headers['x-goog-api-key']).toBe(
        'test-api-key',
      );
    });

    it('should send the thinking level and count thinking tokens as output', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [{ content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] }, finishReason: 'STOP' }],
            usageMetadata: {
              promptTokenCount: 50,
              candidatesTokenCount: 20,
              thoughtsTokenCount: 30,
              totalTokenCount: 100,
            },
          }),
      });

      const result = await provider.generatePTNote('system', 'user', { ...requestConfig, thinkingLevel: 'MEDIUM' });

      const body = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
      expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MEDIUM' });
      expect(result.usage).toEqual({ inputTokens: 50, outputTokens: 50, totalTokens: 100 });
    });

    it('should include systemInstruction in request body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse((options as { body: string }).body);
      expect(body.systemInstruction).toEqual({
        parts: [{ text: 'test system prompt' }],
      });
      expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'test user prompt' }] }]);
    });

    it('should include explicit safetySettings in request body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse((options as { body: string }).body);
      // Top-level sibling, not nested
      expect(body.safetySettings).toBeDefined();
      expect(body.generationConfig.safetySettings).toBeUndefined();
      expect(body.safetySettings).toHaveLength(4);
      expect((body.safetySettings as { threshold: string }[]).every((s) => s.threshold === 'BLOCK_ONLY_HIGH')).toBe(
        true,
      );
    });

    it('should include response schema in request body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse((options as { body: string }).body);
      expect(body.generationConfig.responseMimeType).toBe('application/json');
      expect(body.generationConfig.responseSchema).toBeDefined();
    });

    it('should not log PHI in error messages', async () => {
      const errorResponse = {
        ok: false,
        status: 500,
        headers: new Headers(),
        json: () =>
          Promise.resolve({
            error: { message: 'Error with patient data: John Doe DOB 1990-01-01' },
          }),
      };
      mockFetch.mockResolvedValue(errorResponse);

      const thrown: unknown = await provider
        .generatePTNote('test system prompt', 'sensitive patient data', requestConfig)
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(thrown).toBeInstanceOf(ProviderError);
      expect(String(thrown)).not.toContain('John Doe');
      expect(String(thrown)).not.toContain('1990-01-01');

      expect(mockLogger.error).toHaveBeenCalled();
      const logCall = mockLogger.error.mock.calls[0];
      expect(logCall[0]).toEqual(expect.objectContaining({ source: 'llm_gemini', errorType: 'http_error', status: 500 }));
      // Verify no PHI leaked in log args
      expect(JSON.stringify(logCall)).not.toContain('John Doe');
      expect(JSON.stringify(logCall)).not.toContain('1990-01-01');
    });
  });

  describe('retry logic', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('requires a new reservation before retrying a model request', async () => {
      const denial = new Error('Pilot generation limit');
      const beforeAttempt = vi.fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(denial);
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'RESOURCE_EXHAUSTED' } }),
      });

      await expect(provider.generatePTNote('system', 'user', { ...requestConfig, beforeAttempt })).rejects.toBe(denial);
      expect(beforeAttempt).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(beforeAttempt.mock.invocationCallOrder[0]).toBeLessThan(mockFetch.mock.invocationCallOrder[0]);
    });

    it('should retry on rate limit error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'RESOURCE_EXHAUSTED' } }),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      const result = await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      expect(result.note.subjective).toBe(validPTNoteResponse.subjective);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ source: 'llm_service' }), 'LLM retry attempt');
    });

    it('should respect retry-after header on 429', async () => {
      vi.useFakeTimers();
      provider = new GeminiProvider({
        apiKey: 'test-api-key',
        model: 'gemini-2.5-flash',
        apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
        retryConfig: { ...FAST_RETRY_CONFIG, maxDelayMs: 2000 },
      });
      const headers = new Headers();
      headers.set('retry-after', '2');

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers,
        json: () => Promise.resolve({ error: { status: 'RESOURCE_EXHAUSTED' } }),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      const generation = provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);
      await vi.advanceTimersByTimeAsync(1999);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      const result = await generation;
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(result.note.subjective).toBe(validPTNoteResponse.subjective);
      const warnCall = mockLogger.warn.mock.calls.find(
        (call: unknown[]) => typeof call[0] === 'object' && call[0] !== null && 'source' in (call[0] as Record<string, unknown>) && (call[0] as Record<string, unknown>).source === 'llm_service',
      );
      expect(warnCall).toBeDefined();
      expect(warnCall![0]).toHaveProperty('delayMs', 2000);
    });

    it('should not retry on auth error', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'UNAUTHENTICATED' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        AuthenticationError,
      );

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('HTTP error handling', () => {
    it('should throw InvalidRequestError for 400 response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'INVALID_ARGUMENT' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        InvalidRequestError,
      );
    });

    it('should throw AuthenticationError for 403 response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'PERMISSION_DENIED' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        AuthenticationError,
      );
    });

    it('should throw ProviderError for 500 response after retries exhausted', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'INTERNAL' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ProviderError,
      );
    });

    it('should throw ProviderError for 502 response after retries exhausted', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 502,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'BAD_GATEWAY' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ProviderError,
      );
    });

    it('does not retry a model that is gone', async () => {
      mockFetch.mockResolvedValue(Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 }));
      await expect(provider.generatePTNote('system', 'user', requestConfig)).rejects.toThrow(InvalidRequestError);
      expect(mockFetch).toHaveBeenCalledOnce();
    });

    it('should throw ProviderError for unexpected status codes after retries exhausted', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 418,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { status: 'TEAPOT' } }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ProviderError,
      );
    });
  });

  describe('API error in response body', () => {
    it('should handle RESOURCE_EXHAUSTED error in response body after retries exhausted', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            error: { status: 'RESOURCE_EXHAUSTED' },
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        RateLimitError,
      );
    });

    it('should handle error code 400 in response body (non-retryable)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            error: { code: 400, status: 'INVALID_ARGUMENT' },
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        InvalidRequestError,
      );
    });

    it('should handle generic API error in response body after retries exhausted', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            error: { code: 500, status: 'INTERNAL' },
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ProviderError,
      );
    });
  });

  describe('finish reason handling', () => {
    it('should throw OutputTruncatedError for MAX_TOKENS with no content', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: '' }] },
                finishReason: 'MAX_TOKENS',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        OutputTruncatedError,
      );
    });

    it('should throw OutputTruncatedError for MAX_TOKENS when JSON parsing fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: '{"incomplete": true' }] },
                finishReason: 'MAX_TOKENS',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        OutputTruncatedError,
      );
    });

    it('should throw OutputTruncatedError for MAX_TOKENS when schema validation fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify({ subjective: 'only' }) }] },
                finishReason: 'MAX_TOKENS',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        OutputTruncatedError,
      );
    });
  });

  describe('network error handling', () => {
    it('should throw NetworkError for generic fetch errors after retries exhausted', async () => {
      mockFetch.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        NetworkError,
      );
    });

    it('should throw NetworkError for non-Error objects after retries exhausted', async () => {
      mockFetch.mockRejectedValue('some string error');

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        NetworkError,
      );
    });
  });

  describe('empty content handling', () => {
    it('should throw ParseError for missing content', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await expect(provider.generatePTNote('test system prompt', 'test user prompt', requestConfig)).rejects.toThrow(
        ParseError,
      );
    });

    it('should handle missing usage metadata', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      const result = await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      expect(result.usage.inputTokens).toBe(0);
      expect(result.usage.outputTokens).toBe(0);
    });
  });

  describe('finish reason validation', () => {
    it('should throw ContentBlockedError for RECITATION finish reason', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'RECITATION',
              },
            ],
          }),
      });

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toThrow(ContentBlockedError);
    });

    it('should throw ContentBlockedError for OTHER finish reason', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'OTHER',
              },
            ],
          }),
      });

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toThrow(ContentBlockedError);
    });

    it('should throw ContentBlockedError for FINISH_REASON_UNSPECIFIED', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'FINISH_REASON_UNSPECIFIED',
              },
            ],
          }),
      });

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toThrow(ContentBlockedError);
    });
  });

  describe('response validation', () => {
    it('should throw ParseError for malformed API response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve('not an object'),
      });

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toThrow(ParseError);
    });

    it('should throw ParseError for response with wrong structure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ unexpected: 'shape', candidates: 'not-array' }),
      });

      await expect(
        provider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toThrow(ParseError);
    });
  });

  describe('ADC authentication', () => {
    it('sends the SOAP schema and bearer token to Gemini 3.5 Flash-Lite on US Vertex AI', async () => {
      const adcProvider = new GeminiProvider({
        model: 'gemini-3.5-flash-lite',
        apiUrl: 'https://aiplatform.us.rep.googleapis.com/v1/projects/test/locations/us/publishers/google',
        useADC: true,
        retryConfig: FAST_RETRY_CONFIG,
      });

      // Mock the metadata server token fetch
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ access_token: 'test-adc-token', expires_in: 3600 }),
      });

      // Mock the actual API call
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      const result = await adcProvider.generatePTNote('test system', 'test user', requestConfig);
      expect(result.note).toEqual(validPTNoteResponse);

      // First call: metadata server
      const [metadataUrl, metadataOpts] = mockFetch.mock.calls[0];
      expect(metadataUrl).toBe(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      );
      expect((metadataOpts as { headers: Record<string, string> }).headers['Metadata-Flavor']).toBe('Google');

      // Second call: API with bearer token
      const [apiUrl, apiOpts] = mockFetch.mock.calls[1];
      expect(apiUrl).toBe('https://aiplatform.us.rep.googleapis.com/v1/projects/test/locations/us/publishers/google/models/gemini-3.5-flash-lite:generateContent');
      expect(JSON.parse((apiOpts as { body: string }).body)).toMatchObject({
        systemInstruction: { parts: [{ text: 'test system' }] },
        contents: [{ role: 'user', parts: [{ text: 'test user' }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: { required: ['subjective', 'objective', 'assessment', 'plan', 'billing', 'alerts'] },
        },
      });
      expect((apiOpts as { headers: Record<string, string> }).headers['Authorization']).toBe('Bearer test-adc-token');
      expect((apiOpts as { headers: Record<string, string> }).headers['x-goog-api-key']).toBeUndefined();
    });

    it('should throw error when neither apiKey nor useADC is provided', () => {
      expect(
        () =>
          new GeminiProvider({
            model: 'gemini-2.5-flash',
            apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
            retryConfig: FAST_RETRY_CONFIG,
          }),
      ).toThrow('GeminiProvider requires either apiKey or useADC=true');
    });

    it('should cache ADC token across requests', async () => {
      const adcProvider = new GeminiProvider({
        model: 'gemini-2.5-flash',
        apiUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/test/locations/us-central1/publishers/google',
        useADC: true,
        retryConfig: FAST_RETRY_CONFIG,
      });

      // Mock token fetch (called once)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ access_token: 'cached-token', expires_in: 3600 }),
      });

      // Mock two API calls
      const apiResponse = {
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      };
      mockFetch.mockResolvedValueOnce(apiResponse);
      mockFetch.mockResolvedValueOnce(apiResponse);

      await adcProvider.generatePTNote('test system', 'test user', requestConfig);
      await adcProvider.generatePTNote('test system', 'test user', requestConfig);

      // Token fetched once, API called twice = 3 total fetch calls
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should give up on a token request that hangs', async () => {
      const adcProvider = new GeminiProvider({
        model: 'gemini-2.5-flash',
        apiUrl: 'https://us-central1-aiplatform.googleapis.com/v1',
        useADC: true,
        retryConfig: { ...FAST_RETRY_CONFIG, maxRetries: 0 },
      });
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
        AbortSignal.abort(Object.assign(new Error('timed out'), { name: 'TimeoutError' })),
      );
      mockFetch.mockImplementation((_url: string, init?: RequestInit) =>
        init?.signal?.aborted ? Promise.reject(init.signal.reason as Error) : Promise.resolve(new Response('{}')),
      );

      await expect(
        adcProvider.generatePTNote('test system prompt', 'test user prompt', requestConfig),
      ).rejects.toBeInstanceOf(TimeoutError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should report a token network failure as a NetworkError without using an attempt', async () => {
      const adcProvider = new GeminiProvider({
        model: 'gemini-2.5-flash',
        apiUrl: 'https://us-central1-aiplatform.googleapis.com/v1',
        useADC: true,
        retryConfig: { ...FAST_RETRY_CONFIG, maxRetries: 0 },
      });
      const beforeAttempt = vi.fn();
      mockFetch.mockRejectedValue(new TypeError('fetch failed'));

      await expect(
        adcProvider.generatePTNote('test system prompt', 'test user prompt', { ...requestConfig, beforeAttempt }),
      ).rejects.toBeInstanceOf(NetworkError);
      expect(beforeAttempt).not.toHaveBeenCalled();
    });

    it('should throw AuthenticationError when metadata server returns error', async () => {
      const adcProvider = new GeminiProvider({
        model: 'gemini-2.5-flash',
        apiUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/test/locations/us-central1/publishers/google',
        useADC: true,
        retryConfig: { ...FAST_RETRY_CONFIG, maxRetries: 0 },
      });

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: () => Promise.resolve({}),
      });

      await expect(
        adcProvider.generatePTNote('test system', 'test user', requestConfig),
      ).rejects.toThrow(AuthenticationError);
    });
  });

  describe('transcribe', () => {
    const request = {
      model: 'gemini-3.5-transcribe', mimeType: 'audio/webm', vocabulary: ['Neer'], maxTokens: 100, timeoutMs: 1_000,
    };
    const answer = (candidate: Record<string, unknown>) => mockFetch.mockResolvedValueOnce(
      Response.json({ candidates: [candidate], usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 4 } }),
    );

    it('sends the audio to the transcription model and joins the parts of its answer', async () => {
      answer({ content: { parts: [{ text: 'Knee flexion 95.' }, { text: ' No swelling. ' }] }, finishReason: 'STOP' });
      expect(await provider.transcribe(new Uint8Array([1, 2, 3]), request)).toEqual({
        text: 'Knee flexion 95. No swelling.',
        usage: { inputTokens: 25, outputTokens: 4, totalTokens: 29 },
      });

      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(url).toMatch(/\/models\/gemini-3\.5-transcribe:generateContent$/);
      expect(JSON.parse(init.body as string)).toMatchObject({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/webm', data: 'AQID' } }] }],
        generationConfig: {
          maxOutputTokens: 100,
          audioTranscriptionConfig: { languageCodes: ['en-US'], customVocabulary: ['Neer'] },
        },
      });
    });

    it('reads text given only as a transcription', async () => {
      answer({ content: { parts: [{ audioTranscription: { text: 'Knee flexion 95.' } }] }, finishReason: 'STOP' });
      expect((await provider.transcribe(new Uint8Array(), request)).text).toBe('Knee flexion 95.');
    });

    it('returns empty text for silence, which finishes with no content', async () => {
      answer({ finishReason: 'STOP' });
      expect((await provider.transcribe(new Uint8Array(), request)).text).toBe('');
    });

    it('refuses an answer that never finished', async () => {
      answer({ content: { parts: [{ text: 'Knee flexion' }] } });
      await expect(provider.transcribe(new Uint8Array(), request)).rejects.toThrow(ParseError);
    });

    it('tries once, because the browser does the retrying', async () => {
      mockFetch.mockResolvedValue(new Response(null, { status: 503 }));
      await expect(provider.transcribe(new Uint8Array(), request)).rejects.toThrow(OverloadedError);
      expect(mockFetch).toHaveBeenCalledOnce();
    });
  });

  describe('schema conversion', () => {
    it('should convert JSON Schema to Gemini format in request', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] },
                finishReason: 'STOP',
              },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse((options as { body: string }).body);
      const schema = body.generationConfig.responseSchema;

      expect(schema.type).toBe('OBJECT');
    });

    it('sends no temperature', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            candidates: [
              { content: { parts: [{ text: JSON.stringify(validPTNoteResponse) }] }, finishReason: 'STOP' },
            ],
          }),
      });

      await provider.generatePTNote('test system prompt', 'test user prompt', requestConfig);

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse((options as { body: string }).body);
      expect(body.generationConfig).not.toHaveProperty('temperature');
    });
  });
});

describe('GeminiProvider time budget', () => {
  const requestConfig: LLMRequestConfig = { maxTokens: 2000, timeoutMs: 30_000 };
  const providerConfig = {
    apiKey: 'test-api-key',
    model: 'gemini-2.5-flash',
    apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
  };
  const note = { subjective: 's', objective: 'o', assessment: 'a', plan: 'p' };
  const success = {
    ok: true,
    json: () =>
      Promise.resolve({
        candidates: [{ content: { parts: [{ text: JSON.stringify(note) }] }, finishReason: 'STOP' }],
      }),
  };

  function httpError(status: number, retryAfter?: string) {
    return {
      ok: false,
      status,
      headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}),
      json: () => Promise.resolve(null),
    };
  }

  /** Behaves like fetch against a server that never answers. */
  function hang(_url: string, init: RequestInit): Promise<never> {
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('Aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  }

  function after<T>(ms: number, value: T): () => Promise<T> {
    return () => new Promise((resolve) => setTimeout(() => resolve(value), ms));
  }

  /** Reads how a promise has settled without waiting for it. */
  function track(promise: Promise<unknown>) {
    const state: { value?: unknown; error?: unknown } = {};
    promise.then(
      (value) => { state.value = value; },
      (error: unknown) => { state.error = error; },
    );
    return state;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['seconds', '3600'],
    ['an HTTP date', 'Thu, 01 Jan 2099 00:00:00 GMT'],
    // Would still leave time for another call, so only the delay limit refuses it.
    ['just over the limit', '40'],
  ])('fails at once when Retry-After in %s is over the limit', async (_form, retryAfter) => {
    mockFetch.mockResolvedValue(httpError(429, retryAfter));

    const state = track(new GeminiProvider(providerConfig).generatePTNote('s', 'u', requestConfig));
    await vi.advanceTimersByTimeAsync(0);

    expect(state.error).toBeInstanceOf(RateLimitError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('waits out a short Retry-After and succeeds', async () => {
    mockFetch.mockResolvedValueOnce(httpError(429, '20')).mockResolvedValueOnce(success);

    const state = track(new GeminiProvider(providerConfig).generatePTNote('s', 'u', requestConfig));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(state.value).toMatchObject({ note });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('waits as long as a 503 asks before it retries', async () => {
    mockFetch.mockResolvedValueOnce(httpError(503, '20')).mockResolvedValueOnce(success);

    const state = track(new GeminiProvider(providerConfig).generatePTNote('s', 'u', requestConfig));
    await vi.advanceTimersByTimeAsync(19_999);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(state.value).toMatchObject({ note });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['is over the delay limit', '40', 0],
    ['would leave no time for another call', '30', 25_000],
  ])('fails at once when the Retry-After of a 503 %s', async (_why, retryAfter, answeredAfterMs) => {
    mockFetch.mockImplementationOnce(after(answeredAfterMs, httpError(503, retryAfter)));

    const state = track(new GeminiProvider(providerConfig).generatePTNote('s', 'u', requestConfig));
    await vi.advanceTimersByTimeAsync(answeredAfterMs);

    expect(state.error).toBeInstanceOf(OverloadedError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('fails at once when the wait would leave no time for another call', async () => {
    mockFetch.mockImplementationOnce(after(25_000, httpError(429, '30')));

    const state = track(new GeminiProvider(providerConfig).generatePTNote('s', 'u', requestConfig));
    await vi.advanceTimersByTimeAsync(25_000);

    expect(state.error).toBeInstanceOf(RateLimitError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('gives up on hanging calls within 60 seconds', async () => {
    mockFetch.mockImplementation(hang);
    const beforeAttempt = vi.fn().mockResolvedValue(undefined);

    const state = track(
      new GeminiProvider(providerConfig).generatePTNote('s', 'u', { ...requestConfig, beforeAttempt }),
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(state.error).toBeInstanceOf(TimeoutError);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(beforeAttempt).toHaveBeenCalledTimes(2);
  });

  it('gives up on a hanging reservation within 60 seconds without calling the model', async () => {
    const beforeAttempt = () => new Promise<void>(() => {});

    const state = track(
      new GeminiProvider(providerConfig).generatePTNote('s', 'u', { ...requestConfig, beforeAttempt }),
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(state.error).toBeInstanceOf(TimeoutError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('reports the rate limit when the token refresh leaves no time for its retry', async () => {
    const token = (expiresIn: number) => ({
      ok: true,
      json: () => Promise.resolve({ access_token: 'token', expires_in: expiresIn }),
    });
    mockFetch
      .mockResolvedValueOnce(token(90))
      .mockImplementationOnce(after(48_000, httpError(429)))
      .mockImplementationOnce(after(4_000, token(3600)));
    const beforeAttempt = vi.fn().mockResolvedValue(undefined);
    const provider = new GeminiProvider({ ...providerConfig, useADC: true });

    const state = track(
      provider.generatePTNote('s', 'u', { ...requestConfig, timeoutMs: 50_000, beforeAttempt }),
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(state.error).toBeInstanceOf(RateLimitError);
    expect(beforeAttempt).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('does not call the model when the reservation reports it came too late', async () => {
    const beforeAttempt = vi.fn().mockResolvedValue(false);

    const state = track(
      new GeminiProvider(providerConfig).generatePTNote('s', 'u', { ...requestConfig, beforeAttempt }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(state.error).toBeInstanceOf(TimeoutError);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(beforeAttempt).toHaveBeenCalledExactlyOnceWith(Date.now() + 50_000);
  });

  it.each([
    { left: 'exactly the minimum', reservedAfterMs: 50_000, calls: 1 },
    { left: 'just under the minimum', reservedAfterMs: 50_001, calls: 0 },
    { left: 'one second', reservedAfterMs: 59_000, calls: 0 },
  ])('calls the model $calls times when a reservation leaves $left', async ({ reservedAfterMs, calls }) => {
    mockFetch.mockResolvedValue(success);

    const state = track(
      new GeminiProvider(providerConfig).generatePTNote('s', 'u', {
        ...requestConfig,
        beforeAttempt: after(reservedAfterMs, true),
      }),
    );
    await vi.advanceTimersByTimeAsync(reservedAfterMs);

    expect(mockFetch).toHaveBeenCalledTimes(calls);
    if (calls) expect(state.value).toMatchObject({ note });
    else expect(state.error).toBeInstanceOf(TimeoutError);
  });

  it('reports the rate limit when a retry reservation returns too late to call', async () => {
    mockFetch.mockResolvedValueOnce(httpError(429, '20'));
    const beforeAttempt = vi.fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(after(35_000, true));

    const state = track(
      new GeminiProvider(providerConfig).generatePTNote('s', 'u', { ...requestConfig, beforeAttempt }),
    );
    await vi.advanceTimersByTimeAsync(55_000);

    expect(state.error).toBeInstanceOf(RateLimitError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(beforeAttempt).toHaveBeenCalledTimes(2);
  });

  it('caps the token fetch at the time left', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 't', expires_in: 3600 }) })
      .mockResolvedValueOnce(success);
    const provider = new GeminiProvider({
      ...providerConfig,
      useADC: true,
      retryConfig: { ...DEFAULT_RETRY_CONFIG, totalBudgetMs: 2_000, minAttemptMs: 1_000 },
    });

    await provider.generatePTNote('s', 'u', requestConfig);

    expect(timeout).toHaveBeenCalledWith(2_000);
  });

  it('leaves no timer running after a reservation and a call', async () => {
    mockFetch.mockResolvedValueOnce(success);

    await new GeminiProvider(providerConfig).generatePTNote('s', 'u', {
      ...requestConfig,
      beforeAttempt: () => Promise.resolve(),
    });

    expect(vi.getTimerCount()).toBe(0);
  });
});
