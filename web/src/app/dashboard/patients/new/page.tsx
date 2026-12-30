import { getDashboardSession } from '@/server/lib/dashboard-session';
import { TopBar } from '@/components/TopBar';
import { PatientCreateForm } from '@/components/patients';

export default async function NewPatientPage() {
  await getDashboardSession();

  return (
    <>
      <TopBar title="Add patient" backHref="/dashboard/patients" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6 w-full max-w-4xl">
        <div className="card p-3">
          <p className="mb-3 text-fn-text-secondary">
            Required fields are marked with an asterisk.
          </p>
          <PatientCreateForm />
        </div>
      </main>
    </>
  );
}
