'use client';

import { useDraftGuard } from '@/hooks/use-draft-guard';
import { useState, useEffect, useReducer, useRef, useSyncExternalStore, useTransition } from 'react';
import { flushSync } from 'react-dom';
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
import { generateNoteSchema, QUICK_NOTES_MAX_LENGTH } from '@/lib/schemas/notes';
import { toStorableText } from '@/lib/utils/storable-text';
import { Dictation } from '@/lib/audio/dictation';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { loadNotePatient } from '@/actions/patients';
import { NOTE_TYPE_LABELS } from '@/lib/utils/note-type-labels';
import { DictationControl } from './DictationControl';
import { NotePatientPicker, type PatientPickerMode } from './NotePatientPicker';
import { SessionNotesFields } from './SessionNotesFields';
import { VisitDetailsFields } from './VisitDetailsFields';
import { PatientContextPreview } from './PatientContextPreview';
import { StepIndicator } from './StepIndicator';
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

export interface NoteGenerationFormProps {
  /** When /notes/new?patientId=... is visited, the server component preloads
   * the patient and passes it here so the context panel renders immediately. */
  selectedPatient?: NotePatient | null;
  /** Preselected patientId — submitted as part of the generation FormData. */
  initialPatientId?: string | null;
  /** The signed-in user, whose recording it will be. Null where dictation isn't available. */
  dictationUserId?: string | null;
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
  dictationUserId = null,
  onStored,
  onPhiCleared,
}: NoteGenerationFormProps & { onStored: () => void; onPhiCleared: () => void }) {
  const [selectedPatient, setSelectedPatient] = useState(initialPatient);
  const [picker, setPicker] = useState<PatientPickerMode>(null);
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
  // Dictated text is never cut short, so it can go past the limit that typing stops at
  const charactersOver = shorthand.length - QUICK_NOTES_MAX_LENGTH;
  const [patientContext, setPatientContext] = useState('');
  // The inputs stay outside the stage: they outlive a discard, and saving reads
  // them.
  const [stage, dispatch] = useReducer(noteStageReducer, INITIAL_NOTE_STAGE);
  const draft = stage.name === 'reviewing' || stage.name === 'saving' ? stage.note : null;
  const errorCode = stage.name === 'editing' ? stage.error : null;
  const fieldErrors = stage.name === 'editing' ? stage.fieldErrors : null;
  const shortNotesError = fieldErrors?.quickNotes ? 'Quick notes must be at least 10 characters.' : null;
  const quickNotesError = charactersOver > 0
    ? `Session notes are over the ${QUICK_NOTES_MAX_LENGTH.toLocaleString('en-US')}-character limit. Shorten them by ${charactersOver.toLocaleString('en-US')} to generate.`
    : shortNotesError;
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

  const quickNotesRef = useRef<HTMLTextAreaElement>(null);

  /** At the cursor, which the field remembers when focus moves away. */
  function insertDictation(text: string) {
    const field = quickNotesRef.current;
    if (!field) return;
    const before = field.value.slice(0, field.selectionEnd);
    const after = field.value.slice(field.selectionEnd);
    const spoken = (/\S$/.test(before) ? ' ' : '') + toStorableText(text) + (/^\S/.test(after) ? ' ' : '');
    // Rendered now, because setting the value moves the cursor to the end
    flushSync(() => setQuickNotes(before + spoken + after));
    field.setSelectionRange(before.length + spoken.length, before.length + spoken.length);
    // Only typing scrolls to the cursor
    if (!after) field.scrollTop = field.scrollHeight;
    dispatch({ type: 'fieldEdited', field: 'quickNotes' });
  }

  const [dictation] = useState(() => new Dictation(dictationUserId ?? ''));
  const dictating = useSyncExternalStore(dictation.subscribe, () => dictation.getState().phase !== 'idle', () => false);

  const isStored = stage.name === 'saving' && stage.stored;
  const hasDraft = !isStored && !!(dictating || quickNotes.trim() || patientContext.trim() || draft || picker === 'create');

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
    dictation.discard();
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
    if (dictating || !validVisitDate || picker || (selectedPatient?.context && patientContext.trim())) return;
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

  return (
    <div>
      <StepIndicator activeStep={stage.name === 'editing' ? 1 : 2} />

      {/* Error display — above form */}
      <div ref={errorRef} tabIndex={-1} className="scroll-mt-36" aria-live="assertive">
        {errorCode && (
          <Alert variant="error" className="mb-3">
            {/* Prefer curated message from local table; fall back to shared
                mapNoteError(). */}
            {Object.hasOwn(NOTE_ERROR_MESSAGES, errorCode)
              ? NOTE_ERROR_MESSAGES[errorCode]
              : mapNoteError(errorCode)}
          </Alert>
        )}
        {saveErrorCode && (
          <Alert variant="error" className="mb-3">
            {mapNoteError(saveErrorCode)}
          </Alert>
        )}
      </div>

      {/* Rule 13: mounted before the save starts so the announcement is read */}
      <div aria-live="polite" className="sr-only">
        {stage.name === 'saving' ? 'Saving note…' : ''}
      </div>

      <NotePatientPicker
        picker={picker}
        panelRef={patientPanelRef}
        lookupFailed={lookupFailed}
        onSelect={selectPatient}
        onChange={(mode) => {
          setLookupFailed(false);
          setPicker(mode);
        }}
      />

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
            className="min-h-fn-control text-fn-sm font-medium text-fn-error underline underline-offset-4"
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
          <form
            inert={!!picker}
            method="post"
            onSubmit={handleSubmit}
            noValidate
            className="xl:grid xl:grid-cols-[20rem_minmax(0,1fr)]"
          >
            <div className="border-b xl:border-b-0 xl:border-r border-fn-border">
              <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${selectedPatient ? 'px-3 pt-3 pb-1' : 'border-b border-fn-border p-3'}`}>
                <label htmlFor="patient" className="label text-fn-sm">Patient</label>
                {!initialPatientId && (
                  <button
                    type="button"
                    className="btn-secondary ml-auto px-3 [--fn-control-h:var(--fn-control-h-sm)]"
                    // The picker makes the form inert, and with it the button that stops recording
                    disabled={isPending || !!picker || dictating}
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
                <input
                  id="patient"
                  type="text"
                  readOnly
                  value={selectedPatient ? `${selectedPatient.firstName} ${selectedPatient.lastName}` : ''}
                  placeholder="No patient selected"
                  aria-describedby={selectedPatient ? undefined : 'patient-hint'}
                  className="min-w-0 basis-full bg-transparent text-fn-base font-semibold placeholder:text-fn-text-secondary"
                />
                {!selectedPatient && (
                  <p id="patient-hint" className="text-fn-sm text-fn-text-secondary">
                    This note won’t be linked to a patient.
                  </p>
                )}
              </div>

              {selectedPatient && <PatientContextPreview patient={selectedPatient} inline />}

              <VisitDetailsFields
                noteType={noteType}
                onNoteTypeChange={setNoteType}
                modality={modality}
                onModalityChange={setModality}
                duration={duration}
                onDurationChange={(value) => {
                  setDuration(value);
                  dispatch({ type: 'fieldEdited', field: 'duration' });
                }}
                durationInvalid={!!fieldErrors?.duration}
                visitDate={visitDate}
                onVisitDateChange={setVisitDate}
                today={today}
                validVisitDate={validVisitDate}
                hydrated={hydrated}
                isPending={isPending}
              />
            </div>

            <div>
              <SessionNotesFields
                quickNotesRef={quickNotesRef}
                quickNotes={quickNotes}
                onQuickNotesChange={(value) => {
                  setQuickNotes(value);
                  dispatch({ type: 'fieldEdited', field: 'quickNotes' });
                }}
                quickNotesError={quickNotesError}
                dictationControl={dictationUserId && (
                  <DictationControl dictation={dictation} onText={insertDictation} disabled={isPending} />
                )}
                patientContext={patientContext}
                onPatientContextChange={setPatientContext}
                hasSavedContext={!!selectedPatient?.context}
                creatingPatient={picker === 'create'}
                isPending={isPending}
              />

              <div className="flex justify-end px-3 py-2 border-t border-fn-border">
                <Button
                  type="submit"
                  disabled={!validVisitDate || isPending || dictating || !!picker || !!(selectedPatient?.context && patientContext.trim())}
                  className="w-full md:w-auto"
                >
                  Generate Professional Note
                </Button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
