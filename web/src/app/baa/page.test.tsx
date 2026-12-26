import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import BaaPage from './page';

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

describe('BaaPage', () => {
  afterEach(() => {
    mockConfig.PILOT_MODE = false;
  });

  it.each([false, true])('shows the pricing link only outside pilot mode (pilot=%s)', (pilotMode) => {
    mockConfig.PILOT_MODE = pilotMode;
    render(<BaaPage />);
    expect(screen.getByTestId('marketing-nav')).toHaveAttribute('data-show-pricing', String(!pilotMode));
  });

  it('renders MarketingNav component', () => {
    render(<BaaPage />);
    expect(screen.getByTestId('marketing-nav')).toBeInTheDocument();
  });

  it('renders Footer component', () => {
    render(<BaaPage />);
    expect(screen.getByTestId('footer')).toBeInTheDocument();
  });

  it('renders page title h1 containing "Business Associate Agreement"', () => {
    render(<BaaPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: /business associate agreement/i })
    ).toBeInTheDocument();
  });

  it('has main#main-content', () => {
    render(<BaaPage />);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('renders "PENDING LEGAL REVIEW" text', () => {
    render(<BaaPage />);
    expect(screen.getByText('PENDING LEGAL REVIEW')).toBeInTheDocument();
  });
});
