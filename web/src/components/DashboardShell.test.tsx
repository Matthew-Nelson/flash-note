import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { useRef, useTransition } from 'react';
import { signOut } from '@/lib/sign-out';
import { DashboardShell, useSidebar } from './DashboardShell';

const elsewhere = vi.hoisted(() => ({ signedOut: () => {}, otherUser: () => {}, userId: '' }));
vi.mock('@/lib/sign-out', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/sign-out')>(),
  followSignOutElsewhere: (clear: () => void) => {
    elsewhere.signedOut = clear;
    return () => {};
  },
}));
vi.mock('@/lib/sign-in', () => ({
  followOtherUserSignIn: (userId: string, clear: () => void) => {
    elsewhere.userId = userId;
    elsewhere.otherUser = clear;
    return () => {};
  },
}));

// Mock Sidebar to isolate DashboardShell tests
vi.mock('./Sidebar', () => ({
  Sidebar: ({
    user,
    isOpen,
    onClose,
  }: {
    user: { email: string };
    isOpen: boolean;
    onClose: () => void;
  }) => (
    <div
      role="button"
      tabIndex={0}
      data-testid="sidebar"
      data-email={user.email}
      data-open={isOpen}
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onClose();
      }}
    />
  ),
}));

// A child component that reads the sidebar context
function ContextReader() {
  const { openSidebar } = useSidebar();
  return (
    <button data-testid="open-btn" onClick={event => openSidebar(event.currentTarget)}>
      Open
    </button>
  );
}

describe('DashboardShell', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => new EventTarget());
  });

  it.each([
    ['a sign-out', () => elsewhere.signedOut(), /You signed out in another window/],
    ['another user signing in', () => elsewhere.otherUser(), /Another account signed in/],
  ])('shows nothing about patients by the time it answers %s in another window', (_what, happen, message) => {
    const clearDraft = vi.fn();
    function Note() {
      usePhiCleanup(useRef(clearDraft));
      return <p>Saved note for Fictional Patient</p>; // As the server sent it, so no cleanup removes it
    }
    const { container } = render(<DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}><Note /></DashboardShell>);
    expect(elsewhere.userId).toBe('user-a');
    const announcer = container.querySelector('[aria-live="polite"]');
    expect(announcer).toBeEmptyDOMElement();

    act(() => {
      happen();
      expect(screen.queryByText(/Fictional Patient/)).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Signed out' })).toBeInTheDocument();
      expect(screen.getByRole('main')).toHaveTextContent(message);
      expect(announcer).toHaveTextContent(message); // The same node, or it would not be read out
    });
    expect(clearDraft).toHaveBeenCalledOnce();
  });

  it('hides the page while this window signs out, and brings it back if that fails', async () => {
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => answer.promise);
    // The buttons call signOut in a transition, which holds back ordinary state updates
    function SignOut() {
      const [, startTransition] = useTransition();
      return <button onClick={() => startTransition(() => signOut(Promise.resolve(true)).catch(() => {}))}>Leave</button>;
    }
    const { container } = render(
      <DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}>
        <main id="main-content">
          <h1>Fictional Patient</h1>
          <SignOut />
        </main>
      </DashboardShell>,
    );
    const announcer = container.querySelector('[aria-live="polite"]');
    expect(announcer).toBeEmptyDOMElement();

    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.queryByRole('heading', { name: 'Fictional Patient' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Signing out…' })).toBeInTheDocument();
    // What the skip link goes to
    expect(document.getElementById('main-content')).toBe(screen.getByRole('main'));
    expect(announcer).toHaveTextContent('Signing out…');
    expect(announcer).toBeVisible();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();

    answer.resolve(new Response(null, { status: 500 }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Fictional Patient' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Signing out…' })).not.toBeInTheDocument();
    expect(announcer).toBeEmptyDOMElement();
  });

  it('renders children', () => {
    render(
      <DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}>
        <div>Child content</div>
      </DashboardShell>
    );
    expect(screen.getByText('Child content')).toBeInTheDocument();
  });

  it('renders Sidebar with user email', () => {
    render(
      <DashboardShell user={{ id: 'user-a', email: 'jane@clinic.com' }}>
        <div>content</div>
      </DashboardShell>
    );
    const sidebar = screen.getByTestId('sidebar');
    expect(sidebar).toHaveAttribute('data-email', 'jane@clinic.com');
  });

  it('provides SidebarContext — children can read openSidebar', () => {
    render(
      <DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}>
        <ContextReader />
      </DashboardShell>
    );
    expect(screen.getByTestId('open-btn')).toBeInTheDocument();
  });

  it('openSidebar sets sidebar to open state', async () => {
    const user = userEvent.setup();
    render(
      <DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}>
        <ContextReader />
      </DashboardShell>
    );

    const sidebar = screen.getByTestId('sidebar');
    expect(sidebar).toHaveAttribute('data-open', 'false');

    await user.click(screen.getByTestId('open-btn'));

    expect(sidebar).toHaveAttribute('data-open', 'true');
  });

  it('onClose sets sidebar to closed state', async () => {
    const user = userEvent.setup();
    render(
      <DashboardShell user={{ id: 'user-a', email: 'test@example.com' }}>
        <ContextReader />
      </DashboardShell>
    );

    const sidebar = screen.getByTestId('sidebar');
    // First open
    await user.click(screen.getByTestId('open-btn'));
    expect(sidebar).toHaveAttribute('data-open', 'true');

    // Close via sidebar's onClick (which calls onClose)
    await user.click(sidebar);
    expect(sidebar).toHaveAttribute('data-open', 'false');
  });
});
