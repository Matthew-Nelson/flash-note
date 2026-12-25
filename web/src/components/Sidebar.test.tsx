import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Sidebar } from './Sidebar';

// Mock usePathname
const mockUsePathname = vi.hoisted(() => vi.fn<() => string>());
vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
}));

// JSDOM has no App Router. The browser tests exercise Next's real Link.
vi.mock('next/link', () => ({
  default: ({ href, children, onNavigate, ...props }: React.ComponentProps<'a'> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a {...props} href={href} onClick={event => {
      event.preventDefault();
      onNavigate?.({ preventDefault: () => event.preventDefault() });
    }}>{children}</a>
  ),
}));

// Mock LogoutButton
vi.mock('@/components/auth', () => ({
  LogoutButton: () => <button>Sign out</button>,
}));

const defaultUser = { email: 'therapist@example.com' };

function renderSidebar(
  props: { isOpen?: boolean; onClose?: () => void; user?: { email: string } } = {}
) {
  const { isOpen = false, onClose = vi.fn(), user = defaultUser } = props;
  return render(<Sidebar user={user} isOpen={isOpen} onClose={onClose} />);
}

describe('Sidebar', () => {
  beforeEach(() => {
    mockUsePathname.mockReturnValue('/dashboard');
  });

  it('has aria-label="Main navigation" on nav element', () => {
    renderSidebar();
    // Desktop nav is always rendered
    const navs = screen.getAllByRole('navigation', { name: 'Main navigation' });
    expect(navs.length).toBeGreaterThan(0);
  });

  it('renders FlashNote logo text', () => {
    renderSidebar();
    expect(screen.getAllByText('FlashNote').length).toBeGreaterThan(0);
  });

  it('renders "New Note" CTA link to /dashboard/notes/new', () => {
    renderSidebar();
    const links = screen.getAllByRole('link', { name: /new note/i });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', '/dashboard/notes/new');
  });

  it('renders Dashboard nav item', () => {
    renderSidebar();
    const links = screen.getAllByRole('link', { name: 'Dashboard' });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', '/dashboard');
  });

  it('renders Notes nav item', () => {
    renderSidebar();
    expect(screen.getAllByRole('link', { name: /notes/i }).length).toBeGreaterThan(0);
  });

  it('renders Patients nav item', () => {
    renderSidebar();
    expect(screen.getAllByRole('link', { name: /patients/i }).length).toBeGreaterThan(0);
  });

  it('Patients nav item no longer shows "Soon" badge (Plan 04-02)', () => {
    renderSidebar();
    const links = screen.getAllByRole('link', { name: /patients/i });
    // The accessible name for a link with a child "Soon" badge would include it.
    // Assert no link with accessible name "Patients Soon" exists.
    const matchesSoon = links.filter((l) => /soon/i.test(l.textContent ?? ''));
    expect(matchesSoon).toHaveLength(0);
  });

  it('Notes nav item no longer shows "Soon" badge (Plan 04-03)', () => {
    renderSidebar();
    const links = screen.getAllByRole('link', { name: /notes/i });
    // Filter to the Notes NAV link (href=/dashboard/notes), excluding "New Note" CTA.
    const notesNav = links.filter((l) => l.getAttribute('href') === '/dashboard/notes');
    expect(notesNav.length).toBeGreaterThan(0);
    for (const l of notesNav) {
      expect(/soon/i.test(l.textContent ?? '')).toBe(false);
    }
  });

  it('only Templates retains the "Soon" badge after Plan 04-03', () => {
    renderSidebar();
    const allLinks = screen.getAllByRole('link');
    const soonLinks = allLinks.filter((l) => /soon/i.test(l.textContent ?? ''));
    // Sidebar renders once for desktop + once for mobile drawer = 2 Templates links
    // both retain the badge.
    expect(soonLinks.length).toBeGreaterThan(0);
    for (const link of soonLinks) {
      expect(link.getAttribute('href')).toBe('/dashboard/templates');
    }
  });

  it('Patients nav item sets aria-current when on /dashboard/patients', () => {
    mockUsePathname.mockReturnValue('/dashboard/patients');
    renderSidebar();
    const allLinks = screen.getAllByRole('link');
    const patientsLink = allLinks.find(
      (l) => l.getAttribute('href') === '/dashboard/patients',
    );
    expect(patientsLink).toHaveAttribute('aria-current', 'page');
  });

  it('Patients nav item sets aria-current when on /dashboard/patients/[id]', () => {
    mockUsePathname.mockReturnValue('/dashboard/patients/abc123');
    renderSidebar();
    const allLinks = screen.getAllByRole('link');
    const patientsLink = allLinks.find(
      (l) => l.getAttribute('href') === '/dashboard/patients',
    );
    expect(patientsLink).toHaveAttribute('aria-current', 'page');
  });

  it('renders Templates nav item', () => {
    renderSidebar();
    expect(screen.getAllByRole('link', { name: /templates/i }).length).toBeGreaterThan(0);
  });

  it('renders Settings nav item', () => {
    renderSidebar();
    const links = screen.getAllByRole('link', { name: 'Settings' });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', '/dashboard/settings');
  });

  it('marks Dashboard as active when on /dashboard', () => {
    mockUsePathname.mockReturnValue('/dashboard');
    renderSidebar();
    const dashboardLinks = screen.getAllByRole('link', { name: 'Dashboard' });
    expect(dashboardLinks[0]).toHaveAttribute('aria-current', 'page');
  });

  it('does not mark Dashboard active on /dashboard/notes', () => {
    mockUsePathname.mockReturnValue('/dashboard/notes');
    renderSidebar();
    const dashboardLinks = screen.getAllByRole('link', { name: 'Dashboard' });
    expect(dashboardLinks[0]).not.toHaveAttribute('aria-current', 'page');
  });

  it('marks Notes active when on /dashboard/notes/new', () => {
    mockUsePathname.mockReturnValue('/dashboard/notes/new');
    renderSidebar();
    // Find the Notes link (href=/dashboard/notes)
    const allLinks = screen.getAllByRole('link');
    const notesLink = allLinks.find(
      (l) => l.getAttribute('href') === '/dashboard/notes'
    );
    expect(notesLink).toHaveAttribute('aria-current', 'page');
  });

  it('renders user email in footer', () => {
    renderSidebar({ user: { email: 'jane@clinic.com' } });
    expect(screen.getAllByText('jane@clinic.com').length).toBeGreaterThan(0);
  });

  it('renders initials avatar with first character of email uppercased', () => {
    renderSidebar({ user: { email: 'therapist@example.com' } });
    // "T" from "therapist@..."
    expect(screen.getAllByText('T').length).toBeGreaterThan(0);
  });

  it('renders LogoutButton in user footer area', () => {
    renderSidebar();
    expect(screen.getAllByText('Sign out').length).toBeGreaterThan(0);
  });

  it('renders backdrop when isOpen is true', () => {
    renderSidebar({ isOpen: true });
    const backdrop = document.querySelector('[aria-hidden="true"].fixed.inset-0');
    expect(backdrop).toBeInTheDocument();
  });

  it('does not render backdrop when isOpen is false', () => {
    renderSidebar({ isOpen: false });
    const backdrop = document.querySelector('.fixed.inset-0.z-30');
    expect(backdrop).not.toBeInTheDocument();
  });

  it('calls onClose when backdrop is clicked', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderSidebar({ isOpen: true, onClose });
    const backdrop = document.querySelector('[aria-hidden="true"].fixed.inset-0');
    expect(backdrop).toBeInTheDocument();
    await user.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose on Escape key when open', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderSidebar({ isOpen: true, onClose });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not call onClose on Escape key when closed', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderSidebar({ isOpen: false, onClose });
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('NavItem links have min-h-[44px] for touch target compliance', () => {
    renderSidebar();
    const dashboardLinks = screen.getAllByRole('link', { name: 'Dashboard' });
    expect(dashboardLinks[0].className).toContain('min-h-[44px]');
  });

  it('New Note CTA has min-h-[44px] for touch target compliance', () => {
    renderSidebar();
    const newNoteLinks = screen.getAllByRole('link', { name: /new note/i });
    expect(newNoteLinks[0].className).toContain('min-h-[44px]');
  });

  // Mobile drawer auto-close regression (UAT issue #5) — clicking a nav link
  // inside the mobile drawer fires onClose so the drawer dismisses as the
  // route changes. Desktop nav links do NOT close (desktop has no drawer).
  describe('mobile drawer auto-close', () => {
    function getMobileDrawerLinks(): HTMLElement {
      // The mobile drawer is rendered inside the `.lg:hidden` wrapper with
      // transition-transform; the desktop nav lives in `.hidden.lg:flex`.
      const drawer = document.querySelector(
        '.lg\\:hidden.transition-transform',
      );
      expect(drawer).not.toBeNull();
      return drawer as HTMLElement;
    }

    it('calls onClose when a nav link inside the mobile drawer is clicked', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderSidebar({ isOpen: true, onClose });
      const drawer = getMobileDrawerLinks();
      const patientsLink = drawer.querySelector(
        'a[href="/dashboard/patients"]',
      );
      expect(patientsLink).not.toBeNull();
      await user.click(patientsLink!);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when Dashboard link in mobile drawer is clicked', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderSidebar({ isOpen: true, onClose });
      const drawer = getMobileDrawerLinks();
      const link = drawer.querySelector('a[href="/dashboard"]');
      await user.click(link!);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when Settings link in mobile drawer is clicked', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderSidebar({ isOpen: true, onClose });
      const drawer = getMobileDrawerLinks();
      const link = drawer.querySelector('a[href="/dashboard/settings"]');
      await user.click(link!);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when the New Note CTA in mobile drawer is clicked', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderSidebar({ isOpen: true, onClose });
      const drawer = getMobileDrawerLinks();
      const link = drawer.querySelector('a[href="/dashboard/notes/new"]');
      await user.click(link!);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does NOT call onClose when a DESKTOP nav link is clicked', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderSidebar({ isOpen: false, onClose });
      // Desktop sidebar lives in `.hidden.lg\:flex`; click its Dashboard link.
      const desktop = document.querySelector('.hidden.lg\\:flex');
      expect(desktop).not.toBeNull();
      const link = (desktop as HTMLElement).querySelector(
        'a[href="/dashboard"]',
      );
      await user.click(link!);
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
