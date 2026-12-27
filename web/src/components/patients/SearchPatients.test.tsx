import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { toPatientListItem } from '@/lib/utils/list-items';
import { createMockPatient } from '@/test/factories/patient-factory';

const searchPatientList = vi.hoisted(() => vi.fn());
vi.mock('@/actions/patients', () => ({ searchPatientList, archivePatientAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/patients',
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { SearchPatients } from './SearchPatients';

// Debounce, paging, errors and clearing are covered in ListSearch.test.tsx.
describe('SearchPatients', () => {
  async function searchFor(term: string) {
    render(<SearchPatients toolbar={null}>Unsearched list</SearchPatients>);
    await userEvent.type(screen.getByRole('searchbox', { name: /search patients by name/i }), term);
  }

  it('lists matching patients', async () => {
    const patient = toPatientListItem(createMockPatient({ id: 'p1', firstName: 'Jane', lastName: 'Doe' }));
    searchPatientList.mockResolvedValue({ success: true, data: { items: [patient], total: 1 } });
    await searchFor('Jane');
    expect(await screen.findByRole('link', { name: 'Jane Doe' })).toHaveAttribute('href', '/dashboard/patients/p1');
    expect(screen.getByRole('status')).toHaveTextContent('1 patient found');
  });

  it('names the term when nothing matches', async () => {
    searchPatientList.mockResolvedValue({ success: true, data: { items: [], total: 0 } });
    await searchFor('zelda');
    expect(await screen.findByRole('heading', { level: 2, name: 'No patients match "zelda"' })).toBeInTheDocument();
  });

  it('shows curated error copy', async () => {
    searchPatientList.mockResolvedValue({ success: false, error: 'rate_limit_exceeded' });
    await searchFor('Jane');
    expect(await screen.findByText('Too many requests. Please wait a moment and try again.')).toBeInTheDocument();
  });
});
