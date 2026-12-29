import 'server-only';

import { randomBytes } from 'node:crypto';

import type pg from 'pg';
import type { z } from 'zod';

import {
  archiveClinicalNote,
  createClinicalNote,
  createInitialVersions,
  createNoteGeneration,
  createVersionForSection,
  findClinicalNoteById,
  findPatientById,
  findVersionTexts,
  isTemplateUsableByUser,
  lockClinicalNoteByGeneration,
  lockNoteGeneration,
  updateClinicalNoteContent,
  updateNoteFromDraft,
} from '@/server/dal';
import { TransactionAbort, withTransaction } from '@/server/db/transaction';
import { AuditAction } from '@/server/types';
import type { SessionContext, SessionData } from '@/server/types';
import type { saveNoteSchema, updateNoteSectionsSchema } from '@/lib/schemas/notes';
import type { ClinicalNote, NoteSection, QueryScope } from '@/lib/types';
import type { NoteActionError } from '@/lib/types/actions';

import { auditService } from './audit';
import { fingerprintDraft, type GeneratedDraft } from './draft-fingerprint';

export class NoteTransactionAbort extends TransactionAbort {
  constructor(override readonly code: NoteActionError) {
    super(code);
  }
}

/**
 * Note writes. Each shares one transaction with its versions and audit row
 * (Rule 1 + Rule 9), and a refusal is thrown as a TransactionAbort.
 */

/**
 * Store what is needed to recognise a draft when it is saved. The salt goes only
 * to the browser, which has to send it back with the draft.
 */
export async function recordGeneration(
  userId: string,
  model: string,
  draft: GeneratedDraft,
): Promise<{ generationId: string; salt: string }> {
  const salt = randomBytes(32).toString('base64url');
  const generationId = await createNoteGeneration(userId, {
    digest: fingerprintDraft(salt, draft),
    model,
    appVersion: process.env.DEPLOY_VERSION || 'unknown',
  });
  return { generationId, salt };
}

/**
 * Version 1 is the AI's text, checked against the fingerprint stored when it was
 * generated. A section the clinician changed on the review screen also gets a
 * version 2. Saving the same draft again never creates a second note.
 *
 * Locks the generation, then the note. Edits and archiving lock only the note,
 * so they can't deadlock with this.
 *
 * The patient context stored with the note is the text the AI was given, not the
 * patient's current one. It comes from the browser, but the fingerprint covers it.
 */
export async function saveNote(
  session: SessionData,
  context: SessionContext,
  input: z.output<typeof saveNoteSchema>,
): Promise<ClinicalNote> {
  const scope: QueryScope = { type: 'user', userId: session.userId };

  return withTransaction(async (client) => {
    const { draft } = input;
    const generation = await lockNoteGeneration(client, session.userId, draft.generationId);
    const digest = fingerprintDraft(draft.salt, {
      noteType: input.noteType,
      templateId: input.templateId,
      patientId: input.patientId ?? null,
      quickNotes: input.quickNotes,
      patientContext: draft.patientContext,
      sections: draft.content,
    });
    if (
      !generation?.digest.equals(digest) ||
      input.content.length !== draft.content.length ||
      input.content.some((section, i) => section.sectionId !== draft.content[i].sectionId)
    ) {
      throw new NoteTransactionAbort('draft_unverified');
    }
    // Titles come from the checked draft; only the text can be edited.
    const content = draft.content.map((section, i) => ({ ...section, content: input.content[i].content }));

    const saved = await lockClinicalNoteByGeneration(client, session.userId, generation.id);
    if (saved) return saveDraftAgain(client, session, context, saved, content, input.attempt);

    if (!(await isTemplateUsableByUser(client, input.templateId, session.userId))) {
      throw new NoteTransactionAbort('template_unavailable');
    }

    if (input.patientId && !(await findPatientById(scope, input.patientId, client))) {
      throw new NoteTransactionAbort('patient_not_found');
    }

    const note = await createClinicalNote(
      client,
      { userId: session.userId, organizationId: session.organizationId },
      {
        patientId: input.patientId ?? null,
        templateId: input.templateId,
        visitDate: input.visitDate,
        noteType: input.noteType,
        content,
        quickNotes: input.quickNotes,
        patientContext: draft.patientContext,
        modality: input.modality ?? null,
        durationMinutes: input.durationMinutes ?? null,
        generationTimeMs: input.generationTimeMs ?? null,
        generation: { ...generation, saveAttempt: input.attempt },
      },
    );

    await createInitialVersions(client, note.id, draft.content, 'generated', session.userId, true);
    const edited = content.filter((section, i) => section.content !== draft.content[i].content);
    for (const section of edited) {
      await createVersionForSection(client, note.id, section.sectionId, section.content, 'manual', session.userId, true);
    }

    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.NOTE_SAVED,
      status: 'SUCCESS',
      metadata: {
        noteId: note.id,
        templateId: input.templateId,
        patientId: input.patientId ?? null,
        noteType: input.noteType,
        sectionCount: input.content.length,
      },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return note;
  });
}

