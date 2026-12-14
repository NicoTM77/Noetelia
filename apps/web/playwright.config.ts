import { defineConfig } from '@playwright/test';

const PORT = Number(process.env['WEB_E2E_PORT'] ?? 4280);
const ORIGIN = `http://localhost:${String(PORT)}`;

// The supported browser matrix (docs/SECURITY.md §4.3.6): the three engines Playwright ships,
// Chromium (Chrome/Edge), Firefox and WebKit (Safari). The application is served by
// e2e/server.ts with the production header profile, so every test runs under the enforced CSP.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  retries: 0,
  timeout: 45_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/report.json' }]],
  use: { baseURL: ORIGIN, colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'pnpm exec vite build && node e2e/server.ts',
    url: `${ORIGIN}/library`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PUBLIC_ORIGIN: ORIGIN, WEB_E2E_PORT: String(PORT) },
  },
});
