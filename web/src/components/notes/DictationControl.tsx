'use client';

import { useEffect, useSyncExternalStore } from 'react';

import { Alert, Button } from '@/components/ui';
import { IDLE, type Dictation, type DictationNotice, type DictationState } from '@/lib/audio/dictation';
import type { TranscriptionError } from '@/lib/audio/transcription-api';
import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/service-unavailable';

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

  useScreenAwake(recording);
  useEffect(() => dictation.discard, [dictation]);

  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-center gap-3">
        {phase !== 'held' && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            // Not `disabled` while busy: that would drop keyboard focus from the button
            aria-disabled={busy}
            className={busy ? 'opacity-60' : ''}
            onClick={() => {
              if (recording) void dictation.stop();
              else if (!busy) void dictation.start(onText);
            }}
          >
            {recording ? 'Stop dictation' : 'Dictate'}
          </Button>
        )}
        {(phase === 'starting' || recording) && (
          <Button type="button" variant="secondary" size="sm" onClick={dictation.discard}>
            Cancel dictation
          </Button>
        )}
        {recording && (
          <>
            <span aria-hidden="true" className="h-2 w-24 overflow-hidden rounded-full bg-fn-primary-50 border border-fn-border">
              <span
                className="block h-full origin-left bg-fn-primary"
                style={{ transform: `scaleX(${state.muted ? 0 : state.level})` }}
              />
            </span>
            <span className="text-fn-sm tabular-nums text-fn-text-secondary">{formatTime(state.seconds)}</span>
          </>
        )}
        <p aria-live="polite" className="text-fn-sm text-fn-text-secondary">{statusText(state)}</p>
      </div>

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
          <Button type="button" variant="secondary" size="sm" onClick={() => dictation.keepFinishedText()}>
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