/**
 * The browser saves a draft again when it never got the first response. By then
 * the clinician may have edited the draft further, or opened the saved note and
 * edited that; the draft's edits are added only if nothing else was.
 *
 * An earlier save can also arrive after a later one. Its attempt number is then
 * the lower one, and it must not put the older text back. So the number is stored
 * even when the text is the same, which advances `updated_at`. The number comes
 * from the browser, but the note and draft were both found by user, so a forged
 * one only reorders the user's own saves.
 *
 * Once the note was edited elsewhere no save of the draft can change it, so the
 * number isn't stored and an edit open in another tab gets no needless conflict.
 */
async function saveDraftAgain(
  client: pg.PoolClient,
  session: SessionData,
  context: SessionContext,
  note: ClinicalNote & { saveAttempt: number },
  content: NoteSection[],
  attempt: number,
): Promise<ClinicalNote> {
  if (note.archivedAt) throw new NoteTransactionAbort('draft_conflict');
  if (attempt <= note.saveAttempt) return note;

  const versions = await findVersionTexts(client, session.userId, note.id);
  const lastReviewed = new Map(versions.filter((v) => v.fromReview).map((v) => [v.sectionId, v.content]));
  const edited = content.filter((section) => section.content !== lastReviewed.get(section.sectionId));

  if (versions.some((v) => !v.fromReview)) {
    if (edited.length === 0) return note;
    throw new NoteTransactionAbort('draft_conflict');
  }

  const updated = await updateNoteFromDraft(client, session.userId, note.id, content, attempt);
  if (edited.length === 0) return updated;

  for (const section of edited) {
    await createVersionForSection(client, note.id, section.sectionId, section.content, 'manual', session.userId, true);
  }
  await auditService.logWithClient(client, {
    userId: session.userId,
    action: AuditAction.NOTE_UPDATED,
    status: 'SUCCESS',
    metadata: { noteId: note.id, editedSectionCount: edited.length },
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  });
  return updated;
}

/**
 * Concurrent edits can also collide on the note_versions unique index, which
 * throws the pg error (23505) rather than a TransactionAbort.
 */
export async function updateNoteSections(
  session: SessionData,
  context: SessionContext,
  input: z.output<typeof updateNoteSectionsSchema>,
): Promise<ClinicalNote> {
  const scope: QueryScope = { type: 'user', userId: session.userId };

  return withTransaction(async (client) => {
    const existing = await findClinicalNoteById(scope, input.noteId, client);
    if (!existing) throw new NoteTransactionAbort('note_not_found');

    const existingIds = new Set(existing.content.map((s) => s.sectionId));
    if (Object.keys(input.sections).some((sectionId) => !existingIds.has(sectionId))) {
      throw new NoteTransactionAbort('invalid_section_id');
    }

    const merged: NoteSection[] = existing.content.map((s) =>
      input.sections[s.sectionId] !== undefined
        ? { ...s, content: input.sections[s.sectionId] }
        : s,
    );

    const updated = await updateClinicalNoteContent(
      client,
      scope,
      input.noteId,
      merged,
      input.expectedUpdatedAt,
    );
    if (!updated) throw new NoteTransactionAbort('conflict');

    for (const [sectionId, content] of Object.entries(input.sections)) {
      await createVersionForSection(client, input.noteId, sectionId, content, 'manual', session.userId);
    }

    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.NOTE_UPDATED,
      status: 'SUCCESS',
      metadata: {
        noteId: input.noteId,
        editedSectionCount: Object.keys(input.sections).length,
      },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return updated;
  });
}

/** Soft delete: the note leaves the lists but its content and versions are retained. */
export async function archiveNote(
  session: SessionData,
  context: SessionContext,
  noteId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const archived = await archiveClinicalNote(
      client,
      { type: 'user', userId: session.userId },
      noteId,
    );
    if (!archived) throw new NoteTransactionAbort('archive_failed');

    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.NOTE_ARCHIVED,
      status: 'SUCCESS',
      metadata: { noteId },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  });
}
