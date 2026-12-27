'use server';

import { z } from 'zod';
import { redirect } from 'next/navigation';

import {
  createPatient,
  findPatientById,
  findPatientsByScope,
  updatePatient,
  archivePatient,
} from '@/server/dal';
import {
  createPatientSchema,
  updatePatientSchema,
  updatePatientContextSchema,
  patientIdSchema,
} from '@/lib/schemas/patients';
import { listSearchSchema } from '@/lib/schemas/list-params';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toPatientListItem } from '@/lib/utils/list-items';
import { isFictionalOnlyUnconfirmed } from '@/server/lib/fictional-only';
import { getSession } from '@/server/lib/get-session';
import { apiRateLimit, checkRateLimit } from '@/server/lib/rate-limit';
import { getRequestContext } from '@/server/lib/request-context';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';
import { logger } from '@/server/lib/logger';
import { sanitizeFieldErrors } from '@/server/lib/validation';
import { getPoolClient } from '@/server/db';
import type { ActionResult } from '@/lib/types/actions';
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

/**
 * Release a pool client defensively — swallow the (rare) double-release error
 * so callers' primary errors still surface.
 */
function safeRelease(client: Awaited<ReturnType<typeof getPoolClient>>): void {
  try {
    client.release();
  } catch {
    // Ignore release errors — the primary error path takes precedence.
  }
}

/**
 * M-6: Create a patient inside a PoolClient transaction. The DAL insert and the
 * `PATIENT_CREATED` audit insert commit together (Rule 9) so audit trail is
 * never out-of-sync with patient state.
 */
export async function createPatientAction(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const session = await getSession();
  if (!session) return { success: false, error: 'unauthenticated' };
  if (!session.emailVerified) return { success: false, error: 'unauthenticated' };
  if (await isFictionalOnlyUnconfirmed(session, 'patient')) return { success: false, error: 'fictional_only_unconfirmed' };

  const rate = await checkRateLimit(apiRateLimit, `patient:${session.userId}`);
  if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };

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
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const patient = await createPatient(
      { userId: session.userId, organizationId: session.organizationId },
      {
        firstName: parsed.data.firstName,
        lastName: parsed.data.lastName,
        dateOfBirth: parsed.data.dateOfBirth ?? null,
        pronoun: parsed.data.pronoun ?? null,
        phone: parsed.data.phone ?? null,
        email: parsed.data.email ?? null,
        context: parsed.data.context ?? null,
      },
      client,
    );
    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_CREATED,
      status: 'SUCCESS',
      metadata: { patientId: patient.id },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    await client.query('COMMIT');
    return { success: true, data: { id: patient.id } };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Connection may be unusable after the primary error — best-effort rollback.
    }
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
  } finally {
    safeRelease(client);
  }
}

/**
 * M-6: Update a patient inside a PoolClient transaction. If the DAL returns
 * null (not found / archived / out-of-scope) we ROLLBACK and return a curated
 * 'patient_not_found' code so the audit entry isn't written on a no-op.
 */
export async function updatePatientAction(
  patientId: string,
  formData: FormData,
): Promise<ActionResult<{ patient: Patient }>> {
  const session = await getSession();
  if (!session) return { success: false, error: 'unauthenticated' };
  if (!session.emailVerified) return { success: false, error: 'unauthenticated' };
  if (await isFictionalOnlyUnconfirmed(session, 'patient')) return { success: false, error: 'fictional_only_unconfirmed' };

  const rate = await checkRateLimit(apiRateLimit, `patient:${session.userId}`);
  if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };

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
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const updated = await updatePatient(
      { type: 'user', userId: session.userId },
      idParsed.data,
      parsed.data,
      client,
    );
    if (!updated) {
      await client.query('ROLLBACK');
      return { success: false, error: 'patient_not_found' };
    }
    // Field names only — never values (Rule 7, PHI protection).
    const fields = Object.keys(parsed.data);
    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_UPDATED,
      status: 'SUCCESS',
      metadata: { patientId: updated.id, fields },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    await client.query('COMMIT');
    return { success: true, data: { patient: updated } };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Best-effort rollback.
    }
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
  } finally {
    safeRelease(client);
  }
}

