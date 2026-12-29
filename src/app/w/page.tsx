import { redirect } from 'next/navigation';
import { pageSession } from '@/server/auth/page';

export default async function FirstWorkspace() {
  const session = await pageSession();
  if (!session) redirect('/login');
  redirect(session.workspaces[0] ? `/w/${session.workspaces[0].id}` : '/account');
}
