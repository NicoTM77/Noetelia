import { defineConfig } from '@playwright/test';

const PORT = Number(process.env['WEB_E2E_PORT'] ?? 4280);
const ORIGIN = `http://localhost:${String(PORT)}`;

// The supported browser matrix (docs/SECURITY.md §4.3.6): the three engines Playwright ships,
// Chromium (Chrome/Edge), Firefox and WebKit (Safari). The application is served by
// the production wiring of apps/server (scripts/web-e2e-server.ts: buildApp with the web option),
// so every test runs under the enforced CSP and the fail-closed PUBLIC_ORIGIN gate.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  // One retry in CI only, for the Firefox content-process crashes under axe (see e2e/helpers.ts):
  // a test that passes on retry is reported as flaky in the run summary, never silently green.
  retries: process.env['CI'] === undefined ? 0 : 1,
  timeout: 45_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/report.json' }]],
  use: { baseURL: ORIGIN, colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    // The server imports its workspace packages from their built output.
    command:
      'pnpm --filter "@noetelia/server^..." run build && pnpm exec vite build && node ../server/scripts/web-e2e-server.ts',
    url: `${ORIGIN}/library`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PUBLIC_ORIGIN: ORIGIN, WEB_E2E_PORT: String(PORT) },
  },
});
