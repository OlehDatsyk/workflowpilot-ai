import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../../src/server/db/migrate';
import { startLocalPostgres } from '../../scripts/local-postgres';

if (!existsSync('dist/main.js') || !existsSync('.next/BUILD_ID')) {
  console.error('Run "npm run build" before the end-to-end tests.');
  process.exit(1);
}
let url = process.env.E2E_DATABASE_URL;
let stopDatabase = async () => {};
if (!url) {
  const local = await startLocalPostgres(path.join(mkdtempSync(path.join(os.tmpdir(), 'wfp-e2e-')), 'pg'), {
    password: 'test',
    persistent: false,
  });
  url = local.url('postgres');
  stopDatabase = local.stop;
}
await runMigrations(url);
const env = {
  ...process.env,
  NODE_ENV: 'production' as const,
  DATABASE_URL: url,
  APP_URL: 'http://localhost:3100',
  ENCRYPTION_KEY: randomBytes(32).toString('base64'),
};
const children = [
  spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', '3100'], {
    stdio: 'inherit',
    env,
  }),
  spawn(process.execPath, ['dist/main.js'], { stdio: 'ignore', env }),
];
const stop = async () => {
  children.forEach((c) => c.kill());
  await stopDatabase();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
