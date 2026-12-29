import Link from 'next/link';
import { notFound } from 'next/navigation';

import { getDashboardSession } from '@/server/lib/dashboard-session';
import { findClinicalNotesByScope, findPatientById } from '@/server/dal';
import { auditService } from '@/server/services/audit';
import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import { limitRecordViews } from '@/server/lib/limit-record-views';
import { getRequestContext } from '@/server/lib/request-context';
import { AuditAction } from '@/server/types';
import { TopBar } from '@/components/TopBar';
import {
  ClientPatientDetail,
  PatientContextField,
  PatientInfoCard,
  PatientNotesTable,
} from '@/components/patients';
import { patientIdSchema } from '@/lib/schemas/patients';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function PatientDetailPage({ params }: Props) {
  const session = await getDashboardSession();

  const { id } = await params;
  const idParsed = patientIdSchema.safeParse(id);
  if (!idParsed.success) notFound();

  await limitRecordViews(session.userId);
  const patient = await findPatientById(
    { type: 'user', userId: session.userId },
    idParsed.data,
  );
  if (!patient) {
    await auditAccessDenied(session.userId, { source: 'patient_page', patientId: idParsed.data });
    notFound();
  }

  // PATIENT_VIEWED audit (fire-and-forget read path). The audit service catch
  // branch logs at error level — see web/src/server/services/audit.ts.
  const ctx = await getRequestContext();
  await auditService.log({
    userId: session.userId,
    action: AuditAction.PATIENT_VIEWED,
    status: 'SUCCESS',
    metadata: { patientId: patient.id },
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  // Load this patient's clinical notes (Rule 5 — user-scoped DAL).
  const { notes } = await findClinicalNotesByScope(
    { type: 'user', userId: session.userId },
    { patientId: patient.id },
  );

  return (
    <>
      <TopBar hasPageHeading title="Patient" backHref="/dashboard/patients" />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 p-4 sm:p-6 w-full max-w-fn-content mx-auto"
      >
        <ClientPatientDetail patient={patient}>
          <h1 className="text-fn-2xl font-semibold tracking-fn-tight text-fn-text-primary">
            {patient.firstName} {patient.lastName}
          </h1>

          <section aria-labelledby="patient-info-heading" className="mt-6">
            <h2
              id="patient-info-heading"
              className="text-fn-lg font-semibold mb-3 text-fn-text-primary"
            >
              Patient info
            </h2>
            <PatientInfoCard patient={patient} />
          </section>

          <section aria-labelledby="patient-context-heading" className="mt-8">
            <h2
              id="patient-context-heading"
              className="text-fn-lg font-semibold mb-3 text-fn-text-primary"
            >
              Patient context
            </h2>
            <PatientContextField patient={patient} />
          </section>

          <section aria-labelledby="patient-notes-heading" className="mt-8">
            <div className="flex items-center justify-between gap-4 mb-3">
              <h2
                id="patient-notes-heading"
                className="text-fn-lg font-semibold text-fn-text-primary"
              >
                Notes
              </h2>
              <Link
                href={`/dashboard/notes/new?patientId=${patient.id}`}
                className="btn-primary inline-flex items-center justify-center min-h-[44px] px-4 py-2 text-fn-sm whitespace-nowrap"
              >
                New note
              </Link>
            </div>
            <PatientNotesTable patient={patient} notes={notes} />
          </section>
        </ClientPatientDetail>
      </main>
    </>
  );
}
