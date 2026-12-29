'use client';

import { useDraftGuard } from '@/hooks/use-draft-guard';
import { useState, useEffect, useReducer, useRef, useSyncExternalStore, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { generateNoteAction, saveNoteAction } from '@/actions/notes';
import type { GenerateNoteResponse } from '@/actions/notes';
import { GeneratedNote } from './GeneratedNote';
import { GeneratingNote, MIN_SKELETON_MS } from './GeneratingNote';
import { Alert, Button, ConfirmDialog } from '@/components/ui';
import { trackSave } from '@/lib/pending-saves';
import { reportActionFailure } from '@/lib/telemetry';
import type { ActionResult, NoteActionError, PilotGenerationError } from '@/lib/types/actions';
import type { NoteSection, NoteType, NotePatient } from '@/lib/types';
import { generateNoteSchema } from '@/lib/schemas/notes';
import { toStorableText } from '@/lib/utils/storable-text';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { loadNotePatient, searchNotePatients } from '@/actions/patients';
import { PatientTypeahead } from '@/components/patients/PatientTypeahead';
import { PatientCreateForm } from '@/components/patients/PatientCreateForm';
import { PatientContextPreview } from './PatientContextPreview';
import { StepIndicator } from './StepIndicator';
import { PilotReminder, usePilotMode } from '../PilotReminder';
import { mapNoteError } from './error-messages';
import { INITIAL_NOTE_STAGE, noteStageReducer } from './note-stage';

export const NOTE_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Please sign in to generate notes.',
  email_not_verified: 'Please verify your email to continue.',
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
} satisfies Record<PilotGenerationError, string> &
  Partial<Record<NoteActionError | 'request_failed', string>>;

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

export function NoteGenerationForm(props: NoteGenerationFormProps) {
  const [formKey, setFormKey] = useState(0);
  // Rule 4: the page's props outlive the cleanup, so a form remounted after it
  // must not be given the preloaded patient again.
  const [phiCleared, setPhiCleared] = useState(false);
  return (
    <NoteDraftForm
      key={formKey}
      {...(phiCleared ? {} : props)}
      onStored={() => setFormKey((key) => key + 1)}
      onPhiCleared={() => setPhiCleared(true)}
    />
  );
}

