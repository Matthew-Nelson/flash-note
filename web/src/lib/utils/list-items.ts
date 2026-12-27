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

export function toPatientListItem(patient: Patient): PatientListItem {
  const { id, firstName, lastName, dateOfBirth, pronoun, createdAt } = patient;
  return { id, firstName, lastName, dateOfBirth, pronoun, createdAt };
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
    // Formatted here so a note shows the same date in the server-rendered list
    // and in search results, whatever the browser's time zone.
    createdOn: note.createdAt.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
    patientName: note.patientFirstName
      ? `${note.patientFirstName} ${note.patientLastName ?? ''}`.trim()
      : null,
    preview: first.length <= PREVIEW_LENGTH ? first : `${first.slice(0, PREVIEW_LENGTH - 3)}…`,
  };
}
