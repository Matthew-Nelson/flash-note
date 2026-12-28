import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import type { SessionData } from '@/server/types';
import { createMockSession } from '@/test/factories/session-factory';
import type { ClinicalNoteWithPatient } from '@/lib/types';

// Mock getSession
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

// Plan 04-03: DAL call for listing
const mockFindClinicalNotesByScope = vi.fn<
  (
    scope: unknown,
    filters?: unknown,
  ) => Promise<{ notes: ClinicalNoteWithPatient[]; total: number }>
>();
vi.mock('@/server/dal', () => ({
  findClinicalNotesByScope: (
    scope: unknown,
    filters?: unknown,
  ): Promise<{ notes: ClinicalNoteWithPatient[]; total: number }> =>
    mockFindClinicalNotesByScope(scope, filters),
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

// Mock TopBar (Client Component)
vi.mock('@/components/TopBar', () => ({
  TopBar: ({ title }: { title: string }) => (
    <header data-testid="top-bar"><h1>{title}</h1></header>
  ),
}));

vi.mock('@/components/notes/NoteRow', () => ({
  NoteRow: ({ note }: { note: ClinicalNoteWithPatient }) => (
    <tr data-testid="note-row">
      <td data-note-id={note.id}>{note.id}</td>
    </tr>
  ),
}));

// The unsearched list (the Suspense boundary) is rendered only on request: most
// tests would otherwise suspend on the async NotesTable.
const search = vi.hoisted(() => ({ showList: false }));
vi.mock('@/components/notes/SearchNotes', () => ({
  SearchNotes: ({ toolbar, noteType, patientId, children }: {
    toolbar: React.ReactNode; noteType?: string; patientId?: string; children: React.ReactNode;
  }) => (
    <div data-testid="search-notes" data-note-type={noteType} data-patient-id={patientId}>
      {toolbar}
      {search.showList && children}
    </div>
  ),
}));

import NotesPage, { NotesTable } from './page';

function makeSearchParams(
  value: Record<string, string | string[] | undefined> = {},
) {
  return Promise.resolve(value);
}

function createMockNote(id = 'n1'): ClinicalNoteWithPatient {
  return {
    id,
    userId: 'user-1',
    organizationId: null,
    patientId: null,
    templateId: '00000000-0000-0000-0000-000000000001',
    visitDate: '2024-02-29',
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

describe('NotesPage', () => {
  beforeEach(() => {
    search.showList = false;
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
    mockFindClinicalNotesByScope.mockResolvedValue({ notes: [], total: 0 });
  });

  it('redirects to /login?reason=session_expired when no session (Rule 8)', async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(NotesPage({ searchParams: makeSearchParams() })).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
    expect(mockFindClinicalNotesByScope).not.toHaveBeenCalled();
  });

  it('renders TopBar with title "Notes"', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NotesPage({ searchParams: makeSearchParams() }));
    expect(screen.getByTestId('top-bar')).toHaveTextContent('Notes');
  });

  it('renders page h1 "Notes"', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NotesPage({ searchParams: makeSearchParams() }));
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Notes');
  });

  it('renders "New note" link to /dashboard/notes/new', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NotesPage({ searchParams: makeSearchParams() }));
    const link = screen.getByRole('link', { name: /New note/i });
    expect(link).toHaveAttribute('href', '/dashboard/notes/new');
  });

  // SearchNotes is remounted on every page render, and a region inserted along
  // with its text announces nothing.
  it('announces the list loading in a status region outside the search box', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    mockFindClinicalNotesByScope.mockReturnValue(new Promise(() => {}));
    search.showList = true;
    const page = await NotesPage({ searchParams: makeSearchParams({ page: '2' }) });
    await act(() => Promise.resolve(render(page)));

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading notes');
    expect(screen.getByTestId('search-notes')).not.toContainElement(status);
  });

  it('renders main#main-content', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(await NotesPage({ searchParams: makeSearchParams() }));
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  // Regression: Next.js resolves a repeated param to string[]. The proxy strips
  // ?q= from old links; if one still arrives it must not search or be echoed.
  it('ignores a q param, tolerates repeated params, and gives the filters to search', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    const { container } = render(
      await NotesPage({
        searchParams: makeSearchParams({
          q: ['knee', 'shoulder'],
          page: ['2', '9'],
          noteType: ['initial_eval'],
          patientId: ['00000000-0000-0000-0000-0000000abcde'],
        }),
      }),
    );
    const search = screen.getByTestId('search-notes');
    expect(search).toHaveAttribute('data-note-type', 'initial_eval');
    expect(search).toHaveAttribute('data-patient-id', '00000000-0000-0000-0000-0000000abcde');
    expect(container.innerHTML).not.toContain('knee');
  });

  it('ignores an unknown noteType rather than erroring', async () => {
    mockGetSession.mockResolvedValue(createMockSession());
    render(
      await NotesPage({ searchParams: makeSearchParams({ noteType: 'bogus' }) }),
    );
    expect(screen.getByRole('main')).toBeInTheDocument();
  });
});

