import { z } from 'zod';

import { toStorableText } from '@/lib/utils/storable-text';

import { listPageParamsSchema, listSearchSchema, singleParam } from './list-params';

/**
 * Note Zod schemas — Rule 3 boundary for Server Actions that generate,
 * save, and update clinical notes.
 *
 * Phase 4 extends generateNoteSchema with `templateId` + optional `patientId`
 * (both UUIDs). New schemas: saveNoteSchema, updateNoteSectionsSchema,
 * updateSectionStyleSchema, noteIdSchema.
 */

export const generateNoteSchema = z.object({
  noteType: z.enum(['daily_note', 'initial_eval', 'progress_note', 'discharge']),
  modality: z.enum(['in_person', 'telehealth']).optional(),
  duration: z.coerce.number().int().min(1).max(480).optional(),
  patientContext: z.string().overwrite(toStorableText).trim().max(500).optional(),
  quickNotes: z.string().overwrite(toStorableText).trim().min(10, 'Please provide more detail').max(5000),
  // Phase 4 additions — required for template-driven generation (Plan 04-03).
  // Made optional in the schema so existing callers don't break; Plan 04-03
  // will make templateId required once the generation path is cut over.
  templateId: z.guid().optional(),
  patientId: z.guid().nullable().optional(),
});

export type GenerateNoteInput = z.infer<typeof generateNoteSchema>;
export type Modality = z.infer<typeof generateNoteSchema>['modality'];

/**
 * noteIdSchema — URL param validation for /dashboard/notes/[id] routes.
 */
export const noteIdSchema = z.guid();

/** Longest section content a save or edit accepts; the edit UI caps input to match. */
export const NOTE_SECTION_MAX_LENGTH = 10000;

/**
 * A single section in the saved note content JSONB array.
 * sectionId references note_template_sections.id.
 * title is a denormalized snapshot captured at save time.
 */
const noteSectionSchema = z.object({
  sectionId: z.guid(),
  title: z.string().min(1).max(100),
  content: z.string().max(NOTE_SECTION_MAX_LENGTH),
});

/**
 * Longest section accepted as the AI's own text. Above the limit for a save, so
 * a clinician can still trim a section the model made too long.
 */
const GENERATED_SECTION_MAX_LENGTH = 100_000;

/**
 * The draft as generateNoteAction returned it. The server checks it against the
 * fingerprint it stored then.
 */
const generatedDraftSchema = z.object({
  generationId: z.guid(),
  salt: z.string().min(1).max(100),
  content: z.array(noteSectionSchema.extend({
    content: z.string().max(GENERATED_SECTION_MAX_LENGTH),
  })).min(1).max(20),
});

/**
 * saveNoteSchema — accepted by saveNoteAction (Plan 04-03).
 *
 * B-3: `patientContextSnapshot` is explicitly declared. Without this field
 * Zod strict-mode strips the key on parse and saveNoteAction can't persist
 * the context snapshot captured at generation time.
 */
export const saveNoteSchema = z.object({
  visitDate: z.iso.date()
    .refine(value => !value.startsWith('0000-'))
    // UTC may still be on the previous day when a clinician is east of UTC.
    .refine(value => value <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)),
  templateId: z.guid(),
  patientId: z.guid().nullable().optional(),
  noteType: z.enum(['daily_note', 'initial_eval', 'progress_note', 'discharge']),
  /** Every section with the review edits applied, in the draft's order. */
  content: z.array(noteSectionSchema).min(1).max(20),
  draft: generatedDraftSchema,
  /** Goes up each time the browser saves, so a late save can't undo a newer one. */
  attempt: z.coerce.number().int().min(1).max(1000),
  quickNotes: z.string().overwrite(toStorableText).trim().min(10).max(5000),
  patientContextSnapshot: z.string().max(2000).nullable().optional(),
  modality: z.enum(['in_person', 'telehealth']).nullable().optional(),
  durationMinutes: z.coerce.number().int().min(1).max(480).nullable().optional(),
  generationTimeMs: z.coerce.number().int().min(0).nullable().optional(),
});

export type SaveNoteInput = z.infer<typeof saveNoteSchema>;

/**
 * updateNoteSectionsSchema — accepted by updateNoteSectionsAction.
 *
 * `expectedUpdatedAt` is the optimistic-lock token — the client reads
 * `note.updatedAt` from the Server Component and round-trips the ISO string
 * back; the DAL compares to clinical_notes.updated_at in the WHERE clause.
 *
 * `sections` is a sparse Record<sectionId, newContent> — only edited sections
 * appear. At least one section must be present.
 */
export const updateNoteSectionsSchema = z.object({
  noteId: z.guid(),
  expectedUpdatedAt: z.string().datetime(),
  sections: z
    .record(z.guid(), z.string().max(NOTE_SECTION_MAX_LENGTH))
    .refine(
      (v) => Object.keys(v).length > 0,
      'At least one section must be provided'
    ),
});

export type UpdateNoteSectionsInput = z.infer<typeof updateNoteSectionsSchema>;

/**
 * updateSectionStyleSchema — per-user style preferences overlay.
 * At least one of verbosity/styling must be present.
 */
export const updateSectionStyleSchema = z
  .object({
    sectionId: z.guid(),
    verbosity: z.enum(['concise', 'detailed']).optional(),
    styling: z.enum(['paragraph', 'bullets']).optional(),
  })
  .refine(
    (v) => v.verbosity !== undefined || v.styling !== undefined,
    'At least one of verbosity or styling is required'
  );

export type UpdateSectionStyleInput = z.infer<typeof updateSectionStyleSchema>;

const noteTypeFilterSchema = z.enum(['daily_note', 'initial_eval', 'progress_note', 'discharge']);

/**
 * notesListParamsSchema — Rule 3 boundary for the /dashboard/notes URL.
 *
 * Extends the shared `page` param with the two notes-specific filters. See
 * list-params.ts for why every field is array-normalized and degrades to a
 * default rather than throwing.
 */
export const notesListParamsSchema = listPageParamsSchema.extend({
  noteType: singleParam(noteTypeFilterSchema).optional().catch(undefined),
  patientId: singleParam(z.guid()).optional().catch(undefined),
});

export type NotesListParams = z.infer<typeof notesListParamsSchema>;

/**
 * Body of a notes search. Unlike the URL params, a bad filter is rejected:
 * dropping it would show matches from outside the list being searched.
 */
export const noteListSearchSchema = listSearchSchema.extend({
  noteType: noteTypeFilterSchema.optional(),
  patientId: z.guid().optional(),
});
