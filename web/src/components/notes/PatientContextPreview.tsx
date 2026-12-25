'use client';

import { useConfirmNavigation } from '@/hooks/use-draft-guard';
import Link from 'next/link';

import type { NotePatient } from '@/lib/types';

interface PatientContextPreviewProps {
  patient: NotePatient | null;
  className?: string;
}

export function PatientContextPreview({
  patient,
  className = '',
}: PatientContextPreviewProps) {
  const confirmNavigation = useConfirmNavigation();
  const cardClass = `card p-4 break-words print:hidden ${className}`.trim();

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

  return (
    <aside className={cardClass} aria-label="Patient context">
      <h2 className="text-fn-sm font-semibold text-fn-text-primary mb-3">
        Patient context
      </h2>
      <p className="text-fn-sm text-fn-text-primary mb-1">
        {patient.firstName} {patient.lastName}
        {patient.dateOfBirth && <span> · DOB {patient.dateOfBirth.toLocaleDateString('en-US')}</span>}
      </p>
      {patient.context ? (
        <p className="text-fn-sm text-fn-text-secondary whitespace-pre-wrap mb-3">
          {patient.context}
        </p>
      ) : (
        <p className="text-fn-sm text-fn-text-secondary italic mb-3">
          No context recorded yet.
        </p>
      )}
      <Link
        onNavigate={confirmNavigation}
        href={`/dashboard/patients/${patient.id}`}
        className="text-fn-sm text-fn-primary hover:underline"
      >
        Edit in patient detail
      </Link>
    </aside>
  );
}
