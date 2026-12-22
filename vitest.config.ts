import { defineConfig } from 'vitest/config';

const shared = { pool: 'forks', testTimeout: 20000, env: { NODE_NO_WARNINGS: '1' } } as const;
const timed = ['packages/core/test/scale.test.ts'];

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: 'tests', include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}'], exclude: ['**/node_modules/**', ...timed], sequence: { groupOrder: 0 } } },
      // Files that measure time run after everything else, so they measure the product and not the other tests.
      { test: { ...shared, name: 'timed', include: timed, sequence: { groupOrder: 1 } } },
    ],
  },
});
