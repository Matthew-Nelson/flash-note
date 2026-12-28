import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import type { SessionData } from '@/server/types';
import { createMockPatient } from '@/test/factories/patient-factory';
import { createMockSession } from '@/test/factories/session-factory';

// Mocks
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

const mockFindPatientsByScope =
  vi.fn<
    (
      scope: unknown,
      input?: unknown,
    ) => Promise<{ patients: unknown[]; total: number }>
  >();
vi.mock('@/server/dal', () => ({
  findPatientsByScope: (
    scope: unknown,
    input?: unknown,
  ): Promise<{ patients: unknown[]; total: number }> =>
    mockFindPatientsByScope(scope, input),
}));

vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title }: { title: string }) => (
    <header data-testid="top-bar">
      <h1>{title}</h1>
    </header>
  ),
}));

// The real SearchPatients and PatientRow are Client Components; avoid Next's
// client-only runtime in a Server Component test by swapping them for stubs.
// The unsearched list (the Suspense boundary) is rendered only on request: most
// tests would otherwise suspend on the async PatientsTable.
const search = vi.hoisted(() => ({ showList: false }));
vi.mock('@/components/patients/SearchPatients', () => ({
  SearchPatients: ({ toolbar, children }: { toolbar: React.ReactNode; children: React.ReactNode }) => (
    <div data-testid="search-patients">
      {toolbar}
      {search.showList && children}
    </div>
  ),
}));
const patientRowProps = vi.hoisted(() => vi.fn());
vi.mock('@/components/patients/PatientRow', () => ({
  PatientRow: ({ patient }: { patient: { id: string; firstName: string; lastName: string } }) => {
    patientRowProps(patient);
    return (
      <tr data-testid={`patient-row-${patient.id}`}>
        <td>
          {patient.firstName} {patient.lastName}
        </td>
      </tr>
    );
  },
}));

import PatientsPage, { PatientsTable } from './page';

function session(overrides: Partial<SessionData> = {}): SessionData {
  return createMockSession({ userId: 'user-1', ...overrides });
}

describe('PatientsPage', () => {
  beforeEach(() => {
    search.showList = false;
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
    mockFindPatientsByScope.mockResolvedValue({ patients: [], total: 0 });
  });

  it('redirects to /login when unauthenticated (Rule 8)', async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(
      PatientsPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindPatientsByScope).not.toHaveBeenCalled();
  });

  it('renders <main id="main-content"> (Rule 14)', async () => {
    mockGetSession.mockResolvedValue(session());
    render(await PatientsPage({ searchParams: Promise.resolve({}) }));
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
  });

  // SearchPatients is remounted on every page render, and a region inserted
  // along with its text announces nothing.
  it('announces the list loading in a status region outside the search box', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientsByScope.mockReturnValue(new Promise(() => {}));
    search.showList = true;
    const page = await PatientsPage({ searchParams: Promise.resolve({ page: '2' }) });
    await act(() => Promise.resolve(render(page)));

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading patients');
    expect(screen.getByTestId('search-patients')).not.toContainElement(status);
  });

  it('keeps the add action in the toolbar across search states', async () => {
    mockGetSession.mockResolvedValue(session());
    render(await PatientsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole('link', { name: /add patient/i })).toHaveAttribute(
      'href',
      '/dashboard/patients/new',
    );
  });

  it('renders exactly one <h1> with "Patients"', async () => {
    mockGetSession.mockResolvedValue(session());
    render(await PatientsPage({ searchParams: Promise.resolve({}) }));
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('Patients');
  });

  // Regression: Next.js resolves ?page=2&page=7 to string[]. The proxy strips
  // ?q= from old links; if one still arrives it must not search or be echoed.
  it('ignores a q param and tolerates repeated params', async () => {
    mockGetSession.mockResolvedValue(session());
    const { container } = render(
      await PatientsPage({
        searchParams: Promise.resolve({ q: ['doe', 'smith'], page: ['2', '7'] }),
      }),
    );
    expect(screen.getByTestId('search-patients')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('doe');
  });
});

