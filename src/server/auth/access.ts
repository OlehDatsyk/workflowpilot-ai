import { and, eq } from 'drizzle-orm';
import { ApiError, notFound } from '../api/errors';
import { db, type Conn } from '../db';
import { auditEvents, workspaceMembers } from '../db/schema';

export const ROLES = ['viewer', 'editor', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];
export const hasRole = (role: Role, minimum: Role) => ROLES.indexOf(role) >= ROLES.indexOf(minimum);

/** Non-members get 404, so workspace IDs cannot be probed. */
export async function requireMember(userId: string, workspaceId: string, minimum: Role): Promise<Role> {
  const [member] = await db()
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, workspaceId)));
  if (!member) throw notFound('Workspace');
  if (!hasRole(member.role, minimum))
    throw new ApiError(403, 'FORBIDDEN', `You need the ${minimum} role to do this. Ask a workspace admin.`);
  return member.role;
}

export async function audit(
  conn: Conn,
  event: { workspaceId: string; actorId: string | null; action: string; targetId?: string; detail?: string },
) {
  await conn.insert(auditEvents).values(event);
}
