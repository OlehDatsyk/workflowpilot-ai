import { closeDb } from '@/server/db';
import { log } from '@/server/log';
import { Worker } from './worker';

const worker = new Worker();
worker.start();

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await worker.stop().catch((error) => log.error('Worker did not stop cleanly', error));
  await closeDb();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// The local launcher is gone, for example because it was killed.
process.on('disconnect', shutdown);
process.on('unhandledRejection', (error) => {
  log.error('Unhandled rejection', error);
  process.exitCode = 1;
  void shutdown();
});
