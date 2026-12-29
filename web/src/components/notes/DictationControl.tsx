'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Alert, Button, Spinner } from '@/components/ui';
import { IDLE, type Dictation, type DictationNotice, type DictationState } from '@/lib/audio/dictation';
import type { TranscriptionError } from '@/lib/audio/transcription-api';
import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/service-unavailable';
import { FrameMatrix } from './FrameMatrix';

type RecorderError =
  | 'unsupported'
  | 'side_panel'
  | 'microphone_blocked'
  | 'microphone_missing'
  | 'microphone_failed';

const FALLBACK_MESSAGE = 'Dictation isn’t working right now. Please try again.';

const ERROR_MESSAGES: Record<string, string> = {
  unsupported: 'This browser can’t record audio. Try a current version of Chrome, Edge or Safari.',
  side_panel: 'Dictation isn’t available in the side panel yet. Open FlashNote in a browser tab to dictate.',
  microphone_blocked: 'FlashNote can’t use the microphone. Allow it in your browser’s settings for this site, then try again.',
  microphone_missing: 'No microphone was found. Connect one, then try again.',
  microphone_failed: 'The microphone couldn’t be started. Close other apps that may be using it, then try again.',
  recording_user_changed: 'Someone else signed in on this browser, so the recording was cleared.',
  unauthenticated: 'You’re signed out. Sign in again in another tab, then try again here.',
  email_not_verified: 'Verify your email in another tab, then try again here.',
  fictional_only_unconfirmed:
    'Confirm in another tab that you’ll use fictional patients, then try again here.',
  subscription_required: 'An active subscription is needed to transcribe dictation.',
  trial_expired: 'Your free trial has ended. Subscribe in another tab, then try again here.',
  clinic_subscription_expired: 'Your clinic’s subscription has expired. Please contact your administrator.',
  pilot_access_required: 'An active pilot invitation is needed to transcribe dictation.',
  pilot_generation_paused: 'The pilot is paused, so dictation can’t be transcribed right now.',
  transcription_unavailable: 'Dictation isn’t available right now.',
  service_unavailable: SERVICE_UNAVAILABLE_MESSAGE,
  internal_error: FALLBACK_MESSAGE,
} satisfies Record<RecorderError, string> & Partial<Record<TranscriptionError, string>>;

const NOTICE_MESSAGES: Record<DictationNotice, string> = {
  microphone_lost: 'The microphone disconnected, so recording stopped early. Anything said after that is missing.',
  silence: 'Recording stopped after two minutes of silence.',
  time_limit: 'Recording stopped at the 15-minute limit. Start again to add more.',
  gap: 'The microphone was interrupted. Check for missing words.',
  repeated_words: 'You spoke without a pause for over a minute, so a few words may appear twice.',
  file_failed: 'Part of the recording couldn’t be transcribed. Check for missing words.',
};

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** What a screen reader hears, so nothing in it changes every second. */
function statusText({ phase, muted, offline }: DictationState): string {
  switch (phase) {
    case 'starting':
      return 'Waiting for the microphone…';
    case 'recording':
      if (muted) return 'Your device has paused the microphone. Speech isn’t being recorded.';
      return offline ? 'Recording. Connection lost, so audio is waiting on this page.' : 'Recording';
    case 'finishing':
      return offline
        ? 'Connection lost. Keep this page open, and the rest will be transcribed when it’s back.'
        : 'Transcribing…';
    default:
      return '';
  }
}

/** A phone would lock its screen, which can stop the microphone. */
function useScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let released = false;
    let lock: WakeLockSentinel | null = null;
    async function hold() {
      if (document.visibilityState !== 'visible') return;
      // Refused on low battery, for example. Recording works without it.
      const next = await navigator.wakeLock.request('screen').catch(() => null);
      if (released) void next?.release();
      else lock = next;
    }
    void hold();
    // The browser drops the lock whenever the page is hidden
    const onVisible = () => void hold();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release();
    };
  }, [active]);
}

/** The bar stays open this long after the text arrives. */
const LANDING_MS = 500;

/** The clear border makes a small circle that is still a full-size touch target. */
const ROUND_BUTTON =
  'grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-full border-4 border-transparent bg-clip-padding transition focus-visible:-outline-offset-4';

/** Hidden parts stay in the page, so that they can fade, but can't be focused or read out. */
function fade(shown: boolean, late = false): string {
  return `transition-[opacity,visibility,transform] duration-200 motion-reduce:transition-none ${
    shown ? `visible scale-100 opacity-100 ${late ? 'delay-300' : 'delay-75'}` : 'invisible scale-90 opacity-0'
  }`;
}

function Icon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden="true" viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

