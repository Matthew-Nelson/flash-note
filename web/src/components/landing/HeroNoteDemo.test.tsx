import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportActionFailure } from '@/lib/telemetry';
import { createGoniometerScene } from './goniometer-scene';
import { HeroNoteDemo } from './HeroNoteDemo';

vi.mock('./goniometer-scene', () => ({ createGoniometerScene: vi.fn() }));
vi.mock('@/lib/telemetry', () => ({ reportActionFailure: vi.fn() }));

const scene = { setAngle: vi.fn(), dispose: vi.fn() };
let see: (isIntersecting: boolean) => void;

const slider = () => screen.getByRole('slider', { name: 'Bend the knee' });
const stage = () => screen.getByTestId('goniometer');

async function renderWithLeg() {
  const view = render(<HeroNoteDemo />);
  act(() => see(true));
  await waitFor(() => expect(stage()).toHaveClass('cursor-grab'));
  return view;
}

beforeEach(() => {
  vi.mocked(createGoniometerScene).mockReturnValue(scene);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      see = (isIntersecting) => callback([{ isIntersecting }]);
    }
    observe() {}
    disconnect() {}
  });
  // jsdom has neither of these
  HTMLElement.prototype.setPointerCapture = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
});

/** The mocked stage is 100px square, so the knee is at (64, 46). jsdom's PointerEvent drops coordinates. */
function pointer(type: string, x: number, y: number, init: { isPrimary?: boolean; button?: number } = {}) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: init.button ?? 0 });
  Object.assign(event, { pointerId: 1 });
  Object.defineProperty(event, 'isPrimary', { value: init.isPrimary ?? true });
  fireEvent(stage(), event);
}

describe('HeroNoteDemo', () => {
  it('updates the shorthand and the note from the slider without the 3D leg', () => {
    vi.mocked(createGoniometerScene).mockReturnValue(null);
    render(<HeroNoteDemo />);
    fireEvent.change(slider(), { target: { value: '125' } });
    expect(screen.getByText(/L knee flex 95° → 125°/)).toBeInTheDocument();
    expect(screen.getByText('95° to 125°')).toBeInTheDocument();
    expect(slider()).toHaveAttribute('aria-valuetext', '125 degrees. Left knee flexion improved from 95° to 125°.');
  });

  it('does not call it an improvement at the baseline', () => {
    render(<HeroNoteDemo />);
    fireEvent.change(slider(), { target: { value: '95' } });
    expect(slider()).toHaveAttribute('aria-valuetext', '95 degrees. Left knee flexion unchanged at 95°.');
    expect(screen.queryByText(/improved/)).not.toBeInTheDocument();
  });

  it('loads the leg only once it is on screen, at the angle already chosen', async () => {
    render(<HeroNoteDemo />);
    act(() => see(false));
    fireEvent.change(slider(), { target: { value: '120' } });
    expect(createGoniometerScene).not.toHaveBeenCalled();
    act(() => see(true));
    await waitFor(() => expect(stage()).toHaveClass('cursor-grab'));
    const options = vi.mocked(createGoniometerScene).mock.calls[0]?.[1];
    expect(options?.angle).toBe(120);
    expect(options?.reducedMotion()).toBe(true);
  });

  it('bends the knee by dragging, within its range', async () => {
    await renderWithLeg();
    pointer('pointerdown', 64, 96);
    pointer('pointermove', 74, 96);
    expect(slider()).toHaveValue('121');
    expect(scene.setAngle).toHaveBeenLastCalledWith(121);
    pointer('pointermove', 114, 46);
    expect(slider()).toHaveValue('140');
    pointer('pointerup', 114, 46);
    pointer('pointermove', 64, 96);
    expect(slider()).toHaveValue('140');
  });

  it('waits for the pointer to come back after going past the limit', async () => {
    await renderWithLeg();
    pointer('pointerdown', 64, 96);
    pointer('pointermove', 114, 46);
    pointer('pointermove', 114, 96);
    expect(slider()).toHaveValue('140');
    pointer('pointermove', 64, 96);
    expect(slider()).toHaveValue('110');
  });

  it('does not jump when grabbed at the knee, and follows once pulled clear of it', async () => {
    await renderWithLeg();
    pointer('pointerdown', 66, 49);
    pointer('pointermove', 61, 44);
    expect(slider()).toHaveValue('110');
    pointer('pointermove', 64, 96);
    expect(slider()).toHaveValue('110');
    pointer('pointermove', 74, 96);
    expect(slider()).toHaveValue('121');
  });

  it('ignores other buttons, extra fingers, and drags before the leg is there', async () => {
    render(<HeroNoteDemo />);
    pointer('pointerdown', 64, 96);
    pointer('pointermove', 114, 46);
    act(() => see(true));
    await waitFor(() => expect(stage()).toHaveClass('cursor-grab'));
    pointer('pointerdown', 64, 96, { button: 2 });
    pointer('pointermove', 114, 46);
    pointer('pointerdown', 64, 96, { isPrimary: false });
    pointer('pointermove', 114, 46);
    expect(slider()).toHaveValue('110');
  });

  it('keeps working and reports it when the leg fails to load', async () => {
    const failure = new Error('chunk failed');
    vi.mocked(createGoniometerScene).mockImplementation(() => { throw failure; });
    render(<HeroNoteDemo />);
    act(() => see(true));
    await waitFor(() => expect(reportActionFailure).toHaveBeenCalledWith(failure));
    expect(stage()).not.toHaveClass('cursor-grab');
    fireEvent.change(slider(), { target: { value: '130' } });
    expect(screen.getByText('95° to 130°')).toBeInTheDocument();
  });

  it('disposes the scene on leaving, and creates none if it left while loading', async () => {
    const { unmount } = await renderWithLeg();
    unmount();
    expect(scene.dispose).toHaveBeenCalledOnce();

    vi.mocked(createGoniometerScene).mockClear();
    const second = render(<HeroNoteDemo />);
    act(() => see(true));
    second.unmount();
    await vi.dynamicImportSettled();
    expect(createGoniometerScene).not.toHaveBeenCalled();
  });
});
