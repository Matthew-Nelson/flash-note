import { searchNotePatients } from '@/actions/patients';
import { PatientCreateForm } from '@/components/patients/PatientCreateForm';
import { PatientTypeahead } from '@/components/patients/PatientTypeahead';
import { Alert } from '@/components/ui';

export type PatientPickerMode = 'search' | 'create' | 'loading' | null;

interface NotePatientPickerProps {
  picker: PatientPickerMode;
  panelRef: React.Ref<HTMLElement>;
  lookupFailed: boolean;
  onSelect: (id: string) => Promise<void>;
  onChange: (mode: PatientPickerMode) => void;
}

async function searchPatients(query: string, signal: AbortSignal) {
  const form = new FormData();
  form.set('query', query);
  const result = await searchNotePatients(form);
  if (signal.aborted) return [];
  if (!result.success) throw new Error('Patient search unavailable');
  return result.data;
}

export function NotePatientPicker({ picker, panelRef, lookupFailed, onSelect, onChange }: NotePatientPickerProps) {
  return (
    <>
      <div aria-live="polite">
        {picker === 'loading' && <p className="py-2">Loading patient…</p>}
      </div>
      <div aria-live="assertive">
        {lookupFailed && <Alert variant="error">Could not link this patient. Search again before continuing.</Alert>}
      </div>
      {picker === 'create' && (
        <section ref={panelRef} className="card p-3 mb-3">
          <h2 className="text-fn-lg font-semibold mb-2">New patient</h2>
          <PatientCreateForm inline={{ onCreated: id => void onSelect(id), onCancel: () => onChange('search') }} />
        </section>
      )}
      {picker === 'search' && (
        <section ref={panelRef} className="relative z-10 rounded-fn-lg bg-fn-bg-card border border-fn-border p-3 mb-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h2 className="text-fn-lg font-semibold">Link a patient</h2>
            <div className="flex gap-4">
              <button type="button" className="text-fn-primary min-h-fn-control font-semibold" onClick={() => onChange('create')}>Add patient</button>
              <button type="button" className="min-h-fn-control underline" onClick={() => onChange(null)}>Cancel</button>
            </div>
          </div>
          <PatientTypeahead
            selectedPatient={null}
            onSelect={(match) => { if (match) void onSelect(match.id); }}
            fetchPatients={searchPatients}
          />
        </section>
      )}
    </>
  );
}
