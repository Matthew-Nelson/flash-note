import 'server-only';

import {
  archivePatient,
  createPatient,
  updatePatient,
  type CreatePatientDalInput,
  type UpdatePatientDalInput,
} from '@/server/dal';
import { TransactionAbort, withTransaction } from '@/server/db/transaction';
import { AuditAction } from '@/server/types';
import type { SessionContext, SessionData } from '@/server/types';
import type { Patient } from '@/lib/types';
import type { PatientActionError } from '@/lib/types/actions';

import { auditService } from './audit';

export class PatientTransactionAbort extends TransactionAbort {
  constructor(override readonly code: PatientActionError) {
    super(code);
  }
}

/**
 * Patient writes. Each shares one transaction with its audit row (Rule 9), and
 * a refusal is thrown as a TransactionAbort so that a no-op is never audited.
 */

export async function createPatientRecord(
  session: SessionData,
  context: SessionContext,
  input: CreatePatientDalInput,
): Promise<Patient> {
  return withTransaction(async (client) => {
    const patient = await createPatient(
      { userId: session.userId, organizationId: session.organizationId },
      input,
      client,
    );
    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_CREATED,
      status: 'SUCCESS',
      metadata: { patientId: patient.id },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return patient;
  });
}

export async function updatePatientRecord(
  session: SessionData,
  context: SessionContext,
  patientId: string,
  input: UpdatePatientDalInput,
): Promise<Patient> {
  return withTransaction(async (client) => {
    const updated = await updatePatient(
      { type: 'user', userId: session.userId },
      patientId,
      input,
      client,
    );
    if (!updated) throw new PatientTransactionAbort('patient_not_found');

    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_UPDATED,
      status: 'SUCCESS',
      // Field names only, never values (Rule 7, PHI protection).
      metadata: { patientId: updated.id, fields: Object.keys(input) },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
    return updated;
  });
}

export async function archivePatientRecord(
  session: SessionData,
  context: SessionContext,
  patientId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const archived = await archivePatient(
      { type: 'user', userId: session.userId },
      patientId,
      client,
    );
    if (!archived) throw new PatientTransactionAbort('archive_failed');

    await auditService.logWithClient(client, {
      userId: session.userId,
      action: AuditAction.PATIENT_ARCHIVED,
      status: 'SUCCESS',
      metadata: { patientId },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  });
}
