import type { GenerateNoteResponse } from '@/actions/notes';

type FieldErrors = Record<string, string[]>;

export type NoteStage =
  | { name: 'editing'; error: string | null; fieldErrors: FieldErrors | null }
  | { name: 'generating' }
  | { name: 'reviewing'; note: GenerateNoteResponse; saveError: string | null; confirmDiscard: boolean }
  | { name: 'saving'; note: GenerateNoteResponse; stored: boolean };

export type NoteStageEvent =
  | { type: 'inputRejected'; fieldErrors: FieldErrors }
  | { type: 'fieldEdited'; field: string }
  | { type: 'generateStarted' }
  | { type: 'generated'; note: GenerateNoteResponse }
  | { type: 'generateFailed'; error: string; fieldErrors?: FieldErrors }
  | { type: 'discardRequested' }
  | { type: 'discardCancelled' }
  | { type: 'discarded' }
  | { type: 'saveStarted' }
  | { type: 'saveFailed'; error: string }
  | { type: 'saveConfirmed' }
  | { type: 'cleared' };

export const INITIAL_NOTE_STAGE: NoteStage = { name: 'editing', error: null, fieldErrors: null };

/**
 * An event that does not belong to the current stage is ignored, so a response
 * that arrives late cannot bring back a draft that was cleared. The stage can't
 * tell two requests of the same kind apart; the form checks that before it
 * dispatches.
 *
 * A stored note stays in `saving`, which has no way back to review, so it can't
 * be saved twice. Opening the note usually unmounts the form; if another
 * navigation replaces that one, a new form takes its place.
 */
export function noteStageReducer(stage: NoteStage, event: NoteStageEvent): NoteStage {
  if (event.type === 'cleared') return INITIAL_NOTE_STAGE;

  switch (stage.name) {
    case 'editing':
      switch (event.type) {
        case 'inputRejected':
          return { name: 'editing', error: 'validation_error', fieldErrors: event.fieldErrors };
        case 'fieldEdited':
          return clearFieldError(stage, event.field);
        case 'generateStarted':
          return { name: 'generating' };
        default:
          return stage;
      }
    case 'generating':
      switch (event.type) {
        case 'generated':
          return { name: 'reviewing', note: event.note, saveError: null, confirmDiscard: false };
        case 'generateFailed':
          return { name: 'editing', error: event.error, fieldErrors: event.fieldErrors ?? null };
        default:
          return stage;
      }
    case 'reviewing':
      switch (event.type) {
        case 'discardRequested':
          return { ...stage, confirmDiscard: true };
        case 'discardCancelled':
          return { ...stage, confirmDiscard: false };
        case 'discarded':
          return INITIAL_NOTE_STAGE;
        case 'saveStarted':
          return { name: 'saving', note: stage.note, stored: false };
        default:
          return stage;
      }
    case 'saving':
      if (stage.stored) return stage;
      switch (event.type) {
        case 'saveFailed':
          return { name: 'reviewing', note: stage.note, saveError: event.error, confirmDiscard: false };
        case 'saveConfirmed':
          return { ...stage, stored: true };
        default:
          return stage;
      }
  }
}

function clearFieldError(stage: Extract<NoteStage, { name: 'editing' }>, field: string): NoteStage {
  if (!stage.fieldErrors?.[field]) return stage;
  const fieldErrors = { ...stage.fieldErrors };
  delete fieldErrors[field];
  const resolved = !Object.keys(fieldErrors).length && stage.error === 'validation_error';
  return { name: 'editing', error: resolved ? null : stage.error, fieldErrors };
}
