'use client';

import { useState, useTransition } from 'react';
import { logoutAction } from '@/actions/auth';
import { Alert, Button } from '@/components/ui';
import { toRequestFailure } from '@/lib/request-failure';

export function LogoutButton() {
  const [isPending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={isPending}
        onClick={() => {
          setFailed(false);
          // Notify client components to clear PHI state before logout — Rule 4.
          // Dispatched outside the transition on purpose: state updates made inside
          // an async transition don't commit until the whole action resolves, so
          // the PHI would stay on screen for the length of the logout request.
          window.dispatchEvent(new CustomEvent('flashnote:logout'));
          startTransition(async () => {
            // Clear clipboard to remove any PHI (copied SOAP notes) — Rule 4
            if (typeof navigator !== 'undefined' && navigator.clipboard) {
              await navigator.clipboard.writeText('').catch(() => {});
            }
            const failure = await logoutAction().catch(toRequestFailure('request_failed'));
            if (failure) setFailed(true);
          });
        }}
      >
        {isPending ? 'Signing out...' : 'Sign out'}
      </Button>
      <div aria-live="assertive">
        {failed && (
          <Alert variant="error" className="mt-2">
            We couldn’t sign you out. You’re still signed in. Try again.
          </Alert>
        )}
      </div>
    </>
  );
}
