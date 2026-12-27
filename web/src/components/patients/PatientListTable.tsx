import type { PatientListItem } from '@/lib/types';
import { PatientRow } from './PatientRow';

interface PatientListTableProps {
  patients: readonly PatientListItem[];
}

/** Table for /dashboard/patients, used by the server-rendered list and by search results. */
export function PatientListTable({ patients }: PatientListTableProps): React.ReactElement {
  return (
    <div className="overflow-x-auto rounded-fn-base border border-fn-border bg-white">
      <table className="w-full">
        <thead>
          <tr className="border-b border-fn-border bg-fn-bg-secondary">
            <th className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Name
            </th>
            <th className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Date of birth
            </th>
            <th className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Pronoun
            </th>
            <th className="px-3 py-2 text-left text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
              Added
            </th>
            <th className="px-3 py-2 text-right text-fn-xs font-semibold uppercase tracking-fn-wider text-fn-text-secondary">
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
      <div className="h-10 bg-fn-bg-secondary border-b border-fn-border" />
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="grid grid-cols-5 gap-3 px-3 py-3 border-b border-fn-border"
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
