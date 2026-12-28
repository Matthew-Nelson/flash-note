import 'server-only';

import type pg from 'pg';
import { z } from 'zod';

import { db } from '@/server/db';
import type { NoteGeneration } from '@/server/dal/note-generations';
import { scopeWhereClause } from '@/server/dal/scope';
import type {
  ClinicalNote,
  ClinicalNoteWithPatient,
  NoteSection,
  NoteType,
  QueryScope,
} from '@/lib/types';
import type {
  ClinicalNoteRow,
  ClinicalNoteWithPatientRow,
} from '@/lib/types/database';

/**
 * Data Access Layer for clinical_notes table.
 *
 * Rule 5 boundary: every read/write is scope-filtered. Create, update and
 * archive require a transactional PoolClient — they only ever run inside the
 * transactions in services/notes.ts (Rule 1 + Rule 9).
 *
 * Rule 3: clinical_notes.content is JSONB. pg returns it as `unknown`; the
 * row mapper Zod-parses it into NoteSection[] so any hand-written DB content
 * that doesn't match the schema fails loudly on read.
 */

const CLINICAL_NOTE_COLUMNS = `id, user_id, organization_id, patient_id, template_id,
                               note_type, content, quick_notes, patient_context,
                               modality, duration_minutes, generation_time_ms, generation_id,
                               archived_at, created_at, updated_at,
                               to_char(visit_date, 'YYYY-MM-DD') AS visit_date`;

// Rule 3: runtime-validate JSONB content shape on read.
const NoteSectionSchema = z.object({
  sectionId: z.guid(),
  title: z.string(),
  content: z.string(),
});
export const NoteContentSchema = z.array(NoteSectionSchema);

const noteTypeSchema = z.enum([
  'daily_note',
  'initial_eval',
  'progress_note',
  'discharge',
]);
const modalitySchema = z.enum(['in_person', 'telehealth']);

