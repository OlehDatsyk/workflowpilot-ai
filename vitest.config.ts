import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    include: ['tests/{unit,integration}/**/*.test.ts'],
    globalSetup: 'tests/helpers/global-setup.ts',
    setupFiles: 'tests/helpers/setup.ts',
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // Every file has its own database, so files can run side by side.
    pool: 'forks',
    maxWorkers: 4,
  },
});
