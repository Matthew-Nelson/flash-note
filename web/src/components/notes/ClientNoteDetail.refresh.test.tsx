import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { savesFinished } from '@/lib/pending-saves';
import type { NoteVersionWithSection } from '@/lib/types';
import { createMockNote } from '@/test/factories/clinical-note-factory';

import { ClientNoteDetail } from './ClientNoteDetail';

const mockUpdate = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());

vi.mock('@/actions/notes', () => ({ updateNoteSectionsAction: mockUpdate, archiveNoteAction: vi.fn() }));
vi.mock('next/navigation', async () => ({
  ...(await vi.importActual<typeof import('next/navigation')>('next/navigation')),
  useRouter: () => ({ push: vi.fn(), refresh: mockRefresh, replace: vi.fn() }),
}));

const LOADED = '2026-04-18T10:00:00.000Z';
const LATER = '2026-04-18T10:05:00.000Z';
const LATEST = '2026-04-18T10:10:00.000Z';

/** The page as the server renders it at some point in time. */
function page(updatedAt: string, subjective: string, plan = 'Continue PT.', versions: NoteVersionWithSection[] = []) {
  const note = {
    ...createMockNote({
      updatedAt: new Date(updatedAt),
      content: [
        { sectionId: 's1', title: 'Subjective', content: subjective },
        { sectionId: 's2', title: 'Plan', content: plan },
      ],
    }),
    patientFirstName: null,
    patientLastName: null,
  };
  return <ClientNoteDetail note={note} versions={versions} />;
}

const saved = (updatedAt: string) => ({ success: true, data: { note: { updatedAt } } });
const subjective = () => within(screen.getByRole('region', { name: 'Subjective' }));
const lastToken = () => (mockUpdate.mock.lastCall?.[0] as FormData).get('expectedUpdatedAt');

