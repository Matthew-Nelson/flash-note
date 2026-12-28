import 'server-only';

import type { z } from 'zod';

import {
  archiveClinicalNote,
  createClinicalNote,
  createInitialVersions,
  createVersionForSection,
  findClinicalNoteById,
  findPatientById,
  isTemplateUsableByUser,
  updateClinicalNoteContent,
} from '@/server/dal';
import { TransactionAbort, withTransaction } from '@/server/db/transaction';
import { AuditAction } from '@/server/types';
import type { SessionContext, SessionData } from '@/server/types';
import type { saveNoteSchema, updateNoteSectionsSchema } from '@/lib/schemas/notes';
import type { ClinicalNote, NoteSection, QueryScope } from '@/lib/types';

import { auditService } from './audit';

/**
 * Note writes. Each shares one transaction with its versions and audit row
 * (Rule 1 + Rule 9), and a refusal is thrown as a TransactionAbort.
 */

/**
 * The patient context stored with the note is read from the patient inside the
 * transaction. `input.patientContextSnapshot` comes from the client, which could
 * misstate what context was in play, so it is never persisted.
 */
export async function saveNote(
  session: SessionData,
  context: SessionContext,
  input: z.output<typeof saveNoteSchema>,
): Promise<ClinicalNote> {
  const scope: QueryScope = { type: 'user', userId: session.userId };

  return withTransaction(async (client) => {
    if (!(await isTemplateUsableByUser(client, input.templateId, session.userId))) {
      throw new TransactionAbort('template_unavailable');
    }

    let patientContext: string | null = null;
    if (input.patientId) {
      const patient = await findPatientById(scope, input.patientId, client);
      if (!patient) throw new TransactionAbort('patient_not_found');
      patientContext = patient.context;
    }

    const note = await createClinicalNote(
      client,
      { userId: session.userId, organizationId: session.organizationId },
      {
        patientId: input.patientId ?? null,
        templateId: input.templateId,
        visitDate: input.visitDate,
        noteType: input.noteType,
        content: input.content,
        quickNotes: input.quickNotes,
        patientContext,
        modality: input.modality ?? null,
        durationMinutes: input.durationMinutes ?? null,
        generationTimeMs: input.generationTimeMs ?? null,
      },
    );

    await createInitialVersions(client, note.id, input.content, session.userId);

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
    if (!existing) throw new TransactionAbort('note_not_found');

    const existingIds = new Set(existing.content.map((s) => s.sectionId));
    if (Object.keys(input.sections).some((sectionId) => !existingIds.has(sectionId))) {
      throw new TransactionAbort('invalid_section_id');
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
    if (!updated) throw new TransactionAbort('conflict');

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
    if (!archived) throw new TransactionAbort('archive_failed');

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
