import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { startTransition } from 'react';
import { expect, it, vi } from 'vitest';
import { NoteGenerationForm } from './NoteGenerationForm';

// Runs the real review screen, because that is where unsaved section edits live.

vi.mock('@/actions/patients', () => ({
  searchNotePatients: vi.fn(),
  loadNotePatient: vi.fn(),
  createPatientAction: vi.fn(),
}));

const mockGenerateNoteAction = vi.hoisted(() => vi.fn<(formData: FormData) => Promise<unknown>>());
const mockSaveNoteAction = vi.hoisted(() => vi.fn<(formData: FormData) => Promise<unknown>>());
vi.mock('@/actions/notes', () => ({
  generateNoteAction: mockGenerateNoteAction,
  saveNoteAction: mockSaveNoteAction,
}));

vi.mock('@/lib/telemetry', () => ({ reportActionFailure: vi.fn() }));

const mockPush = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/dashboard/notes/new',
}));

vi.mock('./GeneratingNote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./GeneratingNote')>()),
  MIN_SKELETON_MS: 0,
}));

const CONTENT = [
  { sectionId: 'sub', title: 'Subjective', content: 'Drafted subjective.' },
  { sectionId: 'obj', title: 'Objective', content: 'Drafted objective.' },
];

let initialVisitDate: string;

function leavingPrompts() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function reviewWithOpenEdit() {
  mockGenerateNoteAction.mockResolvedValue({
    success: true,
    data: {
      templateId: 't1',
      content: CONTENT,
      hallucinationIssues: [],
      metadata: { generationTimeMs: 1000 },
    },
  });
  const user = userEvent.setup();
  render(<NoteGenerationForm />);
  initialVisitDate = screen.getByLabelText<HTMLInputElement>('Visit date').value;
  await user.selectOptions(screen.getByLabelText('Note Type'), 'progress_note');
  await user.type(screen.getByLabelText(/Session Notes/), 'pt reports less knee pain');
  await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
  await user.click(await screen.findByRole('button', { name: 'Edit Objective section' }));
  const editor = screen.getByLabelText('Edit Objective section content');
  await user.clear(editor);
  await user.type(editor, 'Edited objective.');
  return user;
}

it('keeps an unsaved section edit when the save fails, and sends it on the retry', async () => {
  let failSave!: (result: unknown) => void;
  let failRetry!: (result: unknown) => void;
  mockSaveNoteAction
    .mockReturnValueOnce(new Promise((resolve) => { failSave = resolve; }))
    .mockReturnValueOnce(new Promise((resolve) => { failRetry = resolve; }));
  const user = await reviewWithOpenEdit();

  await user.click(screen.getByRole('button', { name: 'Save note' }));
  expect(screen.getByLabelText('Edit Objective section content')).toHaveValue('Edited objective.');
  await act(async () => {
    failSave({ success: false, error: 'internal_error' });
    await Promise.resolve();
  });

  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByLabelText('Edit Objective section content')).toHaveValue('Edited objective.');

  await user.click(screen.getByRole('button', { name: 'Save note' }));
  const retried = mockSaveNoteAction.mock.calls[1][0].get('content');
  expect(JSON.parse(retried as string)).toEqual([
    CONTENT[0],
    { ...CONTENT[1], content: 'Edited objective.' },
  ]);

  // React ties transitions together, so one left pending would keep a later
  // test's save pending too.
  await act(async () => {
    failRetry({ success: false, error: 'internal_error' });
    await Promise.resolve();
  });
});

it('stays locked and stops guarding the draft while the saved note opens, then clears if it is still here', async () => {
  mockSaveNoteAction.mockResolvedValue({ success: true, data: { id: 'n1' } });
  let settleNavigation!: () => void;
  mockPush.mockImplementation(() => {
    startTransition(() => new Promise<void>((resolve) => { settleNavigation = resolve; }));
  });
  const user = await reviewWithOpenEdit();
  expect(leavingPrompts()).toBe(true);

  await user.click(screen.getByRole('button', { name: 'Save note' }));

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/notes/n1'));
  expect(leavingPrompts()).toBe(false);
  expect(screen.getByRole('button', { name: /Save note/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Discard and edit session notes' })).toBeDisabled();

  await act(async () => {
    settleNavigation();
    await Promise.resolve();
  });

  expect(await screen.findByLabelText(/Session Notes/)).toHaveValue('');
  expect(screen.getByLabelText('Visit date')).toHaveValue(initialVisitDate);
  expect(screen.getByLabelText('Note Type')).toHaveValue('daily_note');
  expect(mockSaveNoteAction).toHaveBeenCalledTimes(1);
});

it('does not unlock a newer save when one from before sign-out fails', async () => {
  let failOld!: (result: unknown) => void;
  let failNew!: (result: unknown) => void;
  mockSaveNoteAction
    .mockReturnValueOnce(new Promise((resolve) => { failOld = resolve; }))
    .mockReturnValueOnce(new Promise((resolve) => { failNew = resolve; }));
  const user = await reviewWithOpenEdit();
  await user.click(screen.getByRole('button', { name: 'Save note' }));

  act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
  fireEvent.change(screen.getByLabelText('Visit date'), { target: { value: '2024-02-29' } });
  await user.type(screen.getByLabelText(/Session Notes/), 'pt reports a second visit');
  await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
  await user.click(await screen.findByRole('button', { name: 'Save note' }));
  expect(mockSaveNoteAction).toHaveBeenCalledTimes(2);

  await act(async () => {
    failOld({ success: false, error: 'internal_error' });
    await Promise.resolve();
  });

  expect(screen.getByRole('button', { name: /Save note/ })).toBeDisabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  await act(async () => {
    failNew({ success: false, error: 'internal_error' });
    await Promise.resolve();
  });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
});
