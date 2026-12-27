import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/types/actions';
import type { ListSearchPage } from '@/lib/types';

const nav = vi.hoisted(() => ({ pathname: '/dashboard/things' }));
// No router: a search that navigated would throw here.
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

const reportActionFailure = vi.hoisted(() => vi.fn());
vi.mock('@/lib/telemetry', () => ({ reportActionFailure }));

import { ListSearch } from './ListSearch';

type Response = ActionResult<ListSearchPage<string>>;

const search = vi.fn<(form: FormData) => Promise<Response>>();
const found = (items: string[], total = items.length): Response => ({ success: true, data: { items, total } });

function view(filters?: Record<string, string | undefined>) {
  return (
    <ListSearch
      inputId="thing-search"
      label="Search things"
      placeholder="Search by name"
      noun={{ one: 'thing', many: 'things' }}
      search={search}
      filters={filters}
      mapError={(code) => `Curated ${code}`}
      renderItems={(items) => <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>}
      renderEmpty={(term) => <h2>{`Nothing matches "${term}"`}</h2>}
      skeleton={<p>Skeleton</p>}
      toolbar={<a href="/new">Add</a>}
    >
      <p>Unsearched list</p>
    </ListSearch>
  );
}

const box = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search things' });
const lastForm = () => Object.fromEntries(search.mock.lastCall![0]);

