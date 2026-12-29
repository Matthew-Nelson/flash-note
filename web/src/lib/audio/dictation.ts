import { reportActionFailure } from '@/lib/telemetry';

import { canRecord, startRecorder, type RecordedFile, type Recorder, type StopReason } from './recorder';
import {
  RECORDING_USER_HEADER,
  TRANSCRIPTIONS_URL,
  transcriptionErrorSchema,
  transcriptionResponseSchema,
} from './transcription-api';

/** Things the clinician should check, or know about, once the text is in the note. */
export type DictationNotice = StopReason | 'gap' | 'repeated_words' | 'file_failed';

export type DictationState = {
  /**
   * `finishing`: recorded, and waiting for the last text.
   * `held`: the server refused, so the audio waits for the clinician to try again.
   */
  phase: 'idle' | 'starting' | 'recording' | 'finishing' | 'held';
  /** Why it could not start, or why it is held. */
  error: string | null;
  seconds: number;
  muted: boolean;
  /** The last upload didn't get through. It is retried until it does. */
  offline: boolean;
  waitingFiles: number;
  notices: readonly DictationNotice[];
};

export const IDLE: DictationState = {
  phase: 'idle', error: null, seconds: 0, muted: false, offline: false, waitingFiles: 0, notices: [],
};

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** A request that hangs would otherwise block every file behind it. */
const UPLOAD_TIMEOUT_MS = 60_000;

type Outcome =
  | { type: 'text'; text: string }
  | { type: 'retry' }
  | { type: 'bad_file' }
  | { type: 'refused'; error: string }
  | { type: 'user_changed' };

/**
 * One dictation: records, sends each file for transcription, and hands over the text
 * once all of it is back. Audio and text are held only in this object's memory.
 */
export class Dictation {
  private state = IDLE;
  private listeners = new Set<() => void>();
  private recorder: Recorder | null = null;
  private files: Array<{ bytes: ArrayBuffer; type: string }> = [];
  private reading: Promise<void> = Promise.resolve();
  private texts: string[] = [];
  private uploading = false;
  /** Aborted by discard(). Work that outlives it must change nothing. */
  private run = new AbortController();

  private onText: (text: string) => void = () => {};

  constructor(private userId: string) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = (): DictationState => this.state;

  /** The voice now, for drawing. Kept out of the state, which would render the page for every change. */
  listen = (bands: Float32Array): number => this.recorder?.listen(bands) ?? 0;

  async start(onText: (text: string) => void): Promise<void> {
    if (this.state.phase !== 'idle') return;
    this.onText = onText;
    if (!canRecord()) return this.set({ ...IDLE, error: 'unsupported' });
    // The extension's side panel can't show Chrome's microphone prompt
    if (window.top !== window) return this.set({ ...IDLE, error: 'side_panel' });

    const { signal } = this.run;
    const live = <Args extends unknown[]>(handle: (...args: Args) => void) =>
      (...args: Args) => { if (!signal.aborted) handle(...args); };
    this.set({ ...IDLE, phase: 'starting' });
    let startedAt = 0;
    try {
      const recorder = await startRecorder({
        onFile: live((file) => this.addFile(file, signal)),
        onTick: live(() => {
          const seconds = Math.floor((Date.now() - startedAt) / 1000);
          if (seconds !== this.state.seconds) this.set({ seconds });
        }),
        onMuted: live((muted) => {
          this.set({ muted });
          if (muted) this.notice('gap');
        }),
        onGap: live(() => this.notice('gap')),
        onStopped: live((reason) => {
          this.notice(reason);
          void this.finish(signal);
        }),
      }, signal);
      if (signal.aborted) return recorder.discard();
      this.recorder = recorder;
      startedAt = Date.now();
      this.set({ phase: 'recording' });
    } catch (error) {
      if (signal.aborted) return;
      this.set({ ...IDLE, error: microphoneError(error) });
    }
  }

  async stop(): Promise<void> {
    if (this.state.phase !== 'recording') return;
    const { signal } = this.run;
    this.set({ phase: 'finishing' });
    await this.recorder?.stop();
    await this.finish(signal);
  }

  /** Send held audio again. */
  retry(): void {
    if (this.state.phase !== 'held') return;
    this.set({ phase: 'finishing', error: null });
    void this.upload();
  }

  /** Give up on audio that is still waiting, and keep the text that came back. */
  keepFinishedText(): void {
    const { texts } = this;
    this.discard();
    this.deliver(texts);
  }

