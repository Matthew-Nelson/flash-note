import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { toNoteListItem } from '@/lib/utils/list-items';
import { createMockNote } from '@/test/factories/clinical-note-factory';

const searchNoteList = vi.hoisted(() => vi.fn<(form: FormData) => Promise<unknown>>());
vi.mock('@/actions/notes', () => ({ searchNoteList }));
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/notes' }));

import { SearchNotes } from './SearchNotes';

const PATIENT_ID = '00000000-0000-0000-0000-0000000abcde';

// Debounce, paging, errors and clearing are covered in ListSearch.test.tsx.
describe('SearchNotes', () => {
  async function searchFor(term: string) {
    render(
      <SearchNotes noteType="initial_eval" patientId={PATIENT_ID} toolbar={null}>Unsearched list</SearchNotes>,
    );
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search notes' }), term);
  }

  it("lists matching notes within the page's filters", async () => {
    const note = toNoteListItem({ ...createMockNote({ id: 'n1' }), patientFirstName: null, patientLastName: null });
    searchNoteList.mockResolvedValue({ success: true, data: { items: [note], total: 1 } });
    await searchFor('ROM');
    expect(await screen.findByRole('table', { name: 'Your notes' })).toHaveTextContent('Patient reports ROM improving.');
    expect(Object.fromEntries(searchNoteList.mock.lastCall![0])).toEqual({
      query: 'ROM', page: '1', noteType: 'initial_eval', patientId: PATIENT_ID,
    });
    expect(screen.getByRole('status')).toHaveTextContent('1 note found');
  });

  it('shows the empty state when nothing matches', async () => {
    searchNoteList.mockResolvedValue({ success: true, data: { items: [], total: 0 } });
    await searchFor('zebra');
    expect(await screen.findByRole('heading', { level: 2, name: 'No matching notes' })).toBeInTheDocument();
    expect(screen.getByText('Try a different search term.')).toBeInTheDocument();
  });

  it('shows curated error copy', async () => {
    searchNoteList.mockResolvedValue({ success: false, error: 'internal_error' });
    await searchFor('knee');
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
  });

  // Regression: the control had three different names (visible label,
  // placeholder, aria-label). The visible label must be the accessible name.
  it('takes its accessible name from the visible label, with no aria-label', () => {
    render(<SearchNotes toolbar={null}>Unsearched list</SearchNotes>);
    expect(screen.getByRole('searchbox')).not.toHaveAttribute('aria-label');
    expect(screen.getByText('Search notes').tagName).toBe('LABEL');
  });
});
