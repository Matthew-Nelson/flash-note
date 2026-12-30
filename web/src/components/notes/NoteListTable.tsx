import type { NoteListItem } from '@/lib/types';
import { NoteRow } from './NoteRow';

interface NoteListTableProps {
  notes: readonly NoteListItem[];
}

/** Table for /dashboard/notes, used by the server-rendered list and by search results. */
export function NoteListTable({ notes }: NoteListTableProps): React.ReactElement {
  return (
    <div className="rounded-fn-base border border-fn-border overflow-x-auto bg-fn-bg-card">
      <table role="table" className="record-table notes-table">
        <caption className="sr-only">Your notes</caption>
        <thead>
          <tr role="row">
            <th role="columnheader" scope="col" className="label-caps">Visit</th>
            <th role="columnheader" scope="col" className="label-caps">Patient</th>
            <th role="columnheader" scope="col" className="label-caps">Type</th>
            <th role="columnheader" scope="col" className="label-caps">Modality</th>
            <th role="columnheader" scope="col" className="label-caps">Created</th>
            <th role="columnheader" scope="col" className="label-caps record-preview">Preview</th>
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
      className="rounded-fn-base border border-fn-border overflow-hidden bg-fn-bg-card"
      aria-busy="true"
    >
      <div className="hidden sm:block bg-fn-bg-secondary h-7 border-b border-fn-border" aria-hidden="true" />
      <ul className="divide-y divide-fn-border">
        {ghostRows.map((_, idx) => (
          <li key={idx} className="px-3 h-[73px] sm:h-[53px] xl:h-[calc(1.25rem+2*var(--fn-row-pad)+1px)] grid grid-cols-5 gap-3 items-center">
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
