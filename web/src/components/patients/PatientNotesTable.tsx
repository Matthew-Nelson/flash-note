import { LocalDate } from '@/components/LocalDate';
import { formatCalendarDate } from '@/lib/utils/calendar-date';
import Link from 'next/link';

import type { ClinicalNoteWithPatient, Patient } from '@/lib/types';

interface PatientNotesTableProps {
  patient: Patient;
  /** Notes to display. Chronological newest-first from findClinicalNotesByScope. */
  notes: readonly ClinicalNoteWithPatient[];
}

const NOTE_TYPE_LABELS: Record<string, string> = {
  daily_note: 'Daily Note',
  initial_eval: 'Initial Eval',
  progress_note: 'Progress Note',
  discharge: 'Discharge',
};

function firstSectionPreview(content: ClinicalNoteWithPatient['content']): string {
  const first = content[0]?.content ?? '';
  if (first.length <= 100) return first;
  return `${first.slice(0, 97)}…`;
}

/**
 * PatientNotesTable — notes list for a single patient.
 *
 * Server Component consumed by /dashboard/patients/[id].
 */
export function PatientNotesTable({
  patient: _patient,
  notes,
}: PatientNotesTableProps): React.ReactElement {
  if (notes.length === 0) {
    return (
      <div className="border-t border-fn-border py-3">
        <h3 className="text-fn-sm font-semibold text-fn-text-primary">
          No notes for this patient yet
        </h3>
        <p className="text-fn-sm text-fn-text-secondary">
          Generate a new note to start building this patient&apos;s clinical history.
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-fn-base border border-fn-border bg-fn-bg-card">
      <table role="table" className="record-table patient-notes-table">
        <caption className="sr-only">Notes for this patient</caption>
        <thead>
          <tr role="row">
            <th role="columnheader" scope="col" className="label-caps">Visit</th>
            <th role="columnheader" scope="col" className="label-caps">Type</th>
            <th role="columnheader" scope="col" className="label-caps">Modality</th>
            <th role="columnheader" scope="col" className="label-caps">Duration</th>
            <th role="columnheader" scope="col" className="label-caps">Created</th>
            <th role="columnheader" scope="col" className="label-caps record-preview">Preview</th>
          </tr>
        </thead>
        <tbody>
          {notes.map((note) => (
            <tr role="row" key={note.id}>
              <td role="cell" className="tabular-nums">
                <Link
                  href={`/dashboard/notes/${note.id}`}
                  className="inline-block text-fn-primary hover:underline"
                >
                  <span className="sm:sr-only">Visit</span> {note.visitDate ? formatCalendarDate(note.visitDate) : 'undated'}
                </Link>
              </td>
              <td role="cell" className="font-semibold">
                {NOTE_TYPE_LABELS[note.noteType] ?? note.noteType}
              </td>
              <td role="cell" className="record-meta record-modality capitalize text-fn-text-secondary">
                {note.modality?.replace('_', ' ') ?? '—'}
              </td>
              <td role="cell" className="record-duration tabular-nums">
                {note.durationMinutes ? `${note.durationMinutes} min` : '—'}
              </td>
              <td role="cell" className="record-meta record-created text-fn-text-secondary tabular-nums">
                <span className="sm:hidden">Created </span>
                <LocalDate date={note.createdAt} />
              </td>
              <td role="cell" className="record-preview text-fn-text-secondary">
                <span className="block truncate">{firstSectionPreview(note.content)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
