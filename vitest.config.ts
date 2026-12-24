import { pathToFileURL } from 'node:url';
import { defineConfig } from 'vitest/config';

const noNetwork = 'tests/setup/no-network.mjs';
const shared = { pool: 'forks', setupFiles: [noNetwork], testTimeout: 20000, env: { NODE_NO_WARNINGS: '1', SYNAPTOME_RANKER: 'off', NODE_OPTIONS: `--import=${pathToFileURL(noNetwork).href}` } } as const;
const timed = ['packages/core/test/scale.test.ts', 'packages/router/test/scale.test.ts', 'packages/security/test/speed.test.ts'];

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: 'tests', include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}'], exclude: ['**/node_modules/**', ...timed], sequence: { groupOrder: 0 } } },
      { test: { ...shared, name: 'timed', include: timed, sequence: { groupOrder: 1 } } },
    ],
  },
});
