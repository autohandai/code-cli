import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

process.env.AUTOHAND_DISABLE_SQUAD = '1';

const workerCount = process.env.AUTOHAND_TUISTORY_WORKERS === '2' ? 2 : 1;
const distEntry = path.resolve(import.meta.dirname, 'dist/index.js');

if (!existsSync(distEntry)) {
  throw new Error(
    'Tuistory tests require the built CLI at dist/index.js. Run `bun run build` before `bun run test:tuistory`.'
  );
}

export default defineConfig({
  cacheDir: '.vitest-tuistory',
  test: {
    clearMocks: false,
    include: ['tests/tuistory/**/*.tuistory.test.ts'],
    exclude: ['tests/tuistory/migration-discovery.tuistory.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    maxConcurrency: 1,
    pool: 'forks',
    minWorkers: workerCount,
    maxWorkers: workerCount,
    fileParallelism: workerCount > 1,
    sequence: {
      concurrent: false,
    },
  },
  poolOptions: {
    forks: {
      singleFork: workerCount === 1,
      execArgv: ['--max-old-space-size=4096'],
    },
  },
});
