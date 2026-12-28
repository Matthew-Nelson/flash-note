import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { redirect, useRouter } from 'next/navigation';
import { createMockSession } from '@/test/factories/session-factory';
import ConfirmFictionalOnlyPage from './page';

const mockGetSession = vi.hoisted(() => vi.fn());
const mockConfirm = vi.hoisted(() => vi.fn<(form: FormData) => Promise<unknown>>());
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/actions/auth', () => ({ confirmFictionalOnlyAction: mockConfirm, logoutAction: vi.fn() }));

const replace = vi.fn();

describe('ConfirmFictionalOnlyPage', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((path): never => { throw new Error(`redirect ${path}`); });
    vi.mocked(useRouter).mockReturnValue({
      push: vi.fn(), replace, back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), forward: vi.fn(), bfcacheId: '',
    });
    mockGetSession.mockResolvedValue(createMockSession({ mustConfirmFictionalOnly: true }));
  });

  it.each([
    ['no session', null, '/login?reason=session_expired'],
    ['an account that has confirmed', createMockSession(), '/dashboard'],
    ['an unverified account', createMockSession({ emailVerified: false, mustConfirmFictionalOnly: true }), '/dashboard'],
  ])('redirects %s', async (_label, session, path) => {
    mockGetSession.mockResolvedValue(session);
    await expect(ConfirmFictionalOnlyPage()).rejects.toThrow(`redirect ${path}`);
  });

  it('needs the box ticked, then continues to the dashboard', async () => {
    mockConfirm.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    render(await ConfirmFictionalOnlyPage());

    expect(screen.getByRole('heading', { level: 1, name: 'One quick thing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Please tick the box to continue.');
    expect(mockConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    expect(mockConfirm.mock.calls[0]?.[0].get('fictionalOnly')).toBe('true');
  });

  it.each([
    ['unauthenticated', 'Your session has ended. Refresh the page to sign in again.'],
    ['rate_limit_exceeded', 'Too many attempts. Please try again later.'],
    ['service_unavailable', "FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes."],
    ['raw server text', 'Something went wrong. Please try again.'],
  ])('shows a curated message for %s', async (error, message) => {
    mockConfirm.mockResolvedValue({ success: false, error });
    const user = userEvent.setup();
    render(await ConfirmFictionalOnlyPage());
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(replace).not.toHaveBeenCalled();
  });

  it('stays usable when the request fails', async () => {
    mockConfirm.mockRejectedValue(new Error('network'));
    const user = userEvent.setup();
    render(await ConfirmFictionalOnlyPage());
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });
});
