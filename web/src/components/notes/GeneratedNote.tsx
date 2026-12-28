'use client';

import { formatCalendarDate } from '@/lib/utils/calendar-date';
import { findUnitNumbers } from '@/lib/utils/unit-numbers';
import { useState, useRef, useEffect } from 'react';
import type { GenerateNoteResponse } from '@/actions/notes';
import { Button } from '@/components/ui';
import type { NotePatient, NoteSection } from '@/lib/types';
import { FullCopyButton } from './CopyButtons';
import { DraftSection } from './DraftSection';
import { HallucinationFlag } from './HallucinationFlag';
import { OriginalSessionNotes } from './OriginalSessionNotes';
import { PatientContextPreview } from './PatientContextPreview';
import { SuggestionCards } from './SuggestionCards';

/** Gap between one section starting to fade in and the next. */
const SECTION_FADE_STAGGER_MS = 75;

const NUMBER_CHECK_HEADING_ID = 'number-check-heading';

interface GeneratedNoteProps {
  /** Names the draft: note type, and the patient when one is linked. */
  title: string;
  patient?: NotePatient | null;
  visitDate?: string;
  shorthand?: string;
  /** Held by the form so the panel stays open when the draft replaces the skeleton. */
  shorthandOpen?: boolean;
  onShorthandOpenChange?: (open: boolean) => void;
  note: GenerateNoteResponse;
  /** Receives every section with the reviewer's edits applied. */
  onSave: (content: NoteSection[]) => void;
  isSaving: boolean;
}

function buildFullNoteText(
  sections: NoteSection[],
  edits: Partial<Record<string, string>> = {},
): string {
  return sections
    .map((s) => `${s.title.toUpperCase()}\n${edits[s.sectionId] ?? s.content}`)
    .join('\n\n');
}

