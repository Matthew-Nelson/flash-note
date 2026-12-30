import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import NewNotePage from './page';
import { auditService } from '@/server/services/audit';
import type { SessionData } from '@/server/types';
import { createMockSession } from '@/test/factories/session-factory';
import { createMockPatient } from '@/test/factories/patient-factory';
import type { NoteTemplateWithSections, Patient } from '@/lib/types';

// Mock getSession
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

const mockFindBuiltinTemplates = vi.fn<
  () => Promise<NoteTemplateWithSections[]>
>();
const mockFindPatientById = vi.fn<(scope: unknown, id: string) => Promise<Patient | null>>();
vi.mock('@/server/dal', () => ({
  findBuiltinTemplates: (): Promise<NoteTemplateWithSections[]> =>
    mockFindBuiltinTemplates(),
  findPatientById: (scope: unknown, id: string): Promise<Patient | null> =>
    mockFindPatientById(scope, id),
}));

// Mock TopBar (Client Component)
vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title, backHref }: { title: string; backHref?: string }) => (
    <header data-testid="top-bar" data-back-href={backHref}>
      <h1>{title}</h1>
    </header>
  ),
}));

// Mock NoteGenerationForm (Client Component)
vi.mock('@/components/notes', () => ({
  NoteGenerationForm: ({
    initialPatientId,
    dictationUserId,
  }: {
    initialPatientId?: string | null;
    dictationUserId?: string | null;
  }) => (
    <div
      data-testid="note-generation-form"
      data-initial-patient-id={initialPatientId ?? ''}
      data-dictation-user-id={dictationUserId ?? ''}
    />
  ),
}));

const mockTranscriptionAvailable = vi.hoisted(() => vi.fn(() => Promise.resolve(false)));
const mockLoggerError = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/logger', () => ({ logger: { error: mockLoggerError } }));
vi.mock('@/server/services/transcription', () => ({ isTranscriptionAvailable: mockTranscriptionAvailable }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: vi.fn() } }));
const mockLimitRecordViews = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/limit-record-views', () => ({ limitRecordViews: mockLimitRecordViews }));
const mockAuditAccessDenied = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/audit-access-denied', () => ({ auditAccessDenied: mockAuditAccessDenied }));
vi.mock('@/server/lib/request-context', () => ({ getRequestContext: () => Promise.resolve({}) }));

function makeSearchParams(
  value: { patientId?: string | string[] } = {},
): Promise<{ patientId?: string | string[] }> {
  return Promise.resolve(value);
}

const PATIENT_ID = '11111111-1111-1111-1111-111111111111';

describe('NewNotePage', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
    mockFindBuiltinTemplates.mockResolvedValue([]);
    mockFindPatientById.mockResolvedValue(null);
  });

  it('redirects to /login?reason=session_expired when no session', async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(NewNotePage({ searchParams: makeSearchParams() })).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindBuiltinTemplates).not.toHaveBeenCalled();
    expect(mockFindPatientById).not.toHaveBeenCalled();
  });

  it('renders TopBar with title "New Note" and backHref "/dashboard"', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    const topBar = screen.getByTestId('top-bar');
    expect(topBar).toBeInTheDocument();
    expect(topBar).toHaveAttribute('data-back-href', '/dashboard');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'New Note' })).toBeInTheDocument();
  });

  it('renders NoteGenerationForm', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('note-generation-form')).toBeInTheDocument();
  });

  it('still opens for typing, without dictation, when its switch cannot be read', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    mockTranscriptionAvailable.mockRejectedValueOnce(new Error('connection lost'));
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('note-generation-form')).toHaveAttribute('data-dictation-user-id', '');
    expect(mockLoggerError).toHaveBeenCalledOnce();
  });

  it('offers dictation, for the signed-in user, only when speech can be transcribed', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    const { unmount } = render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('note-generation-form')).toHaveAttribute('data-dictation-user-id', '');
    unmount();
    mockTranscriptionAvailable.mockResolvedValueOnce(true);
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('note-generation-form')).toHaveAttribute('data-dictation-user-id', 'user-uuid');
  });

  it('renders main#main-content', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('renders the editor without fetching built-in templates', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NewNotePage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('note-generation-form')).toBeInTheDocument();
    expect(mockFindBuiltinTemplates).not.toHaveBeenCalled();
  });

  it('does NOT call findPatientById when patientId is not in searchParams', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    await NewNotePage({ searchParams: makeSearchParams() });
    expect(mockFindPatientById).not.toHaveBeenCalled();
  });

  it('audits a missing scoped patient as an access denial', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    await NewNotePage({ searchParams: makeSearchParams({ patientId: PATIENT_ID }) });
    expect(mockAuditAccessDenied).toHaveBeenCalledExactlyOnceWith('user-uuid', { source: 'new_note', patientId: PATIENT_ID });
    expect(auditService.log).not.toHaveBeenCalled();
  });

  it('loads and records nothing past the view limit', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    mockLimitRecordViews.mockRejectedValueOnce(new Error('limit'));
    await expect(NewNotePage({ searchParams: makeSearchParams({ patientId: PATIENT_ID }) })).rejects.toThrow('limit');
    expect(mockFindPatientById).not.toHaveBeenCalled();
    expect(auditService.log).not.toHaveBeenCalled();
  });

  it('calls findPatientById with scope + patientId when ?patientId=... present', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    await NewNotePage({
      searchParams: makeSearchParams({ patientId: PATIENT_ID }),
    });
    expect(mockFindPatientById).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-uuid' },
      PATIENT_ID,
    );
  });

  it('forwards initialPatientId to NoteGenerationForm when the patient is found', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    mockFindPatientById.mockResolvedValue(createMockPatient({ id: PATIENT_ID }));
    render(
      await NewNotePage({
        searchParams: makeSearchParams({ patientId: PATIENT_ID }),
      }),
    );
    const form = screen.getByTestId('note-generation-form');
    expect(form).toHaveAttribute('data-initial-patient-id', PATIENT_ID);
  });

  it.each([
    ['not a UUID', 'patient-123'],
    ['repeated', [PATIENT_ID, PATIENT_ID]],
  ])('ignores a ?patientId= that is %s without querying the DAL', async (_label, patientId) => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NewNotePage({ searchParams: makeSearchParams({ patientId }) }));
    expect(mockFindPatientById).not.toHaveBeenCalled();
    expect(screen.getByTestId('note-generation-form')).toHaveAttribute(
      'data-initial-patient-id',
      '',
    );
  });

  it('does not forward a patientId the DAL did not return (other user, archived, or missing)', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    mockFindPatientById.mockResolvedValue(null);
    render(
      await NewNotePage({
        searchParams: makeSearchParams({ patientId: PATIENT_ID }),
      }),
    );
    expect(screen.getByTestId('note-generation-form')).toHaveAttribute(
      'data-initial-patient-id',
      '',
    );
  });
});
