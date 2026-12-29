import { notFound, redirect } from 'next/navigation';
import { WorkspaceShell } from '@/components/workspace';
import { pageSession } from '@/server/auth/page';

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ ws: string }>;
}) {
  const { ws } = await params;
  const session = await pageSession();
  if (!session) redirect('/login');
  const membership = session.workspaces.find((w) => w.id === ws);
  if (!membership) notFound();
  return <WorkspaceShell value={{ ws, role: membership.role, ...session }}>{children}</WorkspaceShell>;
}
