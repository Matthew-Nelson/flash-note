'use client';

import { useDraftGuard } from '@/hooks/use-draft-guard';
import { useState, useEffect, useRef, useSyncExternalStore, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { generateNoteAction, saveNoteAction } from '@/actions/notes';
import type { GenerateNoteResponse } from '@/actions/notes';
import { GeneratedNote } from './GeneratedNote';
import { GeneratingNote, MIN_SKELETON_MS } from './GeneratingNote';
import { Alert, Button, ConfirmDialog } from '@/components/ui';
import { reportActionFailure } from '@/lib/telemetry';
import type { ActionResult } from '@/lib/types/actions';
import type { NoteSection, NoteType, NotePatient } from '@/lib/types';
import { generateNoteSchema } from '@/lib/schemas/notes';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { loadNotePatient, searchNotePatients } from '@/actions/patients';
import { PatientTypeahead } from '@/components/patients/PatientTypeahead';
import { PatientCreateForm } from '@/components/patients/PatientCreateForm';
import { PatientContextPreview } from './PatientContextPreview';
import { PilotReminder, usePilotMode } from '../PilotReminder';
import { mapNoteError } from './error-messages';

export const NOTE_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Please sign in to generate notes.',
  email_not_verified: 'Please verify your email before generating notes.',
  subscription_required: 'An active subscription is required to generate notes.',
  pilot_access_required: 'An active pilot invitation is required to generate notes.',
  pilot_generation_paused: 'Pilot generation is paused. You can still review your saved notes.',
  pilot_generation_limit: 'The pilot generation allowance has been reached. You can still review your saved notes.',
  trial_expired: 'Your free trial has ended. Please subscribe to continue.',
  rate_limit_exceeded: 'Too many requests. Please wait a moment and try again.',
  validation_error: 'Please check your input and try again.',
  ai_rate_limited: 'The AI service is temporarily busy. Please try again in a moment.',
  ai_content_blocked: 'Unable to process this content. Please revise your notes and try again.',
  ai_timeout: 'Note generation timed out. Please try again.',
  ai_unavailable: 'The AI service is temporarily unavailable. Please try again later.',
  ai_error: 'Something went wrong generating your note. Please try again.',
  internal_error: 'Something went wrong. Please try again.',
  request_failed:
    'The request didn’t go through. Your session notes are still here. Try again, or copy them and refresh the page if it keeps failing.',
};

/**
 * A Server Action call rejects when no usable response arrives: the connection
 * dropped, or a deploy replaced the action. Uncaught, that reaches the route's
 * error boundary, which unmounts the form and loses unsaved work.
 */
function toRequestFailure(code: 'request_failed' | 'save_unconfirmed') {
  return (error: unknown): Extract<ActionResult, { success: false }> => {
    reportActionFailure(error);
    return { success: false, error: code };
  };
}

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
  /** When /notes/new?patientId=... is visited, the server component preloads
   * the patient and passes it here so the context panel renders immediately. */
  selectedPatient?: NotePatient | null;
  /** Preselected patientId — submitted as part of the generation FormData. */
  initialPatientId?: string | null;
}

async function searchPatients(query: string, signal: AbortSignal) {
  const form = new FormData();
  form.set('query', query);
  const result = await searchNotePatients(form);
  if (signal.aborted) return [];
  if (!result.success) throw new Error('Patient search unavailable');
  return result.data;
}

// Before hydration a native date edit can be overwritten by the client default.
const subscribeToHydration = () => () => {};

