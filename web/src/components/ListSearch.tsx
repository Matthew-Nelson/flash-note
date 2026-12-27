'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Input } from '@/components/ui';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { LIST_PAGE_SIZE, MAX_SEARCH_LENGTH } from '@/lib/search-limits';
import { reportActionFailure } from '@/lib/telemetry';
import type { ListSearchPage } from '@/lib/types';
import type { ActionResult } from '@/lib/types/actions';

interface ListSearchProps<T> {
  inputId: string;
  label: string;
  ariaLabel?: string;
  placeholder: string;
  noun: { one: string; many: string };
  /** Server Action. Receives `query`, `page` and any `filters` in the request body. */
  search: (form: FormData) => Promise<ActionResult<ListSearchPage<T>>>;
  /** Filters already applied to the unsearched list. */
  filters?: Record<string, string | undefined>;
  mapError: (code: string) => string;
  renderItems: (items: T[]) => ReactNode;
  renderEmpty: (term: string) => ReactNode;
  skeleton: ReactNode;
  toolbar: ReactNode;
  /** The unsearched list, shown while the box is empty. */
  children: ReactNode;
}

interface SearchState<T> {
  term: string;
  page: number;
  pending: boolean;
  error: string | null;
  result: (ListSearchPage<T> & { page: number }) | null;
}

const DEBOUNCE_MS = 250;

function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
}

/** Matches were archived since the last request, so this page no longer exists. */
function isEmptied({ items, total }: ListSearchPage<unknown>): boolean {
  return items.length === 0 && total > 0;
}

/**
 * Search box for a server-rendered list. The unsearched list is passed as
 * `children`; typing swaps it for results from a Server Action.
 *
 * The term is often a patient's name, so it stays in memory and in the request
 * body. It must not reach the router: URLs are kept by request logs, the CDN
 * and browser history. The input has no `name` and no form for the same reason,
 * so nothing can submit it natively before hydration. The cost is that a search
 * can't be bookmarked or restored by a refresh or Back.
 *
 * The pages give this component a new key on every server render, so any
 * navigation to them clears the search.
 */
