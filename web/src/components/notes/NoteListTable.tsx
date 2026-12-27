import type { NoteListItem } from '@/lib/types';
import { NoteRow } from './NoteRow';

interface NoteListTableProps {
  notes: readonly NoteListItem[];
}

/** Table for /dashboard/notes, used by the server-rendered list and by search results. */
export function NoteListTable({ notes }: NoteListTableProps): React.ReactElement {
  return (
    <div className="rounded-fn-base border border-fn-border overflow-x-auto bg-fn-bg-card">
      <table className="w-full">
        <caption className="sr-only">Your notes</caption>
        <thead className="bg-fn-bg-secondary">
          <tr className="border-b border-fn-border">
            <th scope="col" className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Date
            </th>
            <th scope="col" className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Type
            </th>
            <th scope="col" className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Patient
            </th>
            <th scope="col" className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Modality
            </th>
            <th scope="col" className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Preview
            </th>
          </tr>
        </thead>
        <tbody>
          {notes.map((note) => (
            <NoteRow key={note.id} note={note} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NoteListTableSkeleton(): React.ReactElement {
  const ghostRows = Array.from({ length: 5 });

  return (
    <div
      className="rounded-fn-base border border-fn-border overflow-hidden"
      aria-busy="true"
    >
      <div className="bg-fn-bg-secondary h-10" aria-hidden="true" />
      <ul className="divide-y divide-fn-border">
        {ghostRows.map((_, idx) => (
          <li key={idx} className="px-4 py-4 grid grid-cols-5 gap-4 items-center">
            <div className="h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
            <div className="h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
            <div className="h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
            <div className="h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
            <div className="h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer" />
          </li>
        ))}
      </ul>
    </div>
  );
}
