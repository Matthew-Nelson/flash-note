import { AUDIO_TYPES } from './transcription-api';

/**
 * Records the microphone as separate, complete files, so each can be transcribed on
 * its own. Slices of one long recording may not play without the ones before them.
 */

export interface RecordedFile {
  audio: Blob;
  /** It began mid-speech, so it repeats the end of the file before it. */
  repeatsPrevious: boolean;
}

export type StopReason = 'microphone_lost' | 'silence' | 'time_limit';

export interface RecorderEvents {
  onFile: (file: RecordedFile) => void;
  /** Many times a second, while recording. */
  onTick: () => void;
  /** The device muted the microphone, as for a phone call, or gave it back. */
  onMuted: (muted: boolean) => void;
  /** Some speech may be missing, because no sound arrived for a while. */
  onGap: () => void;
  /** The recorder ended the recording itself. Its last files have been delivered. */
  onStopped: (reason: StopReason) => void;
}

export interface Recorder {
  /**
   * How loud the voice is above the room's noise now, from 0 to 1. Fills `bands` with
   * the same for each part of its pitch, low to high.
   */
  listen: (bands: Float32Array) => number;
  /** End the recording. Resolves once every file has been delivered. */
  stop: () => Promise<void>;
  /** End the recording and deliver nothing more. */
  discard: () => void;
}

export const VOICE_BANDS = 32;
const LOWEST_HZ = 90;
const HIGHEST_HZ = 6_500;

const TICK_MS = 50;
/** End a file at the first pause after this. */
const FILE_TARGET_MS = 60_000;
/** End it here even without a pause. */
const FILE_LIMIT_MS = 75_000;
const PAUSE_OVERLAP_MS = 300;
/** Long enough that a word cut in one file is whole in the other. */
const SPEECH_OVERLAP_MS = 2_000;
const SILENCE_LIMIT_MS = 2 * 60_000;
const TIME_LIMIT_MS = 15 * 60_000;
/** Sound missing for longer than this is reported. */
const GAP_MS = 2_000;
const BITS_PER_SECOND = 32_000;
/** About a third of a second at 48 kHz, so one reading shows a pause even when a hidden tab ticks slowly. */
const METER_SAMPLES = 16_384;
/** Quieter than this is silence in any room. */
const SILENT_LEVEL = 0.004;
/** Never call anything louder a pause, or steady speech with no pause to compare it with would be one. */
const PAUSE_LEVEL_LIMIT = 0.02;
/** Until then the meter still holds the zeros it began with, which would pass for a silent room. */
const METER_READY_MS = 1_000;

export function canRecord(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

const decibels = (level: number) => 20 * Math.log10(level + 1e-6);

/** Ordinary speech lands around the middle, which leaves room for a raised voice. */
function voiceLevel(level: number, quietest: number): number {
  const floor = Math.min(-42, Math.max(-60, decibels(quietest))) + 8;
  const above = (decibels(level) - floor) / (-12 - floor);
  return Math.min(1, Math.max(0, above)) ** 1.4;
}

/** Asks for the microphone. Rejects if it is refused, or if `signal` aborts meanwhile. */
export async function startRecorder(events: RecorderEvents, signal: AbortSignal): Promise<Recorder> {
  // Before the first await: Safari starts one only during a click
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    signal.throwIfAborted();
    return await record(stream, context, events, signal);
  } catch (error) {
    release(stream, context);
    throw error;
  }
}

function release(stream: MediaStream | undefined, context: AudioContext) {
  stream?.getTracks().forEach((track) => track.stop());
  if (context.state !== 'closed') void context.close();
}

