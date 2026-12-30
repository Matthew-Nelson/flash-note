import { QUICK_NOTES_MAX_LENGTH } from '@/lib/schemas/notes';
import { PilotReminder, usePilotMode } from '../PilotReminder';

interface SessionNotesFieldsProps {
  quickNotesRef: React.Ref<HTMLTextAreaElement>;
  quickNotes: string;
  onQuickNotesChange: (value: string) => void;
  quickNotesError: string | null;
  /** Shown inside the field's box, where dictation is available. */
  dictationControl: React.ReactNode;
  patientContext: string;
  onPatientContextChange: (value: string) => void;
  hasSavedContext: boolean;
  creatingPatient: boolean;
  isPending: boolean;
}

export function SessionNotesFields({
  quickNotesRef, quickNotes, onQuickNotesChange, quickNotesError, dictationControl,
  patientContext, onPatientContextChange, hasSavedContext, creatingPatient, isPending,
}: SessionNotesFieldsProps) {
  const pilotMode = usePilotMode();
  const wordCount = quickNotes.trim().split(/\s+/).filter(Boolean).length;

  return (
    <>
      {/* Session Notes textarea */}
      <div className="px-3 pt-3">
        <div className="flex flex-wrap items-baseline gap-x-3 mb-1">
          <label htmlFor="quickNotes" className="label text-fn-sm mr-auto">
            Session Notes <span className="text-fn-error">*</span>
          </label>
          <p className="hidden md:block text-fn-xs text-fn-text-secondary">
            Press ⌘ Enter or Ctrl Enter in Session Notes to generate.
          </p>
          <span className="text-fn-xs text-fn-text-secondary tabular-nums">
            {wordCount} {wordCount === 1 ? 'word' : 'words'}
          </span>
        </div>
        {/* The new patient form above shows its own */}
        {!creatingPatient && <PilotReminder id="session-notes-reminder" className="mb-1" />}
        <div className={`input-box ${quickNotesError ? 'input-field-error' : ''}`}>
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
            aria-invalid={!!quickNotesError}
            required
            aria-required="true"
            aria-describedby={[
              pilotMode && 'session-notes-reminder',
              quickNotesError && 'quickNotes-error',
            ].filter(Boolean).join(' ') || undefined}
            maxLength={QUICK_NOTES_MAX_LENGTH}
            rows={9}
            placeholder="Pt reports decreased L knee pain 5/10, AROM flexion 95deg, performed manual therapy and therapeutic exercise..."
            // The control's row comes out of the field's height, to keep Generate on the screen
            className={`input-field block w-full px-3 py-2 text-base leading-relaxed resize-y min-h-[220px] ${
              dictationControl ? 'xl:min-h-[max(14rem,calc(100dvh-24.75rem))]' : 'xl:min-h-[max(14rem,calc(100dvh-22rem))]'
            }`}
            disabled={isPending}
          />
          {dictationControl}
        </div>
        <div aria-live="assertive">
          {quickNotesError && (
            <p id="quickNotes-error" className="text-fn-error text-fn-sm">
              {quickNotesError}
            </p>
          )}
        </div>
      </div>

      <div className="p-3">
        <label htmlFor="patientContext" className="label block text-fn-sm">
          Additional Context{' '}
          <span className="text-fn-text-secondary text-fn-2xs leading-none">(optional)</span>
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
          <p id="context-guidance" className="text-sm mt-1 text-fn-text-secondary">
            {patientContext.trim()
              ? 'Move this text into Session Notes and clear this field to use the linked patient’s saved context.'
              : 'Saved patient context is applied automatically. Put visit-specific details in Session Notes.'}
          </p>
        )}
      </div>
    </>
  );
}
