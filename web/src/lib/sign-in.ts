import { SAVE_WAIT_MS, savesFinished } from '@/lib/pending-saves';
import { reportActionFailure } from '@/lib/telemetry';

/** One per window, because a channel doesn't hear its own messages. */
let windows: BroadcastChannel | undefined;
const otherWindows = () => (windows ??= new BroadcastChannel('flashnote:sign-in'));

function listen(onSignIn: (userId: unknown) => void): () => void {
  const channel = otherWindows();
  const onMessage = (event: MessageEvent<unknown>) => onSignIn(event.data);
  channel.addEventListener('message', onMessage);
  return () => channel.removeEventListener('message', onMessage);
}

/** Tell other tabs and the extension's side panel, which share one session, who has it now. */
export function announceSignIn(userId: string): void {
  try {
    otherWindows().postMessage(userId);
  } catch (error) {
    // This window is signed in either way
    reportActionFailure(error);
  }
}

/** For the login page: someone has signed in, so there is nothing left to do here. */
export function followSignInElsewhere(): () => void {
  return listen(() => window.location.replace('/dashboard'));
}

/**
 * For a page that shows `userId`'s data: leave when anyone else signs in, which can
 * happen once this user's session has expired. `clear` runs first and must remove
 * patient data from the screen. The same user signing in again changes nothing, so
 * that unsaved work is kept.
 */
export function followOtherUserSignIn(userId: string, clear: () => void): () => void {
  async function leave(): Promise<void> {
    clear();
    // Leaving would cancel a save that is still being sent
    await savesFinished(SAVE_WAIT_MS);
    window.location.replace('/dashboard');
  }
  return listen((signedIn) => {
    if (signedIn !== userId) void leave();
  });
}
