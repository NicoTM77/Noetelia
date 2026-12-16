import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, posix, sep } from 'node:path';

import {
  assertPublicOrigin,
  assetHeaders,
  bootstrapScriptHeaders,
  documentHeaders,
  generateNonce,
} from '@noetelia/browser-security';

import type { Logger } from 'pino';

import type { App } from '../app.ts';
import type { WebConfig } from '../config.ts';

/**
 * Serves the built knowledge UI (`apps/web`, D-041): the single-page application's document, its
 * content-hashed assets and the theme bootstrap script, same origin as the REST API (UX_REQUIREMENTS
 * §1). The header profile is the one of `@noetelia/browser-security` (docs/SECURITY.md §4.3.2,
 * D-084): the application sets every header itself, the document carries a fresh style nonce per
 * response and is never cached.
 *
 * Fail closed (card v0.2-11, v0.2-1 review): registering the UI throws, so the process does not
 * start, when `publicOrigin` is missing or malformed, and when a video frame origin is the
 * application's own origin (the frame's sandbox would then let it remove itself).
 */

/** The placeholder Vite writes for the CSP nonce (`apps/web/vite.config.ts`). */
export const NONCE_PLACEHOLDER = '__CSP_NONCE__';

export interface WebAppOptions {
  /** Directory of the built UI (`apps/web/dist`); must contain `index.html`. */
  readonly dir: string;
  /**
   * The application's own origin (`PUBLIC_ORIGIN`). Not defaulted: a missing value stops the
   * process. The production wiring passes the validated value of the server configuration.
   */
  readonly publicOrigin: string | undefined;
  /** Origins of the click-to-load video providers (D-016); none by default. */
  readonly videoFrameOrigins?: readonly string[];
  /** Accept loopback `http` provider origins. Tests only; never set in production. */
  readonly allowLoopbackHttp?: boolean;
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

/** Paths owned by other parts of the server; the single-page fallback never answers for them. */
const RESERVED_PREFIXES = ['/api/', '/health/', '/auth/', '/mcp'] as const;

interface StaticFile {
  readonly body: Buffer;
  readonly type: string;
  readonly headers: Readonly<Record<string, string>>;
}

function listFiles(root: string, prefix = ''): string[] {
  const names: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = join(prefix, entry.name);
    if (entry.isDirectory()) names.push(...listFiles(root, relative));
    else if (entry.isFile()) names.push(relative);
  }
  return names;
}

/** Every file of the build, read once: a request can only name a file that was listed here. */
function loadFiles(dir: string): Map<string, StaticFile> {
  const files = new Map<string, StaticFile>();
  for (const name of listFiles(dir)) {
    const url = `/${name.split(sep).join(posix.sep)}`;
    if (url === '/index.html') continue; // the document is a template, see below
    const headers = url.startsWith('/assets/') ? assetHeaders() : bootstrapScriptHeaders();
    files.set(url, {
      body: readFileSync(join(dir, name)),
      type: TYPES[extname(name)] ?? 'application/octet-stream',
      headers,
    });
  }
  return files;
}

/** The one place that turns configuration into the document headers (fail closed). */
export function documentHeadersFor(
  options: Pick<WebAppOptions, 'publicOrigin' | 'videoFrameOrigins' | 'allowLoopbackHttp'>,
  nonce: string,
): Record<string, string> {
  // Missing, empty or malformed: no document is served and the process does not start.
  const publicOrigin = assertPublicOrigin(options.publicOrigin);
  return documentHeaders({
    styleNonce: nonce,
    videoFrameOrigins: options.videoFrameOrigins ?? [],
    publicOrigin,
    allowLoopbackHttp: options.allowLoopbackHttp === true,
  });
}

export function registerWebApp(app: App, options: WebAppOptions): void {
  // Validate once at start: a bad configuration must stop the process, not the first request.
  documentHeadersFor(options, generateNonce());

  if (statSync(options.dir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new Error(`The web UI directory does not exist: ${options.dir}`);
  }
  let template: string;
  try {
    template = readFileSync(join(options.dir, 'index.html'), 'utf8');
  } catch {
    throw new Error(`The web UI is not built: ${join(options.dir, 'index.html')} is missing`);
  }
  // Without the placeholder the editor's style element would be refused by the policy.
  if (!template.includes(NONCE_PLACEHOLDER)) {
    throw new Error(
      `The web UI build does not carry the CSP nonce placeholder ${NONCE_PLACEHOLDER}`,
    );
  }
  const files = loadFiles(options.dir);

  app.get('/*', (request, reply) => {
    const pathname = request.url.split('?')[0] ?? '/';
    if (RESERVED_PREFIXES.some((prefix) => pathname.startsWith(prefix) || pathname === prefix)) {
      reply.callNotFound();
      return reply;
    }
    const file = files.get(pathname);
    if (file !== undefined) {
      return reply.headers(file.headers).type(file.type).send(file.body);
    }
    // A path with a file extension, and everything under the asset directory, names a file and
    // never a client route.
    if (pathname.startsWith('/assets/') || /\.[a-z0-9]+$/iu.test(pathname)) {
      reply.callNotFound();
      return reply;
    }
    const nonce = generateNonce();
    return reply
      .headers(documentHeadersFor(options, nonce))
      .type(TYPES['.html'] ?? 'text/html')
      .send(template.replaceAll(NONCE_PLACEHOLDER, nonce));
  });
}

/**
 * The web UI options of a running server, or `undefined` when none is configured or the optional
 * image default is absent (an API-only source checkout). `PUBLIC_ORIGIN` comes from the validated
 * authentication settings, the provider origins from the video host allow-list (D-016). A
 * `WEB_DIR` that does not hold a build is an error, not a silent API-only server.
 */
export function webAppOptions(
  config: { readonly web?: WebConfig; readonly auth: { readonly publicOrigin: string } },
  videoHosts: readonly string[],
  logger: Pick<Logger, 'warn'>,
): WebAppOptions | undefined {
  if (config.web === undefined) return undefined;
  const { dir, required } = config.web;
  if (!required && statSync(join(dir, 'index.html'), { throwIfNoEntry: false }) === undefined) {
    logger.warn({ dir }, 'no built web UI found: serving the API only (set WEB_DIR to serve it)');
    return undefined;
  }
  return {
    dir,
    publicOrigin: config.auth.publicOrigin,
    videoFrameOrigins: videoHosts.map((host) => `https://${host}`),
  };
}
