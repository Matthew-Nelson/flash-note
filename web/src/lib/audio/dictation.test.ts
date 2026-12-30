import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecorderEvents } from './recorder';
import { RECORDING_USER_HEADER } from './transcription-api';

const mockStartRecorder = vi.hoisted(() => vi.fn());
const mockCanRecord = vi.hoisted(() => vi.fn(() => true));
const mockReport = vi.hoisted(() => vi.fn());
vi.mock('./recorder', () => ({ startRecorder: mockStartRecorder, canRecord: mockCanRecord }));
vi.mock('@/lib/telemetry', () => ({ reportActionFailure: mockReport }));

const { Dictation } = await import('./dictation');

const mockFetch = vi.fn<typeof fetch>();
const ok = (text: string) => Response.json({ text });
const refused = (status: number, error = 'any') => Response.json({ error }, { status });
const audio = (name: string) => ({ audio: new Blob([name], { type: 'audio/webm' }), repeatsPrevious: false });

let events: RecorderEvents;
const recorder = { listen: vi.fn(() => 0.5), stop: vi.fn(() => Promise.resolve()), discard: vi.fn() };
const onText = vi.fn<(text: string) => void>();

async function startDictation() {
  const dictation = new Dictation('user-1');
  await dictation.start(onText);
  expect(dictation.getState().phase).toBe('recording');
  return dictation;
}
/** Let reads, requests and replies settle, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const sentAudio = () => mockFetch.mock.calls.map(([, init]) => new TextDecoder().decode(init?.body as ArrayBuffer));

describe('Dictation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', mockFetch);
    mockStartRecorder.mockImplementation((given: RecorderEvents) => {
      events = given;
      return Promise.resolve(recorder);
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('hands over the text of every file, in order, after stopping', async () => {
    mockFetch.mockResolvedValueOnce(ok(' first ')).mockResolvedValueOnce(ok('')).mockResolvedValueOnce(ok('third'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile(audio('b'));
    await settle();
    expect(onText).not.toHaveBeenCalled();

    recorder.stop.mockImplementationOnce(() => { events.onFile(audio('c')); return Promise.resolve(); });
    await dictation.stop();
    await settle();

    expect(sentAudio()).toEqual(['a', 'b', 'c']);
    expect(mockFetch.mock.calls[0]?.[1]?.headers).toEqual({ 'Content-Type': 'audio/webm', [RECORDING_USER_HEADER]: 'user-1' });
    expect(onText).toHaveBeenCalledExactlyOnceWith('first third');
    expect(dictation.getState()).toMatchObject({ phase: 'idle', notices: [] });
  });

  it('keeps audio through an outage and sends it, still in order, when the connection returns', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(refused(503))
      .mockResolvedValueOnce(refused(429)).mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(ok('two'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile(audio('b'));
    await settle();
    expect(dictation.getState()).toMatchObject({ phase: 'recording', offline: true, waitingFiles: 2 });
    await dictation.stop();
    expect(dictation.getState().phase).toBe('finishing');

    await vi.advanceTimersByTimeAsync(3_000);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    // Without waiting out the four-second delay
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(sentAudio()).toEqual(['a', 'a', 'a', 'a', 'b']);
    expect(onText).toHaveBeenCalledExactlyOnceWith('one two');
    expect(dictation.getState()).toMatchObject({ phase: 'idle', offline: false, waitingFiles: 0 });
  });

  it('gives up on a request that hangs, and tries again', async () => {
    mockFetch.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })).mockResolvedValueOnce(ok('late'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    await dictation.stop();
    await vi.advanceTimersByTimeAsync(62_000);
    expect(onText).toHaveBeenCalledExactlyOnceWith('late');
  });

  it('tries again when a reply is not what the server sends', async () => {
    mockFetch.mockResolvedValueOnce(new Response('<html>Sign in to the wifi</html>')).mockResolvedValueOnce(ok('real'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    await dictation.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onText).toHaveBeenCalledExactlyOnceWith('real');
  });

  it('skips a file the server rejects, and says that words may be missing', async () => {
    mockFetch.mockResolvedValueOnce(refused(400)).mockResolvedValueOnce(ok('rest'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile({ ...audio('b'), repeatsPrevious: true });
    await dictation.stop();
    await settle();
    expect(onText).toHaveBeenCalledExactlyOnceWith('rest');
    expect(dictation.getState().notices).toEqual(['repeated_words', 'file_failed']);
  });

  it('says so when the browser can no longer read a file', async () => {
    const dictation = await startDictation();
    const lost = audio('a');
    vi.spyOn(lost.audio, 'arrayBuffer').mockRejectedValue(new DOMException('gone', 'NotReadableError'));
    events.onFile(lost);
    await dictation.stop();
    await settle();
    expect(dictation.getState()).toMatchObject({ phase: 'idle', notices: ['file_failed'] });
    expect(onText).not.toHaveBeenCalled();
  });

  it('stops recording and holds the audio when the session has ended, until told to try again', async () => {
    mockFetch.mockResolvedValueOnce(refused(401, 'unauthenticated'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    await settle();
    expect(recorder.stop).toHaveBeenCalledOnce();
    events.onFile(audio('b'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(dictation.getState()).toMatchObject({ phase: 'held', error: 'unauthenticated', waitingFiles: 2 });

    mockFetch.mockResolvedValueOnce(ok('one')).mockResolvedValueOnce(ok('two'));
    dictation.retry();
    await settle();
    expect(onText).toHaveBeenCalledExactlyOnceWith('one two');
  });

  it('holds the audio when a refusal has no reason it can read', async () => {
    mockFetch.mockResolvedValueOnce(new Response('blocked', { status: 403 }));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    await settle();
    expect(dictation.getState()).toMatchObject({ phase: 'held', error: 'internal_error' });
  });

  it('can give up on waiting audio and keep the text that came back', async () => {
    mockFetch.mockResolvedValueOnce(ok('kept')).mockResolvedValue(refused(403, 'pilot_generation_paused'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile(audio('b'));
    await settle();
    dictation.keepFinishedText();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onText).toHaveBeenCalledExactlyOnceWith('kept');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(dictation.getState().phase).toBe('idle');
  });

  it('clears everything when someone else has signed in', async () => {
    mockFetch.mockResolvedValueOnce(ok('first user’s words')).mockResolvedValueOnce(refused(409));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile(audio('b'));
    await settle();
    expect(recorder.discard).toHaveBeenCalledOnce();
    expect(dictation.getState()).toMatchObject({ phase: 'idle', error: 'recording_user_changed', waitingFiles: 0 });
    dictation.keepFinishedText();
    expect(onText).not.toHaveBeenCalled();
  });

  it('drops the audio, the text and the request in progress on sign-out', async () => {
    let request: AbortSignal | null | undefined;
    let reply: (response: Response) => void = () => {};
    mockFetch.mockResolvedValueOnce(ok('said before')).mockImplementationOnce((_url, init) => {
      request = init?.signal;
      return new Promise((resolve) => { reply = resolve; });
    });
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onFile(audio('b'));
    await settle();

    dictation.discard();
    expect(recorder.discard).toHaveBeenCalledOnce();
    expect(request?.aborted).toBe(true);
    reply(ok('said last'));
    events.onFile(audio('late'));
    events.onStopped('silence');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(onText).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(dictation.getState()).toMatchObject({ phase: 'idle', waitingFiles: 0, notices: [] });
  });

  it('stops retrying after sign-out', async () => {
    mockFetch.mockRejectedValue(new TypeError('offline'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    await settle();
    dictation.discard();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('turns off a microphone that is granted only after sign-out', async () => {
    let grant: (value: typeof recorder) => void = () => {};
    mockStartRecorder.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const dictation = new Dictation('user-1');
    const starting = dictation.start(onText);
    expect(dictation.getState().phase).toBe('starting');
    dictation.discard();
    grant(recorder);
    await starting;
    expect(recorder.discard).toHaveBeenCalledOnce();
    expect(dictation.getState().phase).toBe('idle');
  });

  it('says nothing about a microphone refused after sign-out', async () => {
    let refuse: (error: Error) => void = () => {};
    mockStartRecorder.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
    const dictation = new Dictation('user-1');
    const starting = dictation.start(onText);
    dictation.discard();
    refuse(new DOMException('no', 'NotAllowedError'));
    await starting;
    expect(dictation.getState().error).toBeNull();
  });

  it('transcribes what it has when the recorder stops itself', async () => {
    mockFetch.mockResolvedValueOnce(ok('so far'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    events.onStopped('microphone_lost');
    await settle();
    expect(onText).toHaveBeenCalledExactlyOnceWith('so far');
    expect(dictation.getState()).toMatchObject({ phase: 'idle', notices: ['microphone_lost'] });
  });

  it('finishes once when the recorder stops itself just as stop is pressed', async () => {
    mockFetch.mockResolvedValueOnce(ok('once'));
    const dictation = await startDictation();
    events.onFile(audio('a'));
    recorder.stop.mockImplementationOnce(() => { events.onStopped('silence'); return Promise.resolve(); });
    await dictation.stop();
    await settle();
    expect(onText).toHaveBeenCalledExactlyOnceWith('once');
    expect(dictation.getState().phase).toBe('idle');
  });

  it('reports the voice, the time and an interrupted microphone', async () => {
    const dictation = await startDictation();
    const listener = vi.fn();
    const unsubscribe = dictation.subscribe(listener);
    await vi.advanceTimersByTimeAsync(5_000);
    events.onTick();
    events.onTick();
    expect(dictation.getState().seconds).toBe(5);
    // The page renders for each call, so only a new second makes one
    expect(listener).toHaveBeenCalledOnce();
    expect(dictation.listen(new Float32Array(2))).toBe(0.5);
    events.onMuted(true);
    events.onGap();
    expect(dictation.getState()).toMatchObject({ muted: true, notices: ['gap'] });
    events.onMuted(false);
    expect(dictation.getState().muted).toBe(false);
    unsubscribe();
    const calls = listener.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    events.onTick();
    expect(listener).toHaveBeenCalledTimes(calls);
    dictation.discard();
    expect(dictation.listen(new Float32Array(2))).toBe(0);
  });

  it.each([
    [new DOMException('', 'NotAllowedError'), 'microphone_blocked', false],
    [new DOMException('', 'NotFoundError'), 'microphone_missing', false],
    [new DOMException('', 'NotReadableError'), 'microphone_failed', true],
    [new Error('other'), 'microphone_failed', true],
  ])('explains a microphone that will not start (%s)', async (error, code, reported) => {
    mockStartRecorder.mockRejectedValueOnce(error);
    const dictation = new Dictation('user-1');
    await dictation.start(onText);
    expect(dictation.getState()).toMatchObject({ phase: 'idle', error: code });
    expect(mockReport).toHaveBeenCalledTimes(reported ? 1 : 0);
  });

  it('explains a browser that cannot record, and the side panel', async () => {
    const dictation = new Dictation('user-1');
    mockCanRecord.mockReturnValueOnce(false);
    await dictation.start(onText);
    expect(dictation.getState().error).toBe('unsupported');

    vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    await dictation.start(onText);
    expect(dictation.getState().error).toBe('side_panel');
    expect(mockStartRecorder).not.toHaveBeenCalled();
  });

  it('ignores buttons that do not apply', async () => {
    const dictation = new Dictation('user-1');
    await dictation.stop();
    dictation.retry();
    expect(dictation.getState().phase).toBe('idle');
    await dictation.start(onText);
    await dictation.start(onText);
    expect(mockStartRecorder).toHaveBeenCalledOnce();
  });
});
