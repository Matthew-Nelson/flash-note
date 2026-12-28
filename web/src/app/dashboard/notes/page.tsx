import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';

import { getSession } from '@/server/lib/get-session';
import { findClinicalNotesByScope } from '@/server/dal';
import { logger } from '@/server/lib/logger';
import { notesListParamsSchema } from '@/lib/schemas';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toNoteListItem } from '@/lib/utils/list-items';
import type { NoteType } from '@/lib/types';
import { TopBar } from '@/components/TopBar';
import { AnnounceLoading, ListLoadingStatus } from '@/components/ListLoadingStatus';
import { PagerNav } from '@/components/ListPager';
import { NoteListTable, NoteListTableSkeleton } from '@/components/notes/NoteListTable';
import { SearchNotes } from '@/components/notes/SearchNotes';

const PAGER_LINK_CLASSES =
  'btn-secondary inline-flex min-h-[44px] items-center justify-center px-3 py-1.5 text-sm';

interface Props {
  // Next.js resolves a repeated param (?page=1&page=2) to string[], so this mirrors
  // what the framework actually delivers rather than the happy path.
  // notesListParamsSchema normalizes and validates it (Rule 3).
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * /dashboard/notes — notes list Server Component.
 *
 * Rule 5 + Rule 8: session guard, DAL for listing via user scope.
 * URL-driven filters: ?patientId=... ?noteType=... ?page=... The search term is
 * never one of them (see ListSearch).
 * Pagination: 50 per page. "New note" CTA linked in the header.
 *
 * The key also gives each page and filter a fresh <Suspense>, so its skeleton
 * shows.
 */
export default async function NotesPage({ searchParams }: Props) {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');

  const { page, noteType, patientId } = notesListParamsSchema.parse(
    await searchParams
  );

  return (
    <>
      <TopBar title="Notes" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6">
        <ListLoadingStatus>
          <SearchNotes
            // New on every server render: a click on the sidebar link for this list
            // keeps the URL, and must still clear a search. Searching and paging
            // through results don't render the page, so they never remount this.
            key={crypto.randomUUID()}
            noteType={noteType}
            patientId={patientId}
            toolbar={
              <Link href="/dashboard/notes/new" className="btn-primary mb-4 px-4 py-2.5 text-sm">
                New note
              </Link>
            }
          >
            <Suspense
              fallback={
                <>
                  <AnnounceLoading message="Loading notes" />
                  <NoteListTableSkeleton />
                </>
              }
            >
              <NotesTable
                userId={session.userId}
                patientId={patientId}
                noteType={noteType}
                page={page}
              />
            </Suspense>
          </SearchNotes>
        </ListLoadingStatus>
      </main>
    </>
  );
}

interface NotesTableProps {
  userId: string;
  patientId?: string;
  noteType?: NoteType;
  page: number;
}

export async function NotesTable({ userId, patientId, noteType, page }: NotesTableProps) {
  const offset = (page - 1) * LIST_PAGE_SIZE;

  const { notes, total } = await findClinicalNotesByScope(
    { type: 'user', userId },
    { patientId, noteType, limit: LIST_PAGE_SIZE, offset },
  );

  // The patient id is deliberately NOT logged: a boolean is enough to debug the
  // filter path.
  logger.info(
    {
      source: 'page_notes_list',
      userId,
      page,
      noteType,
      filteredByPatient: patientId !== undefined,
      resultCount: notes.length,
    },
    'Notes list rendered',
  );

  const totalPages = Math.max(Math.ceil(total / LIST_PAGE_SIZE), 1);
  const isFiltered = Boolean(patientId || noteType);

  function pageHref(target: number): string {
    return `/dashboard/notes?${new URLSearchParams({
      ...(patientId ? { patientId } : {}),
      ...(noteType ? { noteType } : {}),
      page: String(target),
    }).toString()}`;
  }

  // An old link, or records archived since it was made. Without this the list
  // would claim to be empty.
  if (page > totalPages) redirect(pageHref(totalPages));

  return (
    <>
      {notes.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 px-5 text-center border-y border-fn-border">
          <h2 className="display-type text-3xl text-fn-text-primary mb-2">
            {isFiltered ? 'No matching notes' : 'No notes yet'}
          </h2>
          <p className="text-fn-sm text-fn-text-secondary max-w-md">
            {isFiltered
              ? 'No notes match these filters.'
              : 'Generate your first note to start building your clinical history.'}
          </p>
        </div>
      ) : (
        <NoteListTable notes={notes.map(toNoteListItem)} />
      )}

      <PagerNav
        label="Notes pagination"
        visible={totalPages > 1}
        className="mt-4 flex items-center justify-between"
      >
        <p className="text-fn-sm text-fn-text-secondary">
          Page {page} of {totalPages} · {total} {total === 1 ? 'note' : 'notes'}
        </p>
        <div className="flex gap-2">
          {page > 1 && (
            <Link href={pageHref(page - 1)} rel="prev" className={PAGER_LINK_CLASSES}>
              Previous
            </Link>
          )}
          {page < totalPages && (
            <Link href={pageHref(page + 1)} rel="next" className={PAGER_LINK_CLASSES}>
              Next
            </Link>
          )}
        </div>
      </PagerNav>
    </>
  );
}
