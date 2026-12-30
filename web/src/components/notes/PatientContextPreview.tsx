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
  const panelClass = inline
    ? 'px-3 pb-3 border-b border-fn-border break-words print:hidden'
    : `border-t border-fn-border pt-2 break-words print:hidden ${className}`.trim();

  if (!patient) {
    return (
      <aside className={panelClass} aria-label="Patient context">
        <h2 className="text-fn-sm font-semibold text-fn-text-primary">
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
    <aside className={panelClass} aria-label="Patient context">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className={inline ? 'sr-only' : 'text-fn-sm font-semibold text-fn-text-primary'}>
          Patient context
        </h2>
        {(!inline || patient.dateOfBirth) && (
          <p className={`text-fn-sm text-fn-text-primary ${inline ? '' : 'max-sm:order-last max-sm:basis-full'}`}>
            {!inline && `${patient.firstName} ${patient.lastName}`}
            {patient.dateOfBirth && <span>{!inline && ' · '}DOB {formatCalendarDate(patient.dateOfBirth)}</span>}
          </p>
        )}
        <Link
          onNavigate={event => { if (!confirmNavigation(patientHref)) event.preventDefault(); }}
          href={patientHref}
          className="touch-link ml-auto text-fn-sm text-fn-primary hover:underline"
        >
          Edit in patient detail
        </Link>
      </div>
      {patient.context ? (
        <p className="mt-1 text-fn-sm text-fn-text-secondary whitespace-pre-wrap">
          {patient.context}
        </p>
      ) : (
        <p className="mt-1 text-fn-sm text-fn-text-secondary italic">
          No context recorded yet.
        </p>
      )}
    </aside>
  );
}
