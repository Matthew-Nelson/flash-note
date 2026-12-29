import { savesFinished } from '@/lib/pending-saves';
import { reportActionFailure } from '@/lib/telemetry';

/** A page on another site can't add a header to a request without permission, which no route here gives. */
export const SIGN_OUT_HEADER = 'x-flashnote-sign-out';

/** Long enough for a save on a slow connection, short enough that a stuck one doesn't hold up signing out. */
const SAVE_WAIT_MS = 5_000;

/** Kept for a retry when signing out fails. Loading the login page resets it. */
let saveUnconfirmed = false;

/** One per window, because a channel doesn't hear its own messages. */
let windows: BroadcastChannel | undefined;
const otherWindows = () => (windows ??= new BroadcastChannel('flashnote:sign-out'));

/**
 * Leave when another tab or the extension's side panel, which share one session, signs
 * out. `clear` runs first and must remove patient data from the screen. A save still in
 * progress then gets time to answer, so that the login page can say if it may be lost.
 * Returns a function that stops listening.
 */
export function followSignOutElsewhere(clear: () => void): () => void {
  async function leave(): Promise<void> {
    clear();
    const saved = (await savesFinished(SAVE_WAIT_MS)) && !saveUnconfirmed;
    window.location.replace(saved ? '/login' : '/login?notice=save_unconfirmed');
  }
  const channel = otherWindows();
  const onMessage = () => void leave();
  channel.addEventListener('message', onMessage);
  return () => channel.removeEventListener('message', onMessage);
}

/**
 * Sign out, then load the login page. Rejects if no usable answer arrives.
 *
 * A plain request and a full page load, because signing out must not depend on the
 * router. `keepalive` lets the request finish if the tab closes.
 *
 * Takes the clipboard result as a promise, so that a save which fails while the
 * clipboard is being cleared still counts.
 */
export async function signOut(clipboardCleared: Promise<boolean>): Promise<void> {
  const [cleared, saved] = await Promise.all([clipboardCleared, savesFinished(SAVE_WAIT_MS)]);
  if (!saved) saveUnconfirmed = true;

  const response = await fetch('/api/sign-out', {
    method: 'POST',
    headers: { [SIGN_OUT_HEADER]: '1' },
    keepalive: true,
  });
  if (!response.ok) throw new Error('Sign-out request failed');
  try {
    otherWindows().postMessage(null);
  } catch (error) {
    // The session has ended, so this window must still leave
    reportActionFailure(error);
  }

  const notices = new URLSearchParams();
  if (!cleared) notices.append('notice', 'clipboard_not_cleared');
  if (saveUnconfirmed) notices.append('notice', 'save_unconfirmed');
  window.location.replace(notices.size ? `/login?${notices}` : '/login');
  // Never resolves, so that the button stays busy until the login page replaces this one
  return new Promise(() => {});
}
