import type { NoteType } from '@/lib/types';
import { NOTE_TYPE_LABELS } from '@/lib/utils/note-type-labels';

interface VisitDetailsFieldsProps {
  noteType: NoteType;
  onNoteTypeChange: (value: NoteType) => void;
  modality: 'in_person' | 'telehealth';
  onModalityChange: (value: 'in_person' | 'telehealth') => void;
  duration: string;
  onDurationChange: (value: string) => void;
  durationInvalid: boolean;
  visitDate: string;
  onVisitDateChange: (value: string) => void;
  today: string;
  validVisitDate: boolean;
  hydrated: boolean;
  isPending: boolean;
}

export function VisitDetailsFields({
  noteType, onNoteTypeChange, modality, onModalityChange,
  duration, onDurationChange, durationInvalid,
  visitDate, onVisitDateChange, today, validVisitDate, hydrated, isPending,
}: VisitDetailsFieldsProps) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-2 items-start gap-3 p-3">
      {/* Note Type (Template) */}
      <div>
        <label htmlFor="noteType" className="label block text-fn-sm">
          Note Type
        </label>
        <select
          id="noteType"
          name="noteType"
          value={noteType}
          onChange={(e) => {
            const value = e.target.value;
            if (value in NOTE_TYPE_LABELS) onNoteTypeChange(value as NoteType);
          }}
          className="input-field w-full px-3 text-fn-base"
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
        <label htmlFor="modality" className="label block text-fn-sm">
          Modality
        </label>
        <select
          id="modality"
          name="modality"
          value={modality}
          onChange={(e) => {
            const value = e.target.value;
            if (value === 'in_person' || value === 'telehealth') onModalityChange(value);
          }}
          className="input-field w-full px-3 text-fn-base"
          disabled={isPending}
        >
          <option value="in_person">In Person</option>
          <option value="telehealth">Telehealth</option>
        </select>
      </div>
      {/* Duration */}
      <div>
        <label htmlFor="duration" className="label block text-fn-sm">
          Duration{' '}
          <span className="text-fn-text-secondary text-fn-2xs leading-none">(optional)</span>
        </label>
        <input
          id="duration"
          name="duration"
          type="number"
          value={duration}
          onChange={(e) => onDurationChange(e.target.value)}
          aria-invalid={durationInvalid}
          aria-describedby={durationInvalid ? 'duration-error' : undefined}
          min={1}
          max={480}
          placeholder="45 min"
          className="input-field w-full px-3 text-fn-base"
          disabled={isPending}
        />
        <div aria-live="assertive">
          {durationInvalid && (
            <p id="duration-error" className="text-fn-error text-sm mt-1">
              Enter a whole number from 1 to 480 minutes.
            </p>
          )}
        </div>
      </div>

      <div>
        <label htmlFor="visitDate" className="label block text-fn-sm">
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
          onChange={event => onVisitDateChange(event.target.value)}
          disabled={!hydrated || isPending}
          aria-invalid={!validVisitDate}
          aria-describedby="visit-date-error"
          className="input-field min-w-0 w-full px-3 text-fn-base"
        />
        <p id="visit-date-error" aria-live="assertive" className="text-sm text-fn-error">
          {!validVisitDate && (visitDate ? 'Enter a visit date on or before today.' : 'Enter the visit date.')}
        </p>
      </div>
    </div>
  );
}
