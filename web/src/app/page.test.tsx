import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import Home from './page';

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

describe('Home (landing page)', () => {
  afterEach(() => {
    mockConfig.PILOT_MODE = false;
  });

  it.each([false, true])('shows the pricing link only outside pilot mode (pilot=%s)', (pilotMode) => {
    mockConfig.PILOT_MODE = pilotMode;
    render(<Home />);
    expect(screen.getByTestId('marketing-nav')).toHaveAttribute('data-show-pricing', String(!pilotMode));
  });

  it('replaces trial and pricing copy with the pilot terms in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    const { container } = render(<Home />);
    expect(screen.getByRole('link', { name: 'Use Your Invite' })).toHaveAttribute('href', '/signup');
    expect(screen.getByText('Invite-only evaluation. Use fictional cases only.')).toBeInTheDocument();
    expect(container.querySelector('a[href="/pricing"]')).toBeNull();
    expect(container).not.toHaveTextContent(/14 days|free trial|\$29/i);
  });

  it('renders MarketingNav component', () => {
    render(<Home />);
    expect(screen.getByTestId('marketing-nav')).toBeInTheDocument();
  });

  it('renders Footer component', () => {
    render(<Home />);
    expect(screen.getByTestId('footer')).toBeInTheDocument();
  });

  it('renders hero h1 heading', () => {
    render(<Home />);
    expect(
      screen.getByRole('heading', { level: 1, name: /write pt notes in seconds/i })
    ).toBeInTheDocument();
  });

  it('renders "Start Free Trial" CTA link to /signup', () => {
    render(<Home />);
    const links = screen.getAllByRole('link', { name: 'Start Free Trial' });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', '/signup');
  });

  it('renders "See Demo" CTA link to #demo', () => {
    render(<Home />);
    const demoLink = screen.getByRole('link', { name: 'See Demo' });
    expect(demoLink).toHaveAttribute('href', '#demo');
  });

  it('has main#main-content', () => {
    render(<Home />);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('renders "How It Works" section', () => {
    render(<Home />);
    expect(
      screen.getByRole('heading', { level: 2, name: 'How It Works' })
    ).toBeInTheDocument();
  });

  it('renders "See the Difference" section', () => {
    render(<Home />);
    expect(
      screen.getByRole('heading', { level: 2, name: 'See the Difference' })
    ).toBeInTheDocument();
  });

  it('renders pricing preview section', () => {
    render(<Home />);
    expect(
      screen.getByRole('heading', { level: 2, name: 'Simple, Affordable Pricing' })
    ).toBeInTheDocument();
  });

  it('links to the privacy policy alongside the sample note', () => {
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Data privacy' })).toHaveAttribute('href', '/privacy');
  });

  it('links to the business associate agreement', () => {
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Business Associate Agreement' })).toHaveAttribute('href', '/baa');
  });

  it('omits only the business associate agreement link in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    render(<Home />);
    expect(screen.queryByRole('link', { name: 'Business Associate Agreement' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Data privacy' })).toBeInTheDocument();
  });

  it('identifies the clinical audience', () => {
    render(<Home />);
    expect(screen.getByText('Built for Physical Therapists')).toBeInTheDocument();
  });

  it('shows a draft with a specific measurement instead of placeholder testimonials', () => {
    render(<Home />);
    expect(screen.getByRole('figure')).toHaveTextContent('95° to 110°');
    expect(screen.getByRole('figure')).toHaveTextContent('Draft');
    expect(screen.queryByText(/testimonials from beta testers/i)).not.toBeInTheDocument();
  });

  it('hero CTA container has flex-wrap for responsive layout', () => {
    const { container } = render(<Home />);
    // The CTA wrapper should have flex-wrap class
    const ctaWrapper = container.querySelector('.flex.flex-wrap');
    expect(ctaWrapper).toBeInTheDocument();
  });

  it('SOAP labels in "See the Difference" use accent color classes', () => {
    const { container } = render(<Home />);
    expect(container.querySelector('.text-fn-soap-subjective')).toBeInTheDocument();
    expect(container.querySelector('.text-fn-soap-objective')).toBeInTheDocument();
    expect(container.querySelector('.text-fn-soap-assessment')).toBeInTheDocument();
    expect(container.querySelector('.text-fn-soap-plan')).toBeInTheDocument();
  });
});
