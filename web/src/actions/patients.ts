'use server';

import { z } from 'zod';
import { redirect } from 'next/navigation';

import { findPatientById, findPatientsByScope } from '@/server/dal';
import {
  createPatientSchema,
  updatePatientSchema,
  updatePatientContextSchema,
  patientIdSchema,
} from '@/lib/schemas/patients';
import { listSearchSchema } from '@/lib/schemas/list-params';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toPatientListItem } from '@/lib/utils/list-items';
import { guardAction } from '@/server/lib/action-guard';
import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import {
  PatientTransactionAbort,
  archivePatientRecord,
  createPatientRecord,
  updatePatientRecord,
} from '@/server/services/patients';
import { AuditAction } from '@/server/types';
import { logger } from '@/server/lib/logger';
import { sanitizeFieldErrors } from '@/server/lib/validation';
import type { PatientActionResult } from '@/lib/types/actions';
import type { ListSearchPage, NotePatient, Patient, PatientListItem, PatientMatch } from '@/lib/types';

/**
 * Allowed field names that may appear in Server Action field-error payloads.
 * Rule 2 + Rule 7: we strip Zod error messages (never leaked) while preserving
 * field->error mapping so forms can highlight the right input. These keys
 * mirror the Zod schema keys in `web/src/lib/schemas/patients.ts`.
 */
const PATIENT_FORM_FIELDS = [
  'firstName',
  'lastName',
  'dateOfBirth',
  'pronoun',
  'phone',
  'email',
  'context',
] as const;

/**
 * Normalize FormData values for Zod so the DAL stores NULL rather than `""`.
 *
 * `blank: 'drop'` (create) omits blank fields; the INSERT defaults them to
 * NULL. `blank: 'null'` (update) sends them as null, because the DAL's partial
 * UPDATE leaves an omitted column unchanged, so dropping would make a cleared
 * field silently keep its old value. A blank required name becomes null and
 * fails validation.
 */
function normalizeFormData(
  formData: FormData,
  blank: 'drop' | 'null',
): Record<string, unknown> {
  const raw = Object.fromEntries(formData);
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim() === '') {
      if (blank === 'null') cleaned[key] = null;
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export async function createPatientAction(
  formData: FormData,
): Promise<PatientActionResult<{ id: string }>> {
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const session = guard.data;

  const parsed = createPatientSchema.safeParse(normalizeFormData(formData, 'drop'));
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...PATIENT_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const patient = await createPatientRecord(session, ctx, {
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      dateOfBirth: parsed.data.dateOfBirth ?? null,
      pronoun: parsed.data.pronoun ?? null,
      phone: parsed.data.phone ?? null,
      email: parsed.data.email ?? null,
      context: parsed.data.context ?? null,
    });
    return { success: true, data: { id: patient.id } };
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_create_patient',
        errorType: 'create_patient_failed',
        userId: session.userId,
      },
      'Create patient failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

export async function updatePatientAction(
  patientId: string,
  formData: FormData,
): Promise<PatientActionResult<{ patient: Patient }>> {
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const session = guard.data;

  const idParsed = patientIdSchema.safeParse(patientId);
  if (!idParsed.success) return { success: false, error: 'patient_not_found' };

  const parsed = updatePatientSchema.safeParse(normalizeFormData(formData, 'null'));
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...PATIENT_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const patient = await updatePatientRecord(session, ctx, idParsed.data, parsed.data);
    return { success: true, data: { patient } };
  } catch (err) {
    if (err instanceof PatientTransactionAbort) return { success: false, error: err.code };
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_update_patient',
        errorType: 'update_patient_failed',
        userId: session.userId,
      },
      'Update patient failed',
    );
    return { success: false, error: 'internal_error' };
  }
}

/**
 * On success the action calls `redirect('/dashboard/patients')` which throws a
 * NEXT_REDIRECT error that Next.js catches upstream and returns to the client
 * as a server-side navigation directive. Client code that awaits this action
 * does NOT receive `{ success: true }` on the happy path — it receives the
 * navigation. Error paths still return the discriminated union so the dialog
 * can render curated copy via `mapPatientError` (Rule 2).
 *
 * IMPORTANT: `redirect()` must be called OUTSIDE the try/catch — the NEXT_REDIRECT
 * throw would otherwise be caught and mapped to `internal_error`.
 */
export async function archivePatientAction(
  patientId: string,
): Promise<PatientActionResult<void>> {
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const session = guard.data;

  const idParsed = patientIdSchema.safeParse(patientId);
  if (!idParsed.success) return { success: false, error: 'patient_not_found' };

  const ctx = await getRequestContext();
  try {
    await archivePatientRecord(session, ctx, idParsed.data);
  } catch (err) {
    if (err instanceof PatientTransactionAbort) return { success: false, error: err.code };
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_archive_patient',
        errorType: 'archive_patient_failed',
        userId: session.userId,
      },
      'Archive patient failed',
    );
    return { success: false, error: 'internal_error' };
  }

  redirect('/dashboard/patients');
}

