import { and, eq, gt } from 'drizzle-orm';
import { db } from '../db';
import { sessions, users } from '../db/schema';
import { env } from '../env';
import { randomToken, sha256 } from '../security/crypto';

const MAX_AGE_SECONDS = 14 * 24 * 60 * 60;
export type SessionUser = { id: string; email: string; name: string; sessionId: string };

/** The __Host- prefix makes browsers reject the cookie unless it is Secure and host-only. */
export const cookieName = () => (env().secureCookies ? '__Host-wfp_session' : 'wfp_session');

const cookie = (value: string, maxAge: number) =>
  `${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env().secureCookies ? '; Secure' : ''}`;

export async function createSession(userId: string, request: Request): Promise<string> {
  const token = randomToken();
  await db()
    .insert(sessions)
    .values({
      userId,
      // Only a hash is stored: a leaked database does not contain usable sessions.
      tokenHash: sha256(token),
      userAgent: request.headers.get('user-agent')?.slice(0, 300),
      expiresAt: new Date(Date.now() + MAX_AGE_SECONDS * 1000),
    });
  return cookie(token, MAX_AGE_SECONDS);
}
export const clearCookie = () => cookie('', 0);

export async function sessionFromToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 200) return null;
  const [row] = await db()
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
  if (!row) return null;
  if (Date.now() - row.lastSeenAt.getTime() > 5 * 60_000)
    await db().update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.sessionId));
  return { id: row.id, email: row.email, name: row.name, sessionId: row.sessionId };
}

export function getSession(request: Request): Promise<SessionUser | null> {
  const name = cookieName();
  const token = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  return sessionFromToken(token);
}
