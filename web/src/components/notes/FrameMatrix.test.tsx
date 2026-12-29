import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IDLE, type Dictation, type DictationState } from '@/lib/audio/dictation';
import { FrameMatrix } from './FrameMatrix';

const context = {
  save: vi.fn(), restore: vi.fn(), translate: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(),
  stroke: vi.fn(), fill: vi.fn(), rotate: vi.fn(), roundRect: vi.fn(),
  createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
};
let state: DictationState;
let loudness: number;
let reducedMotion: boolean;
let notify = () => {};
const dictation = {
  getState: () => state,
  subscribe: (listener: () => void) => { notify = listener; return () => { notify = () => {}; }; },
  listen: (bands: Float32Array) => { bands.fill(loudness); return loudness; },
} as unknown as Dictation;
const become = (phase: DictationState['phase']) => { state = { ...state, phase }; notify(); };

/** Run the drawing, then return what its last picture was made of. */
function play(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
  vi.clearAllMocks();
  act(() => { vi.advanceTimersByTime(16); });
  const turns = context.rotate.mock.calls.map(([angle]) => Math.abs(Number(angle)));
  return {
    frames: context.roundRect.mock.calls.length,
    tallest: Math.max(...context.roundRect.mock.calls.map((call) => Number(call[3]))),
    lit: context.fill.mock.calls.length,
    turn: Math.max(0, ...turns),
    highest: Math.min(...context.translate.mock.calls.map(([, y]) => Number(y))),
    /** By column, from the left. Each has three rows. */
    columnTurns: turns.filter((_, index) => index % 3 === 1),
  };
}

describe('FrameMatrix', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion = false;
    loudness = 0;
    state = { ...IDLE, phase: 'recording' };
    vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as null);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(48);
    return () => { vi.useRealTimers(); };
  });

  it('swells out from the middle with the voice, then settles', () => {
    render(<FrameMatrix dictation={dictation} />);
    const quiet = play(2_000);
    expect(quiet).toMatchObject({ frames: 75, lit: 0, turn: 0 });

    loudness = 0.8;
    const speaking = play(500);
    expect(speaking.tallest).toBeGreaterThan(quiet.tallest * 1.5);
    expect(speaking.lit).toBeGreaterThan(20);
    expect(speaking.columnTurns[11]).toBeGreaterThan((speaking.columnTurns[0] ?? 0) * 1.3);

    loudness = 0;
    expect(play(3_000)).toMatchObject({ lit: 0 });
  });

  it('greets with one ripple from the button on the right', () => {
    render(<FrameMatrix dictation={dictation} />);
    const early = play(200).columnTurns;
    expect(early.at(-1)).toBeGreaterThan(0.1);
    expect(early[0]).toBeLessThan(0.01);
    const late = play(850).columnTurns;
    expect(late.at(-1)).toBeLessThan(0.01);
    expect(late[0]).toBeGreaterThan(0.1);
  });

  it('shows nothing heard while the device has muted the microphone', () => {
    loudness = 0.8;
    state = { ...state, muted: true };
    render(<FrameMatrix dictation={dictation} />);
    expect(play(1_000).lit).toBe(0);
  });

  it('keeps moving while the text is on its way', () => {
    state = { ...state, phase: 'finishing' };
    render(<FrameMatrix dictation={dictation} />);
    const waiting = play(1_000);
    expect(waiting.lit).toBeGreaterThan(0);
    // Speech never turns a frame past 0.75
    expect(waiting.turn).toBeGreaterThan(1.5);
  });

  it('sends the frames up to the notes when the text arrives, but not when canceled', () => {
    state = { ...state, phase: 'finishing' };
    render(<FrameMatrix dictation={dictation} />);
    const waiting = play(1_000).highest;
    become('idle');
    expect(play(300).highest).toBeLessThan(waiting - 20);

    // Again before the last drawing has stopped
    become('starting');
    play(50);
    become('recording');
    const resting = play(100).highest;
    become('idle');
    expect(play(300).highest).toBe(resting);
    expect(resting).toBe(waiting);
  });

  it('draws only while there is a dictation, and until the bar has folded away', () => {
    state = IDLE;
    render(<FrameMatrix dictation={dictation} />);
    expect(play(100).frames).toBe(0);
    become('starting');
    expect(play(100).frames).toBe(75);
    become('idle');
    expect(play(300).frames).toBe(75);
    expect(play(1_000).frames).toBe(0);
    become('starting');
    expect(play(100).frames).toBe(75);
  });

  it('brightens without turning or growing for someone who asked for less motion', () => {
    reducedMotion = true;
    render(<FrameMatrix dictation={dictation} />);
    const quiet = play(500);
    loudness = 0.8;
    const speaking = play(500);
    expect(speaking.lit).toBeGreaterThan(quiet.lit);
    expect(speaking).toMatchObject({ turn: 0, tallest: quiet.tallest });
  });

  it('stops drawing once it is gone', () => {
    render(<FrameMatrix dictation={dictation} />).unmount();
    expect(play(100).frames).toBe(0);
  });
});
