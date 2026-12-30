'use client';

import { useEffect, useState, useTransition } from 'react';
import { SERVICE_UNAVAILABLE_MESSAGE, SESSION_UNAVAILABLE_DIGEST } from '@/lib/service-unavailable';
import { SIGN_OUT_UNCONFIRMED_MESSAGE, toRequestFailure } from '@/lib/request-failure';
import { signOut } from '@/lib/sign-out';
import { reportErrorBoundary } from '@/lib/telemetry';
import { clearClipboard } from '@/lib/utils/clear-clipboard';
import { RECORD_VIEW_LIMIT_DIGEST, RECORD_VIEW_LIMIT_MESSAGE } from '@/lib/record-view-limit';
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

  let title = 'Something went wrong';
  let message = 'We encountered an unexpected error. Please try again or contact support if the problem persists.';
  if (error.digest === SESSION_UNAVAILABLE_DIGEST) {
    title = 'Temporarily unavailable';
    message = SERVICE_UNAVAILABLE_MESSAGE;
  } else if (error.digest === RECORD_VIEW_LIMIT_DIGEST) {
    title = 'Too many records opened';
    message = RECORD_VIEW_LIMIT_MESSAGE;
  }

  useEffect(() => {
    // Reaching the limit is expected, and the server has already logged it
    if (error.digest !== RECORD_VIEW_LIMIT_DIGEST) reportErrorBoundary(error, error.digest);
  }, [error]);

  function handleSignOut() {
    setFailed(false);
    startTransition(async () => {
      // Notify client components to clear PHI state before logout — Rule 4
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
      // Stay here on failure: /login would send a live session straight back.
      const failure = await signOut(clearClipboard()).catch(toRequestFailure('request_failed'));
      if (failure) setFailed(true);
    });
  }

  return (
    <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6">
      <div className="max-w-md">
        <h1 className="text-fn-xl font-semibold tracking-fn-tight text-fn-text-primary mb-1">
          {title}
        </h1>
        <p className="text-fn-text-secondary mb-3">
          {message}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button onClick={retry}>
            Try Again
          </Button>
          <div aria-live="polite" aria-atomic="true">
            <button
              onClick={handleSignOut}
              disabled={isPending}
              className="link touch-link text-sm"
            >
              {isPending ? 'Signing out...' : 'Return to sign in'}
            </button>
          </div>
          <div aria-live="assertive" className="basis-full">
            {failed && <Alert variant="error">{SIGN_OUT_UNCONFIRMED_MESSAGE}</Alert>}
          </div>
        </div>
      </div>
    </main>
  );
}
