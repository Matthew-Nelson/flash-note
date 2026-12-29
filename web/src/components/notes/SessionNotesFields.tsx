import { PilotReminder, usePilotMode } from '../PilotReminder';

interface SessionNotesFieldsProps {
  quickNotesRef: React.Ref<HTMLTextAreaElement>;
  quickNotes: string;
  onQuickNotesChange: (value: string) => void;
  quickNotesInvalid: boolean;
  patientContext: string;
  onPatientContextChange: (value: string) => void;
  hasSavedContext: boolean;
  creatingPatient: boolean;
  isPending: boolean;
}

export function SessionNotesFields({
  quickNotesRef, quickNotes, onQuickNotesChange, quickNotesInvalid,
  patientContext, onPatientContextChange, hasSavedContext, creatingPatient, isPending,
}: SessionNotesFieldsProps) {
  const pilotMode = usePilotMode();
  const wordCount = quickNotes.trim().split(/\s+/).filter(Boolean).length;

  return (
    <>
      {/* Session Notes textarea */}
      <div className="px-4 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-1 mb-2">
          <label htmlFor="quickNotes" className="label text-lg">
            Session Notes <span className="text-fn-error">*</span>
          </label>
          <span className="text-fn-sm text-fn-text-secondary tabular-nums">
            {wordCount} {wordCount === 1 ? 'word' : 'words'}
          </span>
        </div>
        {/* The new patient form above shows its own */}
        {!creatingPatient && <PilotReminder id="session-notes-reminder" className="mb-3" />}
        <textarea
          ref={quickNotesRef}
          id="quickNotes"
          name="quickNotes"
          value={quickNotes}
          onChange={(e) => onQuickNotesChange(e.target.value)}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat && !isPending) event.currentTarget.form?.requestSubmit();
          }}
          aria-invalid={quickNotesInvalid}
          required
          aria-required="true"
          aria-describedby={[
            pilotMode && 'session-notes-reminder',
            quickNotesInvalid && 'quickNotes-error',
          ].filter(Boolean).join(' ') || undefined}
          maxLength={5000}
          rows={9}
          placeholder="Pt reports decreased L knee pain 5/10, AROM flexion 95deg, performed manual therapy and therapeutic exercise..."
          className={`input-field w-full px-4 py-4 text-base leading-7 resize-y min-h-[220px] ${quickNotesInvalid ? 'input-field-error' : ''}`}
          disabled={isPending}
        />
        <div aria-live="assertive">
          {quickNotesInvalid && (
            <p id="quickNotes-error" className="text-fn-error text-fn-sm">
              Quick notes must be at least 10 characters.
            </p>
          )}
        </div>
      </div>

      <div className="px-4 sm:px-6 mt-4 mb-5">
        <label htmlFor="patientContext" className="label block text-fn-sm mb-1.5">
          Additional Context{' '}
          <span className="text-fn-text-secondary text-fn-2xs">(optional)</span>
        </label>
        <input
          id="patientContext"
          name="patientContext"
          type="text"
          value={patientContext}
          onChange={(e) => onPatientContextChange(e.target.value)}
          maxLength={500}
          aria-describedby={hasSavedContext ? 'context-guidance' : undefined}
          readOnly={hasSavedContext && !patientContext}
          placeholder={hasSavedContext ? 'Using saved patient context' : 'e.g., Six weeks post-op'}
          className="input-field w-full px-3 py-2"
          disabled={isPending}
        />
        {hasSavedContext && (
          <p id="context-guidance" className="text-sm mt-2 text-fn-text-secondary">
            {patientContext.trim()
              ? 'Move this text into Session Notes and clear this field to use the linked patient’s saved context.'
              : 'Saved patient context is applied automatically. Put visit-specific details in Session Notes.'}
          </p>
        )}
      </div>
    </>
  );
}