/**
 * M-6: Archive a patient inside a PoolClient transaction. ROLLBACK when the
 * DAL returns false (row was already archived, or out-of-scope) so we don't
 * emit a PATIENT_ARCHIVED audit for a no-op.
 *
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
): Promise<ActionResult<void>> {
  const session = await getSession();
  if (!session) return { success: false, error: 'unauthenticated' };
  if (!session.emailVerified) return { success: false, error: 'unauthenticated' };
  if (await isFictionalOnlyUnconfirmed(session, 'patient')) return { success: false, error: 'fictional_only_unconfirmed' };

  const rate = await checkRateLimit(apiRateLimit, `patient:${session.userId}`);
  if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };

  const idParsed = patientIdSchema.safeParse(patientId);
  if (!idParsed.success) return { success: false, error: 'patient_not_found' };

  const ctx = await getRequestContext();
  const client = await getPoolClient();
  let committed = false;
  try {
    await client.query('BEGIN');
    const archived = await archivePatient(
      { type: 'user', userId: session.userId },
      idParsed.data,
      client,
    );
    if (!archived) {
      await client.query('ROLLBACK');
      return { success: false, error: 'archive_failed' };
    }
    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_ARCHIVED,
      status: 'SUCCESS',
      metadata: { patientId: idParsed.data },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    await client.query('COMMIT');
    committed = true;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Best-effort rollback.
    }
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
  } finally {
    safeRelease(client);
  }

  // Server-side redirect AFTER the transaction commits and client is released.
  // `redirect()` throws a NEXT_REDIRECT error that Next.js handles — control
  // does not return here on success. Only reached if `committed === true`.
  if (committed) {
    redirect('/dashboard/patients');
  }
  // Unreachable, but satisfies TS return type.
  return { success: true };
}

/**
 * M-6: Save the per-patient persistent context. Transaction wraps the DAL
 * update and the PATIENT_UPDATED audit entry (metadata.fields = ['context'])
 * so audit trail always matches column state.
 */
export async function updatePatientContextAction(
  patientId: string,
  context: string | null,
): Promise<ActionResult<{ patient: Patient }>> {
  const session = await getSession();
  if (!session) return { success: false, error: 'unauthenticated' };
  if (!session.emailVerified) return { success: false, error: 'unauthenticated' };
  if (await isFictionalOnlyUnconfirmed(session, 'patient')) return { success: false, error: 'fictional_only_unconfirmed' };

  const rate = await checkRateLimit(apiRateLimit, `patient:${session.userId}`);
  if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };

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
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const updated = await updatePatient(
      { type: 'user', userId: session.userId },
      idParsed.data,
      { context: parsed.data.context },
      client,
    );
    if (!updated) {
      await client.query('ROLLBACK');
      return { success: false, error: 'context_save_failed' };
    }
    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_UPDATED,
      status: 'SUCCESS',
      metadata: { patientId: updated.id, fields: ['context'] },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    await client.query('COMMIT');
    return { success: true, data: { patient: updated } };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Best-effort rollback.
    }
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
  } finally {
    safeRelease(client);
  }
}

// Explicit type export for consumer imports (forms, detail pages).
export type UpdatePatientContextInput = z.infer<
  typeof updatePatientContextSchema
>;


async function authorizePatientLookup() {
  const session = await getSession();
  if (!session?.emailVerified) return { error: 'unauthenticated' } as const;
  const rate = await checkRateLimit(apiRateLimit, `patient:${session.userId}`);
  if (!rate.success) return { error: 'rate_limit_exceeded' } as const;
  return { userId: session.userId } as const;
}

export async function searchNotePatients(form: FormData): Promise<ActionResult<PatientMatch[]>> {
  const parsed = z.string().trim().min(2).max(100).safeParse(form instanceof FormData && form.get('query'));
  if (!parsed.success) return { success: false, error: 'validation_error' };
  const auth = await authorizePatientLookup();
  if (auth.error) return { success: false, error: auth.error };
  const { userId } = auth;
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

export async function loadNotePatient(form: FormData): Promise<ActionResult<NotePatient>> {
  const parsed = patientIdSchema.safeParse(form instanceof FormData && form.get('id'));
  if (!parsed.success) return { success: false, error: 'validation_error' };
  const auth = await authorizePatientLookup();
  if (auth.error) return { success: false, error: auth.error };
  const { userId } = auth;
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
): Promise<ActionResult<ListSearchPage<PatientListItem>>> {
  const parsed = listSearchSchema.safeParse(form instanceof FormData ? Object.fromEntries(form) : null);
  if (!parsed.success) return { success: false, error: 'validation_error' };
  const session = await getSession();
  if (!session?.emailVerified) return { success: false, error: 'unauthenticated' };
  if (await isFictionalOnlyUnconfirmed(session, 'patient')) return { success: false, error: 'fictional_only_unconfirmed' };
  // Its own bucket, so typing in the search box can't block saving a patient.
  const rate = await checkRateLimit(apiRateLimit, `search-patients:${session.userId}`);
  if (!rate.success) return { success: false, error: 'rate_limit_exceeded' };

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