export function ListSearch<T>({
  inputId,
  label,
  ariaLabel,
  placeholder,
  noun,
  search,
  filters = {},
  mapError,
  renderItems,
  renderEmpty,
  skeleton,
  toolbar,
  children,
}: ListSearchProps<T>): React.ReactElement {
  const [query, setQuery] = useState('');
  const [state, setState] = useState<SearchState<T> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pagerRef = useRef<HTMLElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Only the latest request may update the results.
  const requestRef = useRef(0);
  // The term last sent. A ref, because the debounce can send one before a
  // render, and handlers would still see the previous term in `state`.
  const searchedRef = useRef<string | null>(null);

  const cleanupRef = useRef(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    requestRef.current++;
    searchedRef.current = null;
    setQuery('');
    setState(null);
  });
  usePhiCleanup(cleanupRef);

  useEffect(() => {
    const cleanup = cleanupRef.current;
    return (): void => cleanup();
  }, []);

  async function fetchPage(term: string, page: number): Promise<ActionResult<ListSearchPage<T>>> {
    const form = new FormData();
    form.set('query', term);
    form.set('page', String(page));
    for (const [name, value] of Object.entries(filters)) {
      if (value) form.set(name, value);
    }
    try {
      return await search(form);
    } catch (error) {
      // No usable response: the connection dropped or a deploy replaced the action.
      reportActionFailure(error);
      return { success: false, error: 'internal_error' };
    }
  }

  async function run(term: string, page: number): Promise<void> {
    const request = ++requestRef.current;
    // Paging keeps the current rows (and the focused pager button) on screen. A
    // new term must not show the old term's matches under it.
    const paging = searchedRef.current === term && state?.term === term && state.result !== null;
    searchedRef.current = term;
    setState({ term, page, pending: true, error: null, result: paging ? state.result : null });

    let response = await fetchPage(term, page);
    if (request !== requestRef.current) return;
    if (response.success && isEmptied(response.data)) {
      // Load the last page that does exist. One attempt only: if that is empty
      // too, fail with a retry button instead of chasing a changing list.
      page = pageCount(response.data.total);
      response = await fetchPage(term, page);
      if (request !== requestRef.current) return;
      if (response.success && isEmptied(response.data)) response = { success: false, error: 'internal_error' };
    }
    if (response.success && response.data.total === 0) page = 1;

    const pagerStays = response.success && pageCount(response.data.total) > 1;
    // The focused button is about to unmount; don't drop keyboard focus.
    if (!pagerStays && pagerRef.current?.contains(document.activeElement)) {
      inputRef.current?.focus();
    }
    setState({
      term,
      page,
      pending: false,
      error: response.success ? null : mapError(response.error),
      result: response.success ? { ...response.data, page } : null,
    });
    // As a page link would; the pager is below the rows.
    // Not if the box has moved on: this page is then hidden.
    if (paging && response.success && inputRef.current?.value.trim() === term) window.scrollTo(0, 0);
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>): void {
    const value = e.target.value;
    const term = value.trim();
    if (!term) {
      cleanupRef.current();
      setQuery(value);
      return;
    }
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    // Same term (e.g. a trailing space): keep the results and their page.
    if (term === searchedRef.current) return;
    debounceRef.current = setTimeout(() => void run(term, 1), DEBOUNCE_MS);
  }

  function changePage(page: number): void {
    if (state && !state.pending) void run(state.term, page);
  }

  // `state` belongs to the last term searched, and the box runs ahead of it until
  // the debounce fires. Hidden here rather than discarded, so that typing the
  // term back restores its results, or keeps its open request, at no extra cost.
  const view: SearchState<T> | null =
    state && state.term !== query.trim()
      ? { ...state, pending: true, error: null, result: null }
      : state;
  const result = view?.result ?? null;
  const totalPages = result ? pageCount(result.total) : 1;
  const count = result ? `${result.total} ${result.total === 1 ? noun.one : noun.many}` : '';

  let status = '';
  if (view?.pending) status = `Searching ${noun.many}`;
  else if (result?.total === 0) status = `No ${noun.many} found`;
  else if (result) {
    status = `${count} found${totalPages > 1 ? `, page ${result.page} of ${totalPages}` : ''}`;
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 mb-5">
        <div className="flex-1 min-w-[12rem]">
          <div className="mb-4 max-w-md">
            <Input
              ref={inputRef}
              id={inputId}
              label={label}
              aria-label={ariaLabel}
              type="search"
              // Keeps the browser from saving the term or restoring it on Back.
              autoComplete="off"
              value={query}
              onChange={handleChange}
              placeholder={placeholder}
              maxLength={MAX_SEARCH_LENGTH}
            />
          </div>
        </div>
        {toolbar}
      </div>

      {/* Always mounted, so assistive tech has a change to announce (Rule 13). */}
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
      <div aria-live="assertive" className="text-fn-error text-fn-base">
        {view?.error}
      </div>

      {view === null && children}
      {view?.pending && !result && skeleton}
      {view?.error && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={() => {
            // This button is about to unmount; don't drop keyboard focus.
            inputRef.current?.focus();
            void run(view.term, view.page);
          }}
        >
          Try again
        </Button>
      )}
      {view && result && (
        <div aria-busy={view.pending} className={view.pending ? 'opacity-60' : undefined}>
          {result.items.length === 0 ? renderEmpty(view.term) : renderItems(result.items)}
          {totalPages > 1 && (
            <nav
              ref={pagerRef}
              aria-label="Search results pagination"
              className="mt-4 flex items-center justify-between"
            >
              <p className="text-fn-sm text-fn-text-secondary">
                Page {result.page} of {totalPages} · {count}
              </p>
              <div className="flex gap-2">
                <PagerButton
                  available={result.page > 1}
                  onClick={() => changePage(result.page - 1)}
                >
                  Previous
                </PagerButton>
                <PagerButton
                  available={result.page < totalPages}
                  onClick={() => changePage(result.page + 1)}
                >
                  Next
                </PagerButton>
              </div>
            </nav>
          )}
        </div>
      )}
    </>
  );
}

/** aria-disabled, not disabled or unmounted, so reaching the last page keeps keyboard focus. */
function PagerButton({
  available,
  onClick,
  children,
}: {
  available: boolean;
  onClick: () => void;
  children: ReactNode;
}): React.ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-disabled={!available}
      className={available ? '' : 'opacity-50 cursor-not-allowed'}
      onClick={available ? onClick : undefined}
    >
      {children}
    </Button>
  );
}
