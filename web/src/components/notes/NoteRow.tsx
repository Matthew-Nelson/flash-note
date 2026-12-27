import { formatCalendarDate } from '@/lib/utils/calendar-date';
import Link from 'next/link';

import type { NoteListItem } from '@/lib/types';

const NOTE_TYPE_LABELS: Record<string, string> = {
  daily_note: 'Daily Note',
  initial_eval: 'Initial Eval',
  progress_note: 'Progress Note',
  discharge: 'Discharge',
};

interface NoteRowProps {
  note: NoteListItem;
}

/**
 * NoteRow — one row in the /dashboard/notes table.
 *
 * Date links to detail page. Patient column links to patient detail when the
 * note is linked. Preview shows the first 100 chars of section 0's content
 * (typically Subjective).
 */
export function NoteRow({ note }: NoteRowProps) {
  return (
    <tr className="border-b border-fn-border last:border-b-0 hover:bg-fn-bg-primary">
      <td className="px-3 py-3 align-top text-fn-base">
        <Link
          href={`/dashboard/notes/${note.id}`}
          className="text-fn-primary hover:underline"
        >
          {note.visitDate && <span className="block">Visit {formatCalendarDate(note.visitDate)}</span>}
          Created {note.createdOn}
        </Link>
      </td>
      <td className="px-3 py-3 align-top text-fn-base text-fn-text-primary">
        {NOTE_TYPE_LABELS[note.noteType] ?? note.noteType}
      </td>
      <td className="px-3 py-3 align-top text-fn-base">
        {note.patientName && note.patientId ? (
          <Link
            href={`/dashboard/patients/${note.patientId}`}
            className="text-fn-primary hover:underline"
          >
            {note.patientName}
          </Link>
        ) : (
          <span className="text-fn-text-secondary">—</span>
        )}
      </td>
      <td className="px-3 py-3 align-top text-fn-base text-fn-text-primary capitalize">
        {note.modality?.replace('_', ' ') ?? '—'}
      </td>
      <td className="px-3 py-3 align-top text-fn-base text-fn-text-secondary max-w-[300px]">
        <span className="line-clamp-2">{note.preview}</span>
      </td>
    </tr>
  );
}