describe('refreshing a note that is being edited', () => {
  const user = userEvent.setup();

  async function edit(text: string) {
    await user.click(subjective().getByRole('button', { name: 'Edit Subjective section' }));
    await user.clear(subjective().getByRole('textbox'));
    await user.type(subjective().getByRole('textbox'), text);
  }
  const save = () => user.click(subjective().getByRole('button', { name: 'Save section' }));

  beforeEach(() => {
    mockUpdate.mockResolvedValue({ success: false, error: 'conflict' });
  });

  it('lets the save through after a conflict in another section', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('This note was modified elsewhere.');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(mockRefresh).toHaveBeenCalledOnce();
    expect(subjective().getByRole('textbox')).toHaveFocus();

    rerender(page(LATER, 'Knee pain.', 'Changed elsewhere.'));
    expect(screen.getByRole('alert')).toHaveTextContent('This section isn’t saved yet.');
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
    expect(screen.getByText('Changed elsewhere.')).toBeInTheDocument();
    expect(subjective().getByRole('textbox')).toHaveValue('Knee pain 2/10.');

    mockUpdate.mockResolvedValue(saved(LATEST));
    await save();
    expect(lastToken()).toBe(LATER);
    expect(subjective().getByText('Knee pain 2/10.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps unsaved text and shows the latest when the same section changed elsewhere', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('My version.');
    rerender(page(LATER, 'Their version.'));

    expect(subjective().getByRole('textbox')).toHaveValue('My version.');
    expect(screen.getByRole('alert')).toHaveTextContent('Saving will replace');
    expect(screen.getByRole('alert')).toHaveTextContent('Their version.');

    await user.click(subjective().getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(subjective().getByText('Their version.')).toBeInTheDocument();
  });

  it('takes the latest text when nothing was typed', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await user.click(subjective().getByRole('button', { name: 'Edit Subjective section' }));
    rerender(page(LATER, 'Their version.'));

    expect(subjective().getByRole('textbox')).toHaveValue('Their version.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('can be edited again before the refresh after a save arrives', async () => {
    mockUpdate.mockResolvedValue(saved(LATER));
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('First edit.');
    await save();
    expect(subjective().getByText('First edit.')).toBeInTheDocument();
    await edit('Second edit.');

    rerender(page(LATER, 'First edit.'));
    expect(subjective().getByRole('textbox')).toHaveValue('Second edit.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('ignores a refresh from before the last save', async () => {
    mockUpdate.mockResolvedValueOnce(saved(LATER)).mockResolvedValueOnce(saved(LATEST));
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('First edit.');
    await save();
    await edit('Second edit.');
    await save();

    rerender(page(LATER, 'First edit.'));
    expect(subjective().getByText('Second edit.')).toBeInTheDocument();
    await edit('Third edit.');
    await save();
    expect(lastToken()).toBe(LATEST);
  });

  it('returns focus to the text box after a failed save', async () => {
    const answer = Promise.withResolvers<{ success: false; error: string }>();
    mockUpdate.mockReturnValue(answer.promise);
    render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();
    answer.resolve({ success: false, error: 'internal_error' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
    await waitFor(() => expect(subjective().getByRole('textbox')).toHaveFocus());
  });

  it('shows text that was put back elsewhere before the refresh after a save', async () => {
    mockUpdate.mockResolvedValue(saved(LATER));
    const { rerender } = render(page(LOADED, 'Old.'));
    await edit('Mine.');
    await save();
    rerender(page(LATEST, 'Old.'));

    expect(subjective().getByText('Old.')).toBeInTheDocument();
    expect(subjective().queryByText('Mine.')).not.toBeInTheDocument();
  });

  it('shows text saved elsewhere when it arrived before the answer to a save', async () => {
    const answer = Promise.withResolvers<ReturnType<typeof saved>>();
    mockUpdate.mockReturnValue(answer.promise);
    const { rerender } = render(page(LOADED, 'Old.'));
    await edit('Mine.');
    await save();
    rerender(page(LATEST, 'Theirs.'));
    answer.resolve(saved(LATER));
    await subjective().findByRole('button', { name: 'Edit Subjective section' });
    rerender(page(LATEST, 'Theirs.'));

    expect(subjective().getByText('Theirs.')).toBeInTheDocument();
  });

  it('says so when a save is refused after another section moved the note on', async () => {
    const first = Promise.withResolvers<ReturnType<typeof saved>>();
    const second = Promise.withResolvers<{ success: false; error: string }>();
    mockUpdate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    const plan = within(screen.getByRole('region', { name: 'Plan' }));
    await user.click(plan.getByRole('button', { name: 'Edit Plan section' }));
    await user.type(plan.getByRole('textbox'), ' Add HEP.');
    await save();
    await user.click(plan.getByRole('button', { name: 'Save section' }));
    first.resolve(saved(LATER));
    await subjective().findByText('Knee pain 2/10.');
    second.resolve({ success: false, error: 'conflict' });

    expect(await plan.findByRole('alert')).toHaveTextContent('This section isn’t saved yet.');
    expect(plan.getByRole('textbox')).toHaveValue('Continue PT. Add HEP.');
  });

  it('leaves focus in another section when a save fails', async () => {
    const answer = Promise.withResolvers<{ success: false; error: string }>();
    mockUpdate.mockReturnValue(answer.promise);
    render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();
    const plan = within(screen.getByRole('region', { name: 'Plan' }));
    await user.click(plan.getByRole('button', { name: 'Edit Plan section' }));
    answer.resolve({ success: false, error: 'internal_error' });
    await subjective().findByRole('alert');
    await user.keyboard('x');

    expect(plan.getByRole('textbox')).toHaveFocus();
    expect(subjective().getByRole('textbox')).toHaveValue('Knee pain 2/10.');
  });

  it('locks the text box during a save, which signing out waits for', async () => {
    const answer = Promise.withResolvers<ReturnType<typeof saved>>();
    mockUpdate.mockReturnValue(answer.promise);
    render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();

    expect(subjective().getByRole('textbox')).toBeDisabled();
    expect(await savesFinished(0)).toBe(false);
    answer.resolve(saved(LATER));
    expect(await savesFinished(1_000)).toBe(true);
  });

  it('shows the new history when the refresh after a save arrives', async () => {
    mockUpdate.mockResolvedValue(saved(LATER));
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('First edit.');
    await save();
    const version = (n: number): NoteVersionWithSection => ({
      id: `v${n}`, noteId: 'n', sectionId: 's1', version: n, content: `v${n}`, source: 'manual',
      createdBy: 'u', createdAt: new Date(LOADED), sectionTitle: 'Subjective',
    });
    rerender(page(LATER, 'First edit.', undefined, [version(2), version(1)]));

    expect(subjective().getByRole('button', { name: 'History (1 edit)' })).toBeInTheDocument();
  });

  it('keeps text saved elsewhere in view when another section saves after it', async () => {
    const first = Promise.withResolvers<ReturnType<typeof saved>>();
    const second = Promise.withResolvers<ReturnType<typeof saved>>();
    mockUpdate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = render(page(LOADED, 'Old.'));
    const plan = within(screen.getByRole('region', { name: 'Plan' }));
    await user.click(plan.getByRole('button', { name: 'Edit Plan section' }));
    await user.type(plan.getByRole('textbox'), ' Add HEP.');
    await edit('Mine.');
    await save();
    rerender(page(LATEST, 'Theirs.'));
    await user.click(plan.getByRole('button', { name: 'Save section' }));
    expect(lastToken()).toBe(LATEST);
    first.resolve(saved(LATER));
    await subjective().findByRole('button', { name: 'Edit Subjective section' });
    second.resolve(saved('2026-04-18T10:15:00.000Z'));
    await plan.findByRole('button', { name: 'Edit Plan section' });

    expect(subjective().getByText('Theirs.')).toBeInTheDocument();
    expect(subjective().queryByText('Mine.')).not.toBeInTheDocument();
  });

  it('keeps showing text changed elsewhere through another refresh, and a refused save', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('My version.');
    rerender(page(LATER, 'Their version.'));
    rerender(page(LATER, 'Their version.'));
    expect(screen.getByRole('alert')).toHaveTextContent('Their version.');

    await save();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('This note was modified elsewhere.');
    rerender(page(LATEST, 'Their version.'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Your text isn’t saved yet.');
    expect(screen.getByRole('alert')).toHaveTextContent('Their version.');
  });

  it('does not call text unsaved when the refresh shows it was saved', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();
    rerender(page(LATER, 'Knee pain 2/10.'));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops the unsaved warning when the changes are discarded', async () => {
    const { rerender } = render(page(LOADED, 'Knee pain.'));
    await edit('Knee pain 2/10.');
    await save();
    rerender(page(LATER, 'Knee pain.', 'Changed elsewhere.'));
    await user.click(subjective().getByRole('button', { name: 'Discard changes' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(subjective().getByText('Knee pain.')).toBeInTheDocument();
  });
});