// fireEvent, not userEvent: RTL's asyncWrapper awaits a setTimeout that vitest's
// fake timers never fire, so userEvent hangs while timers are faked.
function type(value: string) {
  fireEvent.change(box(), { target: { value } });
}
async function elapse(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
async function searchFor(value: string) {
  type(value);
  await elapse(250);
}

describe('ListSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('scrollTo', vi.fn());
    nav.pathname = '/dashboard/things';
    search.mockResolvedValue(found(['Match']));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the unsearched list and toolbar until something is typed', async () => {
    render(view());
    expect(screen.getByText('Unsearched list')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add' })).toBeInTheDocument();

    await searchFor('   ');
    expect(box()).toHaveValue('   ');
    expect(search).not.toHaveBeenCalled();
    expect(screen.getByText('Unsearched list')).toBeInTheDocument();
  });

  // Native submission serializes named inputs into the URL.
  it('has nothing a browser could submit or save', () => {
    render(view());
    expect(box()).not.toHaveAttribute('name');
    expect(box().form).toBeNull();
    expect(box()).toHaveAttribute('autocomplete', 'off');
    expect(box()).toHaveAttribute('maxlength', '100');
  });

  it('debounces typing by 250ms and sends the trimmed term in the body', async () => {
    render(view());
    type('k');
    await elapse(249);
    type(' knee ');
    await elapse(249);
    expect(search).not.toHaveBeenCalled();
    await elapse(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(lastForm()).toEqual({ query: 'knee', page: '1' });
    expect(screen.getByText('Match')).toBeInTheDocument();
    expect(screen.queryByText('Unsearched list')).not.toBeInTheDocument();
  });

  it('sends only the filters that are set', async () => {
    render(view({ noteType: 'initial_eval', patientId: undefined }));
    await searchFor('knee');
    expect(lastForm()).toEqual({ query: 'knee', page: '1', noteType: 'initial_eval' });
  });

  it('keeps focus in the input while searching and after results arrive', async () => {
    render(view());
    const input = box();
    input.focus();
    await searchFor('knee');
    expect(box()).toBe(input);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('knee');
  });

  it('does not search again when only surrounding spaces change', async () => {
    render(view());
    await searchFor('knee');
    await searchFor('knee ');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending search when the term is typed back', async () => {
    render(view());
    await searchFor('knee');
    type('knees');
    await elapse(100);
    await searchFor('knee');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('replaces old matches with a skeleton while a new term loads', async () => {
    render(view());
    await searchFor('knee');
    search.mockReturnValue(new Promise(() => {}));
    await searchFor('hip');
    expect(screen.getByText('Skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Match')).not.toBeInTheDocument();
  });

  it('ignores a response that arrives after a newer search', async () => {
    const slow = Promise.withResolvers<Response>();
    search.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(found(['Newer']));
    render(view());
    await searchFor('kn');
    await searchFor('knee');
    expect(screen.getByText('Newer')).toBeInTheDocument();
    slow.resolve(found(['Stale']));
    await elapse(0);
    expect(screen.getByText('Newer')).toBeInTheDocument();
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
  });

  it('returns to the unsearched list at once when cleared, ignoring the open request', async () => {
    const slow = Promise.withResolvers<Response>();
    search.mockReturnValueOnce(slow.promise);
    render(view());
    await searchFor('knee');
    type('');
    expect(screen.getByText('Unsearched list')).toBeInTheDocument();
    slow.resolve(found(['Stale']));
    await elapse(0);
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('shows the empty state for the searched term', async () => {
    search.mockResolvedValue(found([]));
    render(view());
    await searchFor('zelda');
    expect(screen.getByRole('heading', { name: 'Nothing matches "zelda"' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  // Rule 13: the region must already be in the DOM when its text changes.
  it('announces progress and results through one persistent status region', async () => {
    const pending = Promise.withResolvers<Response>();
    search.mockReturnValueOnce(pending.promise);
    render(view());
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    await searchFor('knee');
    expect(status).toHaveTextContent('Searching things');
    pending.resolve(found(['Match']));
    await elapse(0);
    expect(status).toHaveTextContent(/^1 thing found$/);
    search.mockResolvedValue(found([]));
    await searchFor('zelda');
    expect(status).toHaveTextContent('No things found');
    expect(screen.getByRole('status')).toBe(status);
  });

  // The box is ahead of the results until the debounce fires.
  describe('while a changed term waits to be searched', () => {
    const expectOnlyPending = () => {
      expect(screen.getByText('Skeleton')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^Searching things$/);
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
      expect(screen.queryByRole('heading')).not.toBeInTheDocument();
      expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    };

    it('does not show a response for the previous term', async () => {
      const slow = Promise.withResolvers<Response>();
      search.mockReturnValueOnce(slow.promise);
      render(view());
      await searchFor('knee');
      type('hip');
      slow.resolve(found(['Knee row'], 101));
      await elapse(0);
      expectOnlyPending();
      await elapse(250);
      expect(lastForm()).toEqual({ query: 'hip', page: '1' });
      expect(screen.getByText('Match')).toBeInTheDocument();
    });

    it('takes down settled rows, count and pager at once', async () => {
      search.mockResolvedValueOnce(found(['Knee row'], 101));
      render(view());
      await searchFor('knee');
      type('hip');
      expectOnlyPending();
    });

    it('takes down the empty state at once', async () => {
      search.mockResolvedValueOnce(found([]));
      render(view());
      await searchFor('knee');
      type('hip');
      expectOnlyPending();
    });

    it('takes down the error and its retry at once', async () => {
      search.mockResolvedValueOnce({ success: false, error: 'internal_error' });
      render(view());
      await searchFor('knee');
      type('hip');
      expectOnlyPending();
      expect(screen.queryByText('Curated internal_error')).not.toBeInTheDocument();
    });

    it('shows the previous term again, without a request, when it is typed back', async () => {
      search.mockResolvedValueOnce(found(['Knee row'], 101));
      render(view());
      await searchFor('knee');
      type('hip');
      await elapse(100);
      await searchFor('knee');
      expect(search).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Knee row')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('101 things found, page 1 of 3');
    });

    it('still gets the results when an unanswered term is typed back', async () => {
      const slow = Promise.withResolvers<Response>();
      search.mockReturnValueOnce(slow.promise);
      render(view());
      await searchFor('knee');
      type('hip');
      await elapse(100);
      type('knee ');
      await elapse(250);
      slow.resolve(found(['Knee row']));
      await elapse(0);
      expect(search).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Knee row')).toBeInTheDocument();
    });

    it('still searches when a space is added during the debounce', async () => {
      render(view());
      await searchFor('knee');
      type('hip');
      await elapse(100);
      await searchFor('hip ');
      expect(search).toHaveBeenCalledTimes(2);
      expect(lastForm()).toEqual({ query: 'hip', page: '1' });
      expect(screen.getByText('Match')).toBeInTheDocument();
    });

    it('searches the term typed back before the newer search has rendered', async () => {
      search.mockImplementation((form) => {
        const query = form.get('query');
        return Promise.resolve(found([`Row for ${typeof query === 'string' ? query : ''}`]));
      });
      render(view());
      await searchFor('knee');
      type('knees');
      // One act: the debounce fires and the box changes with no render between.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
        type('knee');
      });
      await elapse(250);
      expect(lastForm()).toEqual({ query: 'knee', page: '1' });
      expect(screen.getByText('Row for knee')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^1 thing found$/);
      // A new search, not a page change.
      expect(window.scrollTo).not.toHaveBeenCalled();
    });
  });

  describe('pagination', () => {
    const pager = () => screen.getByRole('navigation', { name: 'Search results pagination' });
    const button = (name: string) => within(pager()).getByRole('button', { name });

    beforeEach(() => {
      search.mockImplementation((form) => {
        const page = form.get('page');
        return Promise.resolve(found([`Row on page ${typeof page === 'string' ? page : ''}`], 101));
      });
    });

    it('pages through results with the total, keeping rows and focus while loading', async () => {
      render(view());
      await searchFor('knee');
      expect(pager()).toHaveTextContent('Page 1 of 3 · 101 things');
      expect(button('Previous')).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(button('Previous'));
      expect(search).toHaveBeenCalledTimes(1);

      const next = button('Next');
      next.focus();
      fireEvent.click(next);
      fireEvent.click(next); // ignored while the first is loading
      expect(screen.getByText('Row on page 1')).toBeInTheDocument();
      await elapse(0);
      expect(search).toHaveBeenCalledTimes(2);
      expect(lastForm()).toEqual({ query: 'knee', page: '2' });
      expect(screen.getByText('Row on page 2')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('101 things found, page 2 of 3');
      expect(window.scrollTo).toHaveBeenCalledWith(0, 0);

      fireEvent.click(next);
      await elapse(0);
      expect(next).toHaveFocus();
      expect(next).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(button('Previous'));
      await elapse(0);
      expect(pager()).toHaveTextContent('Page 2 of 3');
    });

    it('does not scroll for a page that lands after the term has changed', async () => {
      render(view());
      await searchFor('knee');
      fireEvent.click(button('Next'));
      type('hip');
      await elapse(0);
      expect(window.scrollTo).not.toHaveBeenCalled();
    });

    it('starts a new term on page 1', async () => {
      render(view());
      await searchFor('knee');
      fireEvent.click(button('Next'));
      await elapse(0);
      await searchFor('hip');
      expect(lastForm()).toEqual({ query: 'hip', page: '1' });
    });
  });

  describe('a results page emptied by archiving', () => {
    async function openPage2(...responses: Response[]) {
      search.mockResolvedValueOnce(found(['First'], 51));
      for (const response of responses) search.mockResolvedValueOnce(response);
      render(view());
      await searchFor('knee');
      const next = screen.getByRole('button', { name: 'Next' });
      next.focus();
      fireEvent.click(next);
      await elapse(0);
    }

    it('loads the last page that still has matches, and keeps keyboard focus', async () => {
      await openPage2(found([], 50), found(['Still here'], 50));
      expect(search).toHaveBeenCalledTimes(3);
      expect(lastForm()).toEqual({ query: 'knee', page: '1' });
      expect(screen.getByText('Still here')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^50 things found$/);
      expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
      expect(box()).toHaveFocus();
    });

    it('stops after one more request and offers a retry', async () => {
      await openPage2(found([], 50), found([], 50));
      search.mockResolvedValue(found([], 50));
      await elapse(1000);
      expect(search).toHaveBeenCalledTimes(3);
      expect(screen.getByText('Curated internal_error')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('shows the empty state without a pager when nothing matches any more', async () => {
      await openPage2(found([], 0));
      expect(search).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('heading', { name: 'Nothing matches "knee"' })).toBeInTheDocument();
      expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
      expect(box()).toHaveFocus();
    });
  });

  describe('failures', () => {
    it('moves focus to the input when paging fails, and retries that page', async () => {
      search.mockResolvedValueOnce(found(['First'], 101));
      render(view());
      await searchFor('knee');
      const next = screen.getByRole('button', { name: 'Next' });
      next.focus();
      search.mockResolvedValueOnce({ success: false, error: 'internal_error' });
      fireEvent.click(next);
      await elapse(0);
      expect(screen.queryByText('First')).not.toBeInTheDocument();
      expect(box()).toHaveFocus();

      search.mockResolvedValueOnce(found(['Second'], 101));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await elapse(0);
      expect(lastForm()).toEqual({ query: 'knee', page: '2' });
      expect(screen.getByText('Second')).toBeInTheDocument();
    });

    it('does not take focus from somewhere else on the page', async () => {
      search.mockResolvedValueOnce(found(['First'], 101));
      render(view());
      await searchFor('knee');
      search.mockResolvedValueOnce({ success: false, error: 'internal_error' });
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      screen.getByRole('link', { name: 'Add' }).focus();
      await elapse(0);
      expect(screen.getByRole('link', { name: 'Add' })).toHaveFocus();
    });

    it('shows and announces curated copy, and retries the same search', async () => {
      search.mockResolvedValueOnce({ success: false, error: 'rate_limit_exceeded' });
      const { container } = render(view());
      const alert = container.querySelector('[aria-live="assertive"]');
      expect(alert).toBeEmptyDOMElement();
      await searchFor('knee');
      expect(alert).toHaveTextContent('Curated rate_limit_exceeded');
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      expect(screen.queryByText('Unsearched list')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(box()).toHaveFocus();
      await elapse(0);
      expect(lastForm()).toEqual({ query: 'knee', page: '1' });
      expect(screen.getByText('Match')).toBeInTheDocument();
      expect(alert).toBeEmptyDOMElement();
    });

    it('handles a request that never got a response', async () => {
      const dropped = new Error('Failed to fetch');
      search.mockRejectedValueOnce(dropped);
      render(view());
      await searchFor('knee');
      expect(screen.getByText('Curated internal_error')).toBeInTheDocument();
      expect(reportActionFailure).toHaveBeenCalledWith(dropped);
    });
  });

  describe('clearing PHI (Rule 4)', () => {
    async function expectCleared(clear: () => void) {
      await searchFor('Marjorie');
      expect(screen.getByText('Match')).toBeInTheDocument();
      search.mockClear();
      type('Marjorie B'); // still inside the debounce when cleared
      act(clear);
      expect(box()).toHaveValue('');
      expect(screen.queryByText('Match')).not.toBeInTheDocument();
      await elapse(250);
      expect(search).not.toHaveBeenCalled();
    }

    it('drops the term, results and pending search on logout', async () => {
      render(view());
      await expectCleared(() => void window.dispatchEvent(new CustomEvent('flashnote:logout')));
    });

    it('drops them on navigation', async () => {
      const { rerender } = render(view());
      await expectCleared(() => {
        nav.pathname = '/dashboard/elsewhere';
        rerender(view());
      });
    });

    it('does not search after unmounting', async () => {
      const { unmount } = render(view());
      type('Marjorie');
      unmount();
      await elapse(250);
      expect(search).not.toHaveBeenCalled();
    });
  });
});
