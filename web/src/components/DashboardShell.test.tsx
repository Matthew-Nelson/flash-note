import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DashboardShell, useSidebar } from './DashboardShell';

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

  it('renders children', () => {
    render(
      <DashboardShell user={{ email: 'test@example.com' }}>
        <div>Child content</div>
      </DashboardShell>
    );
    expect(screen.getByText('Child content')).toBeInTheDocument();
  });

  it('renders Sidebar with user email', () => {
    render(
      <DashboardShell user={{ email: 'jane@clinic.com' }}>
        <div>content</div>
      </DashboardShell>
    );
    const sidebar = screen.getByTestId('sidebar');
    expect(sidebar).toHaveAttribute('data-email', 'jane@clinic.com');
  });

  it('provides SidebarContext — children can read openSidebar', () => {
    render(
      <DashboardShell user={{ email: 'test@example.com' }}>
        <ContextReader />
      </DashboardShell>
    );
    expect(screen.getByTestId('open-btn')).toBeInTheDocument();
  });

  it('openSidebar sets sidebar to open state', async () => {
    const user = userEvent.setup();
    render(
      <DashboardShell user={{ email: 'test@example.com' }}>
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
      <DashboardShell user={{ email: 'test@example.com' }}>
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
