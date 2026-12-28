import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  mockSaveNoteAction
    .mockReturnValueOnce(new Promise((resolve) => { failSave = resolve; }))
    .mockReturnValueOnce(new Promise(() => {}));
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
});

it('stays locked after a successful save, while the saved note is opening', async () => {
  mockSaveNoteAction.mockResolvedValue({ success: true, data: { id: 'n1' } });
  const user = await reviewWithOpenEdit();

  await user.click(screen.getByRole('button', { name: 'Save note' }));

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/notes/n1'));
  expect(screen.getByRole('button', { name: /Save note/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Discard and edit session notes' })).toBeDisabled();
});
