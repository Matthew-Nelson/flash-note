'use server';

import {
  generateNoteSchema,
  saveNoteSchema,
  updateNoteSectionsSchema,
  noteIdSchema,
  noteListSearchSchema,
} from '@/lib/schemas/notes';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toNoteListItem } from '@/lib/utils/list-items';
import type { NoteActionResult } from '@/lib/types/actions';
import { findClinicalNotesByScope, findRecentWork } from '@/server/dal';
import { guardAction } from '@/server/lib/action-guard';
import { logger } from '@/server/lib/logger';
import { getRequestContext } from '@/server/lib/request-context';
import { generateDraft, type GenerateNoteResponse } from '@/server/services/note-generation/generate-draft';
import { NoteTransactionAbort, archiveNote, saveNote, updateNoteSections } from '@/server/services/notes';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';
import { sanitizeFieldErrors } from '@/server/lib/validation';
import type { ClinicalNote, ListSearchPage, NoteListItem } from '@/lib/types';

export type { GenerateNoteResponse };

export async function generateNoteAction(
  formData: FormData
): Promise<NoteActionResult<GenerateNoteResponse>> {
  const raw = Object.fromEntries(formData);
  const parsed = generateNoteSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: 'validation_error', fieldErrors: sanitizeFieldErrors(parsed.error.flatten().fieldErrors) };
  }

  // No bucket: this action's limit has to follow the subscription check
  const guard = await guardAction({ resource: 'note_generation', rateLimitBucket: null });
  if (!guard.success) return guard;

  return generateDraft(guard.data, await getRequestContext(), parsed.data);
}

// ---------------------------------------------------------------------------
// Save / update / archive note Server Actions.
// Rule 1 transactions with Rule 9 in-transaction audit.
// ---------------------------------------------------------------------------

/**
 * Allowed field names for saveNoteAction fieldErrors (Rule 2 — preserve field
 * mapping, strip Zod messages). Content is validated as a JSON array; its
 * inner section errors are collapsed under the `content` key.
 */
const SAVE_NOTE_FORM_FIELDS = [
  'templateId',
  'patientId',
  'noteType',
  'visitDate',
  'content',
  'draft',
  'attempt',
  'quickNotes',
  'modality',
  'durationMinutes',
  'generationTimeMs',
] as const;

const UPDATE_NOTE_SECTIONS_FORM_FIELDS = [
  'noteId',
  'expectedUpdatedAt',
  'sections',
] as const;

/**
 * Parse FormData entries, JSON-decoding `content` / `draft` / `sections` payloads that
 * arrive as strings from the client. Returns the decoded record or throws a
 * `SyntaxError` which the caller maps to `validation_error`.
 */
function parseJsonField(
  raw: Record<string, unknown>,
  field: 'content' | 'draft' | 'sections',
): Record<string, unknown> {
  const value = raw[field];
  if (typeof value === 'string') {
    raw[field] = JSON.parse(value) as unknown;
  }
  return raw;
}

/**
 * PHI-in-logs guard: catch-block logs ONLY err + userId + source. Never
 * logs quickNotes, content, patientContext, patient fields, or FormData values.
 */
export async function saveNoteAction(
  formData: FormData,
): Promise<NoteActionResult<{ id: string }>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'save-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const raw = Object.fromEntries(formData) as Record<string, unknown>;
  try {
    parseJsonField(raw, 'content');
    parseJsonField(raw, 'draft');
  } catch {
    return { success: false, error: 'validation_error' };
  }

  const parsed = saveNoteSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...SAVE_NOTE_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const note = await saveNote(session, ctx, parsed.data);
    return { success: true, data: { id: note.id } };
  } catch (err) {
    if (err instanceof NoteTransactionAbort) {
      // The form sends back what it was given, so this is a bug or a forged request.
      if (err.code === 'draft_unverified') {
        logger.error(
          {
            source: 'action_save_note',
            errorType: 'draft_unverified',
            userId: session.userId,
            generationId: parsed.data.draft.generationId,
          },
          'Saved text did not match its generated draft',
        );
      }
      return { success: false, error: err.code };
    }
    // NEVER log PHI — only err + userId + source + errorType.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_save_note',
        errorType: 'save_note_failed',
        userId: session.userId,
      },
      'Save note failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

/**
 * UNIQUE-violation handling: if a concurrent edit makes the note_versions
 * INSERT collide on (note_id, section_id, version) (pg error code 23505), we
 * surface `conflict` — same error code as the optimistic-lock path so clients
 * have one recovery UX.
 *
 * No PHI in logs.
 */
