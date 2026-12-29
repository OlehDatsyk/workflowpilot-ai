/**
 * Starts everything on this computer: database, migrations, web server and worker.
 *   npm run app   production build, for trying the product
 *   npm run dev   reloads when files change
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { runMigrations } from '../src/server/db/migrate';
import { startLocalPostgres } from './local-postgres';

const dev = process.argv.includes('--dev');
const secret = () => randomBytes(32).toString('base64url');

if (!existsSync('.env')) {
  writeFileSync(
    '.env',
    [
      '# Created by "npm run app" for this computer only. Do not commit or share.',
      `ENCRYPTION_KEY=${secret()}`,
      'APP_URL=http://localhost:3000',
      '# Leave DATABASE_URL out to use the built-in local database.',
      `LOCAL_DATABASE_PASSWORD=${secret()}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  console.log('Created .env with new random secrets.');
}
process.loadEnvFile('.env');

const appUrl = new URL(process.env.APP_URL || 'http://localhost:3000');
const port = process.env.PORT || appUrl.port || '3000';
const portTaken = await new Promise<boolean>((resolve) => {
  const socket = createConnection({ port: Number(port), host: 'localhost' });
  socket.once('connect', () => (socket.destroy(), resolve(true)));
  socket.once('error', () => resolve(false));
});
if (portTaken) {
  console.error(
    `Port ${port} is already in use. Close the program that uses it, or change APP_URL in .env to another port.`,
  );
  process.exit(1);
}

let stopDatabase = async () => {};
if (!process.env.DATABASE_URL) {
  // Outside the project folder, because sync tools such as OneDrive damage live database files.
  const home = path.join(os.homedir(), '.workflowpilot-ai');
  mkdirSync(home, { recursive: true });
  const password = process.env.LOCAL_DATABASE_PASSWORD;
  if (!password) {
    console.error('Set DATABASE_URL or LOCAL_DATABASE_PASSWORD in .env.');
    process.exit(1);
  }
  console.log('Starting the local database…');
  const local = await startLocalPostgres(path.join(home, 'pgdata'), { password, persistent: true });
  stopDatabase = local.stop;
  const admin = new pg.Client({ connectionString: local.url('postgres') });
  try {
    await admin.connect();
  } catch {
    console.error(
      `The local database rejected the password in .env. Restore the previous .env, or move ${home} away to start with an empty database.`,
    );
    await stopDatabase();
    process.exit(1);
  }
  const exists = await admin.query(`select 1 from pg_database where datname = 'workflowpilot'`);
  if (!exists.rowCount) await admin.query('create database workflowpilot');
  await admin.end();
  process.env.DATABASE_URL = local.url('workflowpilot');
}
try {
  await runMigrations(process.env.DATABASE_URL, process.env.DATABASE_SSL === 'true');
} catch (error) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error('The database could not be updated:', cause instanceof Error ? cause.message : cause);
  await stopDatabase();
  process.exit(1);
}

const node = process.execPath;
const next = path.resolve('node_modules/next/dist/bin/next');
if (!dev) {
  const marker = '.next/local-build';
  // Rebuild when any source file is newer than the last build.
  const sources = [
    'package-lock.json',
    'next.config.ts',
    ...readdirSync('src', { recursive: true, encoding: 'utf8' }).map((f) => path.join('src', f)),
  ];
  const built =
    existsSync(marker) &&
    existsSync('dist/main.js') &&
    sources.every((f) => statSync(f).mtimeMs <= statSync(marker).mtimeMs);
  if (!built || process.argv.includes('--rebuild')) {
    console.log('Building the app. This takes a minute the first time…');
    const result = spawnSync('npm run build', {
      stdio: 'inherit',
      shell: true,
      env: { ...process.env, NODE_ENV: 'production' },
    });
    if (result.status !== 0) {
      await stopDatabase();
      process.exit(1);
    }
    writeFileSync(marker, '');
  }
}

let stopping = false;
const childEnv = { ...process.env, NODE_ENV: dev ? 'development' : 'production' } as NodeJS.ProcessEnv;
const children: ChildProcess[] = [
  spawn(node, [next, dev ? 'dev' : 'start', '-p', port, '-H', 'localhost'], {
    stdio: 'inherit',
    env: childEnv,
  }),
  dev
    ? spawn(node, [path.resolve('node_modules/tsx/dist/cli.mjs'), 'watch', 'src/worker/main.ts'], {
        stdio: 'inherit',
        env: childEnv,
      })
    : spawn(node, ['--enable-source-maps', 'dist/main.js'], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        env: childEnv,
      }),
];
console.log(`\nWorkflowPilot AI is starting at ${appUrl.origin}\nPress Ctrl+C to stop.\n`);

if (process.argv.includes('--open')) {
  // Waits until the page can be loaded, then opens it in the default browser.
  void (async () => {
    for (let i = 0; i < 60 && !stopping; i++) {
      const ready = await fetch(`${appUrl.origin}/api/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (ready) {
        const [command, ...args] =
          process.platform === 'win32'
            ? ['explorer.exe', appUrl.origin]
            : [process.platform === 'darwin' ? 'open' : 'xdg-open', appUrl.origin];
        spawn(command!, args, { stdio: 'ignore', detached: true })
          .on('error', () => {})
          .unref();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
}

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => (child.kill('SIGKILL'), resolve()), 20_000).unref();
        }),
    ),
  );
  await stopDatabase();
  process.exit(code);
}
for (const child of children) child.once('exit', (code) => void stop(code ?? 0));
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));
process.on('SIGHUP', () => void stop(0)); // the window was closed
