import { redirect } from 'next/navigation';

import { getSession } from '@/server/lib/get-session';

export default async function TemplatesPage() {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');

  redirect('/dashboard');
}
