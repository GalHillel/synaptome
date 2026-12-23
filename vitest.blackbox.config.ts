import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/blackbox/**/*.test.ts'],
    globalSetup: ['tests/blackbox/global-setup.ts'],
    pool: 'forks',
    testTimeout: 90_000,
    hookTimeout: 180_000,
    env: { NODE_NO_WARNINGS: '1' },
  },
});
