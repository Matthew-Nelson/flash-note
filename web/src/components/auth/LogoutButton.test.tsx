import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { LogoutButton } from './LogoutButton';

// Mock signOut
const mockSignOut = vi.hoisted(() => vi.fn<(clipboardCleared: boolean) => Promise<void>>());
vi.mock('@/lib/sign-out', () => ({
  signOut: async (clipboardCleared: Promise<boolean>): Promise<void> => mockSignOut(await clipboardCleared),
}));

// Mock UI components
vi.mock('@/components/ui', () => ({
  Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
  Button: ({
    children,
    onClick,
    disabled,
    ...props
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    variant?: string;
    size?: string;
  }) => (
    <button onClick={onClick} disabled={disabled} {...props}>
      {children}
    </button>
  ),
}));

const mockClipboardWriteText = vi.fn();

let user: UserEvent;

// userEvent.setup() attaches its own navigator.clipboard stub, so it must run before
// our mock is defined; otherwise writeText calls would go to userEvent's stub.
beforeEach(() => {
  user = userEvent.setup();
  mockClipboardWriteText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mockClipboardWriteText },
    writable: true,
    configurable: true,
  });
});

describe('LogoutButton', () => {
  it('renders Sign out button', () => {
    render(<LogoutButton />);
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('calls signOut on click', async () => {
    mockSignOut.mockResolvedValue(undefined);

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(mockSignOut).toHaveBeenCalledOnce();
  });

  it('shows "Signing out..." while pending', async () => {
    // Hold the action in a pending state
    let resolveLogout!: () => void;
    mockSignOut.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveLogout = resolve;
      })
    );

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(screen.getByRole('button', { name: 'Signing out...' })).toBeDisabled();

    resolveLogout();
  });

  it('clears clipboard before calling signOut', async () => {
    mockSignOut.mockResolvedValue(undefined);

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    // Wait for both calls to complete before checking invocation order.
    await vi.waitFor(() => {
      expect(mockClipboardWriteText).toHaveBeenCalledWith('');
      expect(mockSignOut).toHaveBeenCalledOnce();
    });

    // Clipboard clear happens before logout
    const clipboardCallOrder = mockClipboardWriteText.mock.invocationCallOrder[0];
    const signOutCallOrder = mockSignOut.mock.invocationCallOrder[0];
    expect(clipboardCallOrder).toBeLessThan(signOutCallOrder);
  });

  it('dispatches flashnote:logout event before signOut', async () => {
    mockSignOut.mockResolvedValue(undefined);
    const logoutListener = vi.fn();
    window.addEventListener('flashnote:logout', logoutListener);
    onTestFinished(() => window.removeEventListener('flashnote:logout', logoutListener));

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    await vi.waitFor(() => {
      expect(logoutListener).toHaveBeenCalledOnce();
      expect(mockSignOut).toHaveBeenCalledOnce();
    });

    // Event dispatched before signOut
    const eventCallOrder = logoutListener.mock.invocationCallOrder[0];
    const signOutCallOrder = mockSignOut.mock.invocationCallOrder[0];
    expect(eventCallOrder).toBeLessThan(signOutCallOrder);
  });

  it('claims neither outcome when the response is lost, and lets the user try again', async () => {
    mockSignOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const clear = vi.fn();
    window.addEventListener('flashnote:logout', clear);
    onTestFinished(() => window.removeEventListener('flashnote:logout', clear));

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t confirm that you’re signed out. Refresh the page and try again.',
    );
    expect(clear).toHaveBeenCalledOnce();

    // Resolved below: React holds every later transition behind one left open.
    let finish!: () => void;
    mockSignOut.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(mockSignOut).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    finish();
  });

  it.each([
    ['is refused', () => mockClipboardWriteText.mockRejectedValueOnce(new Error('denied'))],
    ['is unavailable', () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })],
  ])('tells signOut when clearing the clipboard %s', async (_how, breakClipboard) => {
    breakClipboard();
    mockSignOut.mockResolvedValue(undefined);

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    await vi.waitFor(() => expect(mockSignOut).toHaveBeenCalledWith(false));
  });

  it('tells signOut nothing is left to warn about when the clipboard clears', async () => {
    mockSignOut.mockResolvedValue(undefined);

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    await vi.waitFor(() => expect(mockSignOut).toHaveBeenCalledWith(true));
  });

  it('lets listeners clear PHI while signOut is still pending (Rule 4)', async () => {
    // Never resolves: the screen must already be clear before the server answers
    mockSignOut.mockReturnValue(new Promise<void>(() => {}));

    function PhiHolder() {
      const [phi, setPhi] = useState('SOAP note content');
      useEffect(() => {
        const clear = (): void => setPhi('');
        window.addEventListener('flashnote:logout', clear);
        return () => window.removeEventListener('flashnote:logout', clear);
      }, []);
      return <p>{phi || 'cleared'}</p>;
    }

    render(
      <>
        <PhiHolder />
        <LogoutButton />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('cleared')).toBeInTheDocument();
    expect(screen.queryByText('SOAP note content')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Signing out...' })).toBeDisabled();
  });

  it('still calls signOut even if clipboard.writeText rejects', async () => {
    mockClipboardWriteText.mockRejectedValueOnce(new Error('Clipboard permission denied'));
    mockSignOut.mockResolvedValue(undefined);

    render(<LogoutButton />);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    await vi.waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledOnce();
    });
  });
});
