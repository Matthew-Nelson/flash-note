import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeChannel } from '@/test/fake-channel';

const replace = vi.fn();

describe('sign-in in another window', () => {
  /** Each window loads its own copy of the module. */
  const openWindow = async () => {
    vi.resetModules();
    return import('./sign-in');
  };

  beforeEach(() => {
    FakeChannel.open = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('location', { replace });
  });

  it('opens the dashboard in other windows on the login page, not in the one that signed in', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    here.followSignInElsewhere();
    there.followSignInElsewhere();

    here.announceSignIn('user-a');

    expect(replace).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });

  it('clears a window that shows another user, then opens the new dashboard', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const clear = vi.fn(() => expect(replace).not.toHaveBeenCalled());
    there.followOtherUserSignIn('user-a', clear);

    here.announceSignIn('user-b');

    expect(clear).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/dashboard'));
  });

  it('gives a save in progress time to finish before leaving, but clears at once', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const { trackSave } = await import('./pending-saves');
    const save = Promise.withResolvers<{ success: boolean }>();
    void trackSave(save.promise);
    const clear = vi.fn();
    there.followOtherUserSignIn('user-a', clear);

    here.announceSignIn('user-b');
    expect(clear).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replace).not.toHaveBeenCalled();

    save.resolve({ success: true });
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/dashboard'));
  });

  it('leaves a window alone when the same user signs in again, so nothing unsaved is lost', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const clear = vi.fn();
    there.followOtherUserSignIn('user-a', clear);

    here.announceSignIn('user-a');

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(clear).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('stops listening when unsubscribed', async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    const clear = vi.fn();
    there.followSignInElsewhere()();
    there.followOtherUserSignIn('user-a', clear)();

    here.announceSignIn('user-b');

    expect(clear).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('reports, and does not throw, when the other windows cannot be told', async () => {
    const sendBeacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon });
    const here = await openWindow();
    vi.spyOn(FakeChannel.prototype, 'postMessage').mockImplementation(() => { throw new Error('Channel closed'); });

    here.announceSignIn('user-a');

    expect(sendBeacon).toHaveBeenCalledOnce();
  });
});
