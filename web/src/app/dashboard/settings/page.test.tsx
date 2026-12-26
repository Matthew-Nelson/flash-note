import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import SettingsPage from './page';
import type { SessionData } from '@/server/types';
import { createMockSession } from '@/test/factories/session-factory';

const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

// Mock getSession
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

// Plan 04-03 Task 4c: settings page loads SOAP template with user style overlay
const mockFindTemplateWithUserStyle =
  vi.fn<(id: string, userId: string) => Promise<unknown>>();
vi.mock('@/server/dal', () => ({
  findTemplateWithUserStyle: (id: string, userId: string): Promise<unknown> =>
    mockFindTemplateWithUserStyle(id, userId),
}));

vi.mock('./NoteStylePreferencesSection', () => ({
  NoteStylePreferencesSection: () => <div data-testid="style-prefs-section" />,
}));

// Mock client components
vi.mock('@/components/auth', () => ({
  PasswordResetSection: ({ email }: { email: string }) => (
    <div data-testid="password-reset-section">Reset for {email}</div>
  ),
}));

vi.mock('./DeleteAccountSection', () => ({
  DeleteAccountSection: () => <div data-testid="delete-account-section">Delete Account</div>,
}));

// Mock UI components
vi.mock('@/components/ui', () => ({
  Card: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div data-testid="card" className={className}>{children}</div>
  ),
  CardContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Mock TopBar (Client Component)
vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title, backHref }: { title: string; backHref?: string }) => (
    <header data-testid="top-bar" data-back-href={backHref}>
      <h1>{title}</h1>
    </header>
  ),
}));

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
    mockFindTemplateWithUserStyle.mockResolvedValue({
      id: '00000000-0000-0000-0000-000000000001',
      sections: [
        {
          id: '00000000-0000-0000-0000-000000000011',
          templateId: '00000000-0000-0000-0000-000000000001',
          title: 'Subjective',
          sortOrder: 1,
          verbosity: 'concise',
          styling: 'paragraph',
          promptInstructions: '…',
          includeInCopyAll: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
  });

  it.each([false, true])('shows subscription status only outside pilot mode (pilot=%s)', async (pilotMode) => {
    mockConfig.PILOT_MODE = pilotMode;
    mockGetSession.mockResolvedValue(createMockSession({ subscriptionStatus: 'trialing' }));
    render(await SettingsPage());
    expect(screen.queryAllByText('Subscription')).toHaveLength(pilotMode ? 0 : 1);
    expect(screen.queryAllByText('trialing')).toHaveLength(pilotMode ? 0 : 1);
    mockConfig.PILOT_MODE = false;
  });

  it('renders NoteStylePreferencesSection (Plan 04-03)', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await SettingsPage());
    expect(screen.getByTestId('style-prefs-section')).toBeInTheDocument();
  });

  it('calls findTemplateWithUserStyle with SOAP_TEMPLATE_ID and session.userId', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    await SettingsPage();
    expect(mockFindTemplateWithUserStyle).toHaveBeenCalledWith(
      '00000000-0000-0000-0000-000000000001',
      'user-uuid',
    );
  });

  it('redirects to /login?reason=session_expired when getSession() returns null', async () => {
    mockGetSession.mockResolvedValue(null);

    await expect(SettingsPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindTemplateWithUserStyle).not.toHaveBeenCalled();
  });

  it('renders TopBar with title "Account Settings" and backHref "/dashboard"', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    render(await SettingsPage());

    const topBar = screen.getByTestId('top-bar');
    expect(topBar).toBeInTheDocument();
    expect(topBar).toHaveAttribute('data-back-href', '/dashboard');
    expect(screen.getByRole('heading', { level: 1, name: 'Account Settings' })).toBeInTheDocument();
  });

  it('renders user email in account info', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ email: 'jane@clinic.com' }));

    render(await SettingsPage());

    expect(screen.getByText('jane@clinic.com')).toBeInTheDocument();
  });

  it('renders "Verified" when emailVerified is true', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ emailVerified: true }));

    render(await SettingsPage());

    expect(screen.getByText('Verified')).toBeInTheDocument();
  });

  it('renders "Not verified" when emailVerified is false', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ emailVerified: false }));

    render(await SettingsPage());

    expect(screen.getByText('Not verified')).toBeInTheDocument();
  });

  it('renders subscription status', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ subscriptionStatus: 'trialing' }));

    render(await SettingsPage());

    expect(screen.getByText('trialing')).toBeInTheDocument();
  });

  it('renders password reset section with email prop', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ email: 'test@clinic.com' }));

    render(await SettingsPage());

    expect(screen.getByTestId('password-reset-section')).toHaveTextContent('Reset for test@clinic.com');
  });

  it('renders delete account section', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    render(await SettingsPage());

    expect(screen.getByTestId('delete-account-section')).toBeInTheDocument();
  });

  it('does not render breadcrumb navigation', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    render(await SettingsPage());

    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
  });

  it('does not render "Back to Dashboard" link', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    render(await SettingsPage());

    expect(screen.queryByText(/Back to Dashboard/)).not.toBeInTheDocument();
  });

  it('renders main#main-content', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    render(await SettingsPage());

    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });
});
