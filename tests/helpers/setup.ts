import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, inject } from 'vitest';

const name = `wfp_test_${randomBytes(6).toString('hex')}`;
const url = new URL(inject('adminUrl'));
url.pathname = `/${name}`;
Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_URL: 'http://localhost:3000',
  DATABASE_URL: url.href,
  ENCRYPTION_KEY: 'test-only-encryption-key-not-a-secret',
  WORKSPACE_CONCURRENCY: '3',
  // The mock server used by the tests. Nothing else on this machine can be reached.
  HTTP_ALLOWED_PRIVATE_HOSTS:
    '127.0.0.1:4871,127.0.0.1:4872,127.0.0.1:4873,127.0.0.1:4874,127.0.0.1:4875,127.0.0.1:4876',
});

async function admin(query: string) {
  const client = new pg.Client({ connectionString: inject('adminUrl') });
  await client.connect();
  // Copying a template fails while another copy is being made, so copies wait for each other.
  await client.query('select pg_advisory_lock(42)');
  await client.query(query);
  await client.end();
}
beforeAll(() => admin(`create database ${name} template wfp_template`));
afterAll(async () => {
  const { closeDb } = await import('@/server/db');
  await closeDb();
  await admin(`drop database if exists ${name} with (force)`);
});