export async function updateNoteSectionsAction(
  formData: FormData,
): Promise<NoteActionResult<{ note: ClinicalNote }>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'update-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const raw = Object.fromEntries(formData) as Record<string, unknown>;
  try {
    parseJsonField(raw, 'sections');
  } catch {
    return { success: false, error: 'validation_error' };
  }

  const parsed = updateNoteSectionsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...UPDATE_NOTE_SECTIONS_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const note = await updateNoteSections(session, ctx, parsed.data);
    return { success: true, data: { note } };
  } catch (err) {
    if (err instanceof NoteTransactionAbort) return { success: false, error: err.code };
    // UNIQUE violation on (note_id, section_id, version) → treat as conflict.
    const pgCode = (err as { code?: string } | null | undefined)?.code;
    if (pgCode === '23505') {
      return { success: false, error: 'conflict' };
    }
    // No PHI in logs.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_update_note_sections',
        errorType: 'update_note_sections_failed',
        userId: session.userId,
        noteId: parsed.data.noteId,
      },
      'Update note sections failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

/** No PHI in logs; the error context contains only IDs. */
export async function archiveNoteAction(
  noteId: string,
): Promise<NoteActionResult<void>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'archive-note' });
  if (!guard.success) return guard;
  const session = guard.data;

  const parsedId = noteIdSchema.safeParse(noteId);
  if (!parsedId.success) return { success: false, error: 'validation_error' };

  const ctx = await getRequestContext();
  try {
    await archiveNote(session, ctx, parsedId.data);
    return { success: true };
  } catch (err) {
    if (err instanceof NoteTransactionAbort) return { success: false, error: err.code };
    // No PHI in logs.
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_archive_note',
        errorType: 'archive_note_failed',
        userId: session.userId,
        noteId: parsedId.data,
      },
      'Archive note failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

export async function loadRecentWork(): Promise<NoteActionResult<Awaited<ReturnType<typeof findRecentWork>>>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'recent' });
  if (!guard.success) return guard;
  const { userId } = guard.data;

  const data = await findRecentWork(userId);
  const { ipAddress, userAgent } = await getRequestContext();
  const audit = { userId, ipAddress, userAgent, status: 'SUCCESS' } as const;
  const patientIds = new Set(data.patients.map(patient => patient.id));
  for (const note of data.notes) {
    if (note.patientId) patientIds.add(note.patientId);
  }
  await auditService.log({
    ...audit, action: AuditAction.PATIENT_VIEWED,
    metadata: { source: 'dashboard', patientIds: [...patientIds] },
  });
  await auditService.log({
    ...audit, action: AuditAction.NOTE_VIEWED,
    metadata: { source: 'dashboard', noteIds: data.notes.map(note => note.id) },
  });
  return { success: true, data };
}

/**
 * Search behind /dashboard/notes, within the page's own filters. Like the
 * unsearched list, it writes no audit entry; opening a note does.
 */
export async function searchNoteList(
  form: FormData,
): Promise<NoteActionResult<ListSearchPage<NoteListItem>>> {
  const guard = await guardAction({ resource: 'note', rateLimitBucket: 'search-notes' });
  if (!guard.success) return guard;
  const { userId } = guard.data;
  const parsed = noteListSearchSchema.safeParse(form instanceof FormData ? Object.fromEntries(form) : null);
  if (!parsed.success) return { success: false, error: 'validation_error' };

  const { query, page, noteType, patientId } = parsed.data;
  try {
    const { notes, total } = await findClinicalNotesByScope(
      { type: 'user', userId },
      { patientId, noteType, search: query, limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE },
    );
    // The term is deliberately NOT logged, and the parsed input is never spread
    // in here. It is matched against note content, so it is PHI by construction:
    // a patient name, a diagnosis, a body part. Same for the patient id: a boolean
    // is enough to debug the filter path.
    logger.info(
      {
        source: 'action_search_notes',
        userId,
        page,
        noteType,
        filteredByPatient: patientId !== undefined,
        resultCount: notes.length,
      },
      'Notes list searched',
    );
    return { success: true, data: { items: notes.map(toNoteListItem), total } };
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_search_notes',
        errorType: 'search_notes_failed',
        userId,
      },
      'Note search failed',
    );
    return { success: false, error: 'internal_error' };
  }
}
