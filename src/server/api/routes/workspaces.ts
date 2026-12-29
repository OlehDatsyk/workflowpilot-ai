import { and, asc, count, desc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { audit, hasRole, type Role } from '../../auth/access';
import { db, type Tx } from '../../db';
import { auditEvents, users, workspaceInvitations, workspaceMembers, workspaces } from '../../db/schema';
import { env } from '../../env';
import { randomToken, sha256 } from '../../security/crypto';
import { ApiError, notFound } from '../errors';
import { userRoute, workspaceRoute } from '../router';

const name = z.string().trim().min(1, 'Enter a name.').max(100);
const role = z.enum(['viewer', 'editor', 'admin', 'owner']);

userRoute('POST', '/workspaces', {
  body: z.strictObject({ name }),
  handler: async ({ user, body }) =>
    db().transaction(async (tx) => {
      const [{ n } = { n: 0 }] = await tx
        .select({ n: count() })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, user.id));
      if (n >= 20) throw new ApiError(409, 'LIMIT', 'You can belong to at most 20 workspaces.');
      const [workspace] = await tx.insert(workspaces).values({ name: body.name }).returning();
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: workspace!.id, userId: user.id, role: 'owner' });
      await audit(tx, { workspaceId: workspace!.id, actorId: user.id, action: 'workspace.created' });
      return { id: workspace!.id };
    }),
});

workspaceRoute('PATCH', '', 'admin', {
  body: z.strictObject({ name }),
  handler: async ({ workspaceId, user, body }) => {
    await db().update(workspaces).set({ name: body.name }).where(eq(workspaces.id, workspaceId));
    await audit(db(), { workspaceId, actorId: user.id, action: 'workspace.renamed', detail: body.name });
  },
});

workspaceRoute('POST', '/delete', 'owner', {
  body: z.strictObject({ confirmName: z.string().max(100) }),
  handler: async ({ workspaceId, body }) => {
    const [workspace] = await db().select().from(workspaces).where(eq(workspaces.id, workspaceId));
    if (workspace?.name !== body.confirmName)
      throw new ApiError(400, 'NAME_MISMATCH', 'The name does not match.', {
        fields: { confirmName: 'The name does not match.' },
      });
    await db().delete(workspaces).where(eq(workspaces.id, workspaceId));
  },
});

workspaceRoute('GET', '/members', 'viewer', {
  handler: async ({ workspaceId, role: mine }) => {
    const members = await db()
      .select({ id: users.id, name: users.name, email: users.email, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(users.name));
    const invitations = hasRole(mine, 'admin')
      ? await db()
          .select({
            id: workspaceInvitations.id,
            email: workspaceInvitations.email,
            role: workspaceInvitations.role,
            expiresAt: workspaceInvitations.expiresAt,
          })
          .from(workspaceInvitations)
          .where(
            and(
              eq(workspaceInvitations.workspaceId, workspaceId),
              gt(workspaceInvitations.expiresAt, new Date()),
            ),
          )
      : [];
    return { members, invitations };
  },
});

function assertCanGrant(mine: Role, target: Role) {
  if (target === 'owner' && mine !== 'owner')
    throw new ApiError(403, 'FORBIDDEN', 'Only an owner can manage owners.');
}

workspaceRoute('POST', '/invitations', 'admin', {
  body: z.strictObject({
    email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.')),
    role,
  }),
  handler: async ({ workspaceId, user, role: mine, body }) => {
    assertCanGrant(mine, body.role);
    const [existing] = await db()
      .select({ id: users.id })
      .from(users)
      .innerJoin(
        workspaceMembers,
        and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.workspaceId, workspaceId)),
      )
      .where(eq(users.email, body.email));
    if (existing) throw new ApiError(409, 'ALREADY_MEMBER', 'This person is already a member.');
    const token = randomToken();
    const values = {
      role: body.role,
      tokenHash: sha256(token),
      createdBy: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
    };
    await db()
      .insert(workspaceInvitations)
      .values({ workspaceId, email: body.email, ...values })
      .onConflictDoUpdate({
        target: [workspaceInvitations.workspaceId, workspaceInvitations.email],
        set: values,
      });
    await audit(db(), {
      workspaceId,
      actorId: user.id,
      action: 'member.invited',
      detail: `${body.email} (${body.role})`,
    });
    // After the # so that the token never reaches server or proxy logs.
    return { link: `${env().appOrigin}/invite#${token}` };
  },
});

workspaceRoute('DELETE', '/invitations/:id', 'admin', {
  handler: async ({ workspaceId, params }) => {
    await db()
      .delete(workspaceInvitations)
      .where(and(eq(workspaceInvitations.id, params.id!), eq(workspaceInvitations.workspaceId, workspaceId)));
  },
});

/** Locks the member rows, so two owners cannot remove each other at the same moment. */
async function lockMember(tx: Tx, workspaceId: string, userId: string) {
  const members = await tx
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .for('update');
  const target = members.find((m) => m.userId === userId);
  if (!target) throw notFound('Member');
  return {
    target,
    lastOwner: target.role === 'owner' && members.filter((m) => m.role === 'owner').length === 1,
  };
}
const lastOwnerError = () =>
  new ApiError(409, 'LAST_OWNER', 'A workspace needs at least one owner. Make someone else an owner first.');

workspaceRoute('PATCH', '/members/:user', 'admin', {
  body: z.strictObject({ role }),
  handler: async ({ workspaceId, user, role: mine, params, body }) =>
    db().transaction(async (tx) => {
      const { target, lastOwner } = await lockMember(tx, workspaceId, params.user!);
      assertCanGrant(mine, target.role);
      assertCanGrant(mine, body.role);
      if (lastOwner && body.role !== 'owner') throw lastOwnerError();
      await tx
        .update(workspaceMembers)
        .set({ role: body.role })
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, target.userId)),
        );
      await audit(tx, {
        workspaceId,
        actorId: user.id,
        action: 'member.role_changed',
        targetId: target.userId,
        detail: `${target.role} → ${body.role}`,
      });
    }),
});

workspaceRoute('DELETE', '/members/:user', 'viewer', {
  handler: async ({ workspaceId, user, role: mine, params }) =>
    db().transaction(async (tx) => {
      const { target, lastOwner } = await lockMember(tx, workspaceId, params.user!);
      // Anyone may leave; removing someone else needs the admin role.
      if (target.userId !== user.id) {
        if (!hasRole(mine, 'admin'))
          throw new ApiError(403, 'FORBIDDEN', 'You need the admin role to remove members.');
        assertCanGrant(mine, target.role);
      }
      if (lastOwner) throw lastOwnerError();
      await tx
        .delete(workspaceMembers)
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, target.userId)),
        );
      await audit(tx, { workspaceId, actorId: user.id, action: 'member.removed', targetId: target.userId });
    }),
});

workspaceRoute('GET', '/audit', 'admin', {
  handler: async ({ workspaceId }) => {
    const events = await db()
      .select({
        id: auditEvents.id,
        action: auditEvents.action,
        detail: auditEvents.detail,
        createdAt: auditEvents.createdAt,
        actor: users.name,
      })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorId))
      .where(eq(auditEvents.workspaceId, workspaceId))
      .orderBy(desc(auditEvents.createdAt))
      .limit(200);
    return { events };
  },
});
