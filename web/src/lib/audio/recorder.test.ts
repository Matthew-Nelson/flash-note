import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canRecord, startRecorder, type RecordedFile, type Recorder } from './recorder';

// A microphone whose loudness, clock and failures the tests control. The real browser
// is covered by tests/e2e/dictation.spec.ts.
let loudness = 0.1;
let clockRunning = true;
let supported = ['audio/webm', 'audio/mp4'];
let failNextStart = false;
let holdStartEvent = false;
let stopEventDelay = 0;
let recorders: FakeRecorder[] = [];
let context: FakeContext;

class FakeTrack {
  muted = false;
  stopped = false;
  onended?: () => void;
  onmute?: () => void;
  onunmute?: () => void;
  stop() { this.stopped = true; recorders.forEach((recorder) => recorder.stop()); }
}
let track: FakeTrack;

class FakeRecorder {
  static isTypeSupported = (type: string) => supported.includes(type);
  state = 'inactive';
  mimeType: string;
  startedAt = 0;
  endedAt = 0;
  onstart?: () => void;
  onstop?: () => void;
  ondataavailable?: (event: { data: Blob }) => void;
  constructor(_stream: unknown, options: { mimeType: string }) { this.mimeType = options.mimeType; }
  start() {
    if (failNextStart) throw new DOMException('no tracks', 'InvalidStateError');
    this.state = 'recording';
    this.startedAt = Date.now();
    recorders.push(this);
    if (!holdStartEvent) queueMicrotask(() => this.onstart?.());
  }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.endedAt = Date.now();
    const finish = () => {
      this.ondataavailable?.({ data: new Blob(['sound']) });
      this.onstop?.();
    };
    if (stopEventDelay && this === recorders[0]) setTimeout(finish, stopEventDelay);
    else queueMicrotask(finish);
  }
}

