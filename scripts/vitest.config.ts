import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    // Browser launches in beforeAll hooks are slow when many test files run at once.
    hookTimeout: 30_000,
    // Each file drives real Chromium; capping parallel files keeps them from starving each other.
    maxWorkers: 4,
  },
});
