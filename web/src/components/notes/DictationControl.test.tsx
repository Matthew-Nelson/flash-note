import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IDLE, type Dictation, type DictationState } from '@/lib/audio/dictation';
import { DictationControl } from './DictationControl';

let state: DictationState;
let notify = () => {};
const dictation = {
  start: vi.fn(), stop: vi.fn(), retry: vi.fn(), discard: vi.fn(), keepFinishedText: vi.fn(),
  getState: () => state,
  subscribe: (listener: () => void) => { notify = listener; return () => {}; },
};
const onText = vi.fn();
const show = (change: Partial<DictationState>) => act(() => { state = { ...IDLE, ...change }; notify(); });
const renderControl = () =>
  render(<DictationControl dictation={dictation as unknown as Dictation} onText={onText} disabled={false} />);
const button = (name: string) => screen.getByRole('button', { name });

describe('DictationControl', () => {
  beforeEach(() => { state = IDLE; });

  it('starts, stops and cancels', async () => {
    const user = userEvent.setup();
    renderControl();
    await user.click(button('Dictate'));
    expect(dictation.start).toHaveBeenCalledOnce();
    const deliver = dictation.start.mock.calls[0]?.[0] as (text: string) => void;
    act(() => { deliver('some text'); });
    expect(onText).toHaveBeenCalledExactlyOnceWith('some text');

    show({ phase: 'recording', seconds: 65 });
    expect(screen.getByText('1:05')).toBeInTheDocument();
    expect(screen.getByText('Recording')).toBeInTheDocument();
    await user.click(button('Stop dictation'));
    expect(dictation.stop).toHaveBeenCalledOnce();
    await user.click(button('Cancel dictation'));
    expect(dictation.discard).toHaveBeenCalledOnce();
    // The cancel button is about to go, and focus must not go with it
    expect(button('Stop dictation')).toHaveFocus();
  });

  it('keeps focus on the button, without acting on it, while it waits', async () => {
    const user = userEvent.setup();
    renderControl();
    await user.click(button('Dictate'));
    for (const phase of ['starting', 'finishing'] as const) {
      show({ phase });
      expect(button('Dictate')).toHaveFocus();
      expect(button('Dictate')).toHaveAttribute('aria-disabled', 'true');
      await user.click(button('Dictate'));
    }
    expect(screen.getByText('Transcribing…', { selector: '[aria-live]' })).toBeInTheDocument();
    expect(dictation.start).toHaveBeenCalledOnce();
  });

  it('says when speech is not being recorded or not being sent', async () => {
    const user = userEvent.setup();
    renderControl();
    show({ phase: 'recording', muted: true });
    expect(screen.getByText(/Speech isn’t being recorded/)).toBeInTheDocument();
    show({ phase: 'recording', offline: true });
    expect(screen.getByText(/audio is waiting on this page/)).toBeInTheDocument();
    show({ phase: 'finishing', offline: true });
    expect(screen.getByText(/Keep this page open/)).toBeInTheDocument();
    await user.click(button('Discard untranscribed audio'));
    expect(dictation.keepFinishedText).toHaveBeenCalledOnce();
  });

  it('lets held audio be sent again', async () => {
    const user = userEvent.setup();
    renderControl();
    show({ phase: 'held', error: 'unauthenticated' });
    expect(screen.getByText(/Sign in again in another tab/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dictate' })).not.toBeInTheDocument();
    await user.click(button('Try again'));
    expect(dictation.retry).toHaveBeenCalledOnce();
  });

  it('never shows an error code, even one it does not know', () => {
    renderControl();
    show({ error: 'constructor' });
    expect(screen.getByText(/Dictation isn’t working right now/)).toBeInTheDocument();
  });

  it('shows every reason to check the text', () => {
    renderControl();
    show({ notices: ['gap', 'repeated_words'] });
    expect(screen.getByText(/Check for missing words/)).toBeInTheDocument();
    expect(screen.getByText(/may appear twice/)).toBeInTheDocument();
  });

  it('discards the recording when it leaves the page', () => {
    renderControl().unmount();
    expect(dictation.discard).toHaveBeenCalledOnce();
  });

  describe('screen lock', () => {
    const request = vi.fn();
    const release = vi.fn(() => Promise.resolve());
    beforeEach(() => {
      request.mockResolvedValue({ release });
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
      return () => { Reflect.deleteProperty(navigator, 'wakeLock'); };
    });
    const visibilityChanged = () => act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    it('keeps the screen on only while recording, and again after the page was hidden', async () => {
      renderControl();
      expect(request).not.toHaveBeenCalled();
      show({ phase: 'recording' });
      await visibilityChanged();
      expect(request).toHaveBeenCalledTimes(2);

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await visibilityChanged();
      expect(request).toHaveBeenCalledTimes(2);

      show({ phase: 'finishing' });
      expect(release).toHaveBeenCalled();
    });

    it('lets go of a lock that arrives after recording ended', async () => {
      let grant: (lock: { release: typeof release }) => void = () => {};
      request.mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
      renderControl();
      show({ phase: 'recording' });
      show({});
      await act(async () => { grant({ release }); await Promise.resolve(); });
      expect(release).toHaveBeenCalledOnce();
    });

    it('records without a lock when the device refuses one', async () => {
      request.mockRejectedValue(new DOMException('low battery', 'NotAllowedError'));
      renderControl();
      show({ phase: 'recording' });
      await visibilityChanged();
      expect(button('Stop dictation')).toBeInTheDocument();
    });
  });
});
