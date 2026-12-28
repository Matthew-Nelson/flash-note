import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateNoteResponse } from '@/actions/notes';
import { detectHallucinations } from '@/server/services/note-generation/hallucination-detector';
import { NoteGenerationForm } from './NoteGenerationForm';

// Runs the real detector and the real review screen; only the action is faked.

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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard/notes/new',
}));

vi.mock('./GeneratingNote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./GeneratingNote')>()),
  MIN_SKELETON_MS: 0,
}));

const CONTENT = [
  { sectionId: 'sub', title: 'Subjective', content: 'Compliance with home program at 80%.' },
  { sectionId: 'obj', title: 'Objective', content: 'Flexion 115°, extension 5°. Quadriceps 4+/5.' },
];

const panel = () => screen.queryByRole('group', { name: /^Check \d+ numbers? before saving$/ });
const listed = () => screen.queryAllByRole('listitem').map((li) => li.textContent);

async function generate(quickNotes: string) {
  const user = userEvent.setup();
  render(<NoteGenerationForm />);
  await user.type(screen.getByLabelText(/Session Notes/), quickNotes);
  await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
  await screen.findByRole('heading', { name: 'Daily Note Draft' });
  return user;
}

async function editObjective(user: ReturnType<typeof userEvent.setup>, content: string) {
  await user.click(screen.getByRole('button', { name: 'Edit Objective section' }));
  const editor = screen.getByLabelText('Edit Objective section content');
  await user.clear(editor);
  await user.type(editor, content);
}

