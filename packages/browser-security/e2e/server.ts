// Evidence server: serves the built evidence page with the header profile of
// src/headers.ts, one variant per path prefix, plus two loopback "video providers" on the next
// ports (one allow-listed in frame-src, one not) that count the requests they receive.
//
//   /nonce/            editor in the light DOM, style-src 'self' 'nonce-<per response>'
//   /shadow/           editor in a shadow root, style-src 'self'
//   /control/          editor in the light DOM, style-src 'self' (negative control: must break)
//   /inline-bootstrap/ like /nonce/ but the theme bootstrap is an inline script (must be blocked)
//   /late-bootstrap/   like /shadow/ but without the bootstrap script (flash control)
import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';

import {
  apiHeaders,
  assetHeaders,
  bootstrapScriptHeaders,
  documentHeaders,
  generateNonce,
} from '../src/headers.ts';

const PORT = Number(process.env['EVIDENCE_PORT'] ?? 4173);
const ROOT = new URL('../dist/app/', import.meta.url).pathname;
const PLACEHOLDER = '__CSP_NONCE__';
const VIDEO_ORIGIN = `http://localhost:${String(PORT + 1)}`;
const VARIANTS = ['nonce', 'shadow', 'control', 'inline-bootstrap', 'late-bootstrap'];
const BOOTSTRAP_TAG = /<script src="\/theme-init\.js"[^>]*><\/script>/;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
};
// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer,
): void {
  res.writeHead(status, headers);
  res.end(body);
}

function documentFor(variant: string, res: ServerResponse): void {
  let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const nonce = variant === 'nonce' || variant === 'inline-bootstrap' ? generateNonce() : undefined;
  html = html.replaceAll(PLACEHOLDER, nonce ?? '');
  if (variant === 'inline-bootstrap') {
    const script = readFileSync(join(ROOT, 'theme-init.js'), 'utf8');
    html = html.replace(BOOTSTRAP_TAG, () => `<script>${script}</script>`);
  }
  if (variant === 'late-bootstrap') html = html.replace(BOOTSTRAP_TAG, '');
  const headers = documentHeaders({
    ...(nonce === undefined ? {} : { styleNonce: nonce }),
    videoFrameOrigins: [VIDEO_ORIGIN],
    publicOrigin: `http://localhost:${String(PORT)}`,
    allowLoopbackHttp: true, // the stand-in provider runs on loopback http
  });
  send(res, 200, { ...headers, 'content-type': TYPES['.html'] ?? '' }, html);
}

function route(res: ServerResponse, pathname: string): void {
  const segments = pathname.split('/').filter(Boolean);
  const first = segments[0] ?? '';
  if (segments.length === 1 && VARIANTS.includes(first)) {
    documentFor(first, res);
    return;
  }
  if (pathname === '/no-csp') {
    // control for the outbound test: a page with no policy at all
    send(
      res,
      200,
      { 'content-type': TYPES['.html'] ?? '' },
      '<!doctype html><title>no policy</title><body>',
    );
    return;
  }
  if (pathname === '/config.json') {
    send(
      res,
      200,
      { ...apiHeaders(), 'content-type': TYPES['.json'] ?? '' },
      JSON.stringify({ videoFrameOrigins: [VIDEO_ORIGIN] }),
    );
    return;
  }
  if (pathname.startsWith('/media/')) {
    send(
      res,
      200,
      {
        'content-type': 'image/png',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
      },
      PNG,
    );
    return;
  }
  const file = normalize(pathname);
  const path = join(ROOT, file);
  if (
    !path.startsWith(ROOT) ||
    file === '/' ||
    !statSync(path, { throwIfNoEntry: false })?.isFile()
  ) {
    send(res, 404, { 'content-type': 'text/plain' }, 'not found');
    return;
  }
  const headers = file === '/theme-init.js' ? bootstrapScriptHeaders() : assetHeaders();
  const type = TYPES[extname(path)] ?? 'application/octet-stream';
  send(res, 200, { ...headers, 'content-type': type }, readFileSync(path));
}

/**
 * A video provider / attacker stand-in. Every request is logged by path; tests use a unique first
 * path segment (a "tag") so that parallel tests do not see each other's requests.
 */
function provider(port: number): Server {
  const seen: string[] = [];
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/__paths') {
      const prefix = `/${url.searchParams.get('tag') ?? ''}`;
      const rest = seen
        .filter((p) => p.startsWith(`${prefix}/`))
        .map((p) => p.slice(prefix.length));
      send(res, 200, { 'content-type': 'application/json' }, JSON.stringify(rest));
      return;
    }
    seen.push(url.pathname);
    send(
      res,
      200,
      { 'content-type': 'text/html' },
      `<!doctype html><p>provider ${String(port)}</p>`,
    );
  });
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    route(res, url.pathname);
  } catch (error) {
    send(res, 500, { 'content-type': 'text/plain' }, String(error));
  }
}).listen(PORT, 'localhost', () => {
  console.log(`evidence server on http://localhost:${String(PORT)}`);
});
provider(PORT + 1).listen(PORT + 1, 'localhost');
provider(PORT + 2).listen(PORT + 2, 'localhost');
