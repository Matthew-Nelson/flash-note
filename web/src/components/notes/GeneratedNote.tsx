'use client';

import { formatCalendarDate } from '@/lib/utils/calendar-date';
import { findUnitNumbers } from '@/lib/utils/unit-numbers';
import { useState, useRef, useEffect } from 'react';
import type { GenerateNoteResponse } from '@/actions/notes';
import { Button } from '@/components/ui';
import { NOTE_SECTION_MAX_LENGTH } from '@/lib/schemas/notes';
import type { NotePatient, NoteSection as NoteSectionData } from '@/lib/types';
import { HallucinationFlag } from './HallucinationFlag';
import { OriginalSessionNotes } from './OriginalSessionNotes';
import { PatientContextPreview } from './PatientContextPreview';

type BillingData = NonNullable<GenerateNoteResponse['billing']>;
type BillingCharge = NonNullable<BillingData['charges']>[number];
type BillingSuggestedCode = NonNullable<BillingData['suggestedCodes']>[number];
type GoalsData = NonNullable<GenerateNoteResponse['goals']>;
type GoalItem = NonNullable<GoalsData['shortTerm']>[number];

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
  onSave: (content: NoteSectionData[]) => void;
  isSaving: boolean;
}

interface NoteSectionProps {
  /** Template section id; unique per note, so it names the heading. */
  sectionId: string;
  title: string;
  /** Locks the section while the note is saving. */
  disabled: boolean;
  content: string;
  isEditing?: boolean;
  editValue?: string;
  onStartEdit?: () => void;
  onEditChange?: (newContent: string) => void;
  onSave?: () => void;
  onCancelEdit?: () => void;
}

async function writeToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Icon-only copy button for individual SOAP sections. 44px minimum touch target. */
function SectionCopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    const success = await writeToClipboard(text);
    if (success) {
      setCopied(true);
      setFallbackText(null);
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } else {
      setFallbackText(text);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={label}
        className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer"
      >
        {copied ? (
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
          </svg>
        ) : (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        )}
      </button>
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {copied ? 'Copied to clipboard' : ''}
      </span>
      {fallbackText !== null && (
        <div className="mt-2">
          <p className="text-fn-2xs text-fn-text-secondary mb-1">
            Clipboard unavailable — Select All to copy manually:
          </p>
          <textarea
            readOnly
            value={fallbackText}
            className="input-field w-full text-fn-2xs font-mono p-2 resize-none"
            rows={4}
            aria-label={`${label} — manual copy fallback`}
          />
        </div>
      )}
    </div>
  );
}

/** Icon + text copy button for the "Copy All" action bar. */
function FullCopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const copyRef = useRef<HTMLButtonElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    const success = await writeToClipboard(text);
    if (success) {
      setCopied(true);
      setManualCopy(false);
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } else {
      setCopied(false);
      setManualCopy(true);
    }
  }

  return (
    <div>
      <button
        type="button"
        ref={copyRef}
        onClick={handleCopy}
        aria-label={label}
        className="inline-flex min-h-[44px] items-center gap-2 px-3 py-2 btn-secondary text-fn-sm font-medium cursor-pointer"
      >
        {copied ? (
          <>
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
            Copied!
          </>
        ) : (
          <>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            Copy All
          </>
        )}
      </button>
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {manualCopy ? 'Clipboard unavailable. Select the text to copy manually.' : copied ? 'Copied to clipboard' : ''}
      </span>
      {manualCopy && (
        <div className="mt-2 w-full sm:w-80">
          <p className="text-fn-2xs text-fn-text-secondary mb-1">
            Clipboard unavailable — Select All to copy manually:
          </p>
          <textarea
            readOnly
            value={text}
            className="input-field w-full text-fn-2xs font-mono p-2 resize-none"
            rows={4}
            aria-label={`${label} — manual copy fallback`}
          />
          <button
            type="button"
            className="min-h-[44px] text-sm text-fn-primary underline"
            onClick={() => {
              setManualCopy(false);
              copyRef.current?.focus();
            }}
          >
            Close manual copy
          </button>
        </div>
      )}
    </div>
  );
}

