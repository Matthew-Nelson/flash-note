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
    vi.mocked(loadRecentWork).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<RecentWork />);
    expect(loadRecentWork).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Show records' }));
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await act(async () => {
      finish({ success: true, data: {
        patients: [{ id: 'one', name: 'Test Patient', lastActivity: new Date() }], notes: [],
      } });
    });
    expect(screen.queryByText('Test Patient')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show records' })).toHaveAttribute('aria-expanded', 'false');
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
