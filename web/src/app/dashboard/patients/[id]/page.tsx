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
        className="flex-1 p-4 sm:px-6 w-full max-w-6xl"
      >
        <ClientPatientDetail patient={patient}>
          <h1 className="text-fn-2xl font-semibold tracking-fn-tight break-words text-fn-text-primary mb-3">
            {patient.firstName} {patient.lastName}
          </h1>

          <div className="grid xl:grid-cols-[20rem_minmax(0,1fr)] gap-x-6 gap-y-4">
            <div className="min-w-0 space-y-4">
              <section aria-labelledby="patient-info-heading" className="border-t border-fn-border pt-3">
                <PatientInfoCard patient={patient} />
              </section>

              <section aria-labelledby={`context-heading-${patient.id}`} className="border-t border-fn-border pt-3">
                <PatientContextField patient={patient} />
              </section>
            </div>

            <section aria-labelledby="patient-notes-heading" className="min-w-0 border-t border-fn-border pt-3">
              <div className="flex items-center justify-between gap-4 mb-2">
                <h2
                  id="patient-notes-heading"
                  className="text-fn-lg font-semibold text-fn-text-primary"
                >
                  Notes
                </h2>
                <Link
                  href={`/dashboard/notes/new?patientId=${patient.id}`}
                  className="btn-primary px-3 whitespace-nowrap [--fn-control-h:var(--fn-control-h-sm)]"
                >
                  New note
                </Link>
              </div>
              <PatientNotesTable patient={patient} notes={notes} />
            </section>
          </div>
        </ClientPatientDetail>
      </main>
    </>
  );
}
