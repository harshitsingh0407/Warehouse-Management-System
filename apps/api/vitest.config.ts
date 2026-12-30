import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Use @wms/shared's TypeScript source in tests (no build needed).
    conditions: ['development'],
  },
  ssr: {
    resolve: { conditions: ['development'] },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
    // Once per run: wipe + migrate the test database (if configured).
    globalSetup: ['src/test/global-setup.ts'],
    // DB integration tests share one database: run files one at a time.
    fileParallelism: false,
  },
});
