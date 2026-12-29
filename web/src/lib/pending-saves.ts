import { unstable_rethrow } from 'next/navigation';

/** Long enough for a save on a slow connection, short enough that a stuck one doesn't hold up leaving. */
export const SAVE_WAIT_MS = 5_000;

const pending = new Set<Promise<boolean>>();

/** Wrap a request that saves the user's work, so that leaving waits for it: a sign-out, or another user signing in. */
export function trackSave<T extends { success: boolean }>(save: Promise<T>): Promise<T> {
  const saved = save.then((result) => result.success, redirected);
  pending.add(saved);
  void saved.then(() => pending.delete(saved));
  return save;
}

/** An action that redirects rejects too, but only after it has saved. */
function redirected(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

/** Wait until no save is in progress. False if one failed meanwhile or did not finish in time. */
export async function savesFinished(timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  let finished = true;
  // Again after each round, because another save can start during the wait
  while (pending.size > 0) {
    const results = await Promise.race([Promise.all(pending), timeout]);
    if (!results?.every(Boolean)) finished = false;
    if (!results) break;
  }
  clearTimeout(timer);
  return finished;
}
