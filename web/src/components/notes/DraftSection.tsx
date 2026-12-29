'use client';

import { useRef } from 'react';
import { useEditFocus } from '@/hooks/use-edit-focus';
import { NOTE_SECTION_MAX_LENGTH } from '@/lib/schemas/notes';
import { SectionCopyButton } from './CopyButtons';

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

/** SOAP section card with teal accent bar. Supports view and edit modes. */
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
                ref={editRef}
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
            ref={textRef}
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
