import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { loadRecentWork } from '@/actions/notes';
import { RecentWork } from './RecentWork';

vi.mock('@/actions/notes', () => ({ loadRecentWork: vi.fn() }));

describe('RecentWork', () => {
  it('requests nothing until reveal and ignores late results after logout', async () => {
    const user = userEvent.setup();
    let finish!: (result: Awaited<ReturnType<typeof loadRecentWork>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof loadRecentWork>>>(resolve => { finish = resolve; });
    vi.mocked(loadRecentWork).mockReturnValueOnce(pending);
    render(<RecentWork />);
    expect(loadRecentWork).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Show records' }));
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await act(async () => {
      finish({ success: true, data: {
        patients: [{ id: 'one', name: 'Test Patient', lastActivity: new Date() }], notes: [],
      } });
      await pending;
    });
    expect(screen.queryByText('Test Patient')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show records' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the visit date alongside the updated timestamp when available', async () => {
    vi.mocked(loadRecentWork).mockResolvedValueOnce({ success: true, data: {
      patients: [],
      notes: [
        { id: 'one', noteType: 'daily_note', updatedAt: new Date(), patientName: 'Test Patient', patientId: 'patient', visitDate: '2026-04-17' },
        { id: 'two', noteType: 'daily_note', updatedAt: new Date(), patientName: null, patientId: null, visitDate: null },
      ],
    } });
    const user = userEvent.setup();
    render(<RecentWork />);
    await user.click(screen.getByRole('button', { name: 'Show records' }));
    expect(screen.getByText('Visit 2026-04-17')).toBeVisible();
    expect(screen.getAllByText(/Visit /)).toHaveLength(1);
    expect(screen.getAllByText(/Daily note · Updated /)).toHaveLength(2);
  });

  it('clears records when the tab is hidden', async () => {
    vi.mocked(loadRecentWork).mockResolvedValueOnce({ success: true, data: {
      patients: [{ id: 'one', name: 'Test Patient', lastActivity: new Date() }], notes: [],
    } });
    const user = userEvent.setup();
    render(<RecentWork />);
    await user.click(screen.getByRole('button', { name: 'Show records' }));
    expect(screen.getByText('Test Patient')).toBeVisible();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    hidden.mockRestore();
    expect(screen.queryByText('Test Patient')).not.toBeInTheDocument();
  });
});
