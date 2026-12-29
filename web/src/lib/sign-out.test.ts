import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeChannel } from '@/test/fake-channel';

const replace = vi.fn();
const fetchMock = vi.fn<typeof fetch>();
const SAVE_UNCONFIRMED = '/login?notice=save_unconfirmed';

describe('signOut', () => {
  let signOut: typeof import('./sign-out').signOut;
  let trackSave: typeof import('./pending-saves').trackSave;

  beforeEach(async () => {
    // Both keep state for as long as the page is open
    vi.resetModules();
    ({ trackSave } = await import('./pending-saves'));
    ({ signOut } = await import('./sign-out'));
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', { replace });
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A successful sign-out never resolves, so let it run without awaiting it. */
  const start = async (clipboardCleared = true) => {
    void signOut(Promise.resolve(clipboardCleared));
    await vi.advanceTimersByTimeAsync(0);
  };

  it.each([
    [true, '/login'],
    [false, '/login?notice=clipboard_not_cleared'],
  ])('ends the session, then loads the login page (clipboard cleared: %s)', async (cleared, target) => {
    await start(cleared);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/sign-out', {
      method: 'POST', headers: { 'x-flashnote-sign-out': '1' }, keepalive: true,
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith(target);
  });

  it.each([
    ['is refused', () => fetchMock.mockResolvedValue(new Response(null, { status: 500 }))],
    ['is lost', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('rejects and stays on the page when the request %s', async (_how, fail) => {
    fail();

    await expect(signOut(Promise.resolve(true))).rejects.toThrow();
    expect(replace).not.toHaveBeenCalled();
  });

  it('counts as signing out until it fails, so that the page can stay hidden', async () => {
    const { isSigningOut, watchSigningOut } = await import('./sign-out');
    const seen: boolean[] = [];
    const stop = watchSigningOut(() => seen.push(isSigningOut()));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const failed = signOut(Promise.resolve(true));
    expect(seen).toEqual([true]);
    await expect(failed).rejects.toThrow();
    expect(seen).toEqual([true, false]);

    await start();
    expect(replace).toHaveBeenCalledOnce();
    expect(seen).toEqual([true, false, true]);
    stop();
  });

  it('lets a save in progress finish first', async () => {
    const save = Promise.withResolvers<{ success: boolean }>();
    void trackSave(save.promise);
    await start();
    expect(fetchMock).not.toHaveBeenCalled();

    save.resolve({ success: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it.each([
    ['is refused', () => Promise.resolve({ success: false })],
    ['is lost', () => Promise.reject<{ success: boolean }>(new TypeError('Failed to fetch'))],
  ])('says so when a save in progress %s', async (_how, save) => {
    trackSave(save()).catch(() => {});
    await start();

    expect(replace).toHaveBeenCalledExactlyOnceWith(SAVE_UNCONFIRMED);
  });

  it('counts a save that fails while the clipboard is being cleared', async () => {
    const save = Promise.withResolvers<{ success: boolean }>();
    const clipboard = Promise.withResolvers<boolean>();
    void trackSave(save.promise);
    void signOut(clipboard.promise);
    save.resolve({ success: false });
    await vi.advanceTimersByTimeAsync(0);
    clipboard.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(replace).toHaveBeenCalledExactlyOnceWith(SAVE_UNCONFIRMED);
  });

  it('still says so when signing out has to be tried again', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    void trackSave(Promise.resolve({ success: false }));
    await expect(signOut(Promise.resolve(true))).rejects.toThrow();

    await start();
    expect(replace).toHaveBeenCalledExactlyOnceWith(SAVE_UNCONFIRMED);
  });

  it('does not count a failure from before signing out, which the page already showed', async () => {
    await trackSave(Promise.resolve({ success: false }));
    await vi.advanceTimersByTimeAsync(0);
    await start();

    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('counts an action that ends in a redirect as saved', async () => {
    const { redirect } = await vi.importActual<typeof import('next/navigation')>('next/navigation');
    trackSave(new Promise<{ success: boolean }>(() => redirect('/dashboard/patients'))).catch(() => {});
    await start();

    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('also waits for a save that starts during the wait', async () => {
    const first = Promise.withResolvers<{ success: boolean }>();
    const second = Promise.withResolvers<{ success: boolean }>();
    void trackSave(first.promise);
    await start();
    void trackSave(second.promise);
    first.resolve({ success: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();

    second.resolve({ success: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('stops waiting for a stuck save after five seconds and says so', async () => {
    const save = Promise.withResolvers<{ success: boolean }>();
    void trackSave(save.promise);
    await start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(replace).toHaveBeenCalledExactlyOnceWith(SAVE_UNCONFIRMED);
    save.resolve({ success: true });
  });
});

describe('sign-out in another window', () => {
  /** Each window loads its own copy of the module. */
  const openWindow = async () => {
    vi.resetModules();
    return import('./sign-out');
  };

  beforeEach(() => {
    FakeChannel.open = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', { replace });
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  });

  it('clears and redirects the other windows, not the one that signed out', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const [clearHere, clearThere] = [vi.fn(), vi.fn(() => expect(replace).not.toHaveBeenCalled())];
    here.followSignOutElsewhere(clearHere);
    there.followSignOutElsewhere(clearThere);

    void here.signOut(Promise.resolve(true));

    // Once for each window
    await vi.waitFor(() => expect(replace.mock.calls).toEqual([['/login'], ['/login']]));
    expect(clearThere).toHaveBeenCalledOnce();
    expect(clearHere).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', { success: false }, SAVE_UNCONFIRMED],
    ['succeeds', { success: true }, '/login'],
  ])('clears at once, then waits for a save in progress, which %s', async (_how, result, target) => {
    const here = await openWindow();
    const there = await openWindow();
    const { trackSave } = await import('./pending-saves');
    const save = Promise.withResolvers<{ success: boolean }>();
    void trackSave(save.promise);
    const clear = vi.fn();
    there.followSignOutElsewhere(clear);

    void here.signOut(Promise.resolve(true));
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    expect(replace.mock.calls).toEqual([['/login']]); // Only the window that signed out

    save.resolve(result);
    await vi.waitFor(() => expect(replace.mock.calls).toEqual([['/login'], [target]]));
  });

  it('keeps the notice about an unconfirmed save when this window’s own sign-out failed first', async () => {
    const here = await openWindow();
    const there = await openWindow();
    const { trackSave } = await import('./pending-saves');
    there.followSignOutElsewhere(vi.fn());
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    void trackSave(Promise.resolve({ success: false }));
    await expect(there.signOut(Promise.resolve(true))).rejects.toThrow();

    void here.signOut(Promise.resolve(true));

    await vi.waitFor(() => expect(replace.mock.calls).toEqual([['/login'], [SAVE_UNCONFIRMED]]));
  });

  it('says nothing when the session may still be live', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const clear = vi.fn();
    there.followSignOutElsewhere(clear);
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    await expect(here.signOut(Promise.resolve(true))).rejects.toThrow();
    expect(clear).not.toHaveBeenCalled();
  });

  it('stops listening when unsubscribed', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const clear = vi.fn();
    there.followSignOutElsewhere(clear)();

    void here.signOut(Promise.resolve(true));

    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(clear).not.toHaveBeenCalled();
  });

  it('still finishes signing out, and reports it, when the other windows cannot be told', async () => {
    const sendBeacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon });
    const here = await openWindow();
    vi.spyOn(FakeChannel.prototype, 'postMessage').mockImplementation(() => { throw new Error('Channel closed'); });

    void here.signOut(Promise.resolve(true));

    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/login'));
    expect(sendBeacon).toHaveBeenCalledOnce();
  });
});
