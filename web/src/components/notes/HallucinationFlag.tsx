'use client';

import { Alert } from '@/components/ui';
import type { HallucinationIssue } from '@/lib/types';

interface HallucinationFlagProps {
  issues: HallucinationIssue[];
  /** Id for the heading, so the review heading can be described by it. */
  headingId: string;
}

/**
 * HallucinationFlag: lists numbers in the draft that the clinician did not
 * enter, by section. It never blocks saving.
 *
 * The live region stays mounted while empty (Rule 13). Alert's default
 * role="alert" is assertive and would interrupt, so it is replaced.
 */
export function HallucinationFlag({ issues, headingId }: HallucinationFlagProps) {
  // A number repeated in a section is listed once.
  const bySection = new Map<string, Set<string>>();
  for (const { sectionTitle, text } of issues) {
    bySection.set(sectionTitle, (bySection.get(sectionTitle) ?? new Set()).add(text));
  }
  const count = [...bySection.values()].reduce((sum, texts) => sum + texts.size, 0);

  return (
    <div aria-live="polite">
      {count > 0 && (
        <Alert variant="warning" role="group" aria-labelledby={headingId} className="mb-3 text-fn-sm print:hidden">
          <div className="flex flex-wrap gap-x-2">
            <h3 id={headingId} className="font-semibold">
              Check {count} {count === 1 ? 'number' : 'numbers'} before saving
            </h3>
            <p>
              {count === 1 ? 'This is' : 'These are'} in the draft, but we didn’t find{' '}
              {count === 1 ? 'it' : 'them'} in your session notes or patient context.
            </p>
          </div>
          <ul className="flex flex-wrap gap-x-6 my-1">
            {[...bySection].map(([title, texts]) => (
              <li key={title} className="break-words">
                <strong>{title}:</strong> {[...texts].join(', ')}
              </li>
            ))}
          </ul>
          <p>
            Only degrees, strength grades, minutes, and percentages are checked. Review the rest of the note too.
          </p>
        </Alert>
      )}
    </div>
  );
}
