import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { startLocalPostgres } from '../../scripts/local-postgres';
import { runMigrations } from '../../src/server/db/migrate';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
  }
}

/** Uses TEST_DATABASE_URL when set (CI), otherwise a temporary PostgreSQL. */
export default async function setup(project: TestProject) {
  let adminUrl = process.env.TEST_DATABASE_URL;
  let stop = async () => {};
  if (!adminUrl) {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'wfp-test-'));
    const local = await startLocalPostgres(path.join(directory, 'pg'), {
      password: 'test',
      persistent: false,
    });
    adminUrl = local.url('postgres');
    stop = async () => {
      await local.stop();
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    };
  }
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query('drop database if exists wfp_template');
  await admin.query('create database wfp_template');
  await admin.end();
  const template = new URL(adminUrl);
  template.pathname = '/wfp_template';
  await runMigrations(template.href);
  project.provide('adminUrl', adminUrl);
  return stop;
}
