import { NoteListTableSkeleton } from '@/components/notes/NoteListTable';

/**
 * /dashboard/notes loading skeleton.
 *
 * Toolbar + ghost rows with shimmer animation. Route-level fallback: it renders
 * while the route itself suspends (a fresh navigation to /dashboard/notes, which
 * awaits the session). The notes query lives behind a component-level boundary
 * inside page.tsx, so a search or a page change shows only the ghost rows.
 */
export default function NotesLoading() {
  return (
    <>
      <div aria-hidden="true" className="h-fn-bar border-b border-fn-border bg-fn-bg-card" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6" aria-busy="true">
        <div className="mb-3 flex items-center justify-between">
          <div className="h-[var(--fn-control-h)] w-64 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
          <div className="h-[var(--fn-control-h)] w-20 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
        </div>
        <NoteListTableSkeleton />
      </main>
    </>
  );
}
