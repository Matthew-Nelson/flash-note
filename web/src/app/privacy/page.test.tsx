import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import PrivacyPolicyPage from './page';

const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

// Mock MarketingNav
vi.mock('@/components/MarketingNav', () => ({
  MarketingNav: ({ showDashboardLink, showPricing }: { showDashboardLink?: boolean; showPricing?: boolean }) => (
    <nav data-testid="marketing-nav" data-show-dashboard={showDashboardLink ?? false} data-show-pricing={showPricing} />
  ),
}));

// Mock Footer
vi.mock('@/components/Footer', () => ({
  Footer: () => <footer data-testid="footer" />,
}));

describe('PrivacyPolicyPage', () => {
  afterEach(() => {
    mockConfig.PILOT_MODE = false;
  });

  it.each([false, true])('shows the pricing link only outside pilot mode (pilot=%s)', (pilotMode) => {
    mockConfig.PILOT_MODE = pilotMode;
    render(<PrivacyPolicyPage />);
    expect(screen.getByTestId('marketing-nav')).toHaveAttribute('data-show-pricing', String(!pilotMode));
  });

  it('renders MarketingNav component', () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByTestId('marketing-nav')).toBeInTheDocument();
  });

  it('renders Footer component', () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByTestId('footer')).toBeInTheDocument();
  });

  it('renders page title h1 "Privacy Policy"', () => {
    render(<PrivacyPolicyPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Privacy Policy' })
    ).toBeInTheDocument();
  });

  it('has main#main-content', () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('renders "PENDING LEGAL REVIEW" text', () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByText('PENDING LEGAL REVIEW')).toBeInTheDocument();
  });
});
