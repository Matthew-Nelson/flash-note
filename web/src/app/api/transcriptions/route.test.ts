import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_AUDIO_BYTES, RECORDING_USER_HEADER } from '@/lib/audio/transcription-api';
import { PilotGenerationDenied } from '@/server/dal/pilot-generation';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import { createMockSession } from '@/test/factories/session-factory';
import { fakeRedis, resetFakeRedis, setFakeRedisMode } from '@/test/fake-redis';

// The access checks and the rate limiter run for real; what they read from is replaced.
const mockGetSession = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
const mockQuery = vi.hoisted(() => vi.fn());
const mockConfig = vi.hoisted(() => ({
  PILOT_MODE: false,
  USE_MOCK_AI: true,
  LLM_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'test-key',
  GEMINI_API_URL: 'https://vertex.test',
  GEMINI_MODEL: 'note-model',
  GEMINI_USE_ADC: false,
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));
vi.mock('@/server/db', () => ({ db: { query: mockQuery }, getPoolClient: vi.fn() }));
vi.mock('@/server/lib/redis', () => ({ redis: fakeRedis }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: () => Promise.resolve({ ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' }),
}));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog } }));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

const { POST } = await import('./route');

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const MP4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);

function send(body: BodyInit = WEBM, headers: Record<string, string> = {}) {
  return POST(new NextRequest('https://flashnote.co/api/transcriptions', {
    method: 'POST',
    headers: { 'content-type': 'audio/webm;codecs=opus', [RECORDING_USER_HEADER]: USER, ...headers },
    body,
  }));
}

async function expectRefusal(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
}

