import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** Applies pending migrations. An advisory lock makes concurrent starts safe. */
export async function runMigrations(connectionString: string, ssl = false) {
  const client = new pg.Client({ connectionString, ssl: ssl ? { rejectUnauthorized: true } : undefined });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(727274001)');
    await migrate(drizzle(client), { migrationsFolder: path.resolve(process.cwd(), 'drizzle') });
  } finally {
    await client.end(); // also releases the lock
  }
}
