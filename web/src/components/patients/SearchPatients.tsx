'use client';

import type { ReactNode } from 'react';
import { searchPatientList } from '@/actions/patients';
import { ListSearch } from '@/components/ListSearch';
import { mapPatientError } from './error-messages';
import { PatientListTable, PatientListTableSkeleton } from './PatientListTable';

interface SearchPatientsProps {
  toolbar: ReactNode;
  /** The unsearched list. */
  children: ReactNode;
}

/** Search for /dashboard/patients. See ListSearch for why the term is never in the URL. */
export function SearchPatients({ toolbar, children }: SearchPatientsProps): React.ReactElement {
  return (
    <ListSearch
      inputId="patient-search"
      label="Search patients"
      ariaLabel="Search patients by name"
      placeholder="Search patients by name"
      noun={{ one: 'patient', many: 'patients' }}
      search={searchPatientList}
      mapError={mapPatientError}
      renderItems={(patients) => <PatientListTable patients={patients} />}
      renderEmpty={(term) => (
        <div className="py-4 border-y border-fn-border">
          <h2 className="break-words text-fn-lg font-semibold text-fn-text-primary">
            {`No patients match "${term}"`}
          </h2>
          <p className="text-fn-sm text-fn-text-secondary max-w-md">
            Try a different name or clear the search.
          </p>
        </div>
      )}
      skeleton={<PatientListTableSkeleton />}
      toolbar={toolbar}
    >
      {children}
    </ListSearch>
  );
}
