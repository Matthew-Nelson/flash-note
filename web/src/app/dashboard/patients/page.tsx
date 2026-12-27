import { Suspense } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getSession } from '@/server/lib/get-session';
import { findPatientsByScope } from '@/server/dal';
import { listPageParamsSchema } from '@/lib/schemas';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toPatientListItem } from '@/lib/utils/list-items';
import { TopBar } from '@/components/TopBar';
import { PatientListTable, PatientListTableSkeleton } from '@/components/patients/PatientListTable';
import { SearchPatients } from '@/components/patients/SearchPatients';

interface PatientsPageProps {
  // Next.js resolves a repeated param (?page=1&page=2) to string[]; the schema
  // normalizes and bounds it (Rule 3).
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PatientsPage({ searchParams }: PatientsPageProps) {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');

  const { page } = listPageParamsSchema.parse(await searchParams);

  return (
    <>
      <TopBar title="Patients" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6">
        <SearchPatients
          // New on every server render: a click on the sidebar link for this list
          // keeps the URL, and must still clear a search. Searching and paging
          // through results don't render the page, so they never remount this.
          key={crypto.randomUUID()}
          toolbar={
            <Link href="/dashboard/patients/new" className="btn-primary mb-4 px-4 py-2.5 text-sm">
              Add patient
            </Link>
          }
        >
          <Suspense fallback={<PatientListTableSkeleton />}>
            <PatientsTable userId={session.userId} page={page} />
          </Suspense>
        </SearchPatients>
      </main>
    </>
  );
}

interface PatientsTableProps {
  userId: string;
  page: number;
}

export async function PatientsTable({ userId, page }: PatientsTableProps) {
  const offset = (page - 1) * LIST_PAGE_SIZE;
  const { patients, total } = await findPatientsByScope(
    { type: 'user', userId },
    { limit: LIST_PAGE_SIZE, offset },
  );

  const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  return (
    <>
      {patients.length === 0 ? (
        <div className="py-16 px-5 text-center border-y border-fn-border">
          <h2 className="display-type text-3xl text-fn-text-primary">
            No patients yet
          </h2>
          <p className="mt-2 text-fn-base text-fn-text-secondary max-w-md mx-auto">
            Create your first patient to start saving notes and building a patient history.
          </p>
        </div>
      ) : (
        <PatientListTable patients={patients.map(toPatientListItem)} />
      )}

      {(hasPrev || hasNext) && (
        <nav
          aria-label="Pagination"
          className="mt-6 flex items-center justify-between"
        >
          <Link
            href={{
              pathname: '/dashboard/patients',
              query: hasPrev ? { page: page - 1 } : undefined,
            }}
            aria-disabled={!hasPrev}
            className={`inline-flex items-center justify-center min-h-[44px] px-4 rounded-fn-base border border-fn-border text-fn-base ${
              hasPrev
                ? 'hover:bg-fn-bg-secondary cursor-pointer'
                : 'opacity-50 cursor-not-allowed pointer-events-none'
            }`}
          >
            Previous
          </Link>
          <span className="text-fn-xs text-fn-text-secondary">
            Page {page} of {totalPages}
          </span>
          <Link
            href={{
              pathname: '/dashboard/patients',
              query: hasNext ? { page: page + 1 } : undefined,
            }}
            aria-disabled={!hasNext}
            className={`inline-flex items-center justify-center min-h-[44px] px-4 rounded-fn-base border border-fn-border text-fn-base ${
              hasNext
                ? 'hover:bg-fn-bg-secondary cursor-pointer'
                : 'opacity-50 cursor-not-allowed pointer-events-none'
            }`}
          >
            Next
          </Link>
        </nav>
      )}
    </>
  );
}
