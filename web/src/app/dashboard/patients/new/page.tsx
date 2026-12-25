import { redirect } from 'next/navigation';

import { getSession } from '@/server/lib/get-session';
import { TopBar } from '@/components/TopBar';
import { PatientCreateForm } from '@/components/patients';

export default async function NewPatientPage() {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');

  return (
    <>
      <TopBar title="Add patient" backHref="/dashboard/patients" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6 w-full max-w-4xl mx-auto">
        <div className="mb-6">
          <p className="mt-1 text-fn-base text-fn-text-secondary">
            Required fields are marked with an asterisk.
          </p>
        </div>
        <div className="card p-4 sm:p-7">
          <PatientCreateForm />
        </div>
      </main>
    </>
  );
}
