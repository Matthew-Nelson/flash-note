import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMockSession } from '@/test/factories/session-factory';
import type { ClinicalNoteWithPatient, NoteVersionWithSection } from '@/lib/types';

vi.mock('next/navigation', () => ({
  notFound: vi.fn((): never => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  redirect: vi.fn((): never => {
    throw new Error('NEXT_REDIRECT');
  }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/notes/abc',
}));

import { redirect } from 'next/navigation';

const mockGetSession = vi.hoisted(() => vi.fn());
const mockFindClinicalNoteById = vi.hoisted(() => vi.fn());
const mockFindVersionsByNoteId = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
const mockGetRequestContext = vi.hoisted(() => vi.fn());

vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/dal', () => ({
  findClinicalNoteById: mockFindClinicalNoteById,
  findVersionsByNoteId: mockFindVersionsByNoteId,
}));
vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog, logWithClient: vi.fn() },
}));
const mockAuditAccessDenied = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/audit-access-denied', () => ({ auditAccessDenied: mockAuditAccessDenied }));

const mockLimitRecordViews = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/limit-record-views', () => ({ limitRecordViews: mockLimitRecordViews }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: mockGetRequestContext,
}));
vi.mock('@/server/types', () => ({
  AuditAction: {
    NOTE_VIEWED: 'NOTE_VIEWED',
    NOTE_HISTORY_VIEWED: 'NOTE_HISTORY_VIEWED',
  },
}));
vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title }: { title: string }) => <header data-testid="top-bar">{title}</header>,
}));
vi.mock('@/actions/notes', () => ({ archiveNoteAction: vi.fn(), updateNoteSectionsAction: vi.fn() }));

import NoteDetailPage from './page';

const NOTE_ID = '55555555-5555-5555-5555-555555555555';

function createMockNote(): ClinicalNoteWithPatient {
  return {
    id: NOTE_ID,
    userId: 'user-1',
    organizationId: null,
    patientId: null,
    templateId: '00000000-0000-0000-0000-000000000001',
    visitDate: null,
    noteType: 'daily_note',
    content: [],
    quickNotes: '',
    patientContext: null,
    modality: null,
    durationMinutes: null,
    generationTimeMs: null,
    generationId: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    patientFirstName: null,
    patientLastName: null,
  };
}

describe('NoteDetailPage', () => {
  beforeEach(() => {
    mockGetRequestContext.mockResolvedValue({ ipAddress: '127.0.0.1', userAgent: 'TestAgent' });
    mockFindClinicalNoteById.mockResolvedValue(createMockNote());
    mockFindVersionsByNoteId.mockResolvedValue([] as NoteVersionWithSection[]);
  });

  it('redirects to /login when no session', async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(
      NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) }),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindClinicalNoteById).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('calls notFound when id is not a valid UUID', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    await expect(
      NoteDetailPage({ params: Promise.resolve({ id: 'bad-id' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockFindClinicalNoteById).not.toHaveBeenCalled();
    expect(mockAuditAccessDenied).not.toHaveBeenCalled();
  });

  it('calls notFound when findClinicalNoteById returns null', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    mockFindClinicalNoteById.mockResolvedValue(null);
    await expect(
      NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockAuditAccessDenied).toHaveBeenCalledExactlyOnceWith('user-1', {
      source: 'note_page', noteId: NOTE_ID,
    });
    expect(mockFindVersionsByNoteId).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('loads and records nothing past the view limit', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    mockLimitRecordViews.mockRejectedValueOnce(new Error('limit'));
    await expect(NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) })).rejects.toThrow('limit');
    expect(mockLimitRecordViews).toHaveBeenCalledExactlyOnceWith('user-1');
    expect(mockFindClinicalNoteById).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  it('calls findClinicalNoteById with scope + noteId (Rule 5)', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) });
    expect(mockFindClinicalNoteById).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1' },
      NOTE_ID,
    );
  });

  it('shows the shorthand stored on the note it loaded', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    const quickNotes = 'R ankle 6/10 stairs\nDF <b>4°</b>';
    mockFindClinicalNoteById.mockResolvedValue({ ...createMockNote(), quickNotes });
    const { container } = render(await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) }));
    expect(screen.getByText('Original session notes')).toBeVisible();
    expect(container.querySelector('details > p')?.textContent).toBe(quickNotes);
  });

  it('centers the content column', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    render(await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) }));
    expect(screen.getByRole('main')).toHaveClass('w-full', 'mx-auto', 'max-w-fn-content');
  });

  it('calls findVersionsByNoteId (Rule 5)', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) });
    expect(mockFindVersionsByNoteId).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1' },
      NOTE_ID,
    );
  });

  // NOTE_VIEWED + NOTE_HISTORY_VIEWED audit verification

  it('fires NOTE_VIEWED audit event on render', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) });
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        action: 'NOTE_VIEWED',
        status: 'SUCCESS',
        metadata: expect.objectContaining({ noteId: NOTE_ID }),
      }),
    );
  });

  it('fires NOTE_HISTORY_VIEWED audit event on render', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    mockFindVersionsByNoteId.mockResolvedValue([
      {
        id: 'v1',
        noteId: NOTE_ID,
        sectionId: 's1',
        version: 1,
        content: '',
        source: 'generated',
        createdBy: 'user-1',
        createdAt: new Date(),
        sectionTitle: 'Subjective',
      },
    ] as NoteVersionWithSection[]);
    await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) });
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'NOTE_HISTORY_VIEWED',
        metadata: expect.objectContaining({ noteId: NOTE_ID, versionCount: 1 }),
      }),
    );
  });

  it('fires both audit events in a single render call', async () => {
    mockGetSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    await NoteDetailPage({ params: Promise.resolve({ id: NOTE_ID }) });
    expect(mockAuditLog).toHaveBeenCalledTimes(2);
  });
});