function rowToClinicalNote(row: ClinicalNoteRow): ClinicalNote {
  return {
    id: row.id,
    userId: row.user_id,
    organizationId: row.organization_id,
    patientId: row.patient_id,
    templateId: row.template_id,
    visitDate: row.visit_date,
    noteType: noteTypeSchema.parse(row.note_type),
    content: NoteContentSchema.parse(row.content),
    quickNotes: row.quick_notes,
    patientContext: row.patient_context,
    modality:
      row.modality === null ? null : modalitySchema.parse(row.modality),
    durationMinutes: row.duration_minutes,
    generationTimeMs: row.generation_time_ms,
    generationId: row.generation_id,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToClinicalNoteWithPatient(
  row: ClinicalNoteWithPatientRow
): ClinicalNoteWithPatient {
  return {
    ...rowToClinicalNote(row),
    patientFirstName: row.patient_first_name,
    patientLastName: row.patient_last_name,
  };
}

export interface CreateClinicalNoteInput {
  patientId?: string | null;
  templateId: string;
  visitDate: string;
  noteType: NoteType;
  content: NoteSection[];
  quickNotes: string;
  patientContext?: string | null;
  modality?: 'in_person' | 'telehealth' | null;
  durationMinutes?: number | null;
  generationTimeMs?: number | null;
  /** Omit for a note no model wrote. */
  generation?: Omit<NoteGeneration, 'digest'> & { saveAttempt: number };
}

/**
 * Insert a clinical_notes row. Always called inside the save-note transaction
 * (see Research §5.5) — callers must provide a PoolClient.
 *
 * clock_timestamp(), not the NOW() column default: NOW() is fixed for the whole
 * transaction, so two notes created in one would tie in every newest-first list.
 */
export async function createClinicalNote(
  client: pg.PoolClient,
  scope: { userId: string; organizationId: string | null },
  input: CreateClinicalNoteInput
): Promise<ClinicalNote> {
  const result = await client.query<ClinicalNoteRow>(
    `INSERT INTO clinical_notes
       (user_id, organization_id, patient_id, template_id, note_type,
        content, quick_notes, patient_context, modality, duration_minutes, generation_time_ms, visit_date,
        generation_id, model, app_version, save_attempt, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12,
             $13, $14, $15, $16, clock_timestamp(), clock_timestamp())
     RETURNING ${CLINICAL_NOTE_COLUMNS}`,
    [
      scope.userId,
      scope.organizationId ?? null,
      input.patientId ?? null,
      input.templateId,
      input.noteType,
      JSON.stringify(input.content),
      input.quickNotes,
      input.patientContext ?? null,
      input.modality ?? null,
      input.durationMinutes ?? null,
      input.generationTimeMs ?? null,
      input.visitDate,
      input.generation?.id ?? null,
      input.generation?.model ?? null,
      input.generation?.appVersion ?? null,
      input.generation?.saveAttempt ?? null,
    ]
  );

  if (result.rows.length === 0) {
    throw new Error('createClinicalNote: INSERT RETURNING returned no rows');
  }
  return rowToClinicalNote(result.rows[0]);
}

/**
 * Fetch a single note by ID within scope, LEFT JOINing patients to hydrate
 * patient_first_name / patient_last_name for detail-page rendering.
 *
 * Returns null if the note does not exist, is archived, or is out-of-scope.
 */
export async function findClinicalNoteById(
  scope: QueryScope,
  noteId: string,
  client?: pg.PoolClient
): Promise<ClinicalNoteWithPatient | null> {
  const { sql: scopeSql, params: scopeParams } = scopeWhereClause(scope, 1, 'cn');
  const idIndex = scopeParams.length + 1;
  const result = await (client ?? db).query<ClinicalNoteWithPatientRow>(
    `SELECT cn.id, cn.user_id, cn.organization_id, cn.patient_id, cn.template_id,
            cn.note_type, cn.content, cn.quick_notes, cn.patient_context,
            cn.modality, cn.duration_minutes, cn.generation_time_ms, cn.generation_id,
            cn.archived_at, cn.created_at, cn.updated_at,
            to_char(cn.visit_date, 'YYYY-MM-DD') AS visit_date,
            p.first_name AS patient_first_name, p.last_name AS patient_last_name
     FROM clinical_notes cn
     LEFT JOIN patients p ON p.id = cn.patient_id
     WHERE ${scopeSql} AND cn.id = $${idIndex} AND cn.archived_at IS NULL`,
    [...scopeParams, noteId]
  );

  if (result.rows.length === 0) return null;
  return rowToClinicalNoteWithPatient(result.rows[0]);
}

/**
 * The note saved from a generated draft, archived or not. Locks it, so an edit
 * or archive that is under way finishes first.
 */
export async function lockClinicalNoteByGeneration(
  client: pg.PoolClient,
  userId: string,
  generationId: string,
): Promise<(ClinicalNote & { saveAttempt: number }) | null> {
  const result = await client.query<ClinicalNoteRow & { save_attempt: number }>(
    `SELECT ${CLINICAL_NOTE_COLUMNS}, save_attempt FROM clinical_notes
     WHERE user_id = $1 AND generation_id = $2
     FOR UPDATE`,
    [userId, generationId],
  );
  if (result.rows.length === 0) return null;
  return { ...rowToClinicalNote(result.rows[0]), saveAttempt: result.rows[0].save_attempt };
}

/**
 * Store a repeated save of a draft. The caller holds the lock from
 * lockClinicalNoteByGeneration, so there is no `updated_at` to compare.
 */
export async function updateNoteFromDraft(
  client: pg.PoolClient,
  userId: string,
  noteId: string,
  content: NoteSection[],
  saveAttempt: number,
): Promise<ClinicalNote> {
  const result = await client.query<ClinicalNoteRow>(
    `UPDATE clinical_notes SET content = $3::jsonb, save_attempt = $4
     WHERE user_id = $1 AND id = $2 AND archived_at IS NULL
     RETURNING ${CLINICAL_NOTE_COLUMNS}`,
    [userId, noteId, JSON.stringify(content), saveAttempt],
  );
  if (result.rows.length === 0) throw new Error('updateNoteFromDraft: UPDATE RETURNING returned no rows');
  return rowToClinicalNote(result.rows[0]);
}

export interface FindClinicalNotesByScopeInput {
  patientId?: string;
  noteType?: NoteType;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface FindClinicalNotesByScopeResult {
  notes: ClinicalNoteWithPatient[];
  total: number;
}

/**
 * List notes within scope, optionally filtered by patient, note type, and/or a
 * free-text search term, paginated and sorted newest-first. LEFT JOINs patients
 * for denormalized names.
 *
 * Search strategy: ILIKE against `quick_notes` and against the prose inside
 * each section of the JSONB `content` array — NOT `content::text`. Casting the
 * whole document to text would put the JSON keys (`sectionId`, `title`,
 * `content`) and the section titles inside the searched string, so a therapist
 * searching "plan" or "assessment" would match every note in scope: the
 * built-in SOAP template names its sections Subjective/Objective/Assessment/
 * Plan. Unnesting and reading `section->>'content'` searches only what the
 * clinician actually wrote. Rows whose `content` is somehow not an array are
 * coerced to an empty array so a malformed row cannot error the whole query.
 *
 * Mirrors `findPatientsByScope` — LIKE metacharacters (% and _) and the escape
 * character itself are escaped before the term is wrapped in `%...%`, so user
 * input cannot smuggle in wildcards.
 *
 * The search predicate is applied to BOTH the count and the list query so
 * `total` (and therefore the page count) reflects the filtered result set.
 *
 * Cost: the leading wildcard means neither predicate can use a btree index,
 * and the unnest runs per row, so this is a scan over the caller's own notes
 * executed twice (count + list). Callers must bound the term — see
 * `MAX_SEARCH_LENGTH`. A pg_trgm GIN index is the fix if this becomes hot; it
 * needs a migration plus the extension enabled on Cloud SQL.
 */
export async function findClinicalNotesByScope(
  scope: QueryScope,
  filters: FindClinicalNotesByScopeInput = {}
): Promise<FindClinicalNotesByScopeResult> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const offset = Math.max(filters.offset ?? 0, 0);

  const { sql: scopeSql, params: scopeParams } = scopeWhereClause(scope, 1, 'cn');
  const paramList: unknown[] = [...scopeParams];
  let filterClause = '';

  if (filters.patientId) {
    paramList.push(filters.patientId);
    filterClause += ` AND cn.patient_id = $${paramList.length}`;
  }
  if (filters.noteType) {
    paramList.push(filters.noteType);
    filterClause += ` AND cn.note_type = $${paramList.length}`;
  }
  if (filters.search && filters.search.trim().length > 0) {
    // Escape LIKE metacharacters (% and _) and the escape char (\) itself.
    const safe = filters.search.trim().replace(/[\\%_]/g, '\\$&');
    paramList.push(`%${safe}%`);
    const idx = paramList.length;
    filterClause +=
      ` AND (cn.quick_notes ILIKE $${idx}` +
      ` OR EXISTS (SELECT 1 FROM jsonb_array_elements(` +
      `CASE WHEN jsonb_typeof(cn.content) = 'array' THEN cn.content ELSE '[]'::jsonb END` +
      `) AS section WHERE section->>'content' ILIKE $${idx}))`;
  }

  const countResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM clinical_notes cn
     WHERE ${scopeSql} AND cn.archived_at IS NULL${filterClause}`,
    paramList
  );
  const total = countResult.rows[0]?.total ?? 0;

  paramList.push(limit, offset);
  const listResult = await db.query<ClinicalNoteWithPatientRow>(
    `SELECT cn.id, cn.user_id, cn.organization_id, cn.patient_id, cn.template_id,
            cn.note_type, cn.content, cn.quick_notes, cn.patient_context,
            cn.modality, cn.duration_minutes, cn.generation_time_ms, cn.generation_id,
            cn.archived_at, cn.created_at, cn.updated_at,
            to_char(cn.visit_date, 'YYYY-MM-DD') AS visit_date,
            p.first_name AS patient_first_name, p.last_name AS patient_last_name
     FROM clinical_notes cn
     LEFT JOIN patients p ON p.id = cn.patient_id
     WHERE ${scopeSql} AND cn.archived_at IS NULL${filterClause}
     ORDER BY cn.created_at DESC
     LIMIT $${paramList.length - 1} OFFSET $${paramList.length}`,
    paramList
  );

  return {
    notes: listResult.rows.map((r) => rowToClinicalNoteWithPatient(r)),
    total,
  };
}

/**
 * Update note content with optimistic locking on `updated_at`.
 *
 * The comparison truncates to milliseconds: the client's token came through a
 * JS Date, which drops Postgres's microseconds, so an exact match would fail on
 * nearly every edit and report a false conflict.
 *
 * Returns null when the UPDATE affected 0 rows — ambiguous between "note not
 * found / out of scope / archived" and "optimistic lock failed". Caller maps
 * both to the `conflict` error code (Research §3.3, §5.5 minor refinement).
 *
 * Must be called inside the update-note transaction so the subsequent
 * note_versions INSERTs see the same snapshot.
 */
export async function updateClinicalNoteContent(
  client: pg.PoolClient,
  scope: QueryScope,
  noteId: string,
  content: NoteSection[],
  expectedUpdatedAt: Date | string
): Promise<ClinicalNote | null> {
  const { sql: scopeSql, params: scopeParams } = scopeWhereClause(scope, 2);
  const params: unknown[] = [JSON.stringify(content), ...scopeParams];
  const idIndex = params.length + 1;
  params.push(noteId);
  const lockIndex = params.length + 1;
  params.push(expectedUpdatedAt);

  const result = await client.query<ClinicalNoteRow>(
    `UPDATE clinical_notes SET content = $1::jsonb, updated_at = NOW()
     WHERE ${scopeSql}
       AND id = $${idIndex}
       AND date_trunc('milliseconds', updated_at) = $${lockIndex}
       AND archived_at IS NULL
     RETURNING ${CLINICAL_NOTE_COLUMNS}`,
    params
  );

  if (result.rows.length === 0) return null;
  return rowToClinicalNote(result.rows[0]);
}

/**
 * Soft-delete a note within scope. Returns true if a row was archived.
 */
export async function archiveClinicalNote(
  client: pg.PoolClient,
  scope: QueryScope,
  noteId: string
): Promise<boolean> {
  const { sql: scopeSql, params: scopeParams } = scopeWhereClause(scope, 1);
  const idIndex = scopeParams.length + 1;
  const result = await client.query<{ id: string }>(
    `UPDATE clinical_notes SET archived_at = NOW()
     WHERE ${scopeSql} AND id = $${idIndex} AND archived_at IS NULL
     RETURNING id`,
    [...scopeParams, noteId]
  );
  return result.rows.length > 0;
}

// The dashboard needs identifiers and activity dates only. Keep clinical text
// and patient context out of both the query and the client response.
export async function findRecentWork(userId: string) {
  const notes = await db.query<{
    id: string; visitDate: string | null; noteType: NoteType; updatedAt: Date; patientName: string | null; patientId: string | null;
  }>(
    `SELECT n.id, n.note_type AS "noteType", n.updated_at AS "updatedAt",
            to_char(n.visit_date, 'YYYY-MM-DD') AS "visitDate",
            p.id AS "patientId", p.first_name || ' ' || p.last_name AS "patientName"
     FROM clinical_notes n
     LEFT JOIN patients p ON p.id = n.patient_id AND p.user_id = $1 AND p.archived_at IS NULL
     WHERE n.user_id = $1 AND n.archived_at IS NULL
     ORDER BY n.updated_at DESC, n.id DESC LIMIT 5`,
    [userId],
  );
  const patients = await db.query<{ id: string; name: string; lastActivity: Date }>(
    `SELECT p.id, p.first_name || ' ' || p.last_name AS name,
            GREATEST(p.updated_at, MAX(n.updated_at)) AS "lastActivity"
     FROM patients p
     LEFT JOIN clinical_notes n ON n.patient_id = p.id AND n.user_id = $1 AND n.archived_at IS NULL
     WHERE p.user_id = $1 AND p.archived_at IS NULL
     GROUP BY p.id
     ORDER BY "lastActivity" DESC, p.id DESC LIMIT 5`,
    [userId],
  );
  return { notes: notes.rows, patients: patients.rows };
}