async function record(
  stream: MediaStream,
  context: AudioContext,
  events: RecorderEvents,
  signal: AbortSignal,
): Promise<Recorder> {
  const type = AUDIO_TYPES.find((candidate) => MediaRecorder.isTypeSupported(candidate));
  const meter = context.createAnalyser();
  meter.fftSize = METER_SAMPLES;
  const source = context.createMediaStreamSource(stream);
  source.connect(meter);
  // A second, shorter one, because the first is too slow to follow syllables
  const ear = context.createAnalyser();
  ear.fftSize = 2_048;
  ear.smoothingTimeConstant = 0.55;
  source.connect(ear);
  const heard = new Float32Array(ear.fftSize);
  const pitches = new Uint8Array(ear.frequencyBinCount);
  const samples = new Float32Array(METER_SAMPLES);

  let discarded = false;
  let ending: Promise<void> | null = null;
  let switching: Promise<void> | null = null;

  /** Only those not yet delivered, because a recorder keeps its audio in memory. */
  const recorders = new Set<MediaRecorder>();
  let allDelivered = Promise.resolve();

  async function openFile(repeatsPrevious: boolean) {
    const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: BITS_PER_SECOND });
    const chunks: Blob[] = [];
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
    const started = new Promise<void>((resolve) => { recorder.onstart = () => resolve(); });
    recorder.start();
    recorders.add(recorder);
    // In order, because two recorders stopped together can finish either way round
    const delivered = Promise.all([allDelivered, stopped]).then(() => {
      recorders.delete(recorder);
      const audio = new Blob(chunks, { type: recorder.mimeType });
      if (!discarded && audio.size > 0) events.onFile({ audio, repeatsPrevious });
    });
    allDelivered = delivered;
    // A microphone that is lost now stops the recorder without starting it
    await Promise.race([started, stopped]);
    return {
      startedAt: Date.now(),
      recorder,
      close: () => {
        if (recorder.state !== 'inactive') recorder.stop();
        return delivered;
      },
    };
  }

  let file = await openFile(false);
  signal.throwIfAborted();

  /** Start the next file before ending this one, so that nothing falls between them. */
  async function nextFile(paused: boolean) {
    const previous = file;
    file = await openFile(!paused);
    await wait(paused ? PAUSE_OVERLAP_MS : SPEECH_OVERLAP_MS);
    await previous.close();
  }

  const startedAt = Date.now();
  let lastSoundAt = startedAt;
  let quietest = 1;
  let checkedAt = startedAt;
  let heardUntil = context.currentTime;

  function tick() {
    const now = Date.now();

    // The audio clock stops while the computer sleeps or the system takes the microphone.
    // Timers alone can't show it, because a hidden tab delays them while recording goes on.
    const missing = now - checkedAt - (context.currentTime - heardUntil) * 1000;
    if (missing > GAP_MS) events.onGap();
    if (missing > GAP_MS || now - checkedAt > GAP_MS) {
      checkedAt = now;
      heardUntil = context.currentTime;
    }
    if (context.state !== 'running') void context.resume().catch(() => {});

    meter.getFloatTimeDomainData(samples);
    events.onTick();
    const level = loudness(samples);
    const metering = context.state === 'running' && now - startedAt > METER_READY_MS;
    if (metering) quietest = Math.min(quietest, level);
    // A pause is judged against the room's own noise. Stopping for silence is not, so that
    // a quiet voice in a noisy room can't end the recording.
    const pauseLevel = Math.min(PAUSE_LEVEL_LIMIT, Math.max(SILENT_LEVEL, quietest * 3));
    const quiet = metering && level < pauseLevel;
    if (!metering || level > SILENT_LEVEL) lastSoundAt = now;

    if (file.recorder.state === 'inactive') return end('microphone_lost');
    if (now - lastSoundAt > SILENCE_LIMIT_MS) return end('silence');
    if (now - startedAt > TIME_LIMIT_MS) return end('time_limit');

    const age = now - file.startedAt;
    if (!switching && (age > FILE_LIMIT_MS || (quiet && age > FILE_TARGET_MS))) {
      switching = nextFile(quiet).finally(() => { switching = null; });
      // A recorder that can't start means the microphone is gone
      switching.catch(() => end('microphone_lost'));
    }
  }
  const timer = setInterval(tick, TICK_MS);

  const track = stream.getAudioTracks()[0];
  if (track) {
    track.onended = () => end('microphone_lost');
    track.onmute = () => events.onMuted(true);
    track.onunmute = () => events.onMuted(false);
    if (track.muted) events.onMuted(true);
  }

  function listen(bands: Float32Array): number {
    ear.getFloatTimeDomainData(heard);
    ear.getByteFrequencyData(pitches);
    const level = voiceLevel(loudness(heard), quietest);
    const hzPerBin = context.sampleRate / ear.fftSize;
    const edge = (band: number) => (LOWEST_HZ * (HIGHEST_HZ / LOWEST_HZ) ** (band / bands.length)) / hzPerBin;
    for (let band = 0; band < bands.length; band++) {
      const loudest = Math.max(...pitches.subarray(Math.floor(edge(band)), Math.ceil(edge(band + 1)) + 1));
      // Speech is weaker at high pitches, so those count for more. Room noise counts for nothing.
      const strength = (loudest / 255 - 0.28) * (1.25 + band / bands.length);
      bands[band] = Math.min(1, Math.max(0, strength)) * Math.min(1, level * 4);
    }
    return level;
  }

  function stop(): Promise<void> {
    ending ??= (async () => {
      clearInterval(timer);
      // Without waiting for an overlap to end: nothing said after this may be recorded
      for (const recorder of recorders) if (recorder.state !== 'inactive') recorder.stop();
      release(stream, context);
      await allDelivered;
    })();
    return ending;
  }

  function end(reason: StopReason) {
    if (ending) return;
    void stop().then(() => { if (!discarded) events.onStopped(reason); });
  }

  return {
    listen,
    stop,
    discard: () => {
      discarded = true;
      clearInterval(timer);
      // Without waiting: sign-out must turn the microphone off at once
      release(stream, context);
      ending ??= Promise.resolve();
    },
  };
}
