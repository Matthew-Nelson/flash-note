import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DashboardError from './error';

// Mock signOut
const mockSignOut = vi.hoisted(() => vi.fn<(clipboardCleared: boolean) => Promise<void>>());
const mockReportErrorBoundary = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sign-out', () => ({
  signOut: async (clipboardCleared: Promise<boolean>): Promise<void> => mockSignOut(await clipboardCleared),
}));
vi.mock('@/lib/telemetry', () => ({
  reportErrorBoundary: mockReportErrorBoundary,
  reportActionFailure: vi.fn(),
}));

// Mock UI components
vi.mock('@/components/ui', () => ({
  Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));

const mockClipboardWriteText = vi.fn(() => Promise.resolve(undefined));

let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup();
  // userEvent.setup() replaces navigator.clipboard with its own stub, so the spy
  // must be installed after it or the Rule 4 clipboard assertions never see a call.
  // configurable: true lets the property be redefined per test.
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mockClipboardWriteText },
    writable: true,
    configurable: true,
  });
  // Reset window.location.href for fallback tests
  Object.defineProperty(window, 'location', {
    value: { href: '' },
    writable: true,
    configurable: true,
  });
});

describe('DashboardError', () => {
  it('renders a curated error message (not error.message)', () => {
    const error = new Error('Internal DB connection pool exhausted');
    const retry = vi.fn();

    render(<DashboardError error={error} retry={retry} />);

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText(/We encountered an unexpected error/)).toBeInTheDocument();
    // Rule 2 + Rule 7: raw error message must NOT be displayed
    expect(screen.queryByText('Internal DB connection pool exhausted')).not.toBeInTheDocument();
  });

  it('calls retry when Try Again button is clicked', async () => {
    const error = new Error('test error');
    const retry = vi.fn();

    render(<DashboardError error={error} retry={retry} />);

    await user.click(screen.getByText('Try Again'));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('does not link to /login?reason=session_expired', () => {
    const error = new Error('test error');
    const retry = vi.fn();

    render(<DashboardError error={error} retry={retry} />);

    const signInElement = screen.getByText('Return to sign in');
    // Must be a button, not a link
    expect(signInElement.tagName).toBe('BUTTON');
    expect(signInElement.closest('a')).toBeNull();
  });

  it('calls signOut when Return to sign in is clicked', async () => {
    mockSignOut.mockResolvedValue(undefined);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledOnce();
    });
  });

  it('dispatches flashnote:logout event before signOut (Rule 4)', async () => {
    mockSignOut.mockResolvedValue(undefined);
    const logoutListener = vi.fn();
    window.addEventListener('flashnote:logout', logoutListener);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => {
      expect(logoutListener).toHaveBeenCalledOnce();
      expect(mockSignOut).toHaveBeenCalledOnce();
    });

    // Event dispatched before signOut
    const eventCallOrder = logoutListener.mock.invocationCallOrder[0];
    const signOutCallOrder = mockSignOut.mock.invocationCallOrder[0];
    expect(eventCallOrder).toBeLessThan(signOutCallOrder);

    window.removeEventListener('flashnote:logout', logoutListener);
  });

  it('clears clipboard before calling signOut (Rule 4)', async () => {
    mockSignOut.mockResolvedValue(undefined);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => {
      expect(mockClipboardWriteText).toHaveBeenCalledWith('');
      expect(mockSignOut).toHaveBeenCalledOnce();
    });

    // Clipboard clear happens before logout
    const clipboardCallOrder = mockClipboardWriteText.mock.invocationCallOrder[0];
    const signOutCallOrder = mockSignOut.mock.invocationCallOrder[0];
    expect(clipboardCallOrder).toBeLessThan(signOutCallOrder);
  });

  it('shows Signing out... while signOut is pending', async () => {
    let resolveLogout!: () => void;
    mockSignOut.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveLogout = resolve;
      })
    );

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => {
      expect(screen.getByText('Signing out...')).toBeInTheDocument();
    });
    expect(screen.getByText('Signing out...').closest('button')).toBeDisabled();

    resolveLogout();
  });

  it('stays put and offers another try when the response to sign-out is lost', async () => {
    mockSignOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const logoutListener = vi.fn();
    window.addEventListener('flashnote:logout', logoutListener);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t confirm that you’re signed out. Refresh the page and try again.',
    );
    expect(window.location.href).toBe('');
    // Rule 4: PHI clearing must still happen even when signOut fails
    expect(logoutListener).toHaveBeenCalledOnce();
    expect(mockClipboardWriteText).toHaveBeenCalledWith('');

    // Resolved below: React holds every later transition behind one left open.
    let finish!: () => void;
    mockSignOut.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await user.click(await screen.findByRole('button', { name: 'Return to sign in' }));
    expect(mockSignOut).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    finish();

    window.removeEventListener('flashnote:logout', logoutListener);
  });

  it('still calls signOut when clipboard.writeText rejects', async () => {
    mockClipboardWriteText.mockRejectedValueOnce(new Error('Clipboard permission denied'));
    mockSignOut.mockResolvedValue(undefined);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledOnce();
    });
  });

  it.each([
    ['is refused', () => mockClipboardWriteText.mockRejectedValueOnce(new Error('denied'))],
    ['is unavailable', () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })],
  ])('tells signOut when clearing the clipboard %s', async (_how, breakClipboard) => {
    breakClipboard();
    mockSignOut.mockResolvedValue(undefined);

    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);
    await user.click(screen.getByText('Return to sign in'));

    await vi.waitFor(() => expect(mockSignOut).toHaveBeenCalledWith(false));
  });

  it('has an aria-live region for the sign-out button (Rule 13)', () => {
    render(<DashboardError error={new Error('test')} retry={vi.fn()} />);

    const button = screen.getByText('Return to sign in');
    const liveRegion = button.closest('[aria-live]');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).toHaveAttribute('aria-atomic', 'true');
  });

  it('reports error via telemetry', () => {
    const error = Object.assign(new Error('secret details'), { digest: 'abc123' });
    const retry = vi.fn();

    render(<DashboardError error={error} retry={retry} />);

    expect(mockReportErrorBoundary).toHaveBeenCalledWith(error, 'abc123');
  });

  it('says to wait when too many records were opened', () => {
    const error = Object.assign(new Error('secret details'), { digest: 'RECORD_VIEW_LIMIT' });

    render(<DashboardError error={error} retry={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Too many records opened' })).toBeInTheDocument();
    expect(screen.getByText(/Please wait a minute, then try again/)).toBeInTheDocument();
    expect(mockReportErrorBoundary).not.toHaveBeenCalled();
    expect(screen.queryByText(/secret details/)).not.toBeInTheDocument();
  });

  it('says the outage is temporary when the session lookup failed', () => {
    const error = Object.assign(new Error('secret details'), { digest: 'SESSION_UNAVAILABLE' });

    render(<DashboardError error={error} retry={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Temporarily unavailable' })).toBeInTheDocument();
    expect(
      screen.getByText("FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/secret details/)).not.toBeInTheDocument();
  });
});
