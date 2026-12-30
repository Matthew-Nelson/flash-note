'use client';

import { useEffect, useRef, useState } from 'react';
import type { NotePatient } from '@/lib/types';
import { OriginalSessionNotes } from './OriginalSessionNotes';
import { PatientContextPreview } from './PatientContextPreview';
import { SOAP_BODY, SOAP_DOCUMENT, SOAP_GUTTER, SOAP_LABEL, SOAP_SECTION } from './soap-section';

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
      <div className="flex flex-wrap items-baseline gap-x-3 mb-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-fn-2xl font-semibold tracking-fn-tight scroll-mt-36 outline-none"
        >
          Writing your note…
        </h2>
        <p aria-live="polite" className="text-fn-sm text-fn-text-secondary">
          {isSlow
            ? 'Still working. This one is taking longer than usual.'
            : 'Your draft will open here for review.'}
        </p>
      </div>

      {patient && <PatientContextPreview patient={patient} className="mb-3" />}
      {shorthand && <OriginalSessionNotes shorthand={shorthand} open={shorthandOpen} onOpenChange={onShorthandOpenChange} />}

      <div aria-hidden="true" className="flex flex-col xl:flex-row gap-4 xl:gap-6">
        <div className="flex-1 min-w-0">
          <div className={SOAP_DOCUMENT}>
            {SECTIONS.map(({ title, lineWidths }) => (
              <div key={title}>
                <div className={SOAP_SECTION}>
                  <div className={`${SOAP_GUTTER} [--fn-control-h:var(--fn-control-h-sm)]`}>
                    <span className={`${SOAP_LABEL} flex items-center min-h-fn-control xl:block xl:min-h-0`}>
                      {title}
                    </span>
                  </div>
                  <div className={`${SOAP_BODY} space-y-2.5`}>
                    {lineWidths.map((width) => (
                      <div key={width} className={`h-4 ${LINE_CLASS} ${width}`} />
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="xl:w-[300px] flex-shrink-0">
          <div className="card divide-y divide-fn-border">
            {PANEL_CARDS.map(({ id, lineWidths }) => (
              <div key={id} className="p-3">
                <div className={`h-3 w-1/2 mb-3 ${LINE_CLASS}`} />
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
    </div>
  );
}