describe('POST /api/transcriptions', () => {
  beforeEach(() => {
    resetFakeRedis();
    Object.assign(mockConfig, { PILOT_MODE: false, USE_MOCK_AI: true, GEMINI_USE_ADC: false });
    mockGetSession.mockResolvedValue(createMockSession({ userId: USER }));
  });

  it('returns the text, and records only the size and duration', async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { text } = await response.json() as { text: string };
    expect(text).toContain('Mock transcription');

    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
      userId: USER, action: 'AUDIO_TRANSCRIBED', status: 'SUCCESS',
      metadata: { bytes: WEBM.byteLength, durationMs: expect.any(Number), inputTokens: 0, outputTokens: 0 },
      ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0',
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('accepts MP4, which older versions of Safari record', async () => {
    expect((await send(MP4, { 'content-type': 'audio/mp4' })).status).toBe(200);
  });

  it('refuses a request without the header, as another site would send', async () => {
    const request = new NextRequest('https://flashnote.co/api/transcriptions', {
      method: 'POST', headers: { 'content-type': 'audio/webm' }, body: WEBM,
    });
    expect((await POST(request)).status).toBe(403);
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('refuses audio recorded by someone other than the signed-in user', async () => {
    await expectRefusal(await send(WEBM, { [RECORDING_USER_HEADER]: OTHER_USER }), 409, 'recording_user_changed');
    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userId: USER, action: 'ACCESS_DENIED', metadata: { reason: 'recording_user_changed', resource: 'transcription' },
    }));
  });

  it('says the user changed even when the new one could not transcribe, so the browser clears the audio', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: USER, emailVerified: false }));
    await expectRefusal(await send(WEBM, { [RECORDING_USER_HEADER]: OTHER_USER }), 409, 'recording_user_changed');
    await expectRefusal(await send(), 403, 'email_not_verified');

    mockGetSession.mockResolvedValue(createMockSession({ userId: USER, mustConfirmFictionalOnly: true }));
    await expectRefusal(await send(WEBM, { [RECORDING_USER_HEADER]: OTHER_USER }), 409, 'recording_user_changed');
    await expectRefusal(await send(), 403, 'fictional_only_unconfirmed');
  });

  it('refuses when there is no session, or it could not be checked', async () => {
    mockGetSession.mockResolvedValueOnce(null);
    await expectRefusal(await send(), 401, 'unauthenticated');
    mockGetSession.mockRejectedValueOnce(new SessionUnavailableError());
    await expectRefusal(await send(), 503, 'service_unavailable');
  });

  it('refuses without a subscription', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: USER, subscriptionStatus: 'canceled' }));
    await expectRefusal(await send(), 403, 'subscription_required');
    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'ACCESS_DENIED' }));
  });

  it('follows pilot access instead of a subscription in the pilot', async () => {
    mockConfig.PILOT_MODE = true;
    mockGetSession.mockResolvedValue(createMockSession({ userId: USER, subscriptionStatus: 'canceled' }));
    mockQuery.mockResolvedValue({ rows: [{ paused: false, has_access: true }] });
    expect((await send()).status).toBe(200);
    mockQuery.mockResolvedValueOnce({ rows: [{ paused: true, has_access: true }] });
    await expectRefusal(await send(), 403, 'pilot_generation_paused');
    mockQuery.mockResolvedValueOnce({ rows: [{ paused: false, has_access: false }] });
    await expectRefusal(await send(), 403, 'pilot_access_required');
  });

  it('refuses when access could not be checked, without logging the message', async () => {
    mockConfig.PILOT_MODE = true;
    for (const failure of [new Error('secret detail'), new PilotGenerationDenied('pilot_generation_limit')]) {
      mockQuery.mockRejectedValueOnce(failure);
      await expectRefusal(await send(), 500, 'internal_error');
    }
    expect(mockLogger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([mockLogger.error.mock.calls, mockAuditLog.mock.calls])).not.toContain('secret detail');
    expect(mockAuditLog).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'AUDIO_TRANSCRIBED', status: 'FAILURE', metadata: { durationMs: expect.any(Number) },
    }));
  });

  it('refuses while the limit cannot be checked, because each file is billed', async () => {
    setFakeRedisMode('throw');
    await expectRefusal(await send(), 503, 'service_unavailable');
  });

  describe('with the real provider', () => {
    const mockFetch = vi.fn();
    const answer = (status: number, body: unknown) => mockFetch.mockResolvedValueOnce(Response.json(body, { status }));

    beforeEach(() => {
      mockConfig.USE_MOCK_AI = false;
      vi.stubGlobal('fetch', mockFetch);
      mockQuery.mockResolvedValue({ rows: [{ dictation_enabled: true }] });
    });

    it('sends nothing while an operator has dictation off', async () => {
      mockQuery.mockResolvedValue({ rows: [{ dictation_enabled: false }] });
      await expectRefusal(await send(), 403, 'transcription_unavailable');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sends nothing if dictation is turned off, or the pilot paused, while the file arrives', async () => {
      const arriving = (change: () => void) => new ReadableStream<Uint8Array>({
        pull(controller) {
          change();
          controller.enqueue(WEBM);
          controller.close();
        },
      }, { highWaterMark: 0 });
      const upload = (body: ReadableStream) => POST(new NextRequest('https://flashnote.co/api/transcriptions', {
        method: 'POST', headers: { 'content-type': 'audio/webm', [RECORDING_USER_HEADER]: USER }, body, duplex: 'half',
      }));

      const off = arriving(() => mockQuery.mockResolvedValue({ rows: [{ dictation_enabled: false }] }));
      await expectRefusal(await upload(off), 403, 'transcription_unavailable');

      mockConfig.PILOT_MODE = true;
      const open = { paused: false, has_access: true, dictation_enabled: true };
      mockQuery.mockResolvedValue({ rows: [open] });
      const paused = arriving(() => mockQuery.mockResolvedValue({ rows: [{ ...open, paused: true }] }));
      await expectRefusal(await upload(paused), 403, 'pilot_generation_paused');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([
      [429, 500, 'internal_error'],
      [503, 500, 'internal_error'],
      [403, 403, 'transcription_unavailable'],
    ])('asks for another try only if the login service is briefly down (%i)', async (loginStatus, status, error) => {
      mockConfig.GEMINI_USE_ADC = true;
      answer(loginStatus, {});
      await expectRefusal(await send(), status, error);
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('metadata.google.internal'), expect.anything());
    });

    it('returns what was said, and records only how much it used', async () => {
      answer(200, {
        candidates: [{ content: { parts: [{ text: 'secret words' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1183, candidatesTokenCount: 168 },
      });
      expect(await (await send()).json()).toEqual({ text: 'secret words' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        metadata: { bytes: WEBM.byteLength, durationMs: expect.any(Number), inputTokens: 1183, outputTokens: 168 },
      }));
    });

    it.each([
      ['an overloaded provider, which is worth another try', 503, {}, 500, 'internal_error'],
      ['a file the provider cannot decode, which is skipped', 400, { error: { message: 'The provided file is malformed or corrupted and could not be decoded. secret words' } }, 400, 'validation_error'],
      ['any other rejection, which holds the audio', 400, { error: { message: 'secret words' } }, 403, 'transcription_unavailable'],
      ['an answer it cannot read, which holds the audio', 200, { candidates: [{ content: { parts: [{ text: 'secret words' }] } }] }, 403, 'transcription_unavailable'],
      ['an answer cut short, which is skipped', 200, { candidates: [{ content: { parts: [{ text: 'secret words' }] }, finishReason: 'MAX_TOKENS' }] }, 400, 'validation_error'],
      ['speech the provider blocks, which is skipped', 200, { candidates: [{ content: { parts: [{ text: 'secret words' }] }, finishReason: 'PROHIBITED_CONTENT' }] }, 400, 'validation_error'],
      ['an ending the provider does not explain, which holds the audio', 200, { candidates: [{ content: { parts: [{ text: 'secret words' }] }, finishReason: 'OTHER' }] }, 403, 'transcription_unavailable'],
      ['an ending with no reason given, which holds the audio', 200, { candidates: [{ content: { parts: [{ text: 'secret words' }] }, finishReason: 'FINISH_REASON_UNSPECIFIED' }] }, 403, 'transcription_unavailable'],
      ['a model that is gone, which holds the audio', 404, {}, 403, 'transcription_unavailable'],
      ['our own access failing, which holds the audio', 403, {}, 403, 'transcription_unavailable'],
    ])('reports %s, without repeating what was said', async (_, providerStatus, body, status, error) => {
      answer(providerStatus, body);
      await expectRefusal(await send(), status, error);
      expect(mockFetch).toHaveBeenCalledOnce();
      expect(mockAuditLog).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'FAILURE' }));
      expect(JSON.stringify([mockLogger.error.mock.calls, mockAuditLog.mock.calls])).not.toContain('secret words');
    });
  });

  it('refuses other types, and bytes that are not what they claim to be', async () => {
    await expectRefusal(await send(WEBM, { 'content-type': 'text/plain' }), 400, 'validation_error');
    await expectRefusal(await send(MP4), 400, 'validation_error');
    await expectRefusal(await send(new Uint8Array()), 400, 'validation_error');
  });

  it('stops reading a file that is too large, whatever length it declares', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const request = new NextRequest('https://flashnote.co/api/transcriptions', {
      method: 'POST',
      headers: { 'content-type': 'audio/webm', [RECORDING_USER_HEADER]: USER },
      body: endless,
      duplex: 'half',
    });
    await expectRefusal(await POST(request), 400, 'validation_error');
    expect(sent).toBeLessThan(MAX_AUDIO_BYTES * 2);
  });

  it('blocks a user past the limit and leaves others alone', async () => {
    for (let index = 0; index < 60; index++) expect((await send()).status).toBe(200);
    await expectRefusal(await send(), 429, 'rate_limit_exceeded');

    mockGetSession.mockResolvedValue(createMockSession({ userId: OTHER_USER }));
    expect((await send(WEBM, { [RECORDING_USER_HEADER]: OTHER_USER })).status).toBe(200);
  });
});