function NoteDraftForm({
  selectedPatient: initialPatient,
  initialPatientId = null,
  onStored,
  onPhiCleared,
}: NoteGenerationFormProps & { onStored: () => void; onPhiCleared: () => void }) {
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
  const shorthand = toStorableText(quickNotes).trim();
  const [patientContext, setPatientContext] = useState('');
  // The inputs stay outside the stage: they outlive a discard, and saving reads
  // them.
  const [stage, dispatch] = useReducer(noteStageReducer, INITIAL_NOTE_STAGE);
  const draft = stage.name === 'reviewing' || stage.name === 'saving' ? stage.note : null;
  const errorCode = stage.name === 'editing' ? stage.error : null;
  const fieldErrors = stage.name === 'editing' ? stage.fieldErrors : null;
  // Save errors use the shared note copy: the local table above is worded for
  // generation ("sign in to generate notes").
  const saveErrorCode = stage.name === 'reviewing' ? stage.saveError : null;
  // Separate from the stage, which PHI cleanup resets at once: the inputs stay
  // locked until a request still in flight settles.
  const [isPending, startTransition] = useTransition();
  const [shorthandOpen, setShorthandOpen] = useState(false);
  const [, startSaving] = useTransition();
  const router = useRouter();
  const errorRef = useRef<HTMLDivElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saveErrorCode || errorCode) errorRef.current?.focus();
  }, [saveErrorCode, errorCode]);

  const isStored = stage.name === 'saving' && stage.stored;
  const hasDraft = !isStored && !!(quickNotes.trim() || patientContext.trim() || draft || picker === 'create');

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
  const saveAttempts = useRef(0);

  // Discard unmounts the focused Discard button; put focus back on the input
  // the clinician returns to edit. Only after a discard, not on first render.
  const quickNotesRef = useRef<HTMLTextAreaElement>(null);
  const focusNotesAfterDiscard = useRef(false);
  useEffect(() => {
    if (!draft && !isPending && focusNotesAfterDiscard.current) {
      focusNotesAfterDiscard.current = false;
      quickNotesRef.current?.focus();
    }
  }, [draft, isPending]);

  // Rule 4: Clear all PHI state when logout is initiated OR when navigating
  // away from /dashboard/notes/new via usePhiCleanup.
  function clearPhi() {
    generationRef.current += 1;
    onPhiCleared();
    returnPatientFocus.current = false;
    setPicker(null);
    setLookupFailed(false);
    setSelectedPatient(null);
    dispatch({ type: 'cleared' });
    setQuickNotes('');
    setPatientContext('');
    setModality('in_person');
    setDuration('');
    setVisitDate('');
    setShorthandOpen(false);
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
    const formData = new FormData();
    formData.set('noteType', noteType);
    formData.set('modality', modality);
    // Strip duration when empty — z.coerce.number() on "" coerces to 0, failing .min(1)
    if (duration.trim()) formData.set('duration', duration);
    formData.set('quickNotes', shorthand);
    if (patientContext.trim()) formData.set('patientContext', patientContext);
    if (patientId) formData.set('patientId', patientId);

    // The action validates again; checking here keeps input it would reject at
    // once from flashing the skeleton.
    const parsed = generateNoteSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      dispatch({ type: 'inputRejected', fieldErrors: parsed.error.flatten().fieldErrors });
      // The effect above only runs when the code changes, not on a repeat.
      errorRef.current?.focus();
      return;
    }

    dispatch({ type: 'generateStarted' });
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
      dispatch(
        result.success
          ? { type: 'generated', note: result.data }
          : { type: 'generateFailed', error: result.error, fieldErrors: result.fieldErrors },
      );
    });
  }

  function handleDiscard() {
    focusNotesAfterDiscard.current = true;
    dispatch({ type: 'discarded' });
  }

  // The form is hidden while a note is under review, so its fields still hold
  // the values the note was generated from.
  function handleSave(note: GenerateNoteResponse, content: NoteSection[]) {
    dispatch({ type: 'saveStarted' });
    const attempt = ++saveAttempts.current;
    const generation = generationRef.current;
    startSaving(async () => {
      const formData = new FormData();
      formData.set('templateId', note.templateId);
      formData.set('visitDate', visitDate);
      if (patientId) formData.set('patientId', patientId);
      formData.set('noteType', noteType);
      formData.set('content', JSON.stringify(content));
      formData.set('attempt', String(attempt));
      // As JSON: a plain form field would turn a line break into \r\n and no longer match.
      formData.set('draft', JSON.stringify({ ...note.draft, content: note.content, patientContext: note.patientContext }));
      formData.set('quickNotes', shorthand);
      formData.set('modality', modality);
      if (duration.trim()) formData.set('durationMinutes', duration);
      formData.set('generationTimeMs', String(note.metadata.generationTimeMs));
      const result = await trackSave(saveNoteAction(formData)).catch(toRequestFailure('save_unconfirmed'));
      if (generation !== generationRef.current) return;
      if (result.success) {
        dispatch({ type: 'saveConfirmed' });
        router.push(`/dashboard/notes/${result.data.id}`);
        // Joins the navigation's transition, so an empty form shows only if
        // another navigation replaced the one opening the note.
        startSaving(onStored);
      } else {
        dispatch({ type: 'saveFailed', error: result.error });
      }
    });
  }

  function handleQuickNotesChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setQuickNotes(e.target.value);
    dispatch({ type: 'fieldEdited', field: 'quickNotes' });
  }

  const wordCount = quickNotes.trim().split(/\s+/).filter(Boolean).length;

  return (
    <div>
      <StepIndicator activeStep={stage.name === 'editing' ? 1 : 2} />

      {/* Error display — above form */}
      <div ref={errorRef} tabIndex={-1} className="scroll-mt-36" aria-live="assertive">
        {errorCode && (
          <Alert variant="error" className="mb-5">
            {/* Prefer curated message from local table; fall back to shared
                mapNoteError(). */}
            {Object.hasOwn(NOTE_ERROR_MESSAGES, errorCode)
              ? NOTE_ERROR_MESSAGES[errorCode]
              : mapNoteError(errorCode)}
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
        {stage.name === 'saving' ? 'Saving note…' : ''}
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

      {draft ? (
        <div>
          <ConfirmDialog
            open={stage.name === 'reviewing' && stage.confirmDiscard}
            title="Discard this draft?"
            body="Your session notes and visit details will stay in the editor. The generated note and your edits will be lost."
            confirmLabel="Discard draft"
            cancelLabel="Keep reviewing"
            confirmVariant="destructive"
            onConfirm={handleDiscard}
            onCancel={() => {
              dispatch({ type: 'discardCancelled' });
              discardRef.current?.focus();
            }}
          />
          <GeneratedNote
            title={`${NOTE_TYPE_LABELS[noteType]} Draft${selectedPatient ? ` for ${selectedPatient.firstName} ${selectedPatient.lastName}` : ''}`}
            patient={selectedPatient}
            visitDate={visitDate}
            shorthand={shorthand}
            shorthandOpen={shorthandOpen}
            onShorthandOpenChange={setShorthandOpen}
            note={draft}
            onSave={(content) => handleSave(draft, content)}
            isSaving={stage.name === 'saving'}
          />
          <button
            type="button"
            ref={discardRef}
            onClick={() => dispatch({ type: 'discardRequested' })}
            disabled={stage.name === 'saving'}
            className="min-h-[44px] text-sm font-medium text-fn-error underline underline-offset-4"
          >
            Discard and edit session notes
          </button>
        </div>
      ) : stage.name === 'generating' ? (
        <GeneratingNote
          patient={selectedPatient}
          shorthand={shorthand}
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
                    dispatch({ type: 'fieldEdited', field: 'duration' });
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
                  data-empty={!hydrated || !visitDate}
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
