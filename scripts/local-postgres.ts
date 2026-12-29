import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** Starts a private PostgreSQL that only listens on this computer. For development and tests. */
export async function startLocalPostgres(
  directory: string,
  options: { password: string; persistent: boolean },
) {
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: directory,
    user: 'postgres',
    password: options.password,
    port,
    persistent: options.persistent,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    // Without separate I/O processes: they can outlive a killed server on Windows and keep its files locked.
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'io_method=sync'],
    onLog: () => {},
    onError: () => {},
  });
  if (!existsSync(`${directory}/PG_VERSION`)) await server.initialise();
  await server.start();
  return {
    url: (database: string) => `postgres://postgres:${options.password}@127.0.0.1:${port}/${database}`,
    stop: () => server.stop(),
  };
}
