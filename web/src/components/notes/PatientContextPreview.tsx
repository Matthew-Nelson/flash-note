'use client';

import { useConfirmNavigation } from '@/hooks/use-draft-guard';
import Link from 'next/link';

import { formatCalendarDate } from '@/lib/utils/calendar-date';
import type { NotePatient } from '@/lib/types';

interface PatientContextPreviewProps {
  patient: NotePatient | null;
  inline?: boolean;
  className?: string;
}

export function PatientContextPreview({
  patient,
  inline = false,
  className = '',
}: PatientContextPreviewProps) {
  const confirmNavigation = useConfirmNavigation();
  const cardClass = inline
    ? "px-4 sm:px-6 py-3 border-b border-fn-border break-words print:hidden"
    : `card p-4 break-words print:hidden ${className}`.trim();

  if (!patient) {
    return (
      <aside className={cardClass} aria-label="Patient context">
        <h2 className="text-fn-sm font-semibold text-fn-text-primary mb-3">
          Patient context
        </h2>
        <p className="text-fn-sm text-fn-text-secondary">
          Select a patient to see their persistent context here.
        </p>
      </aside>
    );
  }

  const patientHref = `/dashboard/patients/${patient.id}`;

  return (
    <aside className={cardClass} aria-label="Patient context">
      <h2 className={inline ? "sr-only" : "text-fn-sm font-semibold text-fn-text-primary mb-3"}>
        Patient context
      </h2>
      {(!inline || patient.dateOfBirth) && (
        <p className="text-fn-sm text-fn-text-primary mb-1">
          {!inline && `${patient.firstName} ${patient.lastName}`}
          {patient.dateOfBirth && <span>{!inline && ' · '}DOB {formatCalendarDate(patient.dateOfBirth)}</span>}
        </p>
      )}
      {patient.context ? (
        <p className="text-fn-sm text-fn-text-secondary whitespace-pre-wrap mb-3">
          {patient.context}
        </p>
      ) : (
        <p className="inline-block mr-3 text-fn-sm text-fn-text-secondary italic">
          No context recorded yet.
        </p>
      )}
      <Link
        onNavigate={event => { if (!confirmNavigation(patientHref)) event.preventDefault(); }}
        href={patientHref}
        className="text-fn-sm text-fn-primary hover:underline"
      >
        Edit in patient detail
      </Link>
    </aside>
  );
}
