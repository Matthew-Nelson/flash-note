import { redirect } from 'next/navigation';

import { getDashboardSession } from '@/server/lib/dashboard-session';

export default async function TemplatesPage() {
  await getDashboardSession();

  redirect('/dashboard');
}