// NotesTable owns the DAL call (it's the async Suspense child in page.tsx), so
// these assertions target it directly — RTL would otherwise render the Suspense
// fallback instead of awaiting the inner async component.
describe('NotesTable', () => {
  beforeEach(() => {
    mockFindClinicalNotesByScope.mockResolvedValue({ notes: [], total: 0 });
  });

  it('calls findClinicalNotesByScope with user scope (Rule 5)', async () => {
    await NotesTable({ userId: 'user-uuid', page: 1 });
    expect(mockFindClinicalNotesByScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-uuid' },
      expect.objectContaining({ limit: 50, offset: 0 }),
    );
  });

  it('computes offset from the page prop', async () => {
    await NotesTable({ userId: 'u', page: 3 });
    expect(mockFindClinicalNotesByScope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 50, offset: 100 }),
    );
  });

  it('renders the default empty state when there are no notes and no query', async () => {
    render(await NotesTable({ userId: 'u', page: 1 }));
    expect(
      screen.getByRole('heading', { level: 2, name: /No notes yet/i }),
    ).toBeInTheDocument();
  });

  // Regression (PR #118 review B3): a filter that matches nothing is not an
  // empty history — "Generate your first note" would mislead.
  it.each([
    ['noteType', { noteType: 'initial_eval' as const }],
    ['patientId', { patientId: '00000000-0000-0000-0000-000000000001' }],
  ])('renders a filter-scoped empty state when a %s filter yields nothing', async (_name, filter) => {
    render(await NotesTable({ userId: 'u', page: 1, ...filter }));
    expect(
      screen.getByRole('heading', { level: 2, name: /No matching notes/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Generate your first note/i)).not.toBeInTheDocument();
  });

  it('renders a NoteRow per note when notes exist', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({
      notes: [createMockNote('a'), createMockNote('b'), createMockNote('c')],
      total: 3,
    });
    render(await NotesTable({ userId: 'u', page: 1 }));
    expect(screen.getAllByTestId('note-row')).toHaveLength(3);
  });

  it('renders pagination and preserves the filters in page links', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({
      notes: [createMockNote('a')],
      total: 125,
    });
    render(await NotesTable({ userId: 'u', noteType: 'initial_eval', page: 2 }));
    expect(
      screen.getByRole('navigation', { name: /pagination/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Page 2 of 3/)).toBeInTheDocument();
    const prev = screen.getByRole('link', { name: /previous/i });
    expect(prev).toHaveAttribute('href', '/dashboard/notes?noteType=initial_eval&page=1');
    const next = screen.getByRole('link', { name: /next/i });
    expect(next).toHaveAttribute('href', '/dashboard/notes?noteType=initial_eval&page=3');
  });

  it('keeps both filters in the page links', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [createMockNote('a')], total: 125 });
    const patientId = '00000000-0000-0000-0000-0000000abcde';
    render(await NotesTable({ userId: 'u', patientId, noteType: 'initial_eval', page: 2 }));
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute(
      'href',
      `/dashboard/notes?patientId=${patientId}&noteType=initial_eval&page=3`,
    );
  });

  // A button inside a link is two tab stops for one control.
  it('makes each pager control a single link with no button inside', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [createMockNote('a')], total: 125 });
    render(await NotesTable({ userId: 'u', page: 2 }));
    const pager = screen.getByRole('navigation', { name: /pagination/i });
    expect(within(pager).queryByRole('button')).not.toBeInTheDocument();
    expect(within(pager).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Previous',
      'Next',
    ]);
  });

  it.each([
    [1, 'Previous'],
    [3, 'Next'],
  ])('on page %i of 3 has no %s link', async (page, name) => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [createMockNote('a')], total: 125 });
    render(await NotesTable({ userId: 'u', page }));
    expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
  });

  it('never logs the patient id, only whether one was filtered on', async () => {
    await NotesTable({
      userId: 'u',
      patientId: '00000000-0000-0000-0000-0000000abcde',
      page: 1,
    });

    const [context] = mockLogger.info.mock.calls[0] as [Record<string, unknown>];
    expect(JSON.stringify(context)).not.toContain('0000000abcde');
    expect(context).toMatchObject({ filteredByPatient: true });
  });

  it('omits pagination when everything fits on one page', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({
      notes: [createMockNote('a')],
      total: 1,
    });
    render(await NotesTable({ userId: 'u', page: 1 }));
    expect(
      screen.queryByRole('navigation', { name: /pagination/i }),
    ).not.toBeInTheDocument();
  });
});

describe('NotesTable past the last page', () => {
  it.each([
    ['unfiltered', {}, '/dashboard/notes?page=3'],
    ['filtered', { noteType: 'daily_note' as const }, '/dashboard/notes?noteType=daily_note&page=3'],
    [
      'for one patient',
      { patientId: '00000000-0000-0000-0000-0000000abcde' },
      '/dashboard/notes?patientId=00000000-0000-0000-0000-0000000abcde&page=3',
    ],
  ])('redirects to the last page, %s', async (_what, filters, href) => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [], total: 125 });
    await NotesTable({ userId: 'u', page: 99, ...filters });
    expect(redirect).toHaveBeenCalledWith(href);
  });

  it('redirects an emptied list to page 1, which shows the empty state', async () => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [], total: 0 });
    await NotesTable({ userId: 'u', page: 2 });
    expect(redirect).toHaveBeenCalledWith('/dashboard/notes?page=1');
  });

  it.each([
    [1, 0],
    [3, 125],
  ])('stays on page %i of a list of %i', async (page, total) => {
    mockFindClinicalNotesByScope.mockResolvedValueOnce({ notes: [], total });
    await NotesTable({ userId: 'u', page });
    expect(redirect).not.toHaveBeenCalled();
  });
});
