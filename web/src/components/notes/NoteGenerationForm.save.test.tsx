import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { startTransition } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NoteGenerationForm, type NoteGenerationFormProps } from './NoteGenerationForm';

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

function holdOpeningOfSavedNote() {
  mockSaveNoteAction.mockResolvedValue({ success: true, data: { id: 'n1' } });
  let settle!: () => void;
  mockPush.mockImplementation(() => {
    startTransition(() => new Promise<void>((resolve) => { settle = resolve; }));
  });
  return () => act(async () => {
    settle();
    await Promise.resolve();
  });
}

async function reviewWithOpenEdit(props: NoteGenerationFormProps = {}) {
  mockGenerateNoteAction.mockResolvedValue({
    success: true,
    data: {
      templateId: 't1',
      content: CONTENT,
      draft: { generationId: 'g1', salt: 's1' },
      patientContext: 'Given\nto the AI',
      hallucinationIssues: [],
      metadata: { generationTimeMs: 1000 },
    },
  });
  const user = userEvent.setup();
  render(<NoteGenerationForm {...props} />);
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
  const retried = mockSaveNoteAction.mock.calls[1][0];
  expect(JSON.parse(retried.get('content') as string)).toEqual([
    CONTENT[0],
    { ...CONTENT[1], content: 'Edited objective.' },
  ]);
  // The server ignores a save that arrives after a later one
  expect(mockSaveNoteAction.mock.calls.map(([form]) => form.get('attempt'))).toEqual(['1', '2']);
  // The AI's own text goes along unedited, with what proves it
  expect(JSON.parse(retried.get('draft') as string)).toEqual({ generationId: 'g1', salt: 's1', content: CONTENT, patientContext: 'Given\nto the AI' });

  // React ties transitions together, so one left pending would keep a later
  // test's save pending too.
  await act(async () => {
    failRetry({ success: false, error: 'internal_error' });
    await Promise.resolve();
  });
});

it('stays locked and stops guarding the draft while the saved note opens, then clears if it is still here', async () => {
  const settleNavigation = holdOpeningOfSavedNote();
  const user = await reviewWithOpenEdit();
  expect(leavingPrompts()).toBe(true);

  await user.click(screen.getByRole('button', { name: 'Save note' }));

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/notes/n1'));
  expect(leavingPrompts()).toBe(false);
  expect(screen.getByRole('button', { name: /Save note/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Discard and edit session notes' })).toBeDisabled();

  await settleNavigation();

  expect(await screen.findByLabelText(/Session Notes/)).toHaveValue('');
  expect(screen.getByLabelText('Visit date')).toHaveValue(initialVisitDate);
  expect(screen.getByLabelText('Note Type')).toHaveValue('daily_note');
  expect(mockSaveNoteAction).toHaveBeenCalledTimes(1);
});

describe('with a preloaded patient', () => {
  const patient = {
    id: '11111111-1111-1111-1111-111111111111',
    firstName: 'Fictional',
    lastName: 'Patient',
    dateOfBirth: null,
    context: 'Fictional saved context',
  };
  const props = { selectedPatient: patient, initialPatientId: patient.id };

  it('keeps the patient when the form resets after a save', async () => {
    const settleNavigation = holdOpeningOfSavedNote();
    const user = await reviewWithOpenEdit(props);
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalled());

    await settleNavigation();

    expect(await screen.findByLabelText('Patient')).toHaveValue('Fictional Patient');
    expect(screen.getByText('Fictional saved context')).toBeInTheDocument();
  });

  it('does not bring the patient back when the form resets after sign-out (Rule 4)', async () => {
    const settleNavigation = holdOpeningOfSavedNote();
    const user = await reviewWithOpenEdit(props);
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    expect(screen.getByLabelText('Patient')).toHaveValue('');

    await settleNavigation();
    await user.type(screen.getByLabelText(/Session Notes/), 'x');

    expect(screen.getByLabelText('Patient')).toHaveValue('');
    expect(screen.queryByText('Fictional saved context')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link patient' })).toBeEnabled();
  });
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
