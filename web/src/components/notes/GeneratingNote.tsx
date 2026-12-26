'use client';

import { useEffect, useRef, useState } from 'react';
import type { NotePatient } from '@/lib/types';
import { OriginalSessionNotes } from './OriginalSessionNotes';
import { PatientContextPreview } from './PatientContextPreview';

/** Shortest time the skeleton shows before a note, so a fast reply doesn't flash it. */
export const MIN_SKELETON_MS = 800;

/** When the status line starts acknowledging the wait. */
export const SLOW_GENERATION_MS = 15_000;

// Generation returns the fixed SOAP keys whatever the template (see
// mapResponseToSections in server/services/note-generation.ts).
const SECTIONS = [
  { title: 'Subjective', lineWidths: ['w-full', 'w-11/12', 'w-2/3'] },
  { title: 'Objective', lineWidths: ['w-full', 'w-10/12', 'w-11/12', 'w-1/2'] },
  { title: 'Assessment', lineWidths: ['w-full', 'w-11/12', 'w-3/4'] },
  { title: 'Plan', lineWidths: ['w-10/12', 'w-3/5'] },
];

// Every note returns billing, so the review always has its side panel. What
// the cards hold varies, so they aren't titled.
const PANEL_CARDS = [
  { id: 'first', lineWidths: ['w-full', 'w-11/12', 'w-2/3'] },
  { id: 'second', lineWidths: ['w-10/12', 'w-3/5'] },
];

const LINE_CLASS = 'rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer';

interface GeneratingNoteProps {
  patient?: NotePatient | null;
  shorthand: string;
  /** Held by the form so the panel stays open when the draft replaces the skeleton. */
  shorthandOpen?: boolean;
  onShorthandOpenChange?: (open: boolean) => void;
}

/**
 * Stands in for GeneratedNote while the note is written, in the same layout so
 * the text lands where its placeholder was. The response arrives whole, so
 * nothing here implies per-section progress.
 */
export function GeneratingNote({ patient, shorthand, shorthandOpen, onShorthandOpenChange }: GeneratingNoteProps) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SLOW_GENERATION_MS);
    return () => clearTimeout(timer);
  }, []);

  // This replaces the form, unmounting whatever had focus.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <div className="animate-fn-fade-in">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-fn-2xl font-semibold tracking-fn-tight scroll-mt-36 mb-2 outline-none"
      >
        Writing your note…
      </h2>
      <p aria-live="polite" className="flex items-center min-h-6 text-fn-sm text-fn-text-secondary mb-4">
        {isSlow
          ? 'Still working. This one is taking longer than usual.'
          : 'Your draft will open here for review.'}
      </p>

      {patient && <PatientContextPreview patient={patient} className="mb-4" />}
      {shorthand && <OriginalSessionNotes shorthand={shorthand} open={shorthandOpen} onOpenChange={onShorthandOpenChange} />}

      <div aria-hidden="true" className="flex flex-col xl:flex-row gap-4 xl:gap-6">
        <div className="flex-1 min-w-0">
          {SECTIONS.map(({ title, lineWidths }) => (
            <div key={title} className="border-l-[3px] border-fn-primary bg-fn-bg-card sm:px-4 py-2">
              <div className="flex items-center min-h-[44px] mx-3 mt-3">
                <span className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide">
                  {title}
                </span>
              </div>
              <div className="p-3 pt-2 space-y-2.5">
                {lineWidths.map((width) => (
                  <div key={width} className={`h-4 ${LINE_CLASS} ${width}`} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="xl:w-[300px] flex-shrink-0 space-y-4">
          {PANEL_CARDS.map(({ id, lineWidths }) => (
            <div key={id} className="card p-4">
              <div className={`h-4 w-1/2 mb-4 ${LINE_CLASS}`} />
              <div className="space-y-2.5">
                {lineWidths.map((width) => (
                  <div key={width} className={`h-3 ${LINE_CLASS} ${width}`} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
