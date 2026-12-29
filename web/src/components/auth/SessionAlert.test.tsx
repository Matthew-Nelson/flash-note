import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSearchParams } from 'next/navigation';
import { FakeChannel } from '@/test/fake-channel';
import { SessionAlert } from './SessionAlert';

vi.mock('../ui', () => ({
  Alert: ({ children, variant }: { children: React.ReactNode; variant: string }) => (
    <div data-testid="alert" data-variant={variant}>{children}</div>
  ),
}));

const mockReplaceState = vi.fn();

describe('SessionAlert after a sign-in in another window', () => {
  const replace = vi.fn();
  const open = (query: string) => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(query) as ReturnType<typeof useSearchParams>);
    return render(<SessionAlert />);
  };
  const signInElsewhere = () => act(() => new FakeChannel('flashnote:sign-in').postMessage('user-a'));

  beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('history', { replaceState: mockReplaceState });
    vi.stubGlobal('location', { href: 'https://flashnote.co/login', replace });
  });

  it.each(['', 'reason=session_expired'])('opens the dashboard at once with "%s"', (query) => {
    open(query);
    signInElsewhere();
    expect(replace).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });

  it.each(['save_unconfirmed', 'clipboard_not_cleared'])(
    'keeps the %s notice, which is shown nowhere else, until it is dismissed',
    async (notice) => {
      open(`notice=${notice}`);
      signInElsewhere();
      expect(replace).not.toHaveBeenCalled();
      expect(screen.getByTestId('alert')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(replace).toHaveBeenCalledExactlyOnceWith('/dashboard');
    },
  );

  it('stays on the login page when a notice is dismissed and nobody has signed in', async () => {
    open('notice=save_unconfirmed');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('SessionAlert', () => {
  beforeEach(() => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams() as ReturnType<typeof useSearchParams>
    );
    vi.stubGlobal('history', { replaceState: mockReplaceState });
  });

  it('should render nothing when no reason param', () => {
    const { container } = render(<SessionAlert />);
    expect(container.innerHTML).toBe('');
  });

  it('should render nothing for invalid reason param', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=bogus_value') as ReturnType<typeof useSearchParams>
    );
    const { container } = render(<SessionAlert />);
    expect(container.innerHTML).toBe('');
  });

  it('should show message for session_expired', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_expired') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(screen.getByText('Your session has expired. Please sign in again.')).toBeInTheDocument();
  });

  it('should show message for session_invalidated', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_invalidated') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(
      screen.getByText(
        'Your session was invalidated. This may happen after a password reset. Please sign in again.'
      )
    ).toBeInTheDocument();
  });

  it('should show message for session_limit', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_limit') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(
      screen.getByText('You were signed out because you signed in on another device.')
    ).toBeInTheDocument();
  });

  it('should show message for session_revoked', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_revoked') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(
      screen.getByText('Your session was revoked for security reasons. Please sign in again.')
    ).toBeInTheDocument();
  });

  it('should clear URL param on mount', () => {
    vi.stubGlobal('location', { href: 'http://localhost:3000/login?reason=session_expired' });
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_expired') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(mockReplaceState).toHaveBeenCalledWith({}, '', 'http://localhost:3000/login');
  });

  it('should dismiss when dismiss button is clicked', async () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_expired') as ReturnType<typeof useSearchParams>
    );
    const user = userEvent.setup();
    render(<SessionAlert />);

    expect(screen.getByText('Your session has expired. Please sign in again.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByText('Your session has expired. Please sign in again.')).not.toBeInTheDocument();
  });

  it('should render as warning variant', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('reason=session_expired') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(screen.getByTestId('alert')).toHaveAttribute('data-variant', 'warning');
  });

  it('says the clipboard was not cleared and drops the code from the URL', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('notice=clipboard_not_cleared') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(screen.getByTestId('alert')).toHaveTextContent(
      'You’re signed out, but we couldn’t clear your clipboard. If you copied a note, copy something else to replace it.',
    );
    expect(mockReplaceState.mock.calls[0]?.[2]).not.toContain('notice');
  });

  it('shows both sign-out notices', () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('notice=clipboard_not_cleared&notice=save_unconfirmed') as ReturnType<typeof useSearchParams>
    );
    render(<SessionAlert />);
    expect(screen.getByTestId('alert')).toHaveTextContent(/couldn’t clear your clipboard.*couldn’t confirm that your last change was saved/);
  });

  it.each(['bogus', 'constructor', 'You%20have%20been%20hacked', 'session_expired'])(
    'shows nothing for the unknown notice %s',
    (notice) => {
      vi.mocked(useSearchParams).mockReturnValue(
        new URLSearchParams(`notice=${notice}`) as ReturnType<typeof useSearchParams>
      );
      const { container } = render(<SessionAlert />);
      expect(container.innerHTML).toBe('');
    },
  );
});
