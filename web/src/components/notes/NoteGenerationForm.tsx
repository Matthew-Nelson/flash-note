'use client';

import { useState, useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { generateNoteAction, saveNoteAction } from '@/actions/notes';
import type { GenerateNoteResponse } from '@/actions/notes';
import { GeneratedNote } from './GeneratedNote';
import { Alert, Button, ConfirmDialog } from '@/components/ui';
import type { NoteSection, NoteType, NoteTemplateWithSections, Patient } from '@/lib/types';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { mapNoteError } from './error-messages';

export const NOTE_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Please sign in to generate notes.',
  email_not_verified: 'Please verify your email before generating notes.',
  subscription_required: 'An active subscription is required to generate notes.',
  trial_expired: 'Your free trial has ended. Please subscribe to continue.',
  rate_limit_exceeded: 'Too many requests. Please wait a moment and try again.',
  validation_error: 'Please check your input and try again.',
  ai_rate_limited: 'The AI service is temporarily busy. Please try again in a moment.',
  ai_content_blocked: 'Unable to process this content. Please revise your notes and try again.',
  ai_timeout: 'Note generation timed out. Please try again.',
  ai_unavailable: 'The AI service is temporarily unavailable. Please try again later.',
  ai_error: 'Something went wrong generating your note. Please try again.',
  internal_error: 'Something went wrong. Please try again.',
};

const NOTE_TYPE_LABELS: Record<NoteType, string> = {
  daily_note: 'Daily Note',
  initial_eval: 'Initial Eval',
  progress_note: 'Progress Note',
  discharge: 'Discharge',
};

/** Step indicator rendered above the form */
function StepIndicator({ activeStep }: { activeStep: 1 | 2 }) {
  return (
    <nav aria-label="Form steps" className="flex items-center gap-2 mb-4 text-center print:hidden">
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold ${
            activeStep === 1
              ? 'bg-fn-primary text-white'
              : 'bg-fn-success text-white'
          }`}
          aria-current={activeStep === 1 ? 'step' : undefined}
        >
          {activeStep === 1 ? '1' : '✓'}
        </span>
        <span
          className={`text-fn-sm font-medium ${
            activeStep === 1 ? 'text-fn-text-primary' : 'text-fn-text-secondary'
          }`}
        >
          Enter Notes
        </span>
      </div>
      <div className="flex-1 h-px bg-fn-border mx-1" aria-hidden="true" />
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold ${
            activeStep === 2
              ? 'bg-fn-primary text-white'
              : 'bg-fn-bg-secondary text-fn-text-secondary border border-fn-border'
          }`}
          aria-current={activeStep === 2 ? 'step' : undefined}
        >
          2
        </span>
        <span
          className={`text-fn-sm font-medium ${
            activeStep === 2 ? 'text-fn-text-primary' : 'text-fn-text-secondary'
          }`}
        >
          Review &amp; Save
        </span>
      </div>
    </nav>
  );
}

export interface NoteGenerationFormProps {
  /** Builtin + user templates preloaded by the /notes/new server component. */
  templates?: NoteTemplateWithSections[];
  /** When /notes/new?patientId=... is visited, the server component preloads
   * the patient and passes it here so the context panel renders immediately. */
  selectedPatient?: Patient | null;
  /** Preselected patientId — submitted as part of the generation FormData. */
  initialPatientId?: string | null;
}

