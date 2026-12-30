import Link from 'next/link';

export default function DashboardNotFound() {
  return (
    <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6">
      <div className="max-w-md">
        <h1 className="text-fn-xl font-semibold tracking-fn-tight text-fn-text-primary mb-1">
          Page not found
        </h1>
        <p className="text-fn-text-secondary mb-3">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>
        <Link href="/dashboard" className="link touch-link">
          Return to Dashboard
        </Link>
      </div>
    </main>
  );
}
