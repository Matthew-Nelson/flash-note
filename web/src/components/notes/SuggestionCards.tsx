import type { GenerateNoteResponse } from '@/actions/notes';
import { BillingSection, hasBillingContent } from './BillingSection';
import { GoalsSection, hasGoalsContent } from './GoalsSection';

/** Whether any card would render: the model can return the objects empty. */
export function hasSuggestions({ alerts, uncertainAreas, billing, goals }: GenerateNoteResponse): boolean {
  return (
    !!alerts?.length ||
    !!uncertainAreas?.length ||
    (!!billing && hasBillingContent(billing)) ||
    (!!goals && hasGoalsContent(goals))
  );
}

export function SuggestionCards({ note }: { note: GenerateNoteResponse }) {
  return (
    <>
      <p className="text-fn-sm font-medium text-fn-text-secondary print:hidden">
        Not saved with the note. Copy anything you need before saving.
      </p>

      <div className="card divide-y divide-fn-border">
        {note.alerts && note.alerts.length > 0 && (
          <div className="p-3 print:px-0">
            <h3 className="label-caps text-fn-text-primary mb-1">
              Alerts
            </h3>
            <ul className="space-y-1">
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
          <div className="p-3 print:px-0">
            <h3 className="label-caps text-fn-text-primary mb-1">
              Review These Interpretations
            </h3>
            <ul className="space-y-1">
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
    </>
  );
}
