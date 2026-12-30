'use client';

import { formatCalendarDate } from '@/lib/utils/calendar-date';
import { NOTE_TYPE_LABELS } from '@/lib/utils/note-type-labels';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { archiveNoteAction } from '@/actions/notes';
import { Button, ConfirmDialog } from '@/components/ui';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { trackSave } from '@/lib/pending-saves';
import { toRequestFailure } from '@/lib/request-failure';
import type { ClinicalNoteWithPatient, NoteVersionWithSection } from '@/lib/types';

import { EditableNoteSection } from './EditableNoteSection';
import { mapNoteError } from './error-messages';
import { OriginalSessionNotes } from './OriginalSessionNotes';
import { SOAP_DOCUMENT } from './soap-section';
import { SourceDisclosure } from './SourceDisclosure';

interface ClientNoteDetailProps {
  note: ClinicalNoteWithPatient;
  versions: NoteVersionWithSection[];
}

/**
 * ClientNoteDetail — client wrapper for /dashboard/notes/[id].
 *
 * Responsibilities:
 *   - Hosts per-section editors (EditableNoteSection) with a shared
 *     expectedUpdatedAt token (optimistic lock).
 *   - Drives the archive ConfirmDialog.
 *   - Wires usePhiCleanup so archive dialog state is cleared on logout /
 *     route change (Rule 4). Each EditableNoteSection clears its own draft.
 */
export function ClientNoteDetail(loaded: ClientNoteDetailProps) {
  const router = useRouter();
  const [{ note, versions }, setLatest] = useState(loaded);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(
    new Date(note.updatedAt).toISOString(),
  );
  // A refresh brings its text and token together. One that was requested before the
  // last save can arrive after it, and must not bring the older text back.
  const loadedAt = new Date(loaded.note.updatedAt).toISOString();
  if (loaded.note !== note && loadedAt >= expectedUpdatedAt) {
    setLatest(loaded);
    setExpectedUpdatedAt(loadedAt);
  }
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const cleanupRef = useRef(() => {
    setArchiveOpen(false);
    setArchiveError(null);
  });

  useEffect(() => {
    cleanupRef.current = () => {
      setArchiveOpen(false);
      setArchiveError(null);
    };
  });

  usePhiCleanup(cleanupRef);

  function handleSaved(newUpdatedAt: string) {
    // A refresh during the save may already have brought a later one
    setExpectedUpdatedAt((current) => (newUpdatedAt > current ? newUpdatedAt : current));
    // Refresh server data so VersionHistory repopulates for the edited section.
    router.refresh();
  }

  function handleRefreshRequested() {
    router.refresh();
  }

  function handleArchiveConfirm() {
    setArchiveError(null);
    startTransition(async () => {
      const result = await trackSave(archiveNoteAction(note.id)).catch(toRequestFailure('request_failed'));
      if (result.success) {
        router.push('/dashboard/notes');
      } else {
        setArchiveError(result.error);
      }
    });
  }

  return (
    <div>
      <header className="flex items-start justify-between gap-4 mb-2">
        <div className="flex flex-wrap items-baseline gap-x-3 min-w-0">
          <h1 className="text-fn-2xl font-semibold tracking-fn-tight break-words min-w-0 text-fn-text-primary">
            {NOTE_TYPE_LABELS[note.noteType]}
            {note.patientFirstName && ` — ${note.patientFirstName} ${note.patientLastName ?? ''}`}
          </h1>
          {note.visitDate && (
            <p className="text-fn-text-secondary tabular-nums">Visit {formatCalendarDate(note.visitDate)}</p>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setArchiveOpen(true)}
          aria-label="Archive note"
        >
          Archive
        </Button>
      </header>

      {/* Saving requires shorthand, but the column only forbids NULL. */}
      {note.quickNotes.trim() && (
        <OriginalSessionNotes
          shorthand={note.quickNotes}
          hint="The shorthand typed for this visit. Not part of the note below."
        />
      )}

      {note.patientContext?.trim() && (
        <div>
          {note.generationId ? (
            <SourceDisclosure
              title="Context given to the AI"
              text={note.patientContext}
              hint="Background used with the session notes to write the draft. Not part of the note below."
            />
          ) : (
            // Older notes stored the patient's context at the save, which may not be what the AI saw.
            <SourceDisclosure
              title="Patient context"
              text={note.patientContext}
              hint="The patient’s saved context when this note was saved. Not part of the note below."
            />
          )}
        </div>
      )}

      <section aria-labelledby="note-sections-heading">
        <h2 id="note-sections-heading" className="sr-only">
          Note sections
        </h2>
        <div className={SOAP_DOCUMENT}>
          {note.content.map((section) => (
            // The dividing rule goes on this, as it would recolour the section's own border
            <div key={section.sectionId}>
              <EditableNoteSection
                noteId={note.id}
                section={section}
                expectedUpdatedAt={expectedUpdatedAt}
                versions={versions}
                onSaved={handleSaved}
                onRefreshRequested={handleRefreshRequested}
              />
            </div>
          ))}
        </div>
      </section>

      <ConfirmDialog
        open={archiveOpen}
        title="Archive this note?"
        body="The note will be removed from your list. Version history is retained for audit purposes."
        confirmLabel="Archive"
        cancelLabel="Cancel"
        confirmVariant="destructive"
        onConfirm={handleArchiveConfirm}
        onCancel={() => {
          setArchiveOpen(false);
          setArchiveError(null);
        }}
        loading={isPending}
        errorMessage={archiveError ? mapNoteError(archiveError) : null}
      />
    </div>
  );
}
