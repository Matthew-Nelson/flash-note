import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Footer } from './Footer';

const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

describe('Footer', () => {
  afterEach(() => {
    mockConfig.PILOT_MODE = false;
  });

  it('omits the pricing column in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    render(<Footer />);
    expect(screen.queryByRole('link', { name: 'Pricing' })).not.toBeInTheDocument();
    expect(screen.queryByText('Product')).not.toBeInTheDocument();
  });

  it('renders company name "FlashNote"', () => {
    render(<Footer />);
    // The footer heading (not a link)
    expect(screen.getByText('FlashNote')).toBeInTheDocument();
  });

  it('renders all column headings', () => {
    render(<Footer />);
    expect(screen.getByText('Product')).toBeInTheDocument();
    expect(screen.getByText('Support')).toBeInTheDocument();
    expect(screen.getByText('Legal')).toBeInTheDocument();
  });

  it('renders Pricing link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'Pricing' });
    expect(link).toHaveAttribute('href', '/pricing');
  });

  it('renders Note example link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'Note example' });
    expect(link).toHaveAttribute('href', '/#demo');
  });

  it('renders Contact mailto link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'Contact' });
    expect(link).toHaveAttribute('href', 'mailto:support@flashnote.co');
  });

  it('renders Privacy Policy link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(link).toHaveAttribute('href', '/privacy');
  });

  it('renders Terms of Service link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'Terms of Service' });
    expect(link).toHaveAttribute('href', '/terms');
  });

  it('renders BAA link', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: 'BAA' });
    expect(link).toHaveAttribute('href', '/baa');
  });

  it('omits only the BAA link from the legal column in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    render(<Footer />);
    expect(screen.queryByRole('link', { name: 'BAA' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms of Service' })).toBeInTheDocument();
  });

  it('does not render a Demo link', () => {
    render(<Footer />);
    expect(screen.queryByRole('link', { name: /demo/i })).not.toBeInTheDocument();
  });

  it('renders dynamic copyright year', () => {
    render(<Footer />);
    const year = new Date().getFullYear();
    expect(screen.getByText(`© ${year} FlashNote. All rights reserved.`)).toBeInTheDocument();
  });

  it('footer links have min-h-[44px] for touch target compliance', () => {
    render(<Footer />);
    const pricingLink = screen.getByRole('link', { name: 'Pricing' });
    expect(pricingLink.className).toContain('min-h-[44px]');
    const privacyLink = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(privacyLink.className).toContain('min-h-[44px]');
    const baaLink = screen.getByRole('link', { name: 'BAA' });
    expect(baaLink.className).toContain('min-h-[44px]');
  });
});
