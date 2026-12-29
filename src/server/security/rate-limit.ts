import { sql } from 'drizzle-orm';
import { db } from '../db';
import { ApiError } from '../api/errors';

/** Fixed-window counter in PostgreSQL, shared by every web instance. */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<void> {
  const result = await db().execute<{ count: number; retry: number }>(sql`
    insert into rate_limits (key, count, expires_at)
    values (${key}, 1, now() + make_interval(secs => ${windowSeconds}))
    on conflict (key) do update set
      count = case when rate_limits.expires_at <= now() then 1 else rate_limits.count + 1 end,
      expires_at = case when rate_limits.expires_at <= now()
        then now() + make_interval(secs => ${windowSeconds}) else rate_limits.expires_at end
    returning count, greatest(1, ceil(extract(epoch from expires_at - now())))::int as retry`);
  const row = result.rows[0]!;
  if (row.count > limit)
    throw new ApiError(429, 'RATE_LIMITED', `Too many requests. Try again in ${row.retry} seconds.`, {
      retryAfter: row.retry,
    });
}
