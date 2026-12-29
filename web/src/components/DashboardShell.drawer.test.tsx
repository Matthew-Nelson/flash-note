import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDraftGuard } from '@/hooks/use-draft-guard';
import { DashboardShell } from './DashboardShell';
import { TopBar } from './TopBar';

const route = vi.hoisted(() => ({ pathname: '/dashboard' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }));
vi.mock('next/link', () => ({
  default: ({ href, children, onNavigate, ...props }: React.ComponentProps<'a'> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a {...props} href={href} onClick={event => {
      event.preventDefault();
      onNavigate?.({ preventDefault: () => {} });
    }}>{children}</a>
  ),
}));
vi.mock('@/components/auth', () => ({ LogoutButton: () => <button>Sign out</button> }));

let desktop: EventTarget & { matches: boolean };

beforeEach(() => {
  route.pathname = '/dashboard';
  desktop = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', (query: string) => {
    expect(query).toBe('(min-width: 1024px)');
    return desktop;
  });
});

function Draft() {
  useDraftGuard(true);
  return null;
}

function page(main: React.ReactNode = <main id="main-content" tabIndex={-1}>Page</main>) {
  return (
    <DashboardShell user={{ id: 'user-a', email: 'therapist@example.com' }}>
      <TopBar title="Title" />
      {main}
    </DashboardShell>
  );
}

async function openDrawer() {
  const user = userEvent.setup();
  const view = render(page());
  const menu = screen.getByRole('button', { name: 'Open navigation menu' });
  await user.click(menu);
  const drawer = screen.getByRole('dialog', { name: 'Navigation menu' });
  return { user, view, menu, drawer };
}

const column = () => screen.getByRole('main').parentElement!;

function expectReleased() {
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(column()).not.toHaveAttribute('inert');
  expect(document.body.style.overflow).toBe('');
}

describe('mobile navigation drawer', () => {
  it('moves focus into a modal dialog and takes the page out of reach', async () => {
    const { drawer } = await openDrawer();
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(within(drawer).getByRole('button', { name: 'Close navigation menu' })).toHaveFocus();
    expect(column()).toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('hidden');
  });

  it.each([
    ['the close button', (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole('button', { name: 'Close navigation menu' }))],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['the backdrop', (user: ReturnType<typeof userEvent.setup>) =>
      user.click(document.querySelector('.fixed.inset-0')!)],
  ])('returns focus to the menu button after closing with %s', async (_, dismiss) => {
    const { user, menu } = await openDrawer();
    await dismiss(user);
    expect(menu).toHaveFocus();
    expectReleased();
  });

  it('keeps Tab inside the drawer', async () => {
    const { user, drawer } = await openDrawer();
    const first = within(drawer).getByRole('button', { name: 'Close navigation menu' });
    const last = within(drawer).getByRole('button', { name: 'Sign out' });
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
  });

  it('keeps Shift+Tab inside after a click on an empty part of the drawer', async () => {
    const { user, drawer } = await openDrawer();
    await user.click(within(drawer).getByText('FlashNote'));
    expect(document.body).toHaveFocus();

    await user.tab({ shift: true });
    expect(within(drawer).getByRole('button', { name: 'Sign out' })).toHaveFocus();
  });

  it('focuses the main content of the next page, waiting out its loading fallback', async () => {
    const { user, view, drawer } = await openDrawer();
    await user.click(within(drawer).getByRole('link', { name: 'Notes' }));
    expect(screen.getByRole('main')).not.toHaveFocus();

    route.pathname = '/dashboard/notes';
    view.rerender(page(<main key="loading" id="main-content" tabIndex={-1} aria-busy="true">Loading</main>));
    expect(screen.getByRole('main')).not.toHaveFocus();

    view.rerender(page(<main key="notes" id="main-content" tabIndex={-1}>Notes list</main>));
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
    expectReleased();
  });

  it('focuses the main content when the link leads to the current page', async () => {
    const { user, drawer } = await openDrawer();
    await user.click(within(drawer).getByRole('link', { name: 'Dashboard' }));
    expect(screen.getByRole('main')).toHaveFocus();
    expectReleased();
  });

  it('stays open and usable when leaving a draft is cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const user = userEvent.setup();
    render(page(<main id="main-content" tabIndex={-1}><Draft /></main>));
    const menu = screen.getByRole('button', { name: 'Open navigation menu' });
    await user.click(menu);
    const link = within(screen.getByRole('dialog')).getByRole('link', { name: 'Notes' });
    await user.click(link);

    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(link).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(menu).toHaveFocus();
    expectReleased();
  });

  it('closes when the window reaches the desktop width', async () => {
    await openDrawer();
    act(() => {
      desktop.matches = true;
      desktop.dispatchEvent(new Event('change'));
    });
    expect(screen.getByRole('main')).toHaveFocus();
    expectReleased();
  });

  it('releases the scroll lock if the shell unmounts while open', async () => {
    const { view } = await openDrawer();
    view.unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
