import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRouter } from 'next/navigation';
import SignupPage from './page';
import { registerAction } from '@/actions/auth';
import type { ActionResult } from '@/lib/types/actions';
import type { SanitizedUser } from '@/server/services/auth';

const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

vi.mock('@/actions/auth', () => ({
  registerAction: vi.fn(),
  requestPasswordResetAction: vi.fn(),
}));

const announceSignIn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sign-in', () => ({ announceSignIn }));

const mockPush = vi.fn();

const REQUEST_ACCESS_HREF =
  'mailto:support@flashnote.co?subject=FlashNote%20pilot%20access%20request&body=Name%3A%0D%0AA%20little%20about%20me%3A%0D%0AWhat%20I%20would%20like%20to%20try%3A%0D%0A%0D%0APlease%20do%20not%20include%20any%20patient%20information%20in%20this%20email.';

const REQUEST_ACCESS_TEXT =
  'No invite yet? Request access, or email support@flashnote.co and tell us who you are and what you\'d like to try. Please don\'t include patient information.';

describe('SignupPage', () => {
  it.each([
    [false, 'Start your 14-day free trial'],
    [true, 'Use your invited email address and code for 7 days of pilot access'],
  ])('describes the access a new account gets (pilot=%s)', (pilotMode, subtitle) => {
    mockConfig.PILOT_MODE = pilotMode;
    render(<SignupPage />);
    expect(screen.getByText(subtitle)).toBeInTheDocument();
    mockConfig.PILOT_MODE = false;
  });

  beforeEach(() => {
    vi.mocked(useRouter).mockReturnValue({
      push: mockPush,
      replace: vi.fn(),
      back: vi.fn(),
      refresh: vi.fn(),
      prefetch: vi.fn(),
      forward: vi.fn(),
      bfcacheId: '',
    });
  });

  const fillForm = async (
    user: ReturnType<typeof userEvent.setup>,
    overrides: { email?: string; password?: string; confirmPassword?: string; skipLegal?: boolean } = {},
  ) => {
    const {
      email = 'test@example.com',
      password = 'Password1',
      confirmPassword = 'Password1',
      skipLegal = false,
    } = overrides;

    await user.type(screen.getByLabelText('Email address'), email);
    await user.type(screen.getByLabelText('Password'), password);
    await user.type(screen.getByLabelText('Confirm Password'), confirmPassword);
    if (!skipLegal) {
      await user.click(screen.getByRole('checkbox'));
    }
  };

  it('renders form elements', () => {
    render(<SignupPage />);

    expect(screen.getByLabelText('Email address')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByLabelText('Confirm Password')).toBeInTheDocument();
    expect(screen.getByLabelText('Invite Code')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
  });

  it('validates empty fields client-side and does not call registerAction', async () => {
    const user = userEvent.setup();
    render(<SignupPage />);

    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(registerAction).not.toHaveBeenCalled();
  });

  it('calls registerAction with the submitted fields and redirects to /check-email on success', async () => {
    const successResult: ActionResult<{ user: SanitizedUser }> = {
      success: true,
      data: {
        user: {
          id: '123',
          email: 'test@example.com',
          subscriptionStatus: 'trialing',
          trialEndsAt: new Date(),
          emailVerified: false,
          organizationId: null,
        },
      },
    };
    vi.mocked(registerAction).mockResolvedValueOnce(successResult);

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/check-email');
    });
    expect(announceSignIn).toHaveBeenCalledExactlyOnceWith('123');
    expect(registerAction).toHaveBeenCalledTimes(1);
    const formData = vi.mocked(registerAction).mock.calls[0][0];
    expect(formData.get('email')).toBe('test@example.com');
    expect(formData.get('password')).toBe('Password1');
    expect(formData.get('confirmPassword')).toBe('Password1');
    expect(formData.get('acceptedLegalTerms')).toBe('true');
    expect(formData.has('inviteCode')).toBe(false);
  });

  it('shows curated error for registration_failed', async () => {
    vi.mocked(registerAction).mockResolvedValueOnce({
      success: false,
      error: 'registration_failed',
    });

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByText('Registration could not be completed. Please try again or sign in.')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows curated error for invalid_invite_code', async () => {
    vi.mocked(registerAction).mockResolvedValueOnce({
      success: false,
      error: 'invalid_invite_code',
    });

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByText('This invite code is invalid or has expired.')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows curated error for rate_limit_exceeded', async () => {
    vi.mocked(registerAction).mockResolvedValueOnce({
      success: false,
      error: 'rate_limit_exceeded',
    });

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByText('Too many attempts. Please try again later.')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows curated error for service_unavailable', async () => {
    vi.mocked(registerAction).mockResolvedValueOnce({ success: false, error: 'service_unavailable' });
    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Registration is temporarily unavailable. Please try again in a few minutes.')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows generic error for an unknown error code and never renders the raw server message', async () => {
    // Rule 2: a server string that is not a known code must not reach the UI
    const rawServerMessage = 'Unique constraint violation on users.email';
    vi.mocked(registerAction).mockResolvedValueOnce({
      success: false,
      // @ts-expect-error Simulate a response that violates the action contract.
      error: rawServerMessage,
    });

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByText('Something went wrong. Please try again.')).toBeInTheDocument();
    });
    expect(screen.queryByText(rawServerMessage)).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows generic error on unexpected exception without rendering the thrown message', async () => {
    vi.mocked(registerAction).mockRejectedValueOnce(new Error('network failure'));

    const user = userEvent.setup();
    render(<SignupPage />);

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeInTheDocument();
    });
    expect(screen.queryByText(/network failure/)).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('asks a pilot tester only to confirm fictional patients, and blocks signup until they do', async () => {
    mockConfig.PILOT_MODE = true;
    vi.mocked(registerAction).mockResolvedValueOnce({ success: false, error: 'registration_failed' });
    const user = userEvent.setup();
    render(<SignupPage />);
    mockConfig.PILOT_MODE = false;

    const checkbox = screen.getByRole('checkbox', {
      name: 'I’ll use fictional patients during the pilot. FlashNote isn’t ready for real patient information yet.',
    });
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeRequired();
    expect(screen.queryByText(/Business Associate Agreement|Terms of Service|Privacy Policy/)).not.toBeInTheDocument();

    await fillForm(user, { skipLegal: true });
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Please confirm that you’ll use fictional patients')).toBeInTheDocument();
    expect(checkbox).toHaveAttribute('aria-invalid', 'true');
    expect(registerAction).not.toHaveBeenCalled();

    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(registerAction).toHaveBeenCalledTimes(1));
    const formData = vi.mocked(registerAction).mock.calls[0][0];
    expect(formData.get('fictionalOnly')).toBe('true');
    expect(formData.has('acceptedLegalTerms')).toBe(false);
  });

  it('keeps the legal agreement outside pilot mode', () => {
    render(<SignupPage />);
    expect(screen.getByRole('checkbox', {
      name: /^I agree to the Business Associate Agreement\s?, Terms of Service\s?, and Privacy Policy$/,
    })).not.toBeChecked();
    expect(screen.queryByText(/fictional/i)).not.toBeInTheDocument();
  });

  it('offers a visitor without an invite a way to ask for one, below the form, in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    render(<SignupPage />);
    mockConfig.PILOT_MODE = false;

    const link = screen.getByRole('link', { name: 'Request access' });
    expect(link).toHaveAttribute('href', REQUEST_ACCESS_HREF);
    expect(link.closest('p')?.textContent).toBe(REQUEST_ACCESS_TEXT);
    const submit = screen.getByRole('button', { name: 'Create account' });
    expect(submit.compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('offers no access request outside pilot mode', () => {
    const { container } = render(<SignupPage />);
    expect(screen.queryByRole('link', { name: 'Request access' })).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('support@flashnote.co');
  });

  it('renders "Already have an account? Sign in" link pointing to /login', () => {
    render(<SignupPage />);

    const link = screen.getByText('Already have an account? Sign in');
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/login');
  });
});