/** Records speech for the Session Notes field. The form owns the dictation and inserts its text. */
export function DictationControl({ dictation, onText, disabled }: {
  dictation: Dictation;
  onText: (text: string) => void;
  disabled: boolean;
}) {
  const state = useSyncExternalStore(dictation.subscribe, dictation.getState, () => IDLE);
  const { phase, error, offline, notices } = state;
  const recording = phase === 'recording';
  const busy = phase === 'starting' || phase === 'finishing';
  // The text has arrived, and the frames are flying up to it
  const [landing, setLanding] = useState(false);
  const open = recording || busy || landing;
  const cancellable = phase === 'starting' || recording;
  const mainButtonRef = useRef<HTMLButtonElement>(null);

  useScreenAwake(recording);
  useEffect(() => dictation.discard, [dictation]);
  useEffect(() => {
    if (!landing) return;
    const timer = setTimeout(() => setLanding(false), LANDING_MS);
    return () => clearTimeout(timer);
  }, [landing]);

  function land(text: string) {
    // First, because the form renders as soon as it has the text
    setLanding(true);
    onText(text);
  }

  return (
    <div className="p-2">
      {phase !== 'held' && (
        <div className={`dictation-dock ${open ? 'dictation-dock-open' : ''}`}>
          <div className="relative ml-auto h-11 max-w-[280px]">
            {/* Unfolds from the button. Clipping it, unlike changing its width, never moves what is inside. */}
            <div
              className={`dictation-bar absolute inset-0 flex items-center gap-1 bg-fn-bg-inverse pr-12 text-xs text-[#d2edaa] ${
                open ? 'dictation-bar-open' : ''
              }`}
            >
              <button
                type="button"
                aria-label="Cancel dictation"
                className={`${ROUND_BUTTON} bg-white/10 text-white hover:bg-white/20 focus-visible:outline-[#d2edaa] ${fade(cancellable)}`}
                onClick={() => {
                  dictation.discard();
                  mainButtonRef.current?.focus();
                }}
              >
                <Icon path="M6 6l12 12M18 6L6 18" />
              </button>
              <span className={`tabular-nums ${fade(recording)}`}>{formatTime(state.seconds)}</span>
              {/* Late, so that a wait too short to read doesn't flash by */}
              <span aria-hidden="true" className={`absolute left-12 right-12 truncate ${fade(phase === 'starting', true)}`}>
                Waiting for mic…
              </span>
              <span aria-hidden="true" className={`absolute left-4 ${fade(phase === 'finishing', true)}`}>
                {offline ? 'Waiting…' : 'Transcribing…'}
              </span>
            </div>
            <div className={`pointer-events-none absolute bottom-0 left-[100px] right-12 h-[108px] ${fade(recording || phase === 'finishing' || landing)}`}>
              <FrameMatrix dictation={dictation} />
            </div>
            {/* One button throughout, so it keeps keyboard focus */}
            <button
              ref={mainButtonRef}
              type="button"
              aria-label={recording ? 'Stop dictation' : 'Dictate'}
              disabled={disabled}
              // Not `disabled` while busy: that would drop keyboard focus from the button
              aria-disabled={busy}
              className={`${ROUND_BUTTON} absolute right-0 top-0 duration-300 disabled:cursor-not-allowed disabled:opacity-60 ${
                open
                  ? 'bg-[#d2edaa] text-fn-text-primary focus-visible:outline-white'
                  : 'bg-fn-bg-inverse text-[#d2edaa] hover:bg-fn-primary'
              } ${busy ? 'cursor-default' : ''}`}
              onClick={() => {
                if (recording) void dictation.stop();
                else if (!busy) void dictation.start(land);
              }}
            >
              <span className={`col-start-1 row-start-1 ${fade(!open)}`}>
                <Icon path="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
              </span>
              <span className={`col-start-1 row-start-1 ${fade(recording || landing)}`}><Icon path="M5 12.5l4.5 4.5L19 7.5" /></span>
              <span className={`col-start-1 row-start-1 ${fade(busy)}`}>
                <Spinner size="sm" aria-hidden="true" style={{ borderColor: 'currentColor', borderTopColor: 'transparent' }} />
              </span>
            </button>
          </div>
        </div>
      )}
      {/* The bar shows the ordinary states. Trouble needs words. */}
      <p
        aria-live="polite"
        className={open && (state.muted || offline) ? 'mt-2 px-2 text-fn-sm text-fn-text-secondary' : 'sr-only'}
      >
        {statusText(state)}
      </p>

      <div aria-live="assertive">
        {error && (
          <Alert variant="error" className="mt-3">
            {Object.hasOwn(ERROR_MESSAGES, error) ? ERROR_MESSAGES[error] : FALLBACK_MESSAGE}
          </Alert>
        )}
      </div>
      {(phase === 'held' || (phase === 'finishing' && offline)) && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {phase === 'held' && <Button type="button" size="sm" onClick={() => dictation.retry()}>Try again</Button>}
          <Button type="button" variant="secondary" size="sm" onClick={() => {
            dictation.keepFinishedText();
            setLanding(false);
          }}>
            Discard untranscribed audio
          </Button>
        </div>
      )}

      <div aria-live="polite">
        {notices.length > 0 && (
          <Alert variant="warning" className="mt-3">
            {notices.map((notice) => <p key={notice}>{NOTICE_MESSAGES[notice]}</p>)}
          </Alert>
        )}
      </div>
    </div>
  );
}
