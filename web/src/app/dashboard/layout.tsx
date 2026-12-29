import { getDashboardSession } from '@/server/lib/dashboard-session';
import { config } from '@/server/db/config';
import { DashboardShell } from '@/components/DashboardShell';
import { PagerFocusProvider } from '@/components/ListPager';
import { PilotModeProvider } from '@/components/PilotReminder';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getDashboardSession();

  return (
    <PilotModeProvider value={config.PILOT_MODE}>
      <DashboardShell user={{ id: session.userId, email: session.email }}>
        <PagerFocusProvider>{children}</PagerFocusProvider>
      </DashboardShell>
    </PilotModeProvider>
  );
}
