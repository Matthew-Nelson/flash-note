'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert } from '../ui';
import { followSignInElsewhere } from '@/lib/sign-in';
import type { SessionEndReason } from '@/lib/types';

const reasonMessages: Record<SessionEndReason, string> = {
  session_invalidated: 'Your session was invalidated. This may happen after a password reset. Please sign in again.',
  session_expired: 'Your session has expired. Please sign in again.',
  session_limit: 'You were signed out because you signed in on another device.',
  session_revoked: 'Your session was revoked for security reasons. Please sign in again.',
};

// Not session-end reasons: the proxy drops the session cookie for those.
const noticeMessages = {
  clipboard_not_cleared:
    'You’re signed out, but we couldn’t clear your clipboard. If you copied a note, copy something else to replace it.',
  save_unconfirmed:
    'You’re signed out, but we couldn’t confirm that your last change was saved. Check it after you sign in.',
};

// A Map, so that only these codes match and the URL can't supply any text.
const messagesByParam = {
  reason: new Map<string, string>(Object.entries(reasonMessages)),
  notice: new Map<string, string>(Object.entries(noticeMessages)),
};

/**
 * Says why the user is on the login page, and opens the dashboard once someone signs in
 * in another window. A notice stays until it is dismissed, because it is shown nowhere else.
 */
export function SessionAlert() {
  const searchParams = useSearchParams();
  const reasonParam = searchParams.get('reason');
  // Signing out can have more than one
  const noticeParam = searchParams.getAll('notice').join(',');
  const [message, setMessage] = useState<{ text: string; isNotice: boolean } | null>(null);
  const [signedInElsewhere, setSignedInElsewhere] = useState(false);

  // Read the code once, then drop it from the URL
  useEffect(() => {
    const param = reasonParam ? 'reason' : 'notice';
    const found = (reasonParam || noticeParam)
      .split(',')
      .flatMap((code) => messagesByParam[param].get(code) ?? [])
      .join(' ');
    if (found) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- URL param read on mount (external system sync)
      setMessage({ text: found, isNotice: param === 'notice' });
      // Clear the query param from URL without navigation
      const url = new URL(window.location.href);
      url.searchParams.delete(param);
      window.history.replaceState({}, '', url.toString());
    }
  }, [reasonParam, noticeParam]);

  useEffect(() => followSignInElsewhere(() => setSignedInElsewhere(true)), []);

  useEffect(() => {
    if (signedInElsewhere && !message?.isNotice) window.location.replace('/dashboard');
  }, [signedInElsewhere, message]);

  if (!message) return null;

  return (
    <div className="mb-4 relative">
      <Alert variant="warning">
        <div className="flex items-center justify-between">
          <span>{message.text}</span>
          <button
            onClick={() => setMessage(null)}
            className="ml-4 text-current opacity-70 hover:opacity-100"
            aria-label="Dismiss"
          >
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
          </button>
        </div>
      </Alert>
    </div>
  );
}
