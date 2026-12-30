'use client';

import { useDraftGuard } from '@/hooks/use-draft-guard';
import { useEffect, useRef, useState } from 'react';

import { updateNoteSectionsAction } from '@/actions/notes';
import { useEditFocus } from '@/hooks/use-edit-focus';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { trackSave } from '@/lib/pending-saves';
import { toRequestFailure } from '@/lib/request-failure';
import { Alert, Button } from '@/components/ui';
import type { NoteSection } from '@/lib/types';

import { mapNoteError } from './error-messages';
import { SOAP_BODY, SOAP_GUTTER, SOAP_LABEL, SOAP_SECTION } from './soap-section';
import { VersionHistory } from './VersionHistory';
import type { NoteVersionWithSection } from '@/lib/types';

export interface EditableNoteSectionProps {
  noteId: string;
  section: NoteSection;
  /** ISO string from the server load — sent back as expectedUpdatedAt. */
  expectedUpdatedAt: string;
  /** Version history rows for this section (DESC by version). */
  versions: NoteVersionWithSection[];
  /** Called after successful save so the parent can refresh versions/updated_at. */
  onSaved?: (newUpdatedAt: string) => void;
  /** Called when the user clicks Refresh after a conflict. */
  onRefreshRequested?: () => void;
}

/**
 * EditableNoteSection — one SOAP section in edit-capable read mode.
 *
 * Read mode: title + content + edit button + history disclosure.
 * Edit mode: textarea + Discard changes + Save section.
 *
 * Conflict UX: when updateNoteSectionsAction returns
 * 'conflict', we render an inline alert (role="alert" aria-live="assertive")
 * with two actions — Refresh (reloads server state) and Copy my changes
 * (navigator.clipboard.writeText on the edit buffer). A refresh that finds the
 * note keeps unsaved text. If this section's own text changed, the latest is
 * shown beside it, so that replacing it is the clinician's choice.
 */
