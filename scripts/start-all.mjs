/** Runs the web server and the worker in one container, for hosts with a single service. */
import { spawn } from 'node:child_process';

const children = [
  spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '0.0.0.0'], {
    stdio: 'inherit',
  }),
  spawn(process.execPath, ['--enable-source-maps', 'dist/main.js'], { stdio: 'inherit' }),
];
let code = 0;
const stop = () => children.forEach((child) => child.exitCode === null && child.kill('SIGTERM'));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
// If one stops, stop the other as well, so that the host restarts both.
for (const child of children)
  child.once('exit', (exit) => {
    code ||= exit ?? 0;
    stop();
    if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) process.exit(code);
  });
