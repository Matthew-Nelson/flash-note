import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { GeneratingNote, SLOW_GENERATION_MS } from './GeneratingNote';

describe('GeneratingNote', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('announces a long wait in the live region that was already on the page', () => {
    render(<GeneratingNote shorthand="Pt knee pain 5/10" />);
    const status = screen.getByText('Your draft will open here for review.');
    expect(status).toHaveAttribute('aria-live', 'polite');

    act(() => { vi.advanceTimersByTime(SLOW_GENERATION_MS - 1); });
    expect(status).toHaveTextContent('Your draft will open here for review.');

    act(() => { vi.advanceTimersByTime(1); });
    expect(status).toHaveTextContent('Still working. This one is taking longer than usual.');
  });

  it('hides the placeholder sections from assistive technology', () => {
    render(<GeneratingNote shorthand="Pt knee pain 5/10" />);

    for (const title of ['Subjective', 'Objective', 'Assessment', 'Plan']) {
      expect(screen.getByText(title).closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it('omits the session notes block when there is no shorthand', () => {
    render(<GeneratingNote shorthand="" />);
    expect(screen.queryByText('Original session notes')).not.toBeInTheDocument();
  });
});
