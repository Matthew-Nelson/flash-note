'use client';

import { useEffect, useRef, useState } from 'react';
import { OriginalSessionNotes } from './OriginalSessionNotes';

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

interface GeneratingNoteProps {
  shorthand: string;
}

/**
 * Stands in for GeneratedNote while the note is written, in the same layout so
 * the text lands where its placeholder was. The response arrives whole, so
 * nothing here implies per-section progress.
 */
export function GeneratingNote({ shorthand }: GeneratingNoteProps) {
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
        className="text-fn-2xl font-semibold tracking-fn-tight scroll-mt-24 mb-2 outline-none"
      >
        Writing your note…
      </h2>
      <p aria-live="polite" className="text-fn-sm text-fn-text-secondary mb-4">
        {isSlow
          ? 'Still working. This one is taking longer than usual.'
          : 'Your draft will open here for review.'}
      </p>

      {shorthand && <OriginalSessionNotes shorthand={shorthand} />}

      <div aria-hidden="true">
        {SECTIONS.map(({ title, lineWidths }) => (
          <div key={title} className="border-l-[3px] border-fn-primary bg-fn-bg-card sm:px-4 py-2">
            <div className="flex items-center min-h-[44px] mx-3 mt-3">
              <span className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide">
                {title}
              </span>
            </div>
            <div className="p-3 pt-2 space-y-2.5">
              {lineWidths.map((width) => (
                <div key={width} className={`h-4 rounded-fn-sm bg-fn-bg-secondary animate-fn-shimmer ${width}`} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
