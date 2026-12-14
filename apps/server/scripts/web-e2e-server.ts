// Serves the built knowledge UI through the production wiring of apps/server (`buildApp` with the
// `web` option, i.e. `registerWebApp`), without a database. `apps/web` runs its browser tests
// against this process, so that every test sees exactly the headers, the nonce handling and the
// fail-closed `PUBLIC_ORIGIN` gate of the real server (card v0.2-11).
//
// Environment: PUBLIC_ORIGIN (required, passed unvalidated so that the gate itself is tested),
// VIDEO_FRAME_ORIGINS (comma separated, none by default), WEB_DIR (default `apps/web/dist`),
// WEB_E2E_PORT (default 4280). Responses to /api/** are not produced here: the browser tests
// install `page.route` handlers; a request that reaches this server answers the 404 problem.
//
// Not part of the image. Run with `node scripts/web-e2e-server.ts` after `pnpm --filter
// "@noetelia/server^..." run build` (the server imports its workspace packages from `dist/`).
import { fileURLToPath } from 'node:url';

import { buildApp } from '../src/app.ts';

const env = process.env;
const dir = env['WEB_DIR'] ?? fileURLToPath(new URL('../../web/dist/', import.meta.url));
const port = Number(env['WEB_E2E_PORT'] ?? 4280);
const videoFrameOrigins = (env['VIDEO_FRAME_ORIGINS'] ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter((origin) => origin !== '');

try {
  const app = buildApp({
    readiness: () =>
      Promise.resolve({ status: 'ready', checks: { database: 'ok', migrations: 'current' } }),
    web: {
      dir,
      publicOrigin: env['PUBLIC_ORIGIN'],
      videoFrameOrigins,
      allowLoopbackHttp: true, // the tests run on loopback http
    },
  });
  await app.listen({ host: 'localhost', port });
  console.log(`web test server on http://localhost:${String(port)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
