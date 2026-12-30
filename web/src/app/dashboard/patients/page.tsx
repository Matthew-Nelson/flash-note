import { Suspense } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getDashboardSession } from '@/server/lib/dashboard-session';
import { findPatientsByScope } from '@/server/dal';
import { listPageParamsSchema } from '@/lib/schemas';
import { LIST_PAGE_SIZE } from '@/lib/search-limits';
import { toPatientListItem } from '@/lib/utils/list-items';
import { TopBar } from '@/components/TopBar';
import { AnnounceLoading, ListLoadingStatus } from '@/components/ListLoadingStatus';
import { PagerNav } from '@/components/ListPager';
import { PAGER_LINK_CLASSES, PAGER_NAV_CLASSES } from '@/components/pager-classes';
import { PatientListTable, PatientListTableSkeleton } from '@/components/patients/PatientListTable';
import { SearchPatients } from '@/components/patients/SearchPatients';

interface PatientsPageProps {
  // Next.js resolves a repeated param (?page=1&page=2) to string[]; the schema
  // normalizes and bounds it (Rule 3).
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PatientsPage({ searchParams }: PatientsPageProps) {
  const session = await getDashboardSession();

  const { page } = listPageParamsSchema.parse(await searchParams);

  return (
    <>
      <TopBar title="Patients" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6">
        <ListLoadingStatus>
          <SearchPatients
            // New on every server render: a click on the sidebar link for this list
            // keeps the URL, and must still clear a search. Searching and paging
            // through results don't render the page, so they never remount this.
            key={crypto.randomUUID()}
            toolbar={
              <Link href="/dashboard/patients/new" className="btn-primary px-3 whitespace-nowrap">
                Add patient
              </Link>
            }
          >
            <Suspense
              fallback={
                <>
                  <AnnounceLoading message="Loading patients" />
                  <PatientListTableSkeleton />
                </>
              }
            >
              <PatientsTable userId={session.userId} page={page} />
            </Suspense>
          </SearchPatients>
        </ListLoadingStatus>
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
  // An old link, or records archived since it was made. Without this the list
  // would claim to be empty.
  if (page > totalPages) redirect(`/dashboard/patients?page=${totalPages}`);
  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  return (
    <>
      {patients.length === 0 ? (
        <div className="py-4 border-y border-fn-border">
          <h2 className="text-fn-lg font-semibold text-fn-text-primary">
            No patients yet
          </h2>
          <p className="text-fn-sm text-fn-text-secondary max-w-md">
            Create your first patient to start saving notes and building a patient history.
          </p>
        </div>
      ) : (
        <PatientListTable patients={patients.map(toPatientListItem)} />
      )}

      <PagerNav
        label="Pagination"
        visible={hasPrev || hasNext}
        className={PAGER_NAV_CLASSES}
      >
        {hasPrev ? (
          <Link
            href={{ pathname: '/dashboard/patients', query: { page: page - 1 } }}
            rel="prev"
            className={PAGER_LINK_CLASSES}
          >
            Previous
          </Link>
        ) : (
          <span aria-disabled="true" className={`${PAGER_LINK_CLASSES} opacity-50 cursor-not-allowed`}>
            Previous
          </span>
        )}
        <span>
          Page {page} of {totalPages}
        </span>
        {hasNext ? (
          <Link
            href={{ pathname: '/dashboard/patients', query: { page: page + 1 } }}
            rel="next"
            className={PAGER_LINK_CLASSES}
          >
            Next
          </Link>
        ) : (
          <span aria-disabled="true" className={`${PAGER_LINK_CLASSES} opacity-50 cursor-not-allowed`}>
            Next
          </span>
        )}
      </PagerNav>
    </>
  );
}
