'use client';

import type { ReactNode } from 'react';
import { searchNoteList } from '@/actions/notes';
import { ListSearch } from '@/components/ListSearch';
import type { NoteType } from '@/lib/types';
import { mapNoteError } from './error-messages';
import { NoteListTable, NoteListTableSkeleton } from './NoteListTable';

interface SearchNotesProps {
  /** The page's own filters; a search stays within them. */
  noteType?: NoteType;
  patientId?: string;
  toolbar: ReactNode;
  /** The unsearched list. */
  children: ReactNode;
}

/** Search for /dashboard/notes. See ListSearch for why the term is never in the URL. */
export function SearchNotes({
  noteType,
  patientId,
  toolbar,
  children,
}: SearchNotesProps): React.ReactElement {
  return (
    <ListSearch
      inputId="note-search"
      label="Search notes"
      placeholder="Search by note content"
      noun={{ one: 'note', many: 'notes' }}
      search={searchNoteList}
      filters={{ noteType, patientId }}
      mapError={mapNoteError}
      renderItems={(notes) => <NoteListTable notes={notes} />}
      renderEmpty={() => (
        <div className="py-4 border-y border-fn-border">
          <h2 className="text-fn-lg font-semibold text-fn-text-primary">No matching notes</h2>
          <p className="text-fn-sm text-fn-text-secondary max-w-md">Try a different search term.</p>
        </div>
      )}
      skeleton={<NoteListTableSkeleton />}
      toolbar={toolbar}
    >
      {children}
    </ListSearch>
  );
}