class FakeContext {
  state = 'running';
  private stopped = 0;
  private stoppedAt = 0;
  private readonly startedAt = Date.now();
  resume = vi.fn(() => Promise.reject(new Error('not yet')));
  constructor() { context = this; } // eslint-disable-line @typescript-eslint/no-this-alias
  get currentTime() { return ((clockRunning ? Date.now() : this.stoppedAt) - this.startedAt - this.stopped) / 1000; }
  pauseClock() { clockRunning = false; this.stoppedAt = Date.now(); }
  resumeClock() { clockRunning = true; this.stopped += Date.now() - this.stoppedAt; }
  sampleRate = 48_000;
  createAnalyser() {
    return {
      fftSize: 0,
      frequencyBinCount: 1_024,
      getFloatTimeDomainData: (samples: Float32Array) => samples.fill(loudness),
      // A low voice: strong up to about 940 Hz, and nothing above
      getByteFrequencyData: (pitches: Uint8Array) => pitches.fill(0).fill(200, 0, 40),
    };
  }
  createMediaStreamSource() { return { connect: vi.fn() }; }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

const mockGetUserMedia = vi.fn();
const files: RecordedFile[] = [];
const events = {
  onFile: vi.fn((file: RecordedFile) => { files.push(file); }),
  onTick: vi.fn(), onMuted: vi.fn(), onGap: vi.fn(), onStopped: vi.fn(),
};
const MINUTE = 60_000;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

let abort: AbortController;
const begin = (): Promise<Recorder> => startRecorder(events, abort.signal);

describe('startRecorder', () => {
  it('measures the voice against the noise of the room', async () => {
    const bands = new Float32Array(8);
    const recorder = await begin();
    const heard = async (level: number) => {
      loudness = level;
      await pass(1_200);
      return recorder.listen(bands);
    };
    expect(await heard(0.002)).toBe(0);
    expect(Math.max(...bands)).toBe(0);

    const speech = await heard(0.05);
    expect(speech).toBeGreaterThan(0.3);
    expect(speech).toBeLessThan(0.8);
    expect(bands[0]).toBeGreaterThan(0.5);
    expect(bands[7]).toBe(0);
    expect(await heard(0.5)).toBe(1);
  });

  beforeEach(() => {
    vi.useFakeTimers();
    loudness = 0.1;
    clockRunning = true;
    supported = ['audio/webm', 'audio/mp4'];
    failNextStart = false;
    holdStartEvent = false;
    stopEventDelay = 0;
    recorders = [];
    files.length = 0;
    track = new FakeTrack();
    abort = new AbortController();
    events.onFile.mockImplementation((file) => { files.push(file); });
    mockGetUserMedia.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] });
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mockGetUserMedia } });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('delivers one file and turns the microphone off when stopped', async () => {
    const recorder = await begin();
    await pass(5_000);
    await recorder.stop();
    await recorder.stop();
    expect(files).toEqual([{ audio: expect.any(Blob), repeatsPrevious: false }]);
    expect(files[0]?.audio.type).toBe('audio/webm');
    expect(track.stopped).toBe(true);
    expect(context.state).toBe('closed');
    expect(events.onStopped).not.toHaveBeenCalled();
  });

  it('starts the next file at the first pause after a minute, before ending the last', async () => {
    const recorder = await begin();
    await pass(MINUTE + 5_000);
    expect(recorders).toHaveLength(1);
    loudness = 0.001;
    await pass(1_000);
    loudness = 0.1;
    expect(recorders).toHaveLength(2);
    expect(recorders[0].endedAt - recorders[1].startedAt).toBeGreaterThanOrEqual(300);
    await recorder.stop();
    expect(files.map((file) => file.repeatsPrevious)).toEqual([false, false]);
  });

  it('ends a file mid-speech at 75 seconds, with an overlap, and says so', async () => {
    const recorder = await begin();
    await pass(80_000);
    expect(recorders).toHaveLength(2);
    expect(recorders[0].endedAt - recorders[0].startedAt).toBeLessThan(78_000);
    expect(recorders[0].endedAt - recorders[1].startedAt).toBeGreaterThanOrEqual(2_000);
    await recorder.stop();
    expect(files.map((file) => file.repeatsPrevious)).toEqual([false, true]);
  });

  it.each([
    ['during the overlap', false],
    ['before the next file has started', true],
  ])('stops listening at once when stopped %s, and delivers both files in order', async (_when, held) => {
    const recorder = await begin();
    holdStartEvent = held;
    // The first file is slower to finish than the second
    stopEventDelay = 100;
    await pass(75_500);
    expect(recorders).toHaveLength(2);
    expect(files).toHaveLength(0);

    const stopped = recorder.stop();
    expect(recorders.map(({ state }) => state)).toEqual(['inactive', 'inactive']);
    expect(track.stopped).toBe(true);
    await pass(100);
    expect(files.map((file) => file.repeatsPrevious)).toEqual([false, true]);
    await stopped;
  });

  it('finds pauses in a room with steady background noise', async () => {
    const recorder = await begin();
    loudness = 0.01;
    await pass(2_000);
    loudness = 0.2;
    await pass(MINUTE);
    loudness = 0.01;
    await pass(500);
    expect(recorders).toHaveLength(2);
    recorder.discard();
  });

  it('stops after two minutes of silence, keeping what was recorded', async () => {
    await begin();
    loudness = 0;
    await pass(2 * MINUTE + 2_000);
    expect(events.onStopped).toHaveBeenCalledExactlyOnceWith('silence');
    expect(track.stopped).toBe(true);
    expect(files.length).toBeGreaterThan(0);
  });

  it('stops at fifteen minutes, but never for silence while the room is noisy', async () => {
    await begin();
    loudness = 0.01;
    // Past the silence limit, then a jump, because simulating every reading is slow
    await pass(2 * MINUTE + 5_000);
    expect(events.onStopped).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 13 * MINUTE);
    await pass(3_000);
    expect(events.onStopped).toHaveBeenCalledExactlyOnceWith('time_limit');
    expect(events.onGap).not.toHaveBeenCalled();
  });

  it('delivers what it has when the microphone disconnects', async () => {
    await begin();
    await pass(5_000);
    recorders[0].stop();
    track.onended?.();
    await pass(100);
    expect(events.onStopped).toHaveBeenCalledExactlyOnceWith('microphone_lost');
    expect(files).toHaveLength(1);
  });

  it('notices a recorder that ends by itself, or cannot start the next file', async () => {
    await begin();
    recorders[0].stop();
    await pass(100);
    expect(events.onStopped).toHaveBeenLastCalledWith('microphone_lost');

    await begin();
    await pass(74_000);
    failNextStart = true;
    await pass(3_000);
    expect(events.onStopped).toHaveBeenCalledTimes(2);
    expect(files).toHaveLength(2);
  });

  it('reports sound that went missing, and tries to get it back', async () => {
    await begin();
    await pass(1_000);
    context.pauseClock();
    context.state = 'interrupted';
    await pass(5_000);
    expect(events.onGap).toHaveBeenCalled();
    expect(context.resume).toHaveBeenCalled();

    context.resumeClock();
    context.state = 'running';
    await pass(1_000);
    events.onGap.mockClear();
    await pass(10_000);
    expect(events.onGap).not.toHaveBeenCalled();
  });

  it('passes on a microphone the device mutes, even from the start', async () => {
    track.muted = true;
    await begin();
    expect(events.onMuted).toHaveBeenLastCalledWith(true);
    track.onunmute?.();
    expect(events.onMuted).toHaveBeenLastCalledWith(false);
    track.onmute?.();
    expect(events.onMuted).toHaveBeenLastCalledWith(true);
  });

  it('turns everything off at once when discarded, and delivers nothing', async () => {
    const recorder = await begin();
    await pass(75_500);
    recorder.discard();
    expect(track.stopped).toBe(true);
    expect(context.state).toBe('closed');
    await pass(5 * MINUTE);
    await recorder.stop();
    expect(files).toEqual([]);
    expect(events.onStopped).not.toHaveBeenCalled();
  });

  it('turns the microphone off when it is granted too late', async () => {
    mockGetUserMedia.mockImplementationOnce(() => {
      abort.abort();
      return Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
    });
    await expect(begin()).rejects.toThrow();
    expect(track.stopped).toBe(true);
    expect(recorders).toHaveLength(0);
  });

  it('closes the meter when the microphone is refused', async () => {
    mockGetUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    await expect(begin()).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(context.state).toBe('closed');
  });

  it('records MP4 where WebM is not available', async () => {
    supported = ['audio/mp4'];
    const recorder = await begin();
    await recorder.stop();
    expect(files[0]?.audio.type).toBe('audio/mp4');
  });

  it('knows whether the browser can record', () => {
    expect(canRecord()).toBe(true);
    vi.stubGlobal('navigator', {});
    expect(canRecord()).toBe(false);
    vi.stubGlobal('MediaRecorder', undefined);
    expect(canRecord()).toBe(false);
  });
});
