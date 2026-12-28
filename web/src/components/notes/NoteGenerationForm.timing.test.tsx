import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { generateNoteAction } from '@/actions/notes';
import { MIN_SKELETON_MS } from './GeneratingNote';
import { NoteGenerationForm } from './NoteGenerationForm';

vi.mock('@/actions/patients', () => ({
  searchNotePatients: vi.fn(),
  loadNotePatient: vi.fn(),
  createPatientAction: vi.fn(),
}));
vi.mock('@/actions/notes', () => ({ generateNoteAction: vi.fn(), saveNoteAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard/notes/new',
}));

const NOTE = {
  success: true as const,
  data: {
    templateId: '00000000-0000-0000-0000-000000000001',
    content: [
      { sectionId: '00000000-0000-0000-0000-000000000011', title: 'Subjective', content: 'Reports pain 5/10.' },
    ],
    draft: { generationId: 'g1', salt: 's1' },
    patientContext: null,
    hallucinationIssues: [],
    metadata: { generationTimeMs: 1 },
  },
};

const skeleton = () => screen.queryByRole('heading', { name: 'Writing your note…' });
const review = () => screen.queryByRole('heading', { name: 'Daily Note Draft' });

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function submit() {
  render(<NoteGenerationForm />);
  fireEvent.change(screen.getByLabelText(/Session Notes/), { target: { value: 'Pt knee pain 5/10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
  await advance(0);
}

describe('minimum skeleton time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds an instant note until the minimum has passed', async () => {
    vi.mocked(generateNoteAction).mockResolvedValue(NOTE);
    await submit();

    await advance(MIN_SKELETON_MS - 1);
    expect(skeleton()).toBeInTheDocument();
    expect(review()).not.toBeInTheDocument();

    await advance(1);
    expect(skeleton()).not.toBeInTheDocument();
    expect(review()).toBeInTheDocument();
  });

  it('adds nothing to a note that took longer than the minimum', async () => {
    vi.mocked(generateNoteAction).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(NOTE), MIN_SKELETON_MS * 2)),
    );
    await submit();

    await advance(MIN_SKELETON_MS * 2 - 1);
    expect(skeleton()).toBeInTheDocument();
    await advance(1);
    expect(review()).toBeInTheDocument();
  });

  it('shows an error without waiting', async () => {
    vi.mocked(generateNoteAction).mockResolvedValue({ success: false, error: 'rate_limit_exceeded' });
    await submit();

    expect(skeleton()).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('drops a held note when the user signs out (Rule 4)', async () => {
    vi.mocked(generateNoteAction).mockResolvedValue(NOTE);
    await submit();

    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await advance(MIN_SKELETON_MS);

    expect(review()).not.toBeInTheDocument();
    expect(screen.queryByText('Reports pain 5/10.')).not.toBeInTheDocument();
  });
});

describe('original session notes across the change from skeleton to draft', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([true, false])('keeps the panel as the reader left it (open: %s)', async (open) => {
    vi.mocked(generateNoteAction).mockResolvedValue(NOTE);
    await submit();
    if (open) fireEvent.click(screen.getByText('Original session notes'));
    await advance(MIN_SKELETON_MS);

    expect(review()).toBeInTheDocument();
    const shorthand = screen.getByText('Pt knee pain 5/10');
    if (open) expect(shorthand).toBeVisible();
    else expect(shorthand).not.toBeVisible();

    fireEvent.click(screen.getByText('Original session notes'));
    await advance(1);
    if (open) expect(shorthand).not.toBeVisible();
    else expect(shorthand).toBeVisible();
  });
});