  /** Turn the microphone off and forget everything (CLAUDE.md Rule 4). */
  discard = (): void => {
    this.run.abort();
    this.run = new AbortController();
    this.recorder?.discard();
    this.recorder = null;
    this.files = [];
    this.texts = [];
    this.reading = Promise.resolve();
    this.uploading = false;
    this.set(IDLE);
  };

  private set(change: Partial<DictationState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }

  private notice(notice: DictationNotice) {
    if (!this.state.notices.includes(notice)) this.set({ notices: [...this.state.notices, notice] });
  }

  private addFile({ audio, repeatsPrevious }: RecordedFile, signal: AbortSignal) {
    if (repeatsPrevious) this.notice('repeated_words');
    // Read at once, in order: browsers may move a Blob to disk, but not an ArrayBuffer
    this.reading = this.reading.then(async () => {
      const bytes = await audio.arrayBuffer().catch(() => null);
      if (signal.aborted) return;
      if (!bytes) return this.notice('file_failed');
      this.files.push({ bytes, type: audio.type });
      this.set({ waitingFiles: this.files.length });
      void this.upload();
    });
  }

  private async finish(signal: AbortSignal) {
    await this.reading;
    // Idle when the recorder ended itself just as the clinician pressed stop
    if (signal.aborted || this.state.phase === 'idle') return;
    this.recorder = null;
    if (this.state.phase !== 'held') this.set({ phase: 'finishing' });
    void this.upload();
  }

  private async upload() {
    if (this.uploading || this.state.phase === 'held') return;
    this.uploading = true;
    const { signal } = this.run;
    let delay = RETRY_MIN_MS;
    let file = this.files[0];
    while (file) {
      const outcome = await send(file, this.userId, signal);
      if (signal.aborted) return;
      if (outcome.type === 'user_changed') {
        this.discard();
        return this.set({ error: 'recording_user_changed' });
      }
      if (outcome.type === 'refused') {
        this.uploading = false;
        return this.hold(outcome.error, signal);
      }
      if (outcome.type === 'retry') {
        this.set({ offline: true });
        await pause(delay, signal);
        if (signal.aborted) return;
        delay = Math.min(delay * 2, RETRY_MAX_MS);
        continue;
      }
      if (outcome.type === 'text') this.texts.push(outcome.text);
      else this.notice('file_failed');
      delay = RETRY_MIN_MS;
      this.files.shift();
      this.set({ offline: false, waitingFiles: this.files.length });
      file = this.files[0];
    }
    this.uploading = false;
    if (this.state.phase === 'finishing' && !this.recorder) {
      const { texts } = this;
      this.texts = [];
      this.set({ ...IDLE, notices: this.state.notices });
      this.deliver(texts);
    }
  }

  /** Recording on would only add audio that the server won't take. */
  private hold(error: string, signal: AbortSignal) {
    this.set({ phase: 'held', error, offline: false });
    void this.recorder?.stop().then(() => { if (!signal.aborted) return this.finish(signal); });
  }

  private deliver(texts: string[]) {
    const text = texts.map((part) => part.trim()).filter(Boolean).join(' ');
    if (text) this.onText(text);
  }
}

function microphoneError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'microphone_blocked';
  if (name === 'NotFoundError') return 'microphone_missing';
  reportActionFailure(error);
  return 'microphone_failed';
}

/** Waits, but not once the connection is back. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener('online', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    window.addEventListener('online', finish);
    signal.addEventListener('abort', finish);
  });
}

async function send(file: { bytes: ArrayBuffer; type: string }, userId: string, signal: AbortSignal): Promise<Outcome> {
  const attempt = new AbortController();
  const abort = () => attempt.abort();
  signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, UPLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(TRANSCRIPTIONS_URL, {
      method: 'POST',
      headers: { 'Content-Type': file.type, [RECORDING_USER_HEADER]: userId },
      body: file.bytes,
      signal: attempt.signal,
    });
    if (response.ok) return { type: 'text', ...transcriptionResponseSchema.parse(await response.json()) };
    if (response.status === 409) return { type: 'user_changed' };
    if (response.status === 429 || response.status >= 500) return { type: 'retry' };
    if (response.status !== 401 && response.status !== 403) return { type: 'bad_file' };
    const refusal = transcriptionErrorSchema.safeParse(await response.json().catch(() => null));
    return { type: 'refused', error: refusal.success ? refusal.data.error : 'internal_error' };
  } catch {
    // Not reported: a lost connection is expected, and the clinician sees that audio is waiting
    return { type: 'retry' };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