export function NoteGenerationForm({
  templates: _templates,
  selectedPatient,
  initialPatientId = null,
}: NoteGenerationFormProps = {}) {
  const [noteType, setNoteType] = useState<NoteType>('daily_note');
  const [modality, setModality] = useState<'in_person' | 'telehealth'>('in_person');
  const [duration, setDuration] = useState<string>('');
  const [quickNotes, setQuickNotes] = useState('');
  const [patientContext, setPatientContext] = useState('');
  const [generatedNote, setGeneratedNote] = useState<GenerateNoteResponse | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // Save errors use the shared note copy: the local table above is worded for
  // generation ("sign in to generate notes").
  const [saveErrorCode, setSaveErrorCode] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isSaving, startSaving] = useTransition();
  const router = useRouter();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saveErrorCode || errorCode) errorRef.current?.focus();
  }, [saveErrorCode, errorCode]);

  const hasDraft = !!(quickNotes.trim() || patientContext.trim() || generatedNote);

  useEffect(() => {
    if (!hasDraft) return;
    function warnOnExit(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warnOnExit);
    return () => window.removeEventListener('beforeunload', warnOnExit);
  }, [hasDraft]);

  // Incremented on every submit and on PHI cleanup. Server Actions can't be
  // aborted, so a response is applied only if its generation is still current
  // — otherwise a note in flight at logout would repopulate PHI (Rule 4), or a
  // stale response could overwrite a newer one. Saves check it too, so a save
  // that completes after sign-out doesn't navigate to the note.
  const generationRef = useRef(0);

  // Discard unmounts the focused Discard button; put focus back on the input
  // the clinician returns to edit. Only after a discard, not on first render.
  const quickNotesRef = useRef<HTMLTextAreaElement>(null);
  const focusNotesAfterDiscard = useRef(false);
  useEffect(() => {
    if (!generatedNote && focusNotesAfterDiscard.current) {
      focusNotesAfterDiscard.current = false;
      quickNotesRef.current?.focus();
    }
  }, [generatedNote]);

  // Rule 4: Clear all PHI state when logout is initiated OR when navigating
  // away from /dashboard/notes/new via usePhiCleanup.
  function clearPhi() {
    generationRef.current += 1;
    setConfirmDiscard(false);
    setQuickNotes('');
    setPatientContext('');
    setModality('in_person');
    setDuration('');
    setGeneratedNote(null);
    setErrorCode(null);
    setSaveErrorCode(null);
    setFieldErrors(null);
  }
  const cleanupRef = useRef(clearPhi);

  // Keep the cleanup callback current — closures over the LATEST setState refs.
  useEffect(() => {
    cleanupRef.current = clearPhi;
  });

  usePhiCleanup(cleanupRef);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorCode(null);
    setFieldErrors(null);
    const generation = ++generationRef.current;
    startTransition(async () => {
      const formData = new FormData();
      formData.set('noteType', noteType);
      formData.set('modality', modality);
      // Strip duration when empty — z.coerce.number() on "" coerces to 0, failing .min(1)
      if (duration.trim()) formData.set('duration', duration);
      formData.set('quickNotes', quickNotes.trim());
      if (patientContext.trim()) formData.set('patientContext', patientContext);
      // Plan 04-03: forward the pre-selected patientId from the /notes/new
      // query param so saveNoteAction can persist the linkage.
      if (initialPatientId) formData.set('patientId', initialPatientId);
      const result = await generateNoteAction(formData);
      if (generation !== generationRef.current) return;
      if (result.success) {
        setGeneratedNote(result.data);
      } else {
        setErrorCode(result.error);
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
      }
    });
  }

  function handleDiscard() {
    setConfirmDiscard(false);
    focusNotesAfterDiscard.current = true;
    setGeneratedNote(null);
    setSaveErrorCode(null);
  }

  // The form is hidden while a note is under review, so its fields still hold
  // the values the note was generated from.
  function handleSave(note: GenerateNoteResponse, content: NoteSection[]) {
    setSaveErrorCode(null);
    const generation = generationRef.current;
    startSaving(async () => {
      const formData = new FormData();
      formData.set('templateId', note.templateId);
      if (initialPatientId) formData.set('patientId', initialPatientId);
      formData.set('noteType', noteType);
      formData.set('content', JSON.stringify(content));
      formData.set('quickNotes', quickNotes.trim());
      formData.set('modality', modality);
      if (duration.trim()) formData.set('durationMinutes', duration);
      formData.set('generationTimeMs', String(note.metadata.generationTimeMs));
      const result = await saveNoteAction(formData);
      if (generation !== generationRef.current) return;
      if (result.success) {
        router.push(`/dashboard/notes/${result.data.id}`);
      } else {
        setSaveErrorCode(result.error);
      }
    });
  }

  function handleQuickNotesChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setQuickNotes(e.target.value);
    clearFieldError('quickNotes');
  }

  function clearFieldError(field: string) {
    if (!fieldErrors?.[field]) return;
    const remaining = { ...fieldErrors };
    delete remaining[field];
    setFieldErrors(remaining);
    if (!Object.keys(remaining).length && errorCode === 'validation_error') setErrorCode(null);
  }

  const wordCount = quickNotes.trim().split(/\s+/).filter(Boolean).length;
  const [sessionDate] = useState(() => new Date().toLocaleDateString());

  return (
    <div>
      <StepIndicator activeStep={generatedNote ? 2 : 1} />

      {/* Error display — above form per spec */}
      <div ref={errorRef} tabIndex={-1} className="scroll-mt-24" aria-live="assertive">
        {errorCode && (
          <Alert variant="error" className="mb-5">
            {/* Prefer curated message from local table; fall back to shared
                mapNoteError() which covers the Plan 04-03 codes. */}
            {NOTE_ERROR_MESSAGES[errorCode] ?? mapNoteError(errorCode)}
          </Alert>
        )}
        {saveErrorCode && (
          <Alert variant="error" className="mb-5">
            {mapNoteError(saveErrorCode)}
          </Alert>
        )}
      </div>

      {/* Rule 13: mounted before the save starts so the announcement is read */}
      <div aria-live="polite" className="sr-only">
        {isSaving ? 'Saving note…' : ''}
      </div>

      {generatedNote ? (
        <div>
          <ConfirmDialog
            open={confirmDiscard}
            title="Discard this draft?"
            body="Your session notes and visit details will stay in the editor. The generated note and your edits will be lost."
            confirmLabel="Discard draft"
            cancelLabel="Keep reviewing"
            confirmVariant="destructive"
            onConfirm={handleDiscard}
            onCancel={() => {
              setConfirmDiscard(false);
              discardRef.current?.focus();
            }}
          />
          <GeneratedNote
            shorthand={quickNotes.trim()}
            note={generatedNote}
            onSave={(content) => handleSave(generatedNote, content)}
            isSaving={isSaving}
          />
          <button
            type="button"
            ref={discardRef}
            onClick={() => setConfirmDiscard(true)}
            disabled={isSaving}
            className="min-h-[44px] text-sm font-medium text-fn-error underline underline-offset-4"
          >
            Discard and edit session notes
          </button>
        </div>
      ) : (
        <div className="rounded-fn-lg bg-fn-bg-card border border-fn-border">
          <form method="post" onSubmit={handleSubmit} noValidate>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-fn-border bg-fn-primary-50 rounded-t-fn-lg px-4 py-3 sm:px-6">
              <label htmlFor="patient" className="eyebrow text-fn-primary">Patient</label>
              <input
                id="patient"
                type="text"
                readOnly
                value={selectedPatient ? `${selectedPatient.firstName} ${selectedPatient.lastName}` : ''}
                placeholder="No patient selected"
                aria-describedby={selectedPatient ? undefined : 'patient-hint'}
                className="min-w-0 w-full sm:min-w-[12rem] sm:w-auto sm:flex-1 bg-transparent text-fn-base font-semibold placeholder:text-fn-text-secondary"
              />
              {!selectedPatient && (
                <p id="patient-hint" className="text-fn-sm text-fn-text-secondary">
                  This note won’t be linked to a patient. To link it, start a new note from a patient record.
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 items-start gap-3 sm:gap-4 p-4 sm:p-6">
              {/* Note Type (Template) */}
              <div>
                <label htmlFor="noteType" className="label block text-fn-sm mb-1.5">
                  Note Type
                </label>
                <select
                  id="noteType"
                  name="noteType"
                  value={noteType}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value in NOTE_TYPE_LABELS) setNoteType(value as NoteType);
                  }}
                  className="input-field w-full px-3 py-2.5 text-fn-base"
                  disabled={isPending}
                >
                  {(Object.keys(NOTE_TYPE_LABELS) as NoteType[]).map((type) => (
                    <option key={type} value={type}>
                      {NOTE_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
              </div>

              {/* Modality */}
              <div>
                <label htmlFor="modality" className="label block text-fn-sm mb-1.5">
                  Modality
                </label>
                <select
                  id="modality"
                  name="modality"
                  value={modality}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === 'in_person' || value === 'telehealth') setModality(value);
                  }}
                  className="input-field w-full px-3 py-2.5 text-fn-base"
                  disabled={isPending}
                >
                  <option value="in_person">In Person</option>
                  <option value="telehealth">Telehealth</option>
                </select>
              </div>
              {/* Duration */}
              <div>
                <label htmlFor="duration" className="label block text-fn-sm mb-1.5">
                  Duration{' '}
                  <span className="text-fn-text-secondary text-fn-2xs">(optional)</span>
                </label>
                <input
                  id="duration"
                  name="duration"
                  type="number"
                  value={duration}
                  onChange={(e) => {
                    setDuration(e.target.value);
                    clearFieldError('duration');
                  }}
                  aria-invalid={!!fieldErrors?.duration}
                  aria-describedby={fieldErrors?.duration ? 'duration-error' : undefined}
                  min={1}
                  max={480}
                  placeholder="45 min"
                  className="input-field w-full px-3 py-2.5 text-fn-base"
                  disabled={isPending}
                />
                <div aria-live="assertive">
                  {fieldErrors?.duration && (
                    <p id="duration-error" className="text-fn-error text-sm mt-1">
                      Enter a whole number from 1 to 480 minutes.
                    </p>
                  )}
                </div>
              </div>

              {/* Session Date — readonly, not sent in FormData */}
              <div>
                <label htmlFor="sessionDate" className="label block text-fn-sm mb-1.5">
                  Session Date
                </label>
                <input
                  id="sessionDate"
                  type="text"
                  value={sessionDate}
                  readOnly
                  className="input-field w-full px-3 py-2.5 text-fn-base cursor-default"
                />
              </div>
            </div>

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
              <textarea
                ref={quickNotesRef}
                id="quickNotes"
                name="quickNotes"
                value={quickNotes}
                onChange={handleQuickNotesChange}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (!event.repeat && !isPending) event.currentTarget.form?.requestSubmit();
                }}
                aria-invalid={!!fieldErrors?.quickNotes}
                required
                aria-required="true"
                aria-describedby={fieldErrors?.quickNotes ? 'quickNotes-error' : undefined}
                maxLength={5000}
                rows={9}
                placeholder="Pt reports decreased L knee pain 5/10, AROM flexion 95deg, performed manual therapy and therapeutic exercise..."
                className={`input-field w-full px-4 py-4 text-base leading-7 resize-y min-h-[220px] ${fieldErrors?.quickNotes ? 'input-field-error' : ''}`}
                disabled={isPending}
              />
              <div aria-live="assertive">
                {fieldErrors?.quickNotes && (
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
                onChange={(e) => setPatientContext(e.target.value)}
                maxLength={500}
                placeholder="e.g., Six weeks post-op"
                className="input-field w-full px-3 py-2"
                disabled={isPending}
              />
            </div>

            <div className="flex items-center justify-between flex-wrap gap-3 px-4 py-4 sm:px-6 border-t border-fn-border">
              <p className="hidden md:block text-sm text-fn-text-secondary">
                Press ⌘ Enter or Ctrl Enter in Session Notes to generate.
              </p>
              <Button
                type="submit"
                disabled={isPending}
                loading={isPending}
                aria-busy={isPending}
                className="w-full md:w-auto"
              >
                {isPending ? 'Generating...' : 'Generate Professional Note'}
              </Button>
            </div>

            {/* Loading status */}
            <div aria-live="polite" className="empty:hidden pb-4 px-4">
              {isPending && (
                <p className="text-fn-sm text-fn-text-secondary text-center">
                  Generating your professional note... (this may take up to 30 seconds)
                </p>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
