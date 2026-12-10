import { defineConfig } from 'vitest/config';

// Integration tests against a real PostgreSQL 18 (TEST_DATABASE_URL, see src/test/database.ts).
// Files run one after another; each test works in its own freshly created database.
export default defineConfig({
  test: {
    include: ['src/**/*.integration.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
