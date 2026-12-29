/** Administrator tool: npm run user:reset-password -- person@example.com */
import { eq } from 'drizzle-orm';
import { closeDb, db } from '@/server/db';
import { sessions, users } from '@/server/db/schema';
import { hashPassword, randomToken } from '@/server/security/crypto';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run user:reset-password -- person@example.com');
  process.exit(1);
}
const password = randomToken(15);
const [user] = await db()
  .update(users)
  .set({ passwordHash: await hashPassword(password), updatedAt: new Date() })
  .where(eq(users.email, email))
  .returning({ id: users.id });
if (user) {
  await db().delete(sessions).where(eq(sessions.userId, user.id));
  console.log(
    `Temporary password for ${email}: ${password}\nAll sessions were signed out. Change it under Account after signing in.`,
  );
} else {
  console.error('No account uses this email address.');
  process.exitCode = 1;
}
await closeDb();
