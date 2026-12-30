'use client';

import { useState, useTransition } from 'react';
import { Alert, Button } from '@/components/ui';
import { SIGN_OUT_UNCONFIRMED_MESSAGE, toRequestFailure } from '@/lib/request-failure';
import { signOut } from '@/lib/sign-out';
import { clearClipboard } from '@/lib/utils/clear-clipboard';

/** `inSidebar` fills the dark sidebar's width with an outline. */
export function LogoutButton({ inSidebar = false }: { inSidebar?: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  return (
    <>
      <Button
        variant={inSidebar ? 'sidebar' : 'secondary'}
        size={inSidebar ? 'md' : 'sm'}
        className={inSidebar ? 'w-full' : undefined}
        disabled={isPending}
        onClick={() => {
          setFailed(false);
          // Notify client components to clear PHI state before logout — Rule 4.
          // Dispatched outside the transition on purpose: state updates made inside
          // an async transition don't commit until the whole action resolves, so
          // the PHI would stay on screen for the length of the logout request.
          window.dispatchEvent(new CustomEvent('flashnote:logout'));
          startTransition(async () => {
            const failure = await signOut(clearClipboard()).catch(toRequestFailure('request_failed'));
            if (failure) setFailed(true);
          });
        }}
      >
        {isPending ? 'Signing out...' : 'Sign out'}
      </Button>
      <div aria-live="assertive">
        {failed && (
          <Alert variant="error" className="mt-2">
            {SIGN_OUT_UNCONFIRMED_MESSAGE}
          </Alert>
        )}
      </div>
    </>
  );
}
