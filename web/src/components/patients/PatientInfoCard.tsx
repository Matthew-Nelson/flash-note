'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { Alert, Button, Input } from '@/components/ui';
import { updatePatientAction } from '@/actions/patients';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { trackSave } from '@/lib/pending-saves';
import { toRequestFailure } from '@/lib/request-failure';
import type { Patient, Pronoun } from '@/lib/types';
import { formatPhoneDisplay, formatPhoneInput } from '@/lib/utils/phone';
import { PilotReminder } from '../PilotReminder';
import { mapPatientError } from './error-messages';

interface PatientInfoCardProps {
  patient: Patient;
}

/**
 * Read/edit patient info card on the detail page.
 *
 * - Read mode: renders key profile fields as read-only.
 * - Edit mode: renders Inputs for each field + Save/Cancel.
 * - Save invokes updatePatientAction. Errors surface as curated strings
 *   through mapPatientError (Rule 2).
 * - aria-live region unconditionally rendered (Rule 13) and announces
 *   "Saved." after a successful save.
 */
export function PatientInfoCard({ patient }: PatientInfoCardProps): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');

  const [firstName, setFirstName] = useState(patient.firstName);
  const [lastName, setLastName] = useState(patient.lastName);
  const [dob, setDob] = useState(patient.dateOfBirth ?? '');
  const [pronoun, setPronoun] = useState<Pronoun | ''>(patient.pronoun ?? '');
  const [phone, setPhone] = useState(patient.phone ?? '');
  const [email, setEmail] = useState(patient.email ?? '');

  function resetToPatient(): void {
    setFirstName(patient.firstName);
    setLastName(patient.lastName);
    setDob(patient.dateOfBirth ?? '');
    setPronoun(patient.pronoun ?? '');
    setPhone(patient.phone ?? '');
    setEmail(patient.email ?? '');
  }

  function handleCancel(): void {
    resetToPatient();
    setErrorCode(null);
    setEditing(false);
  }

  // Rule 4: discard unsaved edits on logout / route change.
  const cleanupRef = useRef(handleCancel);
  useEffect(() => {
    cleanupRef.current = handleCancel;
  });
  usePhiCleanup(cleanupRef);

  function handleSave(e: React.FormEvent): void {
    e.preventDefault();
    setErrorCode(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set('firstName', firstName.trim());
      fd.set('lastName', lastName.trim());
      // An empty string clears the field: the update action stores it as NULL
      fd.set('dateOfBirth', dob.trim());
      fd.set('pronoun', pronoun);
      fd.set('phone', phone.trim());
      fd.set('email', email.trim());
      const res = await trackSave(updatePatientAction(patient.id, fd)).catch(toRequestFailure('request_failed'));
      if (res.success) {
        setEditing(false);
        setAnnouncement('Saved.');
        // Clear announcement after a short time so the live region is ready
        // to pick up the next change.
        setTimeout(() => setAnnouncement(''), 1500);
        return;
      }
      setErrorCode(res.error);
    });
  }

  const dobDisplay = dob ? dob : '—';
  const pronounDisplay = pronoun || '—';
  const phoneDisplay = phone ? formatPhoneDisplay(phone) : '—';
  const emailDisplay = email || '—';

  return (
    <>
      {/* Unconditional aria-live region (Rule 13) */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

      <div className="flex items-center justify-between gap-3 min-h-[var(--fn-control-h-sm)] mb-2">
        <h2 id="patient-info-heading" className="text-fn-lg font-semibold text-fn-text-primary">
          Patient info
        </h2>
        {!editing && (
          <Button
            variant="secondary"
            size="sm"
            type="button"
            onClick={() => setEditing(true)}
            aria-label="Edit patient info"
          >
            Edit
          </Button>
        )}
      </div>

      {errorCode && (
        <Alert variant="error" className="mb-3">
          {mapPatientError(errorCode)}
        </Alert>
      )}

      {!editing ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          <div>
            <dt className="label-caps">Date of birth</dt>
            <dd className="break-words text-fn-text-primary">{dobDisplay}</dd>
          </div>
          <div>
            <dt className="label-caps">Pronoun</dt>
            <dd className="break-words text-fn-text-primary">{pronounDisplay}</dd>
          </div>
          <div>
            <dt className="label-caps">Phone</dt>
            <dd className="break-words text-fn-text-primary">{phoneDisplay}</dd>
          </div>
          <div className="col-span-2 sm:col-span-1 xl:col-span-2">
            <dt className="label-caps">Email</dt>
            <dd className="break-words text-fn-text-primary">{emailDisplay}</dd>
          </div>
        </dl>
      ) : (
        <form onSubmit={handleSave} noValidate className="space-y-3">
          <PilotReminder id={`patient-info-reminder-${patient.id}`} />
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-3">
            <Input
              label="First name *"
              name="firstName"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              required
              aria-required="true"
              maxLength={100}
              disabled={isPending}
            />
            <Input
              label="Last name *"
              name="lastName"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              required
              aria-required="true"
              maxLength={100}
              disabled={isPending}
            />
            <Input
              label="Date of birth"
              name="dateOfBirth"
              type="date"
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              disabled={isPending}
            />
            <div>
              <label
                htmlFor={`pronoun-${patient.id}`}
                className="label block text-fn-sm"
              >
                Pronoun
              </label>
              <select
                id={`pronoun-${patient.id}`}
                name="pronoun"
                value={pronoun}
                onChange={(e) => setPronoun(e.target.value as Pronoun | '')}
                className="input-field w-full px-3"
                disabled={isPending}
              >
                <option value="">—</option>
                <option value="he/him">he/him</option>
                <option value="she/her">she/her</option>
                <option value="they/them">they/them</option>
                <option value="other">other</option>
              </select>
            </div>
            <Input
              label="Phone"
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
              maxLength={32}
              disabled={isPending}
              placeholder="(555) 123-4567"
              inputMode="tel"
              autoComplete="tel"
            />
            <Input
              label="Email"
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={255}
              disabled={isPending}
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              type="button"
              onClick={handleCancel}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={isPending}>
              Save
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
