import 'server-only';

import { redirect } from 'next/navigation';

import { getSession } from '@/server/lib/get-session';
import type { SessionData } from '@/server/types';

/**
 * The session of someone who may use the dashboard; anyone else is redirected.
 *
 * Every page under /dashboard calls this itself; the layout is not an access check.
 * `guardAction` makes the same checks for actions.
 */
export async function getDashboardSession(): Promise<SessionData> {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');
  if (!session.emailVerified) redirect('/resend-verification');
  if (session.mustConfirmFictionalOnly) redirect('/confirm-fictional-only');
  return session;
}
