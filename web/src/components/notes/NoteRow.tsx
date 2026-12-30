import { LocalDate } from '@/components/LocalDate';
import { formatCalendarDate } from '@/lib/utils/calendar-date';
import Link from 'next/link';

import type { NoteListItem } from '@/lib/types';
import { NOTE_TYPE_LABELS } from '@/lib/utils/note-type-labels';

interface NoteRowProps {
  note: NoteListItem;
}

/**
 * NoteRow — one row in the /dashboard/notes table.
 *
 * Visit date links to detail page. Patient column links to patient detail when the
 * note is linked. Preview shows the start of section 0's content (typically
 * Subjective), to identify the note rather than to review it.
 */
export function NoteRow({ note }: NoteRowProps) {
  return (
    <tr role="row">
      <td role="cell" className="tabular-nums">
        <Link
          href={`/dashboard/notes/${note.id}`}
          className="inline-block text-fn-primary hover:underline"
        >
          <span className="sm:sr-only">Visit</span> {note.visitDate ? formatCalendarDate(note.visitDate) : 'undated'}
        </Link>
      </td>
      <td role="cell" className="font-semibold">
        {note.patientName && note.patientId ? (
          <Link
            href={`/dashboard/patients/${note.patientId}`}
            className="text-fn-primary hover:underline"
          >
            {note.patientName}
          </Link>
        ) : (
          <span className="font-normal text-fn-text-secondary">—</span>
        )}
      </td>
      <td role="cell" className="record-meta">{NOTE_TYPE_LABELS[note.noteType]}</td>
      <td role="cell" className="record-meta capitalize text-fn-text-secondary">
        {note.modality?.replace('_', ' ') ?? '—'}
      </td>
      <td role="cell" className="record-meta record-created text-fn-text-secondary tabular-nums">
        <span className="sm:hidden">Created </span>
        <LocalDate date={note.createdAt} />
      </td>
      <td role="cell" className="record-preview text-fn-text-secondary">
        <span className="block truncate">{note.preview}</span>
      </td>
    </tr>
  );
}
