import { describe, expect, it } from 'vitest';
import type { GenerateNoteResponse } from '@/actions/notes';
import {
  INITIAL_NOTE_STAGE,
  noteStageReducer,
  type NoteStage,
  type NoteStageEvent,
} from './note-stage';

const note: GenerateNoteResponse = {
  templateId: 't1',
  content: [{ sectionId: 's1', title: 'Subjective', content: 'Drafted.' }],
  draft: { generationId: 'g1', salt: 's1' },
  patientContext: null,
  hallucinationIssues: [],
  metadata: { generationTimeMs: 1000 },
};
const otherNote: GenerateNoteResponse = { ...note, templateId: 't2' };

const editing: NoteStage = {
  name: 'editing',
  error: 'validation_error',
  fieldErrors: { quickNotes: ['too short'], duration: ['too long'] },
};
const generating: NoteStage = { name: 'generating' };
const reviewing: NoteStage = { name: 'reviewing', note, saveError: null, confirmDiscard: false };
const confirming: NoteStage = { ...reviewing, confirmDiscard: true };
const saving: NoteStage = { name: 'saving', note, stored: false };
const stored: NoteStage = { name: 'saving', note, stored: true };

const events: NoteStageEvent[] = [
  { type: 'inputRejected', fieldErrors: {} },
  { type: 'fieldEdited', field: 'quickNotes' },
  { type: 'generateStarted' },
  { type: 'generated', note: otherNote },
  { type: 'generateFailed', error: 'ai_timeout' },
  { type: 'discardRequested' },
  { type: 'discardCancelled' },
  { type: 'discarded' },
  { type: 'saveStarted' },
  { type: 'saveFailed', error: 'internal_error' },
  { type: 'saveConfirmed' },
];

describe('noteStageReducer', () => {
  it('starts in editing with no errors', () => {
    expect(INITIAL_NOTE_STAGE).toEqual({ name: 'editing', error: null, fieldErrors: null });
  });

  it('keeps editing when the input is rejected', () => {
    const fieldErrors = { quickNotes: ['too short'] };
    expect(noteStageReducer(INITIAL_NOTE_STAGE, { type: 'inputRejected', fieldErrors })).toEqual({
      name: 'editing',
      error: 'validation_error',
      fieldErrors,
    });
  });

  it('drops earlier errors when generation starts', () => {
    expect(noteStageReducer(editing, { type: 'generateStarted' })).toEqual(generating);
  });

  it('moves a generated note to review', () => {
    expect(noteStageReducer(generating, { type: 'generated', note })).toEqual(reviewing);
  });

  it.each([
    [undefined, null],
    [{ quickNotes: ['too short'] }, { quickNotes: ['too short'] }],
  ])('returns to editing when generation fails with field errors %j', (fieldErrors, expected) => {
    expect(
      noteStageReducer(generating, { type: 'generateFailed', error: 'ai_timeout', fieldErrors }),
    ).toEqual({ name: 'editing', error: 'ai_timeout', fieldErrors: expected });
  });

  it('opens and closes the discard confirmation without losing the note or the save error', () => {
    const failed: NoteStage = { ...reviewing, saveError: 'internal_error' };
    const asked = noteStageReducer(failed, { type: 'discardRequested' });
    expect(asked).toEqual({ ...failed, confirmDiscard: true });
    expect(noteStageReducer(asked, { type: 'discardCancelled' })).toEqual(failed);
  });

  it('returns to a clean editing stage when the draft is discarded', () => {
    expect(noteStageReducer(confirming, { type: 'discarded' })).toEqual(INITIAL_NOTE_STAGE);
  });

  it('drops the previous save error when a save starts, and keeps the note when it fails', () => {
    const failed: NoteStage = { ...reviewing, saveError: 'internal_error' };
    const started = noteStageReducer(failed, { type: 'saveStarted' });
    expect(started).toEqual(saving);
    expect(noteStageReducer(started, { type: 'saveFailed', error: 'template_unavailable' })).toEqual({
      ...reviewing,
      saveError: 'template_unavailable',
    });
  });

  it('marks the note as stored when the save is confirmed', () => {
    expect(noteStageReducer(saving, { type: 'saveConfirmed' })).toEqual(stored);
  });

  it.each(events)('ignores $type once the note is stored', (event) => {
    expect(noteStageReducer(stored, event)).toBe(stored);
  });

  describe('field errors', () => {
    it('clears one field and keeps the alert while another field is still wrong', () => {
      expect(noteStageReducer(editing, { type: 'fieldEdited', field: 'duration' })).toEqual({
        name: 'editing',
        error: 'validation_error',
        fieldErrors: { quickNotes: ['too short'] },
      });
    });

    it('clears the alert with the last field error', () => {
      const last: NoteStage = {
        name: 'editing',
        error: 'validation_error',
        fieldErrors: { duration: ['too long'] },
      };
      expect(noteStageReducer(last, { type: 'fieldEdited', field: 'duration' })).toMatchObject({
        error: null,
      });
    });

    it('keeps an error that is not about the input', () => {
      const failed: NoteStage = { name: 'editing', error: 'ai_timeout', fieldErrors: null };
      expect(noteStageReducer(failed, { type: 'fieldEdited', field: 'quickNotes' })).toBe(failed);
    });
  });

  it.each([editing, generating, confirming, saving, stored])('clears everything from $name', (stage) => {
    expect(noteStageReducer(stage, { type: 'cleared' })).toEqual(INITIAL_NOTE_STAGE);
  });

  // Includes a late response: a note, a generation error or a save error that
  // arrives after the stage it belongs to has gone.
  describe('events that do not belong to the stage', () => {
    const accepted: Record<NoteStage['name'], NoteStageEvent['type'][]> = {
      editing: ['inputRejected', 'fieldEdited', 'generateStarted'],
      generating: ['generated', 'generateFailed'],
      reviewing: ['discardRequested', 'discardCancelled', 'discarded', 'saveStarted'],
      saving: ['saveFailed', 'saveConfirmed'],
    };
    const ignored = [editing, generating, confirming, saving].flatMap((stage) =>
      events
        .filter((event) => !accepted[stage.name].includes(event.type))
        .map((event) => ({ stage, event })),
    );

    it.each(ignored)('ignores $event.type while $stage.name', ({ stage, event }) => {
      expect(noteStageReducer(stage, event)).toBe(stage);
    });
  });
});