// PatientsTable owns the DB call (it's the async Suspense child in page.tsx).
// These assertions target that component directly, since RTL would render the
// Suspense fallback rather than awaiting the inner async component.
describe('PatientsTable', () => {
  beforeEach(() => {
    mockFindPatientsByScope.mockResolvedValue({ patients: [], total: 0 });
  });

  it('calls DAL with user scope', async () => {
    await PatientsTable({ userId: 'abc', page: 1 });
    expect(mockFindPatientsByScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'abc' },
      expect.objectContaining({ limit: 50, offset: 0 }),
    );
  });

  it('renders empty state when no patients AND no search query', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({ patients: [], total: 0 });
    render(await PatientsTable({ userId: 'u', page: 1 }));
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'No patients yet',
    );
    expect(
      screen.getByText(/Create your first patient/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /add patient/i })).not.toBeInTheDocument();
  });

  // PatientRow is a Client Component, so its props are sent to the browser.
  it('sends rows without contact details or context', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({
      patients: [createMockPatient({ id: 'p1', phone: '555-0100', context: 'private context' })],
      total: 1,
    });
    render(await PatientsTable({ userId: 'u', page: 1 }));
    const [props] = patientRowProps.mock.calls[0] as [object];
    expect(props).not.toHaveProperty('phone');
    expect(props).not.toHaveProperty('context');
  });

  it('page links carry only the page number', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({ patients: [createMockPatient()], total: 125 });
    render(await PatientsTable({ userId: 'u', page: 2 }));
    expect(screen.getByRole('link', { name: 'Previous' })).toHaveAttribute('href', '/dashboard/patients?page=1');
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute('href', '/dashboard/patients?page=3');
  });

  // aria-disabled on a link leaves it focusable, and Enter follows its href.
  it.each([
    [1, 'Previous'],
    [3, 'Next'],
  ])('on page %i of 3 shows %s as disabled text, not a link', async (page, name) => {
    mockFindPatientsByScope.mockResolvedValueOnce({ patients: [createMockPatient()], total: 125 });
    render(await PatientsTable({ userId: 'u', page }));
    expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    const text = screen.getByText(name);
    expect(text).toHaveAttribute('aria-disabled', 'true');
    expect(text.closest('a, button, [tabindex]:not(main)')).toBeNull();
  });

  it('renders PatientRow for each patient', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({
      patients: [
        createMockPatient({ id: 'p1', firstName: 'Jane', lastName: 'Doe' }),
        createMockPatient({ id: 'p2', firstName: 'John', lastName: 'Smith' }),
      ],
      total: 2,
    });
    render(await PatientsTable({ userId: 'u', page: 1 }));
    expect(screen.getByTestId('patient-row-p1')).toBeInTheDocument();
    expect(screen.getByTestId('patient-row-p2')).toBeInTheDocument();
  });

  it('pagination renders when total > PAGE_SIZE', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({
      patients: Array.from({ length: 50 }, (_, i) =>
        createMockPatient({
          id: `p${i}`,
          firstName: `First${i}`,
          lastName: `Last${i}`,
        }),
      ),
      total: 125,
    });
    render(await PatientsTable({ userId: 'u', page: 2 }));
    expect(
      screen.getByRole('navigation', { name: /pagination/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
  });

  it('no pagination when total fits on one page', async () => {
    mockFindPatientsByScope.mockResolvedValueOnce({
      patients: [
        createMockPatient({ id: 'p1', firstName: 'Jane', lastName: 'Doe' }),
      ],
      total: 1,
    });
    render(await PatientsTable({ userId: 'u', page: 1 }));
    expect(
      screen.queryByRole('navigation', { name: /pagination/i }),
    ).not.toBeInTheDocument();
  });

  it('page offset is computed from the page prop', async () => {
    await PatientsTable({ userId: 'u', page: 3 });
    expect(mockFindPatientsByScope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 50, offset: 100 }),
    );
  });
});

describe('PatientsTable past the last page', () => {
  it.each([
    [99, 125, '/dashboard/patients?page=3'],
    [2, 0, '/dashboard/patients?page=1'],
  ])('redirects page %i of a list of %i', async (page, total, href) => {
    mockFindPatientsByScope.mockResolvedValueOnce({ patients: [], total });
    await PatientsTable({ userId: 'u', page });
    expect(redirect).toHaveBeenCalledWith(href);
  });

  it.each([
    [1, 0],
    [3, 125],
  ])('stays on page %i of a list of %i', async (page, total) => {
    mockFindPatientsByScope.mockResolvedValueOnce({ patients: [], total });
    await PatientsTable({ userId: 'u', page });
    expect(redirect).not.toHaveBeenCalled();
  });
});
