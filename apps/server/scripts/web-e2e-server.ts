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
  // The real-network upload regression (apps/web/e2e/upload-network.spec.ts): a raw
  // POST /api/v1/media that reads the whole body at once and answers 201 after a delay, so that a
  // browser's own XHR event order (Firefox fires `upload.load` only with the response) is the one
  // under test. A Playwright `route` cannot do this: it never fires the XHR upload events.
  // `GET /__e2e/upload-delay/<seconds>` selects the delay. Test server only, never in the image.
  let uploadDelayS = 0;
  app.addHook('onRequest', (request, reply, done) => {
    const prefix = '/__e2e/upload-delay/';
    if (request.url.startsWith(prefix)) {
      uploadDelayS = Number(request.url.slice(prefix.length));
      void reply.send({ delay_s: uploadDelayS });
      return;
    }
    if (request.method === 'POST' && request.url === '/api/v1/media') {
      reply.hijack();
      const answer = (): void => {
        reply.raw.writeHead(201, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({ id: '0198a000-0000-7000-8000-0000000000e3', media_type: 'image/png' }),
        );
      };
      request.raw.on('end', () => setTimeout(answer, uploadDelayS * 1000));
      request.raw.resume();
      return;
    }
    done();
  });
  await app.listen({ host: 'localhost', port });
  console.log(`web test server on http://localhost:${String(port)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
