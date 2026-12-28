import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ClientNoteDetail } from './ClientNoteDetail';
import type { ClinicalNoteWithPatient } from '@/lib/types';

const mockArchive = vi.hoisted(() => vi.fn());
const mockPush = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());

vi.mock('@/actions/notes', () => ({
  archiveNoteAction: mockArchive,
}));

vi.mock('next/navigation', async () => {
  const actual = await vi.importActual<typeof import('next/navigation')>('next/navigation');
  return {
    ...actual,
    useRouter: () => ({ push: mockPush, refresh: mockRefresh, replace: vi.fn() }),
    usePathname: () => '/dashboard/notes/abc',
  };
});

const NOTE_ID = '55555555-5555-5555-5555-555555555555';
const SEC_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function createNote(overrides: Partial<ClinicalNoteWithPatient> = {}): ClinicalNoteWithPatient {
  return {
    id: NOTE_ID,
    userId: 'user-1',
    organizationId: null,
    patientId: null,
    templateId: '00000000-0000-0000-0000-000000000001',
    noteType: 'daily_note',
    content: [{ sectionId: SEC_ID, title: 'Subjective', content: 'S.' }],
    quickNotes: '',
    patientContext: null,
    modality: null,
    durationMinutes: null,
    generationTimeMs: null,
    generationId: null,
    archivedAt: null,
    visitDate: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    patientFirstName: null,
    patientLastName: null,
    ...overrides,
  };
}

describe('ClientNoteDetail', () => {
  it('renders h1 heading', () => {
    render(<ClientNoteDetail note={createNote()} versions={[]} />);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/Visit /)).not.toBeInTheDocument();
  });

  it('shows the calendar visit date', () => {
    render(<ClientNoteDetail note={createNote({ visitDate: '2026-04-17' })} versions={[]} />);
    expect(screen.getByText('Visit 4/17/2026')).toBeVisible();
  });

  it.each([
    ['daily_note', 'Daily Note'],
    ['initial_eval', 'Initial Eval'],
    ['progress_note', 'Progress Note'],
    ['discharge', 'Discharge'],
  ] as const)('titles an unlinked %s note with its type alone', (noteType, label) => {
    render(<ClientNoteDetail note={createNote({ noteType })} versions={[]} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(label);
  });

  it('includes patient name in h1 when note is linked to a patient', () => {
    render(
      <ClientNoteDetail
        note={createNote({ patientFirstName: 'Jane', patientLastName: 'Doe' })}
        versions={[]}
      />,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Daily Note — Jane Doe');
  });

  it('renders one EditableNoteSection per section in note.content', () => {
    const multiSectionNote = createNote({
      content: [
        { sectionId: 's1', title: 'Subjective', content: 'S.' },
        { sectionId: 's2', title: 'Objective', content: 'O.' },
      ],
    });
    render(<ClientNoteDetail note={multiSectionNote} versions={[]} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Subjective' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Objective' })).toBeInTheDocument();
  });

  it.each([
    { generationId: 'g1', title: 'Context given to the AI', other: 'Patient context' },
    { generationId: null, title: 'Patient context', other: 'Context given to the AI' },
  ])('shows the saved context as "$title" when generationId is $generationId', async ({ generationId, title, other }) => {
    const user = userEvent.setup();
    render(<ClientNoteDetail note={createNote({ generationId, patientContext: 'Six weeks post-op' })} versions={[]} />);
    expect(screen.getByText('Six weeks post-op')).not.toBeVisible();
    await user.click(screen.getByText(title));
    expect(screen.getByText('Six weeks post-op')).toBeVisible();
    expect(screen.queryByText(other)).not.toBeInTheDocument();
  });

  it.each([null, ' '])('shows no context panel for %j', (patientContext) => {
    const { container } = render(<ClientNoteDetail note={createNote({ generationId: 'g1', patientContext })} versions={[]} />);
    expect(container.querySelector('details')).toBeNull();
  });

  describe('original shorthand', () => {
    const shorthand = 'R ankle 6/10 <b>stairs</b>\n  DF < 5° & <script>alert(1)</script>\n\nP: 2x/wk';

    it('starts collapsed above the note, then shows exactly what was typed as plain text', async () => {
      const user = userEvent.setup();
      const { container } = render(<ClientNoteDetail note={createNote({ quickNotes: shorthand })} versions={[]} />);
      const summary = screen.getByText('Original session notes');
      const source = container.querySelector('details > p');

      expect(source).not.toBeVisible();
      expect(screen.getByText('The shorthand typed for this visit. Not part of the note below.')).toBeVisible();
      expect(
        summary.compareDocumentPosition(screen.getByRole('heading', { name: 'Subjective' })),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

      await user.click(summary);
      expect(source).toBeVisible();
      expect(source?.textContent).toBe(shorthand);
      expect(source).toHaveClass('whitespace-pre-wrap');
      expect(source?.children).toHaveLength(0);
    });

    it('stays open when a section save refreshes the note', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<ClientNoteDetail note={createNote({ quickNotes: 'Pt reports pain' })} versions={[]} />);
      await user.click(screen.getByText('Original session notes'));
      rerender(<ClientNoteDetail note={createNote({ quickNotes: 'Pt reports pain', updatedAt: new Date(0) })} versions={[]} />);
      expect(screen.getByText('Pt reports pain')).toBeVisible();
    });

    it.each(['', ' \n '])('leaves the panel out when the stored shorthand is blank (%j)', (quickNotes) => {
      render(<ClientNoteDetail note={createNote({ quickNotes })} versions={[]} />);
      expect(screen.queryByText('Original session notes')).not.toBeInTheDocument();
    });
  });

  it('opens archive confirm dialog when Archive button clicked', async () => {
    const user = userEvent.setup();
    render(<ClientNoteDetail note={createNote()} versions={[]} />);
    await user.click(screen.getByRole('button', { name: /Archive note/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('calls archiveNoteAction with noteId on confirm and navigates on success', async () => {
    mockArchive.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    render(<ClientNoteDetail note={createNote()} versions={[]} />);
    await user.click(screen.getByRole('button', { name: /Archive note/i }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(mockArchive).toHaveBeenCalledWith(NOTE_ID));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/notes'));
  });

  it('shows and announces a failed archive inside the open dialog (Rule 2 — mapNoteError)', async () => {
    mockArchive.mockResolvedValue({ success: false, error: 'archive_failed' });
    const user = userEvent.setup();
    render(<ClientNoteDetail note={createNote()} versions={[]} />);
    await user.click(screen.getByRole('button', { name: /Archive note/i }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Archive' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent("We couldn't archive this note. Please try again.");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('clears the archive error on retry and when the dialog is cancelled', async () => {
    mockArchive.mockResolvedValueOnce({ success: false, error: 'archive_failed' });
    const user = userEvent.setup();
    render(<ClientNoteDetail note={createNote()} versions={[]} />);
    await user.click(screen.getByRole('button', { name: /Archive note/i }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    await screen.findByRole('alert');

    let finishRetry = (_result: { success: false; error: string }): void => undefined;
    mockArchive.mockReturnValueOnce(new Promise((resolve) => { finishRetry = resolve; }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    finishRetry({ success: false, error: 'internal_error' });
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: /Archive note/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
