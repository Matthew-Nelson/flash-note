import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import BaaPage, { metadata } from './page';

const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

// The real redirect() throws, so nothing after it renders
const mockRedirect = vi.hoisted(() => vi.fn((url: string): never => { throw new Error(`REDIRECT:${url}`); }));
vi.mock('next/navigation', () => ({ redirect: mockRedirect }));

// Mock MarketingNav
vi.mock('@/components/MarketingNav', () => ({
  MarketingNav: () => <nav data-testid="marketing-nav" />,
}));

// Mock Footer
vi.mock('@/components/Footer', () => ({
  Footer: () => <footer data-testid="footer" />,
}));

describe('BaaPage', () => {
  afterEach(() => {
    mockConfig.PILOT_MODE = false;
  });

  it('redirects to the landing page in pilot mode', () => {
    mockConfig.PILOT_MODE = true;
    expect(() => render(<BaaPage />)).toThrow('REDIRECT:/');
  });

  it('renders without redirecting outside pilot mode', () => {
    render(<BaaPage />);
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(screen.getByRole('main')).toBeInTheDocument();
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

  it('describes the agreement as an unavailable draft', () => {
    expect(metadata.description).toBe(
      'FlashNote Business Associate Agreement. Draft, not yet available.'
    );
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
