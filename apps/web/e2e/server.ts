// Serves the built single-page application with the production header profile of
// packages/browser-security (docs/SECURITY.md §4.3, D-084), so that every browser test runs under
// the enforced policy: a fresh nonce per document response replaces the Vite placeholder, assets
// carry `assetHeaders()`, `/theme-init.js` is the blocking, nonce-less bootstrap script.
//
// Fail closed (card v0.2-11, D-084): the process refuses to start without a valid PUBLIC_ORIGIN,
// because the own-origin refusal of the video frame allow-list cannot be evaluated without it. The
// provider list comes from VIDEO_FRAME_ORIGINS (comma separated, none by default).
//
// Responses to /api/** are not produced here: the browser tests install `page.route` handlers
// (e2e/api.ts); a request that reaches this server answers 502 so that a missing handler is loud.
import { readFileSync, statSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';

import {
  apiHeaders,
  assertPublicOrigin,
  assetHeaders,
  bootstrapScriptHeaders,
  documentHeaders,
  generateNonce,
} from '../../../packages/browser-security/src/headers.ts';

const PLACEHOLDER = '__CSP_NONCE__';
const ROOT = new URL('../dist/', import.meta.url).pathname;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
};

/** The one place that turns configuration into the document headers (fail closed). */
export function documentHeadersFor(config: {
  publicOrigin: string | undefined;
  videoFrameOrigins: readonly string[];
  nonce: string;
}): Record<string, string> {
  // Missing, empty or malformed: the document is not served (and the process does not start).
  const publicOrigin = assertPublicOrigin(config.publicOrigin);
  return documentHeaders({
    styleNonce: config.nonce,
    videoFrameOrigins: config.videoFrameOrigins,
    publicOrigin,
    allowLoopbackHttp: true, // the tests run on loopback http
  });
}

function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer,
): void {
  res.writeHead(status, headers);
  res.end(body);
}

export function startServer(env: NodeJS.ProcessEnv, port: number) {
  const publicOrigin = env['PUBLIC_ORIGIN'];
  const videoFrameOrigins = (env['VIDEO_FRAME_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin !== '');
  // Validate once at start: a bad configuration must stop the process, not the first request.
  documentHeadersFor({ publicOrigin, videoFrameOrigins, nonce: generateNonce() });

  return createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    try {
      if (pathname.startsWith('/api/')) {
        send(
          res,
          502,
          { ...apiHeaders(), 'content-type': 'text/plain' },
          'no API in the test server',
        );
        return;
      }
      const file = normalize(pathname);
      const path = join(ROOT, file);
      const isFile =
        path.startsWith(ROOT) &&
        file !== '/' &&
        statSync(path, { throwIfNoEntry: false })?.isFile() === true;
      if (isFile) {
        const headers = file === '/theme-init.js' ? bootstrapScriptHeaders() : assetHeaders();
        send(
          res,
          200,
          { ...headers, 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' },
          readFileSync(path),
        );
        return;
      }
      if (/\.[a-z0-9]+$/i.test(pathname)) {
        send(res, 404, { 'content-type': 'text/plain' }, 'not found');
        return;
      }
      // every other path is a client route: the application document
      const nonce = generateNonce();
      const html = readFileSync(join(ROOT, 'index.html'), 'utf8').replaceAll(PLACEHOLDER, nonce);
      send(
        res,
        200,
        {
          ...documentHeadersFor({ publicOrigin, videoFrameOrigins, nonce }),
          'content-type': TYPES['.html'] ?? '',
        },
        html,
      );
    } catch (error) {
      send(res, 500, { 'content-type': 'text/plain' }, String(error));
    }
  }).listen(port, 'localhost', () => {
    console.log(`web test server on http://localhost:${String(port)}`);
  });
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try {
    startServer(process.env, Number(process.env['WEB_E2E_PORT'] ?? 4280));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
