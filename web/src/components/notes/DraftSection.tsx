'use client';

import { useRef } from 'react';
import { useEditFocus } from '@/hooks/use-edit-focus';
import { NOTE_SECTION_MAX_LENGTH } from '@/lib/schemas/notes';
import { SectionCopyButton } from './CopyButtons';
import { SOAP_BODY, SOAP_GUTTER, SOAP_LABEL, SOAP_SECTION } from './soap-section';

interface DraftSectionProps {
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

/** One SOAP section of the draft. Supports view and edit modes. */
export function DraftSection({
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
}: DraftSectionProps) {
  const headingId = `section-heading-${sectionId}`;
  const liveRegionRef = useRef<HTMLSpanElement>(null);
  const { textRef, editRef } = useEditFocus(isEditing);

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
      className={`${SOAP_SECTION} scroll-my-32 ${
        isEditing ? 'ring-2 ring-inset ring-fn-primary bg-fn-primary-50' : ''
      }`}
    >
      <div className={SOAP_GUTTER}>
        <div className="flex flex-wrap items-center gap-x-2">
          <h3
            id={headingId}
            className={SOAP_LABEL}
          >
            {title}
          </h3>
          {isEditing && (
            <span className="inline-flex items-center px-1.5 rounded text-fn-2xs font-medium bg-fn-primary text-white">
              Editing
            </span>
          )}
        </div>
        <div className="flex items-start gap-1 xl:-ml-1.5 [--fn-control-h:var(--fn-control-h-sm)]">
          {isEditing ? (
            <>
              <button
                type="button"
                onClick={handleCancel}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-fn-control min-h-fn-control px-1 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer text-fn-sm"
                aria-label={`Cancel editing ${title} section`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-fn-control min-h-fn-control px-1 text-fn-primary hover:text-fn-primary-hover transition-colors rounded border border-transparent hover:border-fn-primary cursor-pointer text-fn-sm font-medium"
                aria-label={`Save ${title} section`}
              >
                Save
              </button>
            </>
          ) : (
            <>
              <SectionCopyButton text={content} label={`Copy ${title} section`} />
              <button
                ref={editRef}
                type="button"
                onClick={onStartEdit}
                disabled={disabled}
                className="inline-flex items-center justify-center min-w-fn-control min-h-fn-control px-1 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer"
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

      <div className={SOAP_BODY}>
        {isEditing ? (
          <textarea
            ref={textRef}
            value={editValue ?? content}
            onChange={(e) => onEditChange?.(e.target.value)}
            readOnly={disabled}
            maxLength={NOTE_SECTION_MAX_LENGTH}
            aria-label={`Edit ${title} section content`}
            className="input-field block w-full p-2 text-base text-fn-text-primary leading-relaxed whitespace-pre-wrap break-words resize-y min-h-[10rem] bg-transparent"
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
