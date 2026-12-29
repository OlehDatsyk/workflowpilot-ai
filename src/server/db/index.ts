import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { env } from '../env';
import { log } from '../log';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Either the pool or an open transaction. */
export type Conn = Db | Tx;

// Kept on globalThis so that hot reloading in development does not leak pools.
const store = globalThis as unknown as { __wfpPool?: pg.Pool; __wfpDb?: Db };

export function pool(): pg.Pool {
  if (!store.__wfpPool) {
    const e = env();
    store.__wfpPool = new pg.Pool({
      connectionString: e.databaseUrl,
      ssl: e.databaseSsl ? { rejectUnauthorized: true } : undefined,
      max: e.databasePoolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 30_000,
      application_name: 'workflowpilot',
    });
    store.__wfpPool.on('error', (error) => log.error('Idle database connection failed', error));
  }
  return store.__wfpPool;
}

export function db(): Db {
  return (store.__wfpDb ??= drizzle(pool(), { schema }));
}

export async function closeDb() {
  await store.__wfpPool?.end();
  store.__wfpPool = undefined;
  store.__wfpDb = undefined;
}