export function GeneratedNote({
  title,
  patient,
  note,
  onSave,
  isSaving,
  shorthand,
  shorthandOpen,
  onShorthandOpenChange,
  visitDate,
}: GeneratedNoteProps) {
  const [editingSections, setEditingSections] = useState<Record<string, string>>({});
  const [editedNote, setEditedNote] = useState<Partial<Record<string, string>>>({});

  function handleStartEdit(sectionKey: string, content: string) {
    setEditingSections((prev) => ({ ...prev, [sectionKey]: content }));
  }

  function handleEditChange(sectionKey: string, newContent: string) {
    setEditingSections((prev) => ({ ...prev, [sectionKey]: newContent }));
  }

  function handleSaveEdit(sectionKey: string) {
    const editedContent = editingSections[sectionKey];
    if (editedContent !== undefined) {
      setEditedNote((prev) => ({ ...prev, [sectionKey]: editedContent }));
    }
    setEditingSections((prev) => {
      const next = { ...prev };
      delete next[sectionKey];
      return next;
    });
  }

  function handleCancelEdit(sectionKey: string) {
    setEditingSections((prev) => {
      const next = { ...prev };
      delete next[sectionKey];
      return next;
    });
  }

  function getDisplayContent(sectionId: string, original: string): string {
    return editedNote[sectionId] ?? original;
  }

  // A warning goes once the clinician saves the section without that number.
  // Edits still being typed don't count, so the list holds still until then.
  // Each warning takes the section's first spelling of its number, so one
  // rewritten from "115°" to "115 degrees" is neither dropped nor listed twice.
  const openIssues = note.hallucinationIssues.flatMap((issue) => {
    const found = note.content
      .filter((s) => s.title === issue.sectionTitle)
      .flatMap((s) => findUnitNumbers(getDisplayContent(s.sectionId, s.content), issue.kind))
      .find((n) => n.value === issue.value);
    return found ? [{ ...issue, text: found.text }] : [];
  });

  const hasSuggestions =
    (note.alerts && note.alerts.length > 0) ||
    (note.uncertainAreas && note.uncertainAreas.length > 0) ||
    !!note.billing ||
    !!note.goals;


  // The review replaces the form, unmounting whatever had focus; move focus
  // to the review's heading so keyboard and screen-reader users land on it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // An edit still open in a section counts, the same as for Copy All: what
  // the clinician sees on screen is what gets saved.
  const currentEdits = { ...editedNote, ...editingSections };

  function handleSaveNote() {
    onSave(
      note.content.map((s) => ({ ...s, content: currentEdits[s.sectionId] ?? s.content })),
    );
  }

  return (
    <div>
      <h2
        ref={headingRef}
        tabIndex={-1}
        // Focus lands here on mount, when a live region would not be announced yet
        aria-describedby={openIssues.length > 0 ? NUMBER_CHECK_HEADING_ID : undefined}
        className="text-fn-2xl font-semibold tracking-fn-tight break-words scroll-mt-36 mb-2 outline-none print:hidden"
      >
        {title}
      </h2>

      {/* Metadata bar */}
      <div className="flex items-center gap-3 min-h-6 text-fn-sm text-fn-text-secondary flex-wrap mb-4">
        <span>Visit {visitDate ? formatCalendarDate(visitDate) : 'undated'}</span>
        {note.metadata.duration !== undefined && (
          <>
            <span aria-hidden="true">|</span>
            <span>{note.metadata.duration} min</span>
          </>
        )}
        {note.metadata.modality !== undefined && (
          <>
            <span aria-hidden="true">|</span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-fn-2xs font-medium bg-fn-bg-secondary border border-fn-border text-fn-text-secondary">
              {note.metadata.modality === 'in_person' ? 'In Person' : 'Telehealth'}
            </span>
          </>
        )}
      </div>

      {/* Print-only clinical header — hidden on screen, visible in print */}
      <div data-testid="print-header" className="hidden print:block print-only mb-6">
        <div className="flex items-center justify-between mb-4">
          <span className="text-sm font-medium text-gray-500">FlashNote</span>
          <span className="text-sm text-gray-500">Visit {visitDate ? formatCalendarDate(visitDate) : 'undated'}</span>
        </div>
        <h2 className="text-xl font-bold text-center mb-6">SOAP Note</h2>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <span className="text-sm font-medium">Patient Name: </span>
            <span className="inline-block border-b border-black w-48">&nbsp;</span>
          </div>
          <div>
            <span className="text-sm font-medium">Date: </span>
            <span className="inline-block border-b border-black w-48">&nbsp;</span>
          </div>
          <div>
            <span className="text-sm font-medium">Duration: </span>
            <span className="inline-block border-b border-black w-48">&nbsp;</span>
          </div>
          <div>
            <span className="text-sm font-medium">Modality: </span>
            <span className="inline-block border-b border-black w-48">&nbsp;</span>
          </div>
        </div>
        <hr className="border-black mb-4" />
      </div>

      {/* Below the heading: a long context must not push it off screen */}
      {patient && <PatientContextPreview patient={patient} className="mb-4" />}

      {shorthand && (
        <OriginalSessionNotes shorthand={shorthand} open={shorthandOpen} onOpenChange={onShorthandOpenChange} />
      )}

      <HallucinationFlag issues={openIssues} headingId={NUMBER_CHECK_HEADING_ID} />

      {/* SOAP sections + suggestions panel */}
      <div className="flex gap-6">
        {/* Left column: SOAP sections */}
        <div className="flex-1 min-w-0">
          {note.content.map(({ sectionId, title: sectionTitle, content }, index) => {
            const displayContent = getDisplayContent(sectionId, content);
            return (
              <div
                key={sectionId}
                className="animate-fn-fade-in"
                // backwards: stay hidden through the delay instead of flashing first
                style={{ animationDelay: `${index * SECTION_FADE_STAGGER_MS}ms`, animationFillMode: 'backwards' }}
              >
                <DraftSection
                  sectionId={sectionId}
                  title={sectionTitle}
                  disabled={isSaving}
                  content={displayContent}
                  isEditing={editingSections[sectionId] !== undefined}
                  editValue={editingSections[sectionId]}
                  onStartEdit={() => handleStartEdit(sectionId, displayContent)}
                  onEditChange={(val) => handleEditChange(sectionId, val)}
                  onSave={() => handleSaveEdit(sectionId)}
                  onCancelEdit={() => handleCancelEdit(sectionId)}
                />
              </div>
            );
          })}


        </div>

        {/* Right column: suggestions panel (xl+ only) */}
        {hasSuggestions && (
          <aside
            className="hidden xl:block w-[300px] flex-shrink-0 space-y-4 animate-fn-fade-in"
            aria-label="AI suggestions"
          >
            <SuggestionCards note={note} />
          </aside>
        )}
      </div>

      {/* On < xl: suggestions below SOAP sections */}
      {hasSuggestions && (
        <div className="xl:hidden space-y-4 mt-4 animate-fn-fade-in">
          <SuggestionCards note={note} />
        </div>
      )}

      {/* Print-only signature block — hidden on screen, visible in print */}
      <div data-testid="print-footer" className="hidden print:block print-only mt-12">
        <div className="grid grid-cols-2 gap-8">
          <div>
            <div className="border-b border-black w-full mb-1">&nbsp;</div>
            <span className="text-sm font-medium">Provider Signature</span>
          </div>
          <div>
            <div className="border-b border-black w-full mb-1">&nbsp;</div>
            <span className="text-sm font-medium">Date</span>
          </div>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-fn-border bg-fn-bg-primary py-3 mt-4 print:hidden has-[textarea]:static">
        <p aria-live="polite" className="text-sm font-medium text-fn-text-secondary">
          {isSaving ? 'Saving…' : 'Unsaved draft'}
        </p>
        <div className="flex items-start gap-2 max-w-full has-[textarea]:flex-wrap">
          <FullCopyButton
            text={buildFullNoteText(note.content, currentEdits)}
            label="Copy full SOAP note"
          />
          <Button type="button" onClick={handleSaveNote} loading={isSaving} className="shrink-0">
            Save note
          </Button>
        </div>
      </div>
      <p className="text-fn-2xs text-fn-text-secondary mt-4 border-t border-fn-border pt-4">
        Generated in {(note.metadata.generationTimeMs / 1000).toFixed(1)}s
      </p>
    </div>
  );
}
