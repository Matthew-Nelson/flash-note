import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CheckoutButtons } from './CheckoutButtons';

// --- vi.hoisted mocks ---

const mockCreateCheckoutAction = vi.hoisted(() => vi.fn());
const mockRouterPush = vi.hoisted(() => vi.fn());

const mockSearchParams = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock('@/actions/billing', () => ({
  createCheckoutAction: mockCreateCheckoutAction,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockRouterPush }),
  useSearchParams: () => mockSearchParams,
}));

// Mock window.history.replaceState and window.location.href
const mockReplaceState = vi.fn();
const originalHistory = window.history;
const originalLocation = window.location;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderButtons(overrides: Partial<React.ComponentProps<typeof CheckoutButtons>> = {}) {
  const props: React.ComponentProps<typeof CheckoutButtons> = {
    isAuthenticated: true,
    priceMonthly: 'price_monthly',
    priceAnnual: 'price_annual',
    ...overrides,
  };
  return render(<CheckoutButtons {...props} />);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CheckoutButtons', () => {
  beforeEach(() => {
    mockSearchParams.get.mockReturnValue(null);

    Object.defineProperty(window, 'history', {
      value: { replaceState: mockReplaceState },
      writable: true,
    });
    Object.defineProperty(window, 'location', {
      value: { href: '' },
      writable: true,
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'history', {
      value: originalHistory,
      writable: true,
    });
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
    });
  });

  it('renders Subscribe Now buttons when authenticated', () => {
    renderButtons({ isAuthenticated: true });

    const buttons = screen.getAllByRole('button', { name: /subscribe now/i });
    expect(buttons).toHaveLength(2); // monthly + annual
  });

  it('lists no compliance claim among the plan features', () => {
    const { container } = renderButtons();

    expect(container).not.toHaveTextContent(/HIPAA/i);
  });

  it('renders Start Free Trial buttons when not authenticated', () => {
    renderButtons({ isAuthenticated: false });

    const buttons = screen.getAllByRole('button', { name: /start free trial/i });
    expect(buttons).toHaveLength(2);
  });

  it('shows canceled alert when ?canceled=true URL param is present', () => {
    mockSearchParams.get.mockReturnValue('true');

    renderButtons();

    expect(screen.getByText(/Checkout was canceled/i)).toBeInTheDocument();
  });

  it('strips ?canceled=true from URL via replaceState', () => {
    mockSearchParams.get.mockReturnValue('true');

    renderButtons();

    expect(mockReplaceState).toHaveBeenCalledWith({}, '', '/pricing');
  });

  it('redirects to signup when not authenticated and plan clicked', async () => {
    const user = userEvent.setup();
    renderButtons({ isAuthenticated: false });

    const [monthlyButton] = screen.getAllByRole('button', { name: /start free trial/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    expect(mockRouterPush).toHaveBeenCalledWith('/signup?plan=monthly');
    expect(mockCreateCheckoutAction).not.toHaveBeenCalled();
  });

  it('calls createCheckoutAction with correct priceId on monthly click', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({
      success: true,
      data: { checkoutUrl: 'https://checkout.stripe.com/sess' },
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    const formData = mockCreateCheckoutAction.mock.calls[0]?.[0] as FormData;
    expect(formData.get('priceId')).toBe('price_monthly');
  });

  it('calls createCheckoutAction with annual priceId on annual click', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({
      success: true,
      data: { checkoutUrl: 'https://checkout.stripe.com/sess' },
    });

    renderButtons();

    const buttons = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(buttons[1]); // annual button
    });

    const formData = mockCreateCheckoutAction.mock.calls[0]?.[0] as FormData;
    expect(formData.get('priceId')).toBe('price_annual');
  });

  it('redirects to checkout URL on success', async () => {
    const user = userEvent.setup();
    const checkoutUrl = 'https://checkout.stripe.com/sess123';
    mockCreateCheckoutAction.mockResolvedValue({
      success: true,
      data: { checkoutUrl },
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(window.location.href).toBe(checkoutUrl);
    });
  });

  it('does not redirect when the checkout URL fails redirect validation', async () => {
    // Open-redirect guard: runs the real allowlist (Rule 6), so a server-supplied
    // URL outside it must never become window.location
    const user = userEvent.setup();
    const untrustedUrl = 'https://evil.example.com/steal';
    mockCreateCheckoutAction.mockResolvedValue({
      success: true,
      data: { checkoutUrl: untrustedUrl },
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText('Failed to start checkout. Please try again.')).toBeInTheDocument();
    });
    expect(window.location.href).toBe('');
  });

  it('says the outage is temporary on service_unavailable', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({ success: false, error: 'service_unavailable' });

    renderButtons();
    await user.click(screen.getAllByRole('button', { name: /subscribe now/i })[0]);

    expect(
      await screen.findByText("FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes.")
    ).toBeInTheDocument();
  });

  it('shows error for email_not_verified (Rule 2: curated message)', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({
      success: false,
      error: 'email_not_verified',
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText(/verify your email/i)).toBeInTheDocument();
    });
  });

  it('shows error for subscription_exists (Rule 2: curated message)', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({
      success: false,
      error: 'subscription_exists',
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText('You already have a subscription. Manage it from the dashboard.')).toBeInTheDocument();
    });
  });

  it('shows generic error for unknown billing error (Rule 2: curated message)', async () => {
    const user = userEvent.setup();
    mockCreateCheckoutAction.mockResolvedValue({
      success: false,
      error: 'billing_error',
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText(/Failed to start checkout/i)).toBeInTheDocument();
    });
  });

  it('never renders a raw server message from the action result (Rule 2)', async () => {
    const user = userEvent.setup();
    const rawServerMessage = 'Stripe API key expired for acct_live_123';
    mockCreateCheckoutAction.mockResolvedValue({
      success: false,
      error: rawServerMessage,
    });

    renderButtons();

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText('Failed to start checkout. Please try again.')).toBeInTheDocument();
    });
    expect(screen.queryByText(rawServerMessage)).not.toBeInTheDocument();
  });

  it('shows error when price IDs are not configured', async () => {
    const user = userEvent.setup();

    renderButtons({ priceMonthly: '', priceAnnual: '' });

    const [monthlyButton] = screen.getAllByRole('button', { name: /subscribe now/i });
    await act(async () => {
      await user.click(monthlyButton);
    });

    await waitFor(() => {
      expect(screen.getByText(/Pricing is not configured/i)).toBeInTheDocument();
    });
    // Should NOT call the action if no priceId
    expect(mockCreateCheckoutAction).not.toHaveBeenCalled();
  });
});