/** SOAP section card with teal accent bar. Supports view and edit modes. */
function NoteSection({
  sectionId,
  title,
  disabled,
  content,
  isEditing = false,
  editValue,
  onStartEdit,
  onEditChange,
  onSave,
  onCancelEdit,
}: NoteSectionProps) {
  const headingId = `section-heading-${sectionId}`;
  const liveRegionRef = useRef<HTMLSpanElement>(null);

  function handleSave() {
    if (liveRegionRef.current) {
      liveRegionRef.current.textContent = `${title} section saved`;
    }
    onSave?.();
  }

  function handleCancel() {
    if (liveRegionRef.current) {
      liveRegionRef.current.textContent = `${title} section edit cancelled`;
    }
    onCancelEdit?.();
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`border-l-[3px] border-fn-primary scroll-my-32 sm:px-4 py-2 ${
        isEditing ? 'ring-2 ring-fn-primary bg-fn-primary-50' : 'bg-fn-bg-card'
      }`}
    >
      <div className="flex items-center justify-between flex-wrap p-3 pb-0">
        <div className="flex items-center gap-2">
          <h3
            id={headingId}
            className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide"
          >
            {title}
          </h3>
          {isEditing && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-fn-2xs font-medium bg-fn-primary text-white">
              Editing
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {isEditing ? (
            <>
              <button
                type="button"
                onClick={handleCancel}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer text-fn-sm"
                aria-label={`Cancel editing ${title} section`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 text-fn-primary hover:text-fn-primary-hover transition-colors rounded border border-transparent hover:border-fn-primary cursor-pointer text-fn-sm font-medium"
                aria-label={`Save ${title} section`}
              >
                Save
              </button>
            </>
          ) : (
            <>
              <SectionCopyButton text={content} label={`Copy ${title} section`} />
              <button
                type="button"
                onClick={onStartEdit}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer"
                aria-label={`Edit ${title} section`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="p-3 pt-2">
        {isEditing ? (
          <textarea
            value={editValue ?? content}
            onChange={(e) => onEditChange?.(e.target.value)}
            readOnly={disabled}
            maxLength={NOTE_SECTION_MAX_LENGTH}
            aria-label={`Edit ${title} section content`}
            className="input-field w-full p-2 text-base text-fn-text-primary leading-relaxed whitespace-pre-wrap break-words resize-y min-h-[120px] bg-transparent"
          />
        ) : (
          <p className="text-base text-fn-text-primary leading-relaxed whitespace-pre-wrap break-words">
            {content}
          </p>
        )}
      </div>

      {/* aria-live region for save/cancel announcements */}
      <span ref={liveRegionRef} aria-live="polite" aria-atomic="true" className="sr-only" />
    </section>
  );
}

function GoalStatusBadge({ status }: { status: GoalItem['status'] }) {
  const styles: Record<GoalItem['status'], string> = {
    not_started: 'bg-fn-bg-secondary text-fn-text-secondary',
    progressing: 'bg-fn-info-light text-fn-info-dark',
    met: 'bg-fn-success-light text-fn-success-dark',
    not_met: 'bg-fn-warning-light text-fn-warning-dark',
    discontinued: 'bg-fn-error-light text-fn-error-dark',
  };
  const labels: Record<GoalItem['status'], string> = {
    not_started: 'Not Started',
    progressing: 'Progressing',
    met: 'Met',
    not_met: 'Not Met',
    discontinued: 'Discontinued',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-fn-2xs font-medium ${styles[status]}`}>
      {labels[status]}
    </span>
  );
}

function BillingSection({ billing }: { billing: BillingData }) {
  const hasCharges = billing.charges && billing.charges.length > 0;
  const hasSuggestedCodes = billing.suggestedCodes && billing.suggestedCodes.length > 0;
  const hasModifiers = billing.suggestedModifiers && billing.suggestedModifiers.length > 0;

  if (!hasCharges && !hasSuggestedCodes && !hasModifiers) return null;

  return (
    <div className="card p-4">
      <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-3">
        Billing Reference
      </h3>

      {hasCharges && (
        <div className="mb-4">
          <p className="text-fn-2xs text-fn-text-secondary mb-2">Timed charges (explicit minutes provided):</p>
          <div className="overflow-x-auto">
            <table className="w-full text-fn-sm">
              <thead>
                <tr className="border-b border-fn-border">
                  <th className="text-left py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">CPT</th>
                  <th className="text-left py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">Description</th>
                  <th className="text-right py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">Min</th>
                  <th className="text-right py-1.5 text-fn-2xs font-medium text-fn-text-secondary">Units</th>
                </tr>
              </thead>
              <tbody>
                {billing.charges!.map((charge: BillingCharge, i: number) => (
                  <tr key={i} className="border-b border-fn-border/50">
                    <td className="py-1.5 pr-3 font-mono text-fn-2xs">{charge.cptCode}</td>
                    <td className="py-1.5 pr-3 text-fn-text-secondary text-fn-2xs">{charge.description}</td>
                    <td className="py-1.5 pr-3 text-right text-fn-2xs">{charge.minutes}</td>
                    <td className="py-1.5 text-right text-fn-2xs font-medium">{charge.units}</td>
                  </tr>
                ))}
              </tbody>
              {(billing.totalTimedMinutes !== undefined || billing.totalUnits !== undefined) && (
                <tfoot>
                  <tr>
                    <td colSpan={2} className="pt-1.5 text-fn-2xs text-fn-text-secondary">Total</td>
                    <td className="pt-1.5 text-right text-fn-2xs font-medium">
                      {billing.totalTimedMinutes ?? '—'}
                    </td>
                    <td className="pt-1.5 text-right text-fn-2xs font-medium">
                      {billing.totalUnits ?? '—'}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {hasSuggestedCodes && (
        <div className="mb-3">
          <p className="text-fn-2xs text-fn-text-secondary mb-2">Suggested codes (no times provided):</p>
          <div className="flex flex-wrap gap-2">
            {billing.suggestedCodes!.map((code: BillingSuggestedCode, i: number) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-2 py-1 bg-fn-bg-secondary rounded text-fn-2xs border border-fn-border">
                <span className="font-mono font-medium">{code.cptCode}</span>
                <span className="text-fn-text-secondary">{code.description}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {hasModifiers && (
        <div>
          <p className="text-fn-2xs text-fn-text-secondary mb-1.5">Suggested modifiers:</p>
          <div className="flex flex-wrap gap-1.5">
            {billing.suggestedModifiers!.map((mod: string, i: number) => (
              <span key={i} className="font-mono text-fn-2xs px-2 py-0.5 bg-fn-bg-secondary rounded border border-fn-border">
                {mod}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function GoalsSection({ goals }: { goals: GoalsData }) {
  const hasShortTerm = goals.shortTerm && goals.shortTerm.length > 0;
  const hasLongTerm = goals.longTerm && goals.longTerm.length > 0;

  if (!hasShortTerm && !hasLongTerm) return null;

  function renderGoals(items: GoalItem[]) {
    return (
      <ul className="space-y-2">
        {items.map((goal, i) => (
          <li key={i} className="flex items-start gap-2">
            <GoalStatusBadge status={goal.status} />
            <div className="flex-1 min-w-0">
              <span className="text-fn-sm text-fn-text-secondary">{goal.description}</span>
              {goal.percentComplete !== undefined && (
                <span className="ml-2 text-fn-2xs text-fn-text-secondary">({goal.percentComplete}%)</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="card p-4">
      <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-3">
        Goals
      </h3>
      {hasShortTerm && (
        <div className="mb-4">
          <p className="text-fn-2xs font-medium text-fn-text-secondary mb-2">Short-Term:</p>
          {renderGoals(goals.shortTerm!)}
        </div>
      )}
      {hasLongTerm && (
        <div>
          <p className="text-fn-2xs font-medium text-fn-text-secondary mb-2">Long-Term:</p>
          {renderGoals(goals.longTerm!)}
        </div>
      )}
    </div>
  );
}

function buildFullNoteText(
  sections: NoteSectionData[],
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
                <NoteSection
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
            {note.alerts && note.alerts.length > 0 && (
              <div className="card p-4">
                <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-2">
                  Alerts
                </h3>
                <ul className="space-y-1.5">
                  {note.alerts.map((alert, i) => (
                    <li key={i} className="flex items-start gap-2 text-fn-sm text-fn-text-secondary">
                      <span className="mt-0.5 text-fn-warning" aria-hidden="true">
                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                          <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                        </svg>
                      </span>
                      {alert}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Security note: uncertainAreas contains LLM-generated interpretive hints (not raw PHI).
                Displayed only to the same authenticated clinician who submitted the input,
                scoped to this session, transmitted over TLS, and cleared on logout per Rule 4. */}
            {note.uncertainAreas && note.uncertainAreas.length > 0 && (
              <div className="card p-4">
                <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-2">
                  Review These Interpretations
                </h3>
                <ul className="space-y-1.5">
                  {note.uncertainAreas.map((area, i) => (
                    <li key={i} className="text-fn-sm text-fn-text-secondary flex items-start gap-2">
                      <span className="mt-0.5 text-fn-text-secondary" aria-hidden="true">•</span>
                      {area}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {note.billing && <BillingSection billing={note.billing} />}
            {note.goals && <GoalsSection goals={note.goals} />}
          </aside>
        )}
      </div>

      {/* On < xl: suggestions below SOAP sections */}
      {hasSuggestions && (
        <div className="xl:hidden space-y-4 mt-4 animate-fn-fade-in">
          {note.alerts && note.alerts.length > 0 && (
            <div className="card p-4">
              <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-2">
                Alerts
              </h3>
              <ul className="space-y-1.5">
                {note.alerts.map((alert, i) => (
                  <li key={i} className="flex items-start gap-2 text-fn-sm text-fn-text-secondary">
                    <span className="mt-0.5 text-fn-warning" aria-hidden="true">
                      <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                        <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                      </svg>
                    </span>
                    {alert}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Security note: same as above */}
          {note.uncertainAreas && note.uncertainAreas.length > 0 && (
            <div className="card p-4">
              <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-2">
                Review These Interpretations
              </h3>
              <ul className="space-y-1.5">
                {note.uncertainAreas.map((area, i) => (
                  <li key={i} className="text-fn-sm text-fn-text-secondary flex items-start gap-2">
                    <span className="mt-0.5 text-fn-text-secondary" aria-hidden="true">•</span>
                    {area}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {note.billing && <BillingSection billing={note.billing} />}
          {note.goals && <GoalsSection goals={note.goals} />}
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
