import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AuthLayout, LogoutButton } from '@/components/auth';
import { getSession } from '@/server/lib/get-session';
import { ConfirmFictionalOnlyForm } from './ConfirmFictionalOnlyForm';

export const metadata: Metadata = { title: 'Confirm fictional patients only | FlashNote' };

/**
 * Pilot accounts that haven't accepted the current statement are sent here by
 * the dashboard layout. It sits outside /dashboard so that redirect can't loop.
 */
export default async function ConfirmFictionalOnlyPage() {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');
  // The dashboard layout handles unverified accounts.
  if (!session.emailVerified || !session.mustConfirmFictionalOnly) redirect('/dashboard');

  return (
    <AuthLayout
      title="Before you continue"
      subtitle="Confirm how you will use the pilot. You only need to do this once."
      footer={<LogoutButton />}
    >
      <ConfirmFictionalOnlyForm />
    </AuthLayout>
  );
}