describe('unsupported numbers on the review screen', () => {
  beforeEach(() => {
    mockGenerateNoteAction.mockImplementation((formData) => {
      const data: GenerateNoteResponse = {
        templateId: '00000000-0000-0000-0000-000000000001',
        content: CONTENT,
        draft: { generationId: 'g1', salt: 's1' },
        patientContext: null,
        hallucinationIssues: detectHallucinations(formData.get('quickNotes') as string, CONTENT),
        metadata: { generationTimeMs: 1000 },
      };
      return Promise.resolve({ success: true, data });
    });
    mockSaveNoteAction.mockResolvedValue({ success: false, error: 'internal_error' });
  });

  it('lists what the shorthand does not support and describes the focused heading with it', async () => {
    await generate('quad 4+, HEP 80%');

    expect(listed()).toEqual(['Objective: 115°, 5°']);
    const heading = screen.getByRole('heading', { name: 'Daily Note Draft' });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleDescription('Check 2 numbers before saving');
  });

  it('shows no panel when every number is supported', async () => {
    await generate('flex 115 ext 5 quad 4+, HEP 80%');

    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Daily Note Draft' })).not.toHaveAttribute('aria-describedby');
  });

  it('drops a number once the section is saved without it, and only then', async () => {
    const user = await generate('quad 4+, HEP 80%');

    // "115°" still ends in "5°", which is no longer a number of its own.
    await editObjective(user, 'Flexion 115°.');
    expect(listed()).toEqual(['Objective: 115°, 5°']);
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(listed()).toEqual(['Objective: 115°']);

    await editObjective(user, 'Flexion improving.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(panel()).not.toBeInTheDocument();
  });

  it('keeps the list when an edit is cancelled or leaves the number in place', async () => {
    const user = await generate('quad 4+, HEP 80%');

    await editObjective(user, 'Nothing measured.');
    await user.click(screen.getByRole('button', { name: 'Cancel editing Objective section' }));
    expect(listed()).toEqual(['Objective: 115°, 5°']);

    await editObjective(user, 'Knee flexion 115°, extension 5° today.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(listed()).toEqual(['Objective: 115°, 5°']);
  });

  it.each([
    ['115 degrees', 'Flexion 115 degrees.', ['Objective: 115 degrees']],
    ['115 deg', 'Flexion 115 deg.', ['Objective: 115 deg']],
    ['115-degree', 'A 115-degree arc.', ['Objective: 115-degree']],
    ['both spellings', 'Flexion 115 degrees, then 115° again.', ['Objective: 115 degrees']],
    ['the number without its unit', 'Flexion 115.', []],
    ['the number with another unit', 'Rode for 115 min.', []],
    ['a longer number ending in it', 'Flexion 2115°.', []],
  ])('after an edit to %s, lists only a flagged degree still in the section', async (_name, content, expected) => {
    const user = await generate('ext 5, quad 4+, HEP 80%');
    expect(listed()).toEqual(['Objective: 115°']);

    await editObjective(user, content);
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(listed()).toEqual(expected);
  });

  it('tells a respaced strength grade from a different one', async () => {
    const user = await generate('flex 115 ext 5, HEP 80%');
    expect(listed()).toEqual(['Objective: 4+/5']);

    await editObjective(user, 'Quadriceps 4+ / 5.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(listed()).toEqual(['Objective: 4+ / 5']);

    await editObjective(user, 'Quadriceps 4/5.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(panel()).not.toBeInTheDocument();
  });

  it('lists a number drafted in two spellings once, until both are gone', async () => {
    const content = [{ ...CONTENT[1], content: 'Flexion 115°. Held at 115 degrees.' }];
    mockGenerateNoteAction.mockResolvedValue({
      success: true,
      data: {
        templateId: '00000000-0000-0000-0000-000000000001',
        content,
        draft: { generationId: 'g1', salt: 's1' },
        patientContext: null,
        hallucinationIssues: detectHallucinations('', content),
        metadata: { generationTimeMs: 1000 },
      } satisfies GenerateNoteResponse,
    });
    const user = await generate('knee flexion');
    expect(listed()).toEqual(['Objective: 115°']);
    expect(panel()).toHaveAccessibleName('Check 1 number before saving');

    await editObjective(user, 'Held at 115 degrees.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(listed()).toEqual(['Objective: 115 degrees']);
  });

  it('updates the count and list inside the same live region', async () => {
    const user = await generate('quad 4+, HEP 80%');
    const region = panel()?.closest('[aria-live="polite"]');
    expect(region).toHaveTextContent('Check 2 numbers before saving');

    await editObjective(user, 'Flexion 115 degrees.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(region).toBeInTheDocument();
    expect(region).toHaveTextContent('Check 1 number before saving');
    expect(region).toHaveTextContent('115 degrees');

    await editObjective(user, 'Flexion improving.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(region).toBeInTheDocument();
    expect(region).toBeEmptyDOMElement();
  });

  it('drops a number moved to another section', async () => {
    const user = await generate('ext 5, quad 4+, HEP 80%');

    await user.click(screen.getByRole('button', { name: 'Edit Subjective section' }));
    await user.type(screen.getByLabelText('Edit Subjective section content'), ' Flexion 115°.');
    await user.click(screen.getByRole('button', { name: 'Save Subjective section' }));
    await editObjective(user, 'Flexion improving.');
    await user.click(screen.getByRole('button', { name: 'Save Objective section' }));
    expect(panel()).not.toBeInTheDocument();
  });

  it('replaces the list when the note is generated again', async () => {
    const user = await generate('quad 4+, HEP 80%');

    await user.click(screen.getByRole('button', { name: 'Discard and edit session notes' }));
    await user.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(panel()).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Session Notes/), ', flex 115');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await screen.findByRole('heading', { name: 'Daily Note Draft' });
    expect(listed()).toEqual(['Objective: 5°']);
  });

  it('does not send the list with the saved note', async () => {
    const user = await generate('quad 4+, HEP 80%');
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(mockSaveNoteAction).toHaveBeenCalledTimes(1));
    const saved = mockSaveNoteAction.mock.calls[0][0];
    expect(JSON.parse(saved.get('content') as string)).toEqual(CONTENT);
    expect([...saved.keys()].sort()).toEqual([
      'attempt', 'content', 'draft', 'generationTimeMs', 'modality', 'noteType', 'quickNotes', 'templateId', 'visitDate',
    ]);
    expect(Object.keys(JSON.parse(saved.get('draft') as string) as object)).toEqual(['generationId', 'salt', 'content', 'patientContext']);
  });

  it('is cleared on logout (Rule 4)', async () => {
    await generate('quad 4+, HEP 80%');
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });

    expect(panel()).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('115°');
  });
});
