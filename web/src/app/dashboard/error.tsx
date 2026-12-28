'use client';

import { useEffect, useState, useTransition } from 'react';
import { logoutAction } from '@/actions/auth';
import { SERVICE_UNAVAILABLE_MESSAGE, SESSION_UNAVAILABLE_DIGEST } from '@/lib/service-unavailable';
import { SIGN_OUT_UNCONFIRMED_MESSAGE, toRequestFailure } from '@/lib/request-failure';
import { reportErrorBoundary } from '@/lib/telemetry';
import { clearClipboard } from '@/lib/utils/clear-clipboard';
import { Alert, Button } from '@/components/ui';

export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  const unavailable = error.digest === SESSION_UNAVAILABLE_DIGEST;

  useEffect(() => {
    reportErrorBoundary(error, error.digest);
  }, [error]);

  function handleSignOut() {
    setFailed(false);
    startTransition(async () => {
      // Notify client components to clear PHI state before logout — Rule 4
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
      const cleared = await clearClipboard();
      // Stay here on failure: /login would send a live session straight back.
      const failure = await logoutAction(!cleared).catch(toRequestFailure('request_failed'));
      if (failure) setFailed(true);
    });
  }

  return (
    <main id="main-content" tabIndex={-1} className="flex items-center justify-center py-32">
      <div className="text-center max-w-md px-6">
        <h1 className="text-2xl font-bold text-fn-text-primary mb-4">
          {unavailable ? 'Temporarily unavailable' : 'Something went wrong'}
        </h1>
        <p className="text-fn-text-secondary mb-6">
          {unavailable
            ? SERVICE_UNAVAILABLE_MESSAGE
            : 'We encountered an unexpected error. Please try again or contact support if the problem persists.'}
        </p>
        <div className="flex flex-col items-center gap-3">
          <Button onClick={retry}>
            Try Again
          </Button>
          <div aria-live="polite" aria-atomic="true">
            <button
              onClick={handleSignOut}
              disabled={isPending}
              className="link text-sm"
            >
              {isPending ? 'Signing out...' : 'Return to sign in'}
            </button>
          </div>
          <div aria-live="assertive">
            {failed && <Alert variant="error">{SIGN_OUT_UNCONFIRMED_MESSAGE}</Alert>}
          </div>
        </div>
      </div>
    </main>
  );
}
