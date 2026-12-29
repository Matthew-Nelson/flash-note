import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IDLE, type Dictation, type DictationState } from '@/lib/audio/dictation';
import { DictationTape } from './DictationTape';

const context = {
  save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), beginPath: vi.fn(),
  stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(), rotate: vi.fn(), roundRect: vi.fn(),
};
let state: DictationState;
let reducedMotion: boolean;
const dictation = { getState: () => state } as unknown as Dictation;

/** Run the tape, then return what its last picture was made of. */
function play(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
  vi.clearAllMocks();
  act(() => { vi.advanceTimersByTime(16); });
  return {
    frames: context.roundRect.mock.calls.length,
    tallest: Math.max(...context.roundRect.mock.calls.map((call) => Number(call[3]))),
    lean: Math.max(...context.rotate.mock.calls.map(([angle]) => Math.abs(Number(angle)))),
  };
}

describe('DictationTape', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion = false;
    state = { ...IDLE, phase: 'recording' };
    vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as null);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(48);
    return () => { vi.useRealTimers(); };
  });

  it('stretches and leans with the voice, then settles', () => {
    render(<DictationTape dictation={dictation} />);
    const quiet = play(500);
    expect(quiet.frames).toBeGreaterThan(8);
    expect(quiet.lean).toBe(0);

    state = { ...state, level: 0.8 };
    const speaking = play(500);
    expect(speaking.tallest).toBeGreaterThan(quiet.tallest + 5);
    expect(speaking.lean).toBeGreaterThan(0.2);

    state = { ...state, level: 0 };
    expect(play(4_000).lean).toBeLessThan(speaking.lean / 4);
  });

  it('shows nothing heard while the device has muted the microphone', () => {
    state = { ...state, level: 0.8, muted: true };
    render(<DictationTape dictation={dictation} />);
    expect(play(1_000).lean).toBe(0);
  });

  it('keeps moving while the text is on its way', () => {
    state = { ...state, phase: 'finishing' };
    render(<DictationTape dictation={dictation} />);
    expect(play(1_000).lean).toBeGreaterThan(0.05);
  });

  it('neither slides nor turns for someone who asked for less motion', () => {
    reducedMotion = true;
    render(<DictationTape dictation={dictation} />);
    state = { ...state, level: 0.8 };
    expect(play(500).lean).toBe(0);
    const before = context.translate.mock.calls.map(([x]) => Number(x));
    play(50);
    expect(context.translate.mock.calls.map(([x]) => Number(x))).toEqual(before);
  });

  it('stops drawing once it is gone', () => {
    const { unmount } = render(<DictationTape dictation={dictation} />);
    unmount();
    expect(play(100).frames).toBe(0);
  });
});
