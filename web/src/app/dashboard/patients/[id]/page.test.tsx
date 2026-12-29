import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SessionData } from '@/server/types';
import { AuditAction } from '@/server/types';
import { createMockPatient } from '@/test/factories/patient-factory';
import { createMockSession } from '@/test/factories/session-factory';

// Extend the global next/navigation mock (setup.ts) with `notFound`.
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  })),
  usePathname: vi.fn(() => '/'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

import { redirect, notFound } from 'next/navigation';

// Mocks
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

const mockFindPatientById = vi.fn<(scope: unknown, id: string) => Promise<unknown>>();
const mockFindClinicalNotesByScope = vi.fn<
  (scope: unknown, filters: unknown) => Promise<{ notes: unknown[]; total: number }>
>();
vi.mock('@/server/dal', () => ({
  findPatientById: (scope: unknown, id: string): Promise<unknown> =>
    mockFindPatientById(scope, id),
  findClinicalNotesByScope: (
    scope: unknown,
    filters: unknown,
  ): Promise<{ notes: unknown[]; total: number }> =>
    mockFindClinicalNotesByScope(scope, filters),
}));

const mockAuditLog = vi.hoisted(() =>
  vi.fn<
    (entry: {
      userId: string;
      action: string;
      status: string;
      metadata?: Record<string, unknown>;
    }) => Promise<void>
  >(),
);
vi.mock('@/server/services/audit', () => ({
  auditService: {
    log: mockAuditLog,
    logWithClient: vi.fn(),
  },
}));

const mockAuditAccessDenied = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/audit-access-denied', () => ({ auditAccessDenied: mockAuditAccessDenied }));

const mockLimitRecordViews = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/limit-record-views', () => ({ limitRecordViews: mockLimitRecordViews }));

vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: () =>
    Promise.resolve({ ipAddress: '1.1.1.1', userAgent: 'ua' }),
}));

vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title }: { title: string }) => (
    <header data-testid="top-bar">{title}</header>
  ),
}));

vi.mock('@/components/patients', () => ({
  ClientPatientDetail: ({
    patient,
    children,
  }: {
    patient: { firstName: string; lastName: string };
    children: React.ReactNode;
  }) => (
    <div
      data-testid="client-patient-detail"
      data-patient={`${patient.firstName} ${patient.lastName}`}
    >
      {children}
    </div>
  ),
  PatientInfoCard: ({ patient }: { patient: { id: string } }) => (
    <div data-testid={`info-${patient.id}`} />
  ),
  PatientContextField: ({ patient }: { patient: { id: string } }) => (
    <div data-testid={`context-${patient.id}`} />
  ),
  PatientNotesTable: ({
    patient,
    notes,
  }: {
    patient: { id: string };
    notes: readonly unknown[];
  }) => (
    <div
      data-testid={`notes-${patient.id}`}
      data-count={notes.length}
    />
  ),
}));

import PatientDetailPage from './page';

function session(overrides: Partial<SessionData> = {}): SessionData {
  return createMockSession({ userId: 'user-1', ...overrides });
}

const PATIENT_ID = '00000000-0000-0000-0000-000000000001';

