import { getDashboardSession } from '@/server/lib/dashboard-session';
import { findPatientById } from '@/server/dal';
import { TopBar } from '@/components/TopBar';
import { NoteGenerationForm } from '@/components/notes';
import { auditService } from '@/server/services/audit';
import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import { limitRecordViews } from '@/server/lib/limit-record-views';
import { getRequestContext } from '@/server/lib/request-context';
import { isTranscriptionAvailable } from '@/server/services/transcription';
import { AuditAction } from '@/server/types';
import { patientIdSchema } from '@/lib/schemas/patients';

interface Props {
  searchParams: Promise<{ patientId?: string | string[] }>;
}

/**
 * /dashboard/notes/new — Server Component.
 *
 * Preloads the selected patient when `?patientId=...` is provided (Rule 5).
 *
 * PHI context flows: Server Component loads patient -> NoteGenerationForm
 * receives `selectedPatient` + `initialPatientId` -> generation FormData
 * includes `patientId` -> generateNoteAction re-loads patient via DAL and uses
 * patient.context as the server-authoritative generation-time snapshot.
 */
export default async function NewNotePage({ searchParams }: Props) {
  const session = await getDashboardSession();

  const sp = await searchParams;
  // An invalid or repeated ?patientId= is ignored rather than 404ing: the
  // param only preselects a patient, and the page works without one.
  const patientId = patientIdSchema.safeParse(sp.patientId);
  if (patientId.success) await limitRecordViews(session.userId);
  const selectedPatient = patientId.success
    ? await findPatientById({ type: 'user', userId: session.userId }, patientId.data)
    : null;

  if (selectedPatient) {
    const { ipAddress, userAgent } = await getRequestContext();
    await auditService.log({
      userId: session.userId, action: AuditAction.PATIENT_VIEWED, status: 'SUCCESS',
      metadata: { source: 'new_note', patientId: selectedPatient.id }, ipAddress, userAgent,
    });
  } else if (patientId.success) {
    await auditAccessDenied(session.userId, { source: 'new_note', patientId: patientId.data });
  }

  return (
    <>
      <TopBar title="New Note" backHref="/dashboard" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6 w-full max-w-6xl">
        <NoteGenerationForm
          key={selectedPatient?.id ?? 'unlinked'}
          selectedPatient={selectedPatient && {
            id: selectedPatient.id,
            firstName: selectedPatient.firstName,
            lastName: selectedPatient.lastName,
            dateOfBirth: selectedPatient.dateOfBirth,
            context: selectedPatient.context,
          }}
          initialPatientId={selectedPatient?.id ?? null}
          dictationUserId={(await isTranscriptionAvailable()) ? session.userId : null}
        />
      </main>
    </>
  );
}
