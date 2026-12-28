import { redirect } from 'next/navigation';

import { getSession } from '@/server/lib/get-session';
import { config } from '@/server/db/config';
import { DashboardShell } from '@/components/DashboardShell';
import { PagerFocusProvider } from '@/components/ListPager';
import { PilotModeProvider } from '@/components/PilotReminder';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) {
    redirect('/login?reason=session_expired');
  }

  // Server-side enforcement: unverified email users cannot access dashboard (Rule 8)
  if (!session.emailVerified) {
    redirect('/resend-verification');
  }

  if (session.mustConfirmFictionalOnly) {
    redirect('/confirm-fictional-only');
  }

  return (
    <PilotModeProvider value={config.PILOT_MODE}>
      <DashboardShell user={{ email: session.email }}>
        <PagerFocusProvider>{children}</PagerFocusProvider>
      </DashboardShell>
    </PilotModeProvider>
  );
}