describe('PatientDetailPage', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
    vi.mocked(notFound).mockImplementation((): never => {
      throw new Error('NEXT_NOT_FOUND');
    });
    mockAuditLog.mockResolvedValue(undefined);
    // The patient detail page loads this patient's notes.
    mockFindClinicalNotesByScope.mockResolvedValue({ notes: [], total: 0 });
  });

  it('redirects to /login when unauthenticated (Rule 8)', async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(
      PatientDetailPage({ params: Promise.resolve({ id: PATIENT_ID }) }),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindPatientById).not.toHaveBeenCalled();
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('notFound when patientId is not a UUID', async () => {
    mockGetSession.mockResolvedValue(session());
    await expect(
      PatientDetailPage({ params: Promise.resolve({ id: 'not-a-uuid' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockFindPatientById).not.toHaveBeenCalled();
    expect(mockAuditAccessDenied).not.toHaveBeenCalled();
  });

  it('notFound when DAL returns null (Rule 5: out-of-scope / archived)', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(null);
    await expect(
      PatientDetailPage({ params: Promise.resolve({ id: PATIENT_ID }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockAuditAccessDenied).toHaveBeenCalledExactlyOnceWith('user-1', {
      source: 'patient_page', patientId: PATIENT_ID,
    });
    expect(mockAuditLog).not.toHaveBeenCalled();
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
  });

  it('loads and records nothing past the view limit', async () => {
    mockGetSession.mockResolvedValue(session());
    mockLimitRecordViews.mockRejectedValueOnce(new Error('limit'));
    await expect(PatientDetailPage({ params: Promise.resolve({ id: PATIENT_ID }) })).rejects.toThrow('limit');
    expect(mockLimitRecordViews).toHaveBeenCalledExactlyOnceWith('user-1');
    expect(mockFindPatientById).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('fires PATIENT_VIEWED audit with patientId metadata', async () => {
    mockGetSession.mockResolvedValue(session({ userId: 'user-7' }));
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({
        id: PATIENT_ID,
        firstName: 'Jane',
        lastName: 'Doe',
      }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-7',
        action: AuditAction.PATIENT_VIEWED,
        status: 'SUCCESS',
        metadata: { patientId: PATIENT_ID },
      }),
    );
    expect(mockAuditAccessDenied).not.toHaveBeenCalled();
  });

  it('audit metadata does NOT contain PHI field values', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({
        id: PATIENT_ID,
        firstName: 'SensitiveName',
        lastName: 'SensitiveLast',
        phone: '555-0000',
      }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    const call = mockAuditLog.mock.calls[0]?.[0];
    const s = JSON.stringify(call?.metadata);
    expect(s).not.toContain('SensitiveName');
    expect(s).not.toContain('SensitiveLast');
    expect(s).not.toContain('555-0000');
  });

  it('renders <main id="main-content"> (Rule 14)', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({
        id: PATIENT_ID,
        firstName: 'Jane',
        lastName: 'Doe',
      }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    // w-full is what keeps the column at its cap once auto margins stop the flex stretch
    expect(screen.getByRole('main')).toHaveClass('w-full', 'mx-auto', 'max-w-fn-content');
  });

  it('renders single <h1> with patient full name', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({
        id: PATIENT_ID,
        firstName: 'Jane',
        lastName: 'Doe',
      }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('Jane Doe');
  });

  it('renders the three section cards: info, context, notes', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({ id: PATIENT_ID }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    expect(screen.getByTestId(`info-${PATIENT_ID}`)).toBeInTheDocument();
    expect(screen.getByTestId(`context-${PATIENT_ID}`)).toBeInTheDocument();
    const notes = screen.getByTestId(`notes-${PATIENT_ID}`);
    expect(notes).toBeInTheDocument();
    expect(notes).toHaveAttribute('data-count', '0');
  });

  it('links to a new note for this patient from the Notes section', async () => {
    mockGetSession.mockResolvedValue(session());
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({ id: PATIENT_ID }),
    );
    render(
      await PatientDetailPage({
        params: Promise.resolve({ id: PATIENT_ID }),
      }),
    );
    const link = screen.getByRole('link', { name: 'New note' });
    expect(link).toHaveAttribute('href', `/dashboard/notes/new?patientId=${PATIENT_ID}`);
    // A styled link, not <Link><Button>: no interactive element nested inside
    expect(link.querySelector('button')).toBeNull();
  });

  it('DAL is called with user scope from session (Rule 5)', async () => {
    mockGetSession.mockResolvedValue(session({ userId: 'alpha' }));
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({ id: PATIENT_ID }),
    );
    await PatientDetailPage({
      params: Promise.resolve({ id: PATIENT_ID }),
    });
    expect(mockFindPatientById).toHaveBeenCalledWith(
      { type: 'user', userId: 'alpha' },
      PATIENT_ID,
    );
  });

  it('clinical notes DAL is called with user scope and patient id from session (Rule 5)', async () => {
    mockGetSession.mockResolvedValue(session({ userId: 'alpha' }));
    mockFindPatientById.mockResolvedValueOnce(
      createMockPatient({ id: PATIENT_ID }),
    );
    await PatientDetailPage({
      params: Promise.resolve({ id: PATIENT_ID }),
    });
    expect(mockFindClinicalNotesByScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'alpha' },
      { patientId: PATIENT_ID },
    );
  });
});
