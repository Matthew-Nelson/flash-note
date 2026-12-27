import type {
  ClinicalNoteWithPatient,
  NoteListItem,
  Patient,
  PatientListItem,
} from '@/lib/types';

/**
 * Reduce records to what a list row shows. List rows can be Client Components,
 * so whatever they are given is sent to the browser.
 */

// Formatted here, not in the row: a row rendered in the browser would use its
// time zone, which can be a day off from the server's HTML and the other list.
function formatCreated(date: Date): string {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function toPatientListItem(patient: Patient): PatientListItem {
  const { id, firstName, lastName, dateOfBirth, pronoun, createdAt } = patient;
  return {
    id,
    firstName,
    lastName,
    dateOfBirth,
    pronoun,
    addedOn: formatCreated(createdAt),
  };
}

const PREVIEW_LENGTH = 100;

export function toNoteListItem(note: ClinicalNoteWithPatient): NoteListItem {
  const { id, patientId, visitDate, noteType, modality } = note;
  const first = note.content[0]?.content ?? '';
  return {
    id,
    patientId,
    visitDate,
    noteType,
    modality,
    createdOn: formatCreated(note.createdAt),
    patientName: note.patientFirstName
      ? `${note.patientFirstName} ${note.patientLastName ?? ''}`.trim()
      : null,
    preview: first.length <= PREVIEW_LENGTH ? first : `${first.slice(0, PREVIEW_LENGTH - 3)}…`,
  };
}
