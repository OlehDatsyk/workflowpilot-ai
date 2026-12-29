import { and, asc, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../../auth/access';
import { clearCookie, createSession, getSession } from '../../auth/session';
import { db } from '../../db';
import { sessions, users, workspaceInvitations, workspaceMembers, workspaces } from '../../db/schema';
import { env } from '../../env';
import { hashPassword, sha256, verifyPassword } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import { ApiError } from '../errors';
import { publicRoute, userRoute, type Context } from '../router';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));
const name = z.string().trim().min(1, 'Enter a name.').max(100);
const password = z
  .string()
  .min(12, 'Use at least 12 characters.')
  .max(200, 'Use at most 200 characters.')
  .refine((v) => new Set(v).size >= 5, 'Use a less repetitive password.');

/** Without a trusted proxy header every visitor shares one bucket, so it has to be larger. */
const limitByIp = (ctx: Context, action: string, limit: number) =>
  rateLimit(`${action}:ip:${ctx.ip}`, ctx.ip === 'direct' ? limit * 10 : limit, 15 * 60);

publicRoute('POST', '/auth/register', {
  body: z.strictObject({ name, email, password }),
  handler: async (ctx) => {
    if (!env().allowRegistration)
      throw new ApiError(403, 'REGISTRATION_CLOSED', 'New accounts are turned off on this server.');
    await limitByIp(ctx, 'register', 10);
    const passwordHash = await hashPassword(ctx.body.password);
    const user = await db().transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ name: ctx.body.name, email: ctx.body.email, passwordHash })
        .onConflictDoNothing()
        .returning({ id: users.id });
      if (!created)
        throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: `${ctx.body.name}’s workspace`.slice(0, 100) })
        .returning({ id: workspaces.id });
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: workspace!.id, userId: created.id, role: 'owner' });
      await audit(tx, { workspaceId: workspace!.id, actorId: created.id, action: 'workspace.created' });
      return created;
    });
    return Response.json(
      { ok: true },
      { status: 201, headers: { 'set-cookie': await createSession(user.id, ctx.request) } },
    );
  },
});

publicRoute('POST', '/auth/login', {
  body: z.strictObject({ email, password: z.string().min(1, 'Enter your password.').max(200) }),
  handler: async (ctx) => {
    await limitByIp(ctx, 'login', 30);
    // Tight per address and account, wider per account, so that a stranger cannot easily lock someone out.
    const account = sha256(ctx.body.email);
    await rateLimit(`login:${account}:${ctx.ip}`, 10, 15 * 60);
    await rateLimit(`login:${account}`, 100, 15 * 60);
    const [user] = await db().select().from(users).where(eq(users.email, ctx.body.email));
    if (!(await verifyPassword(ctx.body.password, user?.passwordHash ?? null)) || !user)
      throw new ApiError(401, 'BAD_CREDENTIALS', 'The email or password is not correct.');
    return Response.json(
      { ok: true },
      { headers: { 'set-cookie': await createSession(user.id, ctx.request) } },
    );
  },
});

publicRoute('POST', '/auth/logout', {
  handler: async (ctx) => {
    const session = await getSession(ctx.request);
    if (session) await db().delete(sessions).where(eq(sessions.id, session.sessionId));
    return Response.json({ ok: true }, { headers: { 'set-cookie': clearCookie() } });
  },
});

userRoute('GET', '/me', {
  handler: async ({ user }) => {
    const memberships = await db()
      .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, user.id))
      .orderBy(asc(workspaces.createdAt));
    return { user: { id: user.id, name: user.name, email: user.email }, workspaces: memberships };
  },
});

userRoute('PATCH', '/me', {
  body: z.strictObject({ name }),
  handler: async ({ user, body }) => {
    await db().update(users).set({ name: body.name, updatedAt: new Date() }).where(eq(users.id, user.id));
  },
});

async function confirmPassword(userId: string, given: string) {
  await rateLimit(`confirm:${userId}`, 10, 15 * 60);
  const [row] = await db().select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId));
  if (!row || !(await verifyPassword(given, row.hash)))
    throw new ApiError(400, 'BAD_PASSWORD', 'Your current password is not correct.', {
      fields: { currentPassword: 'Your current password is not correct.' },
    });
}

userRoute('POST', '/me/password', {
  body: z.strictObject({ currentPassword: z.string().max(200), newPassword: password }),
  handler: async ({ user, body }) => {
    await confirmPassword(user.id, body.currentPassword);
    const passwordHash = await hashPassword(body.newPassword);
    await db().transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, user.id));
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, user.sessionId)));
    });
  },
});

userRoute('GET', '/me/sessions', {
  handler: async ({ user }) => {
    const rows = await db()
      .select({
        id: sessions.id,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
    return { sessions: rows.map((s) => ({ ...s, current: s.id === user.sessionId })) };
  },
});

userRoute('DELETE', '/me/sessions/:id', {
  handler: async ({ user, params }) => {
    await db()
      .delete(sessions)
      .where(and(eq(sessions.id, params.id!), eq(sessions.userId, user.id)));
  },
});

userRoute('POST', '/me/delete', {
  body: z.strictObject({ currentPassword: z.string().max(200) }),
  handler: async ({ user, body }) => {
    await confirmPassword(user.id, body.currentPassword);
    await db().transaction(async (tx) => {
      const owned = await tx.execute<{ id: string; name: string; members: number; owners: number }>(sql`
        select w.id, w.name,
          (select count(*) from workspace_members m where m.workspace_id = w.id)::int as members,
          (select count(*) from workspace_members m where m.workspace_id = w.id and m.role = 'owner')::int as owners
        from workspaces w join workspace_members me on me.workspace_id = w.id
        where me.user_id = ${user.id} and me.role = 'owner'`);
      const blocked = owned.rows.find((w) => w.owners === 1 && w.members > 1);
      if (blocked)
        throw new ApiError(
          409,
          'LAST_OWNER',
          `Make someone else an owner of “${blocked.name}” first, or remove its other members.`,
        );
      for (const w of owned.rows)
        if (w.members === 1) await tx.delete(workspaces).where(eq(workspaces.id, w.id));
      await tx.delete(users).where(eq(users.id, user.id));
    });
    return Response.json({ ok: true }, { headers: { 'set-cookie': clearCookie() } });
  },
});

userRoute('POST', '/invitations/accept', {
  body: z.strictObject({ token: z.string().min(20).max(200) }),
  handler: async ({ user, body }) => {
    await rateLimit(`invite:${user.id}`, 20, 15 * 60);
    return db().transaction(async (tx) => {
      const [invite] = await tx
        .select()
        .from(workspaceInvitations)
        .where(
          and(
            eq(workspaceInvitations.tokenHash, sha256(body.token)),
            gt(workspaceInvitations.expiresAt, new Date()),
          ),
        )
        .for('update');
      if (!invite)
        throw new ApiError(
          404,
          'INVITE_INVALID',
          'This invitation has expired or was already used. Ask for a new one.',
        );
      if (invite.email !== user.email)
        throw new ApiError(
          403,
          'INVITE_OTHER_EMAIL',
          'This invitation was made for a different email address. Sign in with that account.',
        );
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role })
        .onConflictDoNothing();
      await tx.delete(workspaceInvitations).where(eq(workspaceInvitations.id, invite.id));
      await audit(tx, {
        workspaceId: invite.workspaceId,
        actorId: user.id,
        action: 'member.joined',
        targetId: user.id,
        detail: user.email,
      });
      return { workspaceId: invite.workspaceId };
    });
  },
});
