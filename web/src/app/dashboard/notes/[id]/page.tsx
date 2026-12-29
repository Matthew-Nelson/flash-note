import { notFound } from 'next/navigation';

import { getDashboardSession } from '@/server/lib/dashboard-session';
import { findClinicalNoteById, findVersionsByNoteId } from '@/server/dal';
import { auditService } from '@/server/services/audit';
import { auditAccessDenied } from '@/server/lib/audit-access-denied';
import { limitRecordViews } from '@/server/lib/limit-record-views';
import { getRequestContext } from '@/server/lib/request-context';
import { AuditAction } from '@/server/types';
import { noteIdSchema } from '@/lib/schemas/notes';
import { TopBar } from '@/components/TopBar';
import { ClientNoteDetail } from '@/components/notes/ClientNoteDetail';

interface Props {
  params: Promise<{ id: string }>;
}

/**
 * /dashboard/notes/[id] — Server Component.
 *
 * Loads the note + its full version history via DAL (Rule 5 — user-scoped),
 * fires NOTE_VIEWED + NOTE_HISTORY_VIEWED audit events fire-and-forget on
 * render, or ACCESS_DENIED when the note is not
 * available to this user, and delegates to ClientNoteDetail for
 * interactive state.
 *
 * Rule 8: session validated here — proxy.ts only does optimistic cookie check.
 */
export default async function NoteDetailPage({ params }: Props) {
  const session = await getDashboardSession();

  const { id } = await params;
  const idParsed = noteIdSchema.safeParse(id);
  if (!idParsed.success) notFound();

  const scope = { type: 'user' as const, userId: session.userId };

  await limitRecordViews(session.userId);
  const note = await findClinicalNoteById(scope, idParsed.data);
  if (!note) {
    await auditAccessDenied(session.userId, { source: 'note_page', noteId: idParsed.data });
    notFound();
  }

  const versions = await findVersionsByNoteId(scope, idParsed.data);

  const ctx = await getRequestContext();
  await auditService.log({
    userId: session.userId,
    action: AuditAction.NOTE_VIEWED,
    status: 'SUCCESS',
    metadata: { noteId: note.id },
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });
  await auditService.log({
    userId: session.userId,
    action: AuditAction.NOTE_HISTORY_VIEWED,
    status: 'SUCCESS',
    metadata: { noteId: note.id, versionCount: versions.length },
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  return (
    <>
      <TopBar hasPageHeading title="Note" backHref="/dashboard/notes" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6 w-full max-w-fn-content mx-auto">
        <ClientNoteDetail note={note} versions={versions} />
      </main>
    </>
  );
}