export function EditableNoteSection({
  noteId,
  section,
  expectedUpdatedAt,
  versions,
  onSaved,
  onRefreshRequested,
}: EditableNoteSectionProps) {
  const [tracked, setTracked] = useState({
    // The last section from the parent. After a save, `upstream` is ahead of it until
    // the parent refreshes.
    received: section,
    receivedAt: expectedUpdatedAt,
    upstream: section.content,
    draft: section.content,
    mode: 'read' as 'read' | 'edit',
    changedElsewhere: false,
  });
  // Using a render-time compare + setState is the React-approved reset idiom.
  // Compares the object, not its text: text put back elsewhere after a save here equals
  // what was received before it, and would otherwise stay hidden.
  if (tracked.received !== section) {
    const latest = section.content;
    const hasUnsavedText =
      tracked.mode === 'edit' && tracked.draft !== tracked.upstream && tracked.draft !== latest;
    setTracked({
      received: section,
      receivedAt: expectedUpdatedAt,
      upstream: latest,
      draft: hasUnsavedText ? tracked.draft : latest,
      mode: tracked.mode,
      changedElsewhere: hasUnsavedText && (tracked.changedElsewhere || latest !== tracked.upstream),
    });
  }
  const mode = tracked.mode;
  const [isSaving, setIsSaving] = useState(false);
  const { textRef, editRef } = useEditFocus(mode === 'edit', isSaving);
  const setMode = (m: 'read' | 'edit') => setTracked((t) => ({ ...t, mode: m }));
  const draft = tracked.draft;
  const setDraft = (value: string) => setTracked((t) => ({ ...t, draft: value }));
  const originalContent = tracked.upstream;

  const [errorCode, setErrorCode] = useState<string | null>(null);
  // The token a save was refused with. Once the note has another, from a refresh or
  // from saving another section, this one can be saved again.
  const [refusedToken, setRefusedToken] = useState<string | null>(null);
  const conflict = refusedToken === expectedUpdatedAt;
  const canSaveAgain = refusedToken !== null && !conflict;
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const isDirty = mode === 'edit' && draft !== originalContent;

  // Rule 4: discard the unsaved draft on logout / route change.
  function clearDraft() {
    setTracked((t) => ({ ...t, draft: t.upstream, mode: 'read', changedElsewhere: false }));
    setErrorCode(null);
    setRefusedToken(null);
    setSavedMessage(null);
  }
  const cleanupRef = useRef(clearDraft);
  useEffect(() => {
    cleanupRef.current = clearDraft;
  });
  usePhiCleanup(cleanupRef);

  useDraftGuard(isDirty);

  function handleEdit() {
    setMode('edit');
    setErrorCode(null);
    setRefusedToken(null);
  }

  function handleDiscard() {
    setTracked((t) => ({ ...t, draft: t.upstream, mode: 'read', changedElsewhere: false }));
    setErrorCode(null);
    setRefusedToken(null);
  }

  async function handleSave() {
    setErrorCode(null);
    setRefusedToken(null);
    setSavedMessage(null);
    // Not a transition: one would stay pending, with the editor disabled, until the
    // refresh that onSaved starts has finished.
    setIsSaving(true);
    const fd = new FormData();
    fd.set('noteId', noteId);
    fd.set('expectedUpdatedAt', expectedUpdatedAt);
    fd.set('sections', JSON.stringify({ [section.sectionId]: draft }));
    const result = await trackSave(updateNoteSectionsAction(fd)).catch(toRequestFailure('request_failed'));
    setIsSaving(false);
    if (result.success) {
      const savedAt = new Date(result.data.note.updatedAt).toISOString();
      setTracked((t) => {
        // A refresh during the save can bring text saved elsewhere after it. Keep that.
        const latest = t.receivedAt > savedAt ? t.upstream : draft;
        return { ...t, upstream: latest, draft: latest, mode: 'read', changedElsewhere: false };
      });
      setSavedMessage('Section saved.');
      onSaved?.(savedAt);
    } else if (result.error === 'conflict') {
      setRefusedToken(expectedUpdatedAt);
    } else {
      setErrorCode(result.error);
    }
  }

  async function handleCopyChanges() {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(draft);
      setSavedMessage('Copied your changes to clipboard.');
    } catch {
      // Silent — fallback handled by UI state (the textarea is still visible).
    }
  }

  function handleRefresh() {
    // The Refresh button goes away with the alert
    textRef.current?.focus();
    onRefreshRequested?.();
  }

  return (
    <section
      aria-labelledby={`section-${section.sectionId}-title`}
      className={SOAP_SECTION}
    >
      <header className={SOAP_GUTTER}>
        <h3
          id={`section-${section.sectionId}-title`}
          className={SOAP_LABEL}
        >
          {section.title}
        </h3>
        {mode === 'read' && (
          <Button
            ref={editRef}
            variant="secondary"
            size="sm"
            onClick={handleEdit}
            aria-label={`Edit ${section.title} section`}
          >
            Edit
          </Button>
        )}
      </header>

      <div className={SOAP_BODY}>
        {/* Always present, so that what appears in it is announced (Rule 13) */}
        <div aria-live="assertive">
          {conflict && (
            <Alert variant="error" className="mb-3">
              <div>
                <p className="font-semibold mb-2">
                  This note was modified elsewhere. Refresh to see the latest version.
                </p>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onClick={handleRefresh}>
                    Refresh
                  </Button>
                  <Button variant="secondary" size="sm" onClick={handleCopyChanges}>
                    Copy my changes
                  </Button>
                </div>
              </div>
            </Alert>
          )}
          {tracked.changedElsewhere && !conflict && (
            <Alert variant="error" className="mb-3">
              <p className="font-semibold mb-2">
                {canSaveAgain && 'Your text isn’t saved yet. '}
                This section was changed elsewhere. Saving will replace this latest text:
              </p>
              <p className="whitespace-pre-wrap">{originalContent}</p>
            </Alert>
          )}
          {canSaveAgain && isDirty && !tracked.changedElsewhere && (
            <Alert variant="warning" className="mb-3">
              This section isn’t saved yet. The rest of the note has changed, so check it, then save again.
            </Alert>
          )}
          {errorCode && !conflict && (
            <Alert variant="error" className="mb-3">{mapNoteError(errorCode)}</Alert>
          )}
        </div>

        {/* Save confirmation (polite) */}
        <div aria-live="polite" className="sr-only">
          {savedMessage}
        </div>

        {mode === 'read' ? (
          <div className="whitespace-pre-wrap break-words text-base leading-relaxed text-fn-text-primary">
            {originalContent}
          </div>
        ) : (
          <div>
            <label htmlFor={`section-${section.sectionId}-editor`} className="sr-only">
              Edit {section.title}
            </label>
            <textarea
              ref={textRef}
              id={`section-${section.sectionId}-editor`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={6}
              maxLength={10000}
              className="input-field block w-full px-3 py-2 text-base leading-relaxed resize-y"
              disabled={isSaving}
            />
            <div className="mt-2 flex gap-2 justify-end">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleDiscard}
                disabled={isSaving}
              >
                Discard changes
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleSave()}
                loading={isSaving}
                aria-busy={isSaving}
              >
                {isSaving ? 'Saving…' : 'Save section'}
              </Button>
            </div>
          </div>
        )}

        <VersionHistory sectionId={section.sectionId} versions={versions} />
      </div>
    </section>
  );
}
