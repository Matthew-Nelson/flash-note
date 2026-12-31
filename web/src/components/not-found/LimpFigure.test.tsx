import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportActionFailure } from '@/lib/telemetry';
import { LimpFigure } from './LimpFigure';
import { createRagdollScene } from './ragdoll-scene';

vi.mock('./ragdoll-scene', () => ({ createRagdollScene: vi.fn() }));
vi.mock('@/lib/telemetry', () => ({ reportActionFailure: vi.fn() }));

const scene = { helpUp: vi.fn(), dispose: vi.fn() };
const drawing = () => screen.getByTestId('limp-figure').querySelector('svg');

function preferReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches })));
}

beforeEach(() => {
  preferReducedMotion(false);
  vi.mocked(createRagdollScene).mockReturnValue(scene);
});

describe('LimpFigure', () => {
  it('replaces the still drawing, and announces a new caption each time it is helped up', async () => {
    render(<LimpFigure />);
    expect(drawing()).toBeInTheDocument();
    const caption = screen.getByText('Limited range of motion.');
    expect(caption).toHaveAttribute('aria-live', 'polite');
    const button = await screen.findByRole('button', { name: 'Help it up' });
    expect(drawing()).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(scene.helpUp).toHaveBeenCalledOnce();
    expect(caption).toHaveTextContent('Tolerated standing for one second.');
  });

  it('stays a still drawing with reduced motion', async () => {
    preferReducedMotion(true);
    render(<LimpFigure />);
    await vi.dynamicImportSettled();
    expect(createRagdollScene).not.toHaveBeenCalled();
    expect(drawing()).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('stays a still drawing without WebGL', async () => {
    vi.mocked(createRagdollScene).mockReturnValue(null);
    render(<LimpFigure />);
    await waitFor(() => expect(createRagdollScene).toHaveBeenCalled());
    expect(drawing()).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('stays a still drawing and reports it when loading fails', async () => {
    const failure = new Error('chunk failed');
    vi.mocked(createRagdollScene).mockImplementation(() => { throw failure; });
    render(<LimpFigure />);
    await waitFor(() => expect(reportActionFailure).toHaveBeenCalledWith(failure));
    expect(drawing()).toBeInTheDocument();
  });

  it('disposes the scene on leaving, and creates none if it left while loading', async () => {
    const { unmount } = render(<LimpFigure />);
    await screen.findByRole('button');
    unmount();
    expect(scene.dispose).toHaveBeenCalledOnce();

    vi.mocked(createRagdollScene).mockClear();
    render(<LimpFigure />).unmount();
    await vi.dynamicImportSettled();
    expect(createRagdollScene).not.toHaveBeenCalled();
  });
});