export async function updatePatientContextAction(
  patientId: string,
  context: string | null,
): Promise<PatientActionResult<{ patient: Patient }>> {
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const session = guard.data;

  const idParsed = patientIdSchema.safeParse(patientId);
  if (!idParsed.success) return { success: false, error: 'patient_not_found' };

  const parsed = updatePatientContextSchema.safeParse({ context });
  if (!parsed.success) {
    return {
      success: false,
      error: 'validation_error',
      fieldErrors: sanitizeFieldErrors(
        parsed.error.flatten().fieldErrors,
        [...PATIENT_FORM_FIELDS],
      ),
    };
  }

  const ctx = await getRequestContext();
  try {
    const patient = await updatePatientRecord(session, ctx, idParsed.data, {
      context: parsed.data.context,
    });
    return { success: true, data: { patient } };
  } catch (err) {
    if (err instanceof PatientTransactionAbort) return { success: false, error: 'context_save_failed' };
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_update_patient_context',
        errorType: 'context_save_failed',
        userId: session.userId,
      },
      'Update patient context failed',
    );
    return { success: false, error: 'context_save_failed' };
  }
}

// Explicit type export for consumer imports (forms, detail pages).
export type UpdatePatientContextInput = z.infer<
  typeof updatePatientContextSchema
>;

export async function searchNotePatients(form: FormData): Promise<PatientActionResult<PatientMatch[]>> {
  const parsed = z.string().trim().min(2).max(100).safeParse(form instanceof FormData && form.get('query'));
  if (!parsed.success) return { success: false, error: 'validation_error' };
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const { userId } = guard.data;
  const { patients } = await findPatientsByScope(
    { type: 'user', userId },
    { search: parsed.data, limit: 10 },
  );
  const { ipAddress, userAgent } = await getRequestContext();
  await auditService.log({
    userId, action: AuditAction.PATIENT_VIEWED, status: 'SUCCESS', ipAddress, userAgent,
    metadata: { source: 'note_search', patientIds: patients.map(p => p.id) },
  });
  return {
    success: true,
    data: patients.map(({ id, firstName, lastName, dateOfBirth }) => ({ id, firstName, lastName, dateOfBirth })),
  };
}

export async function loadNotePatient(form: FormData): Promise<PatientActionResult<NotePatient>> {
  const parsed = patientIdSchema.safeParse(form instanceof FormData && form.get('id'));
  if (!parsed.success) return { success: false, error: 'validation_error' };
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'patient' });
  if (!guard.success) return guard;
  const { userId } = guard.data;
  const patient = await findPatientById({ type: 'user', userId }, parsed.data);
  const { ipAddress, userAgent } = await getRequestContext();
  await auditService.log({
    userId, action: patient ? AuditAction.PATIENT_VIEWED : AuditAction.ACCESS_DENIED, status: patient ? 'SUCCESS' : 'FAILURE', ipAddress, userAgent,
    metadata: { source: 'note_selection', patientId: parsed.data },
  });
  if (!patient) return { success: false, error: 'patient_not_found' };
  const { firstName, lastName, dateOfBirth, context } = patient;
  return { success: true, data: { id: patient.id, firstName, lastName, dateOfBirth, context } };
}

/**
 * Search behind /dashboard/patients. Like the unsearched list, it writes no
 * audit entry; opening a record does.
 */
export async function searchPatientList(
  form: FormData,
): Promise<PatientActionResult<ListSearchPage<PatientListItem>>> {
  // Its own bucket, so typing in the search box can't block saving a patient.
  const guard = await guardAction({ resource: 'patient', rateLimitBucket: 'search-patients' });
  if (!guard.success) return guard;
  const session = guard.data;
  const parsed = listSearchSchema.safeParse(form instanceof FormData ? Object.fromEntries(form) : null);
  if (!parsed.success) return { success: false, error: 'validation_error' };

  const { query, page } = parsed.data;
  try {
    const { patients, total } = await findPatientsByScope(
      { type: 'user', userId: session.userId },
      { search: query, limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE },
    );
    return { success: true, data: { items: patients.map(toPatientListItem), total } };
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err : new Error(String(err)),
        source: 'action_search_patients',
        errorType: 'search_patients_failed',
        userId: session.userId,
      },
      'Patient search failed',
    );
    return { success: false, error: 'internal_error' };
  }
}
