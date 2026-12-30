import type { PatientListItem } from '@/lib/types';
import { PatientRow } from './PatientRow';

interface PatientListTableProps {
  patients: readonly PatientListItem[];
}

/** Table for /dashboard/patients, used by the server-rendered list and by search results. */
export function PatientListTable({ patients }: PatientListTableProps): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-fn-base border border-fn-border bg-white">
      <table role="table" className="record-table patients-table">
        <thead>
          <tr role="row">
            <th role="columnheader" scope="col" className="label-caps">Name</th>
            <th role="columnheader" scope="col" className="label-caps">Date of birth</th>
            <th role="columnheader" scope="col" className="label-caps">Pronoun</th>
            <th role="columnheader" scope="col" className="label-caps">Added</th>
            <th role="columnheader" scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {patients.map((p) => (
            <PatientRow key={p.id} patient={p} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PatientListTableSkeleton(): React.ReactElement {
  return (
    <div
      className="overflow-hidden rounded-fn-base border border-fn-border bg-white"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="sr-only">Loading patients…</div>
      <div className="hidden sm:block h-7 bg-fn-bg-secondary border-b border-fn-border" />
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="grid grid-cols-5 items-center gap-3 px-3 h-[57px] sm:h-[calc(1.25rem+2*var(--fn-row-pad)+1px)] border-b border-fn-border"
        >
          <div className="h-4 rounded bg-fn-slate-100 animate-fn-shimmer" />
          <div className="h-4 rounded bg-fn-slate-100 animate-fn-shimmer" />
          <div className="h-4 rounded bg-fn-slate-100 animate-fn-shimmer" />
          <div className="h-4 rounded bg-fn-slate-100 animate-fn-shimmer" />
          <div className="h-4 rounded bg-fn-slate-100 animate-fn-shimmer justify-self-end w-8" />
        </div>
      ))}
    </div>
  );
}
