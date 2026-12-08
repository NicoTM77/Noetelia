import { defineConfig } from 'vitest/config';

// Unit tests: no external services. Database tests are `*.integration.test.ts`
// (see vitest.integration.config.ts) and need a PostgreSQL 18 server.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.integration.test.ts'],
  },
});
