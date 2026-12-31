import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';

import { isSessionEndReason } from '@/lib/session-end';
import { getSession } from '@/server/lib/get-session';
import { clearSessionCookie, getSessionToken } from '@/server/lib/session-cookie';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';

/**
 * The proxy sends a cookie holder here from `/login` and `/signup`. The proxy can't
 * look the session up and a page can't clear a cookie; this does both, and
 * clears the cookie only when the session really has ended.
 *
 * It can't loop: `/login` shows the form once the cookie is gone, and in every
 * other case the dashboard renders or shows that FlashNote is unavailable.
 *
 * The reason is passed on only if the navigation began on one of our own pages.
 * Anyone opening the app afresh, such as the next morning, wasn't interrupted.
 */
export async function GET(request: NextRequest): Promise<never> {
  let ended: boolean;
  try {
    ended = (await getSession()) === null;
  } catch (error) {
    if (!(error instanceof SessionUnavailableError)) throw error;
    ended = false;
  }
  if (!ended) redirect('/dashboard');

  if ((await getSessionToken()) !== null) await clearSessionCookie();
  const reason = request.nextUrl.searchParams.get('reason');
  // Browsers keep this value through redirects. It only picks a message, never access.
  const cameFromOurPage = request.headers.get('sec-fetch-site') === 'same-origin';
  redirect(cameFromOurPage && isSessionEndReason(reason) ? `/login?reason=${reason}` : '/login');
}
