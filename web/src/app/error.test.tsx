import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import AppError from './error';

vi.mock('@/lib/telemetry', () => ({ reportErrorBoundary: vi.fn() }));

const UNAVAILABLE =
  "FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes.";

describe('AppError', () => {
  it.each([
    ['SESSION_UNAVAILABLE', 'Temporarily unavailable', 1],
    ['1234567', 'Something went wrong', 0],
    [undefined, 'Something went wrong', 0],
  ])('picks its text from the digest (%s) and never shows the error', (digest, heading, count) => {
    render(<AppError error={Object.assign(new Error('secret details'), { digest })} retry={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.queryAllByText(UNAVAILABLE)).toHaveLength(count);
    expect(screen.queryByText(/secret details/)).not.toBeInTheDocument();
  });

  it('refetches when Try Again is clicked', async () => {
    const retry = vi.fn();
    render(<AppError error={new Error('test')} retry={retry} />);

    await userEvent.click(screen.getByRole('button', { name: 'Try Again' }));

    expect(retry).toHaveBeenCalledOnce();
  });
});