export function NoteGenerationForm({
  selectedPatient: initialPatient,
  initialPatientId = null,
}: NoteGenerationFormProps = {}) {
  const [selectedPatient, setSelectedPatient] = useState(initialPatient);
  const pilotMode = usePilotMode();
  const [picker, setPicker] = useState<'search' | 'create' | 'loading' | null>(null);
  const [lookupFailed, setLookupFailed] = useState(false);
  const patientId = selectedPatient === undefined ? initialPatientId : selectedPatient?.id;
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const [visitDate, setVisitDate] = useState(today);
  const validVisitDate = visitDate.length === 10 && visitDate >= '0001-01-01' && visitDate <= today;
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
  // Separate from isPending, which stays true until the request settles: PHI
  // cleanup has to take the shorthand off screen while one is still in flight.
  const [isGenerating, setIsGenerating] = useState(false);
  const [shorthandOpen, setShorthandOpen] = useState(false);
  const [isSaving, startSaving] = useTransition();
  const router = useRouter();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saveErrorCode || errorCode) errorRef.current?.focus();
  }, [saveErrorCode, errorCode]);

  const hasDraft = !!(quickNotes.trim() || patientContext.trim() || generatedNote || picker === 'create');

  useDraftGuard(hasDraft);

  const patientTriggerRef = useRef<HTMLButtonElement>(null);
  const patientPanelRef = useRef<HTMLElement>(null);
  const returnPatientFocus = useRef(false);
  useEffect(() => {
    if (picker === 'search' || picker === 'create') {
      patientPanelRef.current?.querySelector('input')?.focus();
    } else if (picker === null && returnPatientFocus.current) {
      returnPatientFocus.current = false;
      patientTriggerRef.current?.focus();
    }
  }, [picker]);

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
    if (!generatedNote && !isPending && focusNotesAfterDiscard.current) {
      focusNotesAfterDiscard.current = false;
      quickNotesRef.current?.focus();
    }
  }, [generatedNote, isPending]);

  // Rule 4: Clear all PHI state when logout is initiated OR when navigating
  // away from /dashboard/notes/new via usePhiCleanup.
  function clearPhi() {
    generationRef.current += 1;
    returnPatientFocus.current = false;
    setPicker(null);
    setLookupFailed(false);
    setSelectedPatient(null);
    setConfirmDiscard(false);
    setQuickNotes('');
    setPatientContext('');
    setModality('in_person');
    setDuration('');
    setVisitDate('');
    setGeneratedNote(null);
    setIsGenerating(false);
    setShorthandOpen(false);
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

  async function selectPatient(id: string) {
    const generation = ++generationRef.current;
    setPicker('loading');
    setLookupFailed(false);
    try {
      const form = new FormData();
      form.set('id', id);
      const result = await loadNotePatient(form);
      if (generation !== generationRef.current) return;
      if (result.success) {
        setSelectedPatient(result.data);
        setPicker(null);
        return;
      }
    } catch {
      if (generation !== generationRef.current) return;
    }
    setLookupFailed(true);
    setPicker('search');
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validVisitDate || picker || (selectedPatient?.context && patientContext.trim())) return;
    setErrorCode(null);
    setFieldErrors(null);
    const formData = new FormData();
    formData.set('noteType', noteType);
    formData.set('modality', modality);
    // Strip duration when empty — z.coerce.number() on "" coerces to 0, failing .min(1)
    if (duration.trim()) formData.set('duration', duration);
    formData.set('quickNotes', quickNotes.trim());
    if (patientContext.trim()) formData.set('patientContext', patientContext);
    if (patientId) formData.set('patientId', patientId);

    // The action validates again; checking here keeps input it would reject at
    // once from flashing the skeleton.
    const parsed = generateNoteSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      setErrorCode('validation_error');
      setFieldErrors(parsed.error.flatten().fieldErrors);
      // The effect above only runs when the code changes, not on a repeat.
      errorRef.current?.focus();
      return;
    }

    setIsGenerating(true);
    const generation = ++generationRef.current;
    const startedAt = performance.now();
    startTransition(async () => {
      const result = await generateNoteAction(formData).catch(toRequestFailure('request_failed'));
      // Only a note waits out the minimum; an error is shown at once.
      const remaining = MIN_SKELETON_MS - (performance.now() - startedAt);
      if (result.success && remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      if (generation !== generationRef.current) return;
      setIsGenerating(false);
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
      formData.set('visitDate', visitDate);
      if (patientId) formData.set('patientId', patientId);
      formData.set('noteType', noteType);
      formData.set('content', JSON.stringify(content));
      formData.set('quickNotes', quickNotes.trim());
      formData.set('modality', modality);
      if (duration.trim()) formData.set('durationMinutes', duration);
      formData.set('generationTimeMs', String(note.metadata.generationTimeMs));
      const result = await saveNoteAction(formData).catch(toRequestFailure('save_unconfirmed'));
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

  return (
    <div>
      <StepIndicator activeStep={generatedNote || isGenerating ? 2 : 1} />

      {/* Error display — above form per spec */}
      <div ref={errorRef} tabIndex={-1} className="scroll-mt-36" aria-live="assertive">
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

      <div aria-live="polite">
        {picker === 'loading' && <p className="py-4">Loading patient…</p>}
      </div>
      <div aria-live="assertive">
        {lookupFailed && <Alert variant="error">Could not link this patient. Search again before continuing.</Alert>}
      </div>
      {picker === 'create' && (
        <section ref={patientPanelRef} className="card p-5 mb-5">
          <h2 className="text-lg font-semibold mb-4">New patient</h2>
          <PatientCreateForm inline={{ onCreated: id => void selectPatient(id), onCancel: () => setPicker('search') }} />
        </section>
      )}
      {picker === 'search' && (
        <section ref={patientPanelRef} className="relative z-10 rounded-fn-lg bg-fn-bg-card border border-fn-border p-4 mb-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="font-semibold">Link a patient</h2>
            <div className="flex gap-4">
              <button type="button" className="text-fn-primary min-h-[44px] font-semibold" onClick={() => {
                setLookupFailed(false);
                setPicker('create');
              }}>Add patient</button>
              <button type="button" className="min-h-[44px] underline" onClick={() => {
                setLookupFailed(false);
                setPicker(null);
              }}>Cancel</button>
            </div>
          </div>
          <PatientTypeahead
            selectedPatient={null}
            onSelect={(match) => { if (match) void selectPatient(match.id); }}
            fetchPatients={searchPatients}
          />
        </section>
      )}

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
            title={`${NOTE_TYPE_LABELS[noteType]} Draft${selectedPatient ? ` for ${selectedPatient.firstName} ${selectedPatient.lastName}` : ''}`}
            patient={selectedPatient}
            visitDate={visitDate}
            shorthand={quickNotes.trim()}
            shorthandOpen={shorthandOpen}
            onShorthandOpenChange={setShorthandOpen}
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
      ) : isGenerating ? (
        <GeneratingNote
          patient={selectedPatient}
          shorthand={quickNotes.trim()}
          shorthandOpen={shorthandOpen}
          onShorthandOpenChange={setShorthandOpen}
        />
      ) : (
        <div className="rounded-fn-lg bg-fn-bg-card border border-fn-border">
          <form inert={!!picker} method="post" onSubmit={handleSubmit} noValidate>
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
                  This note won’t be linked to a patient.
                </p>
              )}
              {!initialPatientId && (
                <button
                  type="button"
                  className="btn-secondary text-sm min-h-[44px] px-3"
                  disabled={isPending || !!picker}
                  ref={patientTriggerRef}
                  onClick={() => {
                    if (selectedPatient) {
                      setSelectedPatient(null);
                    } else {
                      returnPatientFocus.current = true;
                      setPicker('search');
                    }
                  }}
                >
                  {selectedPatient ? 'Unlink patient' : 'Link patient'}
                </button>
              )}
            </div>

            {selectedPatient && <PatientContextPreview patient={selectedPatient} inline />}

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

              <div>
                <label htmlFor="visitDate" className="label block text-fn-sm mb-1.5">
                  Visit date
                </label>
                <input
                  id="visitDate"
                  type="date"
                  required
                  min="0001-01-01"
                  max={hydrated ? today : undefined}
                  value={hydrated ? visitDate : ''}
                  onChange={event => setVisitDate(event.target.value)}
                  disabled={!hydrated || isPending}
                  aria-invalid={!validVisitDate}
                  aria-describedby="visit-date-error"
                  className="input-field min-w-0 w-full px-3 py-2.5 text-fn-base"
                />
                <p id="visit-date-error" aria-live="assertive" className="text-sm text-fn-error">
                  {!validVisitDate && (visitDate ? 'Enter a visit date on or before today.' : 'Enter the visit date.')}
                </p>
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
              {/* The new patient form above shows its own */}
              {picker !== 'create' && <PilotReminder id="session-notes-reminder" className="mb-3" />}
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
                aria-describedby={[
                  pilotMode && 'session-notes-reminder',
                  fieldErrors?.quickNotes && 'quickNotes-error',
                ].filter(Boolean).join(' ') || undefined}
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
                aria-describedby={selectedPatient?.context ? 'context-guidance' : undefined}
                readOnly={!!selectedPatient?.context && !patientContext}
                placeholder={selectedPatient?.context ? 'Using saved patient context' : 'e.g., Six weeks post-op'}
                className="input-field w-full px-3 py-2"
                disabled={isPending}
              />
              {selectedPatient?.context && (
                <p id="context-guidance" className="text-sm mt-2 text-fn-text-secondary">
                  {patientContext.trim()
                    ? 'Move this text into Session Notes and clear this field to use the linked patient’s saved context.'
                    : 'Saved patient context is applied automatically. Put visit-specific details in Session Notes.'}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between flex-wrap gap-3 px-4 py-4 sm:px-6 border-t border-fn-border">
              <p className="hidden md:block text-sm text-fn-text-secondary">
                Press ⌘ Enter or Ctrl Enter in Session Notes to generate.
              </p>
              <Button
                type="submit"
                disabled={!validVisitDate || isPending || !!picker || !!(selectedPatient?.context && patientContext.trim())}
                className="w-full md:w-auto"
              >
                Generate Professional Note
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
