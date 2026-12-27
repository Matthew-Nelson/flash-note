import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useSearchParams, useRouter } from 'next/navigation';
import VerifyEmailPage from './page';

const mockVerifyEmailAction = vi.hoisted(() => vi.fn());

vi.mock('@/actions/auth', () => ({
  verifyEmailAction: mockVerifyEmailAction,
}));

vi.mock('@/components/BetaBadge', () => ({
  BetaBadge: () => <span data-testid="beta-badge">BETA</span>,
}));

const mockPush = vi.fn();

describe('VerifyEmailPage', () => {
  beforeEach(() => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams('token=verify-token') as ReturnType<typeof useSearchParams>
    );
    vi.mocked(useRouter).mockReturnValue({
      push: mockPush,
      replace: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      refresh: vi.fn(),
      prefetch: vi.fn(),
      bfcacheId: '',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should show error when no token provided', async () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams() as ReturnType<typeof useSearchParams>
    );

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Verification Failed')).toBeInTheDocument();
    });
    expect(screen.getByText('No verification token provided')).toBeInTheDocument();
  });

  it('should show verifying state initially', () => {
    mockVerifyEmailAction.mockReturnValue(new Promise(() => {}));
    render(<VerifyEmailPage />);
    expect(screen.getByText('Verifying your email...')).toBeInTheDocument();
  });

  it('should show success after verification', async () => {
    mockVerifyEmailAction.mockResolvedValueOnce({ success: true });

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Email Verified!')).toBeInTheDocument();
    });
    expect(mockVerifyEmailAction).toHaveBeenCalledTimes(1);
    const formData = mockVerifyEmailAction.mock.calls[0][0] as FormData;
    expect(formData.get('token')).toBe('verify-token');
  });

  it('should show already verified state', async () => {
    mockVerifyEmailAction.mockResolvedValueOnce({ success: true, data: { alreadyVerified: true } });

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Already Verified')).toBeInTheDocument();
    });
  });

  it('should show curated error on action failure', async () => {
    mockVerifyEmailAction.mockResolvedValueOnce({ success: false, error: 'invalid_token' });

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Verification Failed')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Invalid or expired verification link. Please request a new one.')
    ).toBeInTheDocument();
  });

  it('should not call the link invalid on service_unavailable', async () => {
    mockVerifyEmailAction.mockResolvedValueOnce({ success: false, error: 'service_unavailable' });

    render(<VerifyEmailPage />);

    expect(await screen.findByText('Email verification is temporarily unavailable. Please open your link again in a few minutes.')).toBeInTheDocument();
    expect(screen.queryByText(/Invalid or expired/)).not.toBeInTheDocument();
  });

  it('should not call the link invalid when rate limited', async () => {
    mockVerifyEmailAction.mockResolvedValueOnce({ success: false, error: 'rate_limit_exceeded' });

    render(<VerifyEmailPage />);

    expect(await screen.findByText('Too many attempts. Please open your link again later.')).toBeInTheDocument();
    expect(screen.queryByText(/Invalid or expired/)).not.toBeInTheDocument();
  });

  it('should show curated error on unexpected exception', async () => {
    mockVerifyEmailAction.mockRejectedValueOnce(new Error('Server error'));

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Verification Failed')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Invalid or expired verification link. Please request a new one.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Server error/)).not.toBeInTheDocument();
  });

  it('should render request new link button on error', async () => {
    mockVerifyEmailAction.mockRejectedValueOnce(new Error('fail'));

    render(<VerifyEmailPage />);
    await waitFor(() => {
      expect(screen.getByText('Request a new verification link')).toBeInTheDocument();
    });
    expect(screen.getByText('Request a new verification link').closest('a')).toHaveAttribute(
      'href',
      '/resend-verification'
    );
  });

  it.each([
    ['successful verification', { success: true }],
    ['already-verified email', { success: true, data: { alreadyVerified: true } }],
  ])('should auto-redirect to dashboard after %s', async (_scenario, result) => {
    vi.useFakeTimers();
    mockVerifyEmailAction.mockResolvedValueOnce(result);

    await act(async () => {
      render(<VerifyEmailPage />);
      await Promise.resolve();
    });
    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1499); });
    expect(mockPush).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(mockPush).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });
});
