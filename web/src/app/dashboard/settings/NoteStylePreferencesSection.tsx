'use client';

import { useState, useTransition } from 'react';

import { updateSectionStyleAction } from '@/actions/templates';
import { Alert, Card, CardContent } from '@/components/ui';
import { mapNoteError } from '@/components/notes/error-messages';
import { trackSave } from '@/lib/pending-saves';
import { toRequestFailure } from '@/lib/request-failure';
import type { NoteTemplateSection, Verbosity, Styling } from '@/lib/types';

interface NoteStylePreferencesSectionProps {
  /** Template sections with user style overrides already applied via
   *  findTemplateWithUserStyle. The verbosity/styling on each section is the
   *  current effective value (user override OR template default). */
  sections: NoteTemplateSection[];
}

/**
 * NoteStylePreferencesSection
 *
 * Per-section radio groups for verbosity and styling. onChange fires
 * updateSectionStyleAction optimistically; on error, state reverts.
 * aria-live="polite" announces save confirmation.
 */
export function NoteStylePreferencesSection({
  sections,
}: NoteStylePreferencesSectionProps) {
  const [isPending, startTransition] = useTransition();
  const [local, setLocal] = useState(() =>
    sections.reduce<Record<string, { verbosity: Verbosity; styling: Styling }>>((acc, s) => {
      acc[s.id] = { verbosity: s.verbosity, styling: s.styling };
      return acc;
    }, {}),
  );
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  function handleChange(
    sectionId: string,
    field: 'verbosity' | 'styling',
    value: string,
  ) {
    const prev = local[sectionId];
    // Optimistic local update
    setLocal((p) => ({
      ...p,
      [sectionId]: { ...p[sectionId], [field]: value as Verbosity | Styling },
    }));
    setSavedMessage(null);
    setErrorCode(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set('sectionId', sectionId);
      fd.set(field, value);
      const result = await trackSave(updateSectionStyleAction(fd)).catch(toRequestFailure('request_failed'));
      if (result.success) {
        setSavedMessage('Preferences saved.');
      } else {
        // Revert local state on error
        setLocal((p) => ({ ...p, [sectionId]: prev }));
        setErrorCode(result.error);
      }
    });
  }

  return (
    <Card>
      <CardContent className="md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
        <h2 className="text-fn-lg font-semibold text-fn-text-primary mb-1 md:mb-0">
          Note style preferences
        </h2>
        <div>
          <p className="text-fn-sm text-fn-text-secondary mb-2">
            Pick how the AI should format each section of your SOAP notes. These preferences apply to the next note you generate.
          </p>

          {errorCode && (
            <Alert variant="error" className="mb-3">
              {mapNoteError(errorCode)}
            </Alert>
          )}

          <div aria-live="polite" className="sr-only">
            {savedMessage}
          </div>

          <div aria-hidden="true" className="hidden md:grid grid-cols-[7rem_1fr_1fr] gap-x-4 pb-1">
            <span className="label-caps col-start-2">Verbosity</span>
            <span className="label-caps">Formatting</span>
          </div>
          <ul>
            {sections.map((section) => (
              <li key={section.id} className="border-t border-fn-border py-2 md:py-0 md:grid md:grid-cols-[7rem_minmax(0,1fr)] md:items-center md:gap-x-4">
                <h3 className="text-fn-sm font-semibold text-fn-text-primary">
                  {section.title}
                </h3>
                <div className="grid sm:grid-cols-2 gap-x-4">
                  <fieldset className="relative">
                    <legend className="float-left w-24 leading-[var(--fn-control-h)] text-fn-sm text-fn-text-secondary md:sr-only">
                      <span className="sr-only">{section.title} </span>Verbosity
                    </legend>
                    <div className="flex gap-3">
                      {(['concise', 'detailed'] as const).map((option) => {
                        const id = `${section.id}-verbosity-${option}`;
                        return (
                          <label key={option} htmlFor={id} className="inline-flex items-center gap-2 min-h-fn-control text-fn-sm">
                            <input
                              id={id}
                              type="radio"
                              name={`${section.id}-verbosity`}
                              value={option}
                              checked={local[section.id].verbosity === option}
                              onChange={() => handleChange(section.id, 'verbosity', option)}
                              disabled={isPending}
                            />
                            <span className="capitalize">{option}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>

                  <fieldset className="relative">
                    <legend className="float-left w-24 leading-[var(--fn-control-h)] text-fn-sm text-fn-text-secondary md:sr-only">
                      <span className="sr-only">{section.title} </span>Formatting
                    </legend>
                    <div className="flex gap-3">
                      {(['paragraph', 'bullets'] as const).map((option) => {
                        const id = `${section.id}-styling-${option}`;
                        return (
                          <label key={option} htmlFor={id} className="inline-flex items-center gap-2 min-h-fn-control text-fn-sm">
                            <input
                              id={id}
                              type="radio"
                              name={`${section.id}-styling`}
                              value={option}
                              checked={local[section.id].styling === option}
                              onChange={() => handleChange(section.id, 'styling', option)}
                              disabled={isPending}
                            />
                            <span className="capitalize">{option}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
