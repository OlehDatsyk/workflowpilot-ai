import { asc, eq } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { db } from '../db';
import { workspaceMembers, workspaces } from '../db/schema';
import { cookieName, sessionFromToken } from './session';

/** Session for server components. The API checks access again on every call. */
export async function pageSession() {
  const user = await sessionFromToken((await cookies()).get(cookieName())?.value);
  if (!user) return null;
  const memberships = await db()
    .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, user.id))
    .orderBy(asc(workspaces.createdAt));
  return { user: { id: user.id, name: user.name, email: user.email }, workspaces: memberships };
}
