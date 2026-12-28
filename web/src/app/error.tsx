'use client';

import Link from 'next/link';
import { useEffect } from 'react';

import { SERVICE_UNAVAILABLE_MESSAGE, SESSION_UNAVAILABLE_DIGEST } from '@/lib/service-unavailable';
import { reportErrorBoundary } from '@/lib/telemetry';

export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const unavailable = error.digest === SESSION_UNAVAILABLE_DIGEST;

  useEffect(() => {
    reportErrorBoundary(error, error.digest);
  }, [error]);

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-fn-bg-secondary flex flex-col items-center justify-center px-6">
      <div className="text-center max-w-md">
        <h1 className="text-2xl font-bold text-fn-text-primary mb-4">
          {unavailable ? 'Temporarily unavailable' : 'Something went wrong'}
        </h1>
        <p className="text-fn-text-secondary mb-6">
          {unavailable
            ? SERVICE_UNAVAILABLE_MESSAGE
            : 'We encountered an unexpected error. Please try again or contact support if the problem persists.'}
        </p>
        <div className="flex flex-col items-center gap-3">
          <button
            onClick={retry}
            className="btn-primary px-6 py-2"
          >
            Try Again
          </button>
          <Link href="/" className="link text-sm">
            Return to home
          </Link>
        </div>
      </div>
    </main>
  );
}
