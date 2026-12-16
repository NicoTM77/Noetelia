import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.ts';
import type { ReadinessProbe } from '../health.ts';

import { NONCE_PLACEHOLDER, registerWebApp, webAppOptions, type WebAppOptions } from './app.ts';

// The production wiring of the knowledge UI (card v0.2-11): the real `buildApp`, the real
// `registerWebApp`, a fixture that has the shape of a Vite build (`apps/web/vite.config.ts`).

const ORIGIN = 'https://noetelia.example.org';
const ready: ReadinessProbe = () =>
  Promise.resolve({ status: 'ready', checks: { database: 'ok', migrations: 'current' } });

let root: string;
let dir: string;

const INDEX = `<!doctype html>
<html lang="en">
  <head>
    <meta property="csp-nonce" nonce="${NONCE_PLACEHOLDER}" />
    <script src="/theme-init.js"></script>
    <script type="module" crossorigin src="/assets/index-AbC123.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-AbC123.css" nonce="${NONCE_PLACEHOLDER}" />
  </head>
  <body><div id="root"></div></body>
</html>
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'noetelia-web-'));
  dir = join(root, 'dist');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), INDEX);
  writeFileSync(join(dir, 'theme-init.js'), '/* theme bootstrap */');
  writeFileSync(join(dir, 'assets', 'index-AbC123.js'), 'console.log(1);');
  writeFileSync(join(dir, 'assets', 'index-AbC123.css'), 'body{margin:0}');
  writeFileSync(join(dir, 'assets', 'KaTeX_Main-Regular-xyz.woff2'), 'font');
  writeFileSync(join(root, 'secret.txt'), 'outside of the build directory');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function appWith(web: Partial<WebAppOptions> = {}) {
  const app = buildApp({ readiness: ready, web: { dir, publicOrigin: ORIGIN, ...web } });
  // a specific route must keep winning over the single-page fallback
  return app;
}

function nonceOf(csp: string | undefined): string | undefined {
  return /style-src 'self' 'nonce-([A-Za-z0-9+/=]+)'/u.exec(csp ?? '')?.[1];
}

describe('the application document', () => {
  it('is served for client routes with the production profile and a fresh nonce each time', async () => {
    const app = appWith();
    const first = await app.inject({ method: 'GET', url: '/library' });
    const second = await app.inject({ method: 'GET', url: '/articles/0c8fd0a4?tab=history' });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['referrer-policy']).toBe('no-referrer');
    expect(first.headers['cross-origin-opener-policy']).toBe('same-origin');

    const csp = String(first.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-|data:|blob:/u);
    // the nonce is a style nonce only, never a script nonce
    expect(csp.split(';').find((d) => d.includes('script-src'))).not.toContain('nonce');

    const nonce = nonceOf(csp);
    expect(nonce).toBeTruthy();
    expect(nonceOf(String(second.headers['content-security-policy']))).not.toBe(nonce);
    // every placeholder of the document is replaced by that response's nonce
    expect(first.body).not.toContain(NONCE_PLACEHOLDER);
    expect(first.body.split(`nonce="${nonce ?? ''}"`)).toHaveLength(3); // exactly two literal matches
    await app.close();
  });

  it('puts a nonce with Base64 punctuation into the header and both attributes verbatim', async () => {
    // 0xfb 0xef 0xbe encodes to "++++" and 0xff 0xff 0xff to "////": the nonce is valid Base64
    // whose punctuation a pattern built from it would read as operators.
    const bytes = [
      0xfb, 0xef, 0xbe, 0xff, 0xff, 0xff, 0xfb, 0xef, 0xbe, 0x01, 0x02, 0x03, 0xfb, 0xef, 0xbe,
      0xfe,
    ];
    const nonce = btoa(String.fromCharCode(...bytes));
    expect(nonce).toContain('+');
    expect(nonce).toContain('/');
    // every 16-byte draw while the app answers returns these bytes; only the nonce is checked
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((array) => {
      (array as Uint8Array).set(bytes);
      return array;
    });
    const app = appWith();
    const response = await app.inject({ method: 'GET', url: '/library' });
    spy.mockRestore();
    expect(nonceOf(String(response.headers['content-security-policy']))).toBe(nonce);
    expect(response.body.split(`nonce="${nonce}"`)).toHaveLength(3);
    expect(response.body).not.toContain(NONCE_PLACEHOLDER);
    await app.close();
  });

  it('is served for HEAD with the same headers and no body', async () => {
    const app = appWith();
    const response = await app.inject({ method: 'HEAD', url: '/library' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    await app.close();
  });

  it('is served for the root', async () => {
    const app = appWith();
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<div id="root">');
    await app.close();
  });

  it('lists a configured video provider and nothing else in frame-src', async () => {
    const app = appWith({ videoFrameOrigins: ['https://player.vimeo.com'] });
    const response = await app.inject({ method: 'GET', url: '/library' });
    expect(response.headers['content-security-policy']).toContain(
      'frame-src https://player.vimeo.com;',
    );
    await app.close();
  });
});

describe('assets', () => {
  it('serves hashed assets as immutable and the theme bootstrap revalidated', async () => {
    const app = appWith();
    const script = await app.inject({ method: 'GET', url: '/assets/index-AbC123.js' });
    expect(script.statusCode).toBe(200);
    expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(script.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(script.body).toBe('console.log(1);');

    const css = await app.inject({ method: 'GET', url: '/assets/index-AbC123.css' });
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
    const font = await app.inject({ method: 'GET', url: '/assets/KaTeX_Main-Regular-xyz.woff2' });
    expect(font.headers['content-type']).toBe('font/woff2');

    const bootstrap = await app.inject({ method: 'GET', url: '/theme-init.js' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.headers['cache-control']).toBe('no-cache');
    // no document policy and no nonce on a script: the bootstrap runs under script-src 'self'
    expect(bootstrap.headers['content-security-policy'] ?? '').not.toContain('nonce-');
    await app.close();
  });

  it('answers a missing file with the problem body, never with the document', async () => {
    const app = appWith();
    for (const url of ['/assets/missing.js', '/favicon.ico', '/index.html', '/assets/']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('<div id="root">');
    }
    await app.close();
  });

  it('never reads outside of the build directory', async () => {
    const app = appWith();
    for (const url of [
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      '/assets/..%5c..%5csecret.txt',
    ]) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.body, url).not.toContain('outside of the build directory');
    }
    await app.close();
  });
});

describe('routes of the server stay the server', () => {
  it('keeps the API, health and auth namespaces out of the single-page fallback', async () => {
    const app = appWith();
    const live = await app.inject({ method: 'GET', url: '/health/live' });
    expect(live.json()).toEqual({ status: 'ok' });
    for (const url of ['/api/v1/unknown', '/api/', '/health/unknown', '/auth/unknown', '/mcp']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('<div id="root">');
    }
    await app.close();
  });

  it('does not answer writes: only GET and HEAD reach the fallback', async () => {
    const app = appWith();
    const response = await app.inject({ method: 'POST', url: '/library' });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe('fail closed on PUBLIC_ORIGIN (card v0.2-11, v0.2-1 review)', () => {
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a URL', 'not a url'],
    ['without a scheme', 'noetelia.example.org'],
    ['with a path', 'https://noetelia.example.org/app'],
    ['with credentials', 'https://user@noetelia.example.org'],
    ['plain http on a public host', 'http://noetelia.example.org'],
  ])('the UI is not registered with a publicOrigin that is %s', (_name, publicOrigin) => {
    expect(() => buildApp({ readiness: ready, web: { dir, publicOrigin } })).toThrow(
      /PUBLIC_ORIGIN/u,
    );
  });

  it('refuses a missing publicOrigin even when video frame origins are configured', () => {
    expect(() =>
      buildApp({
        readiness: ready,
        web: { dir, publicOrigin: undefined, videoFrameOrigins: ['https://player.vimeo.com'] },
      }),
    ).toThrow(/PUBLIC_ORIGIN/u);
  });

  it.each([
    'https://noetelia.example.org',
    'https://noetelia.example.org:443',
    'https://NOETELIA.example.org',
  ])("refuses the application's own origin as a video frame origin: %s", (own) => {
    expect(() => appWith({ videoFrameOrigins: [own] })).toThrow(/own origin|bare https origin/u);
  });

  it('refuses the own origin of a deployment on a non-default port and on loopback', () => {
    expect(() =>
      buildApp({
        readiness: ready,
        web: {
          dir,
          publicOrigin: 'https://noetelia.example.org:8443',
          videoFrameOrigins: ['https://noetelia.example.org:8443'],
        },
      }),
    ).toThrow(/own origin/u);
    expect(() =>
      buildApp({
        readiness: ready,
        web: {
          dir,
          publicOrigin: 'http://localhost:3000',
          videoFrameOrigins: ['http://localhost:3000'],
          allowLoopbackHttp: true,
        },
      }),
    ).toThrow(/own origin/u);
  });

  it('refuses a provider that is not a bare https origin', () => {
    for (const bad of ['http://player.vimeo.com', 'https://player.vimeo.com/embed', '*']) {
      expect(() => appWith({ videoFrameOrigins: [bad] }), bad).toThrow(/bare https origin|origin/u);
    }
  });

  it('starts with a valid publicOrigin and a third-party provider', async () => {
    const app = appWith({ videoFrameOrigins: ['https://player.vimeo.com'] });
    expect((await app.inject({ method: 'GET', url: '/library' })).statusCode).toBe(200);
    await app.close();
  });
});

describe('a build that cannot be served', () => {
  it('refuses a missing directory, a missing index.html and a build without the nonce placeholder', () => {
    expect(() => appWith({ dir: join(root, 'absent') })).toThrow(/does not exist/u);
    const empty = join(root, 'empty');
    mkdirSync(empty);
    expect(() => appWith({ dir: empty })).toThrow(/not built/u);
    const plain = join(root, 'plain');
    mkdirSync(plain);
    writeFileSync(join(plain, 'index.html'), '<!doctype html><title>x</title>');
    expect(() => appWith({ dir: plain })).toThrow(/nonce placeholder/u);
  });

  it('is not registered twice by accident', () => {
    const app = buildApp({ readiness: ready });
    registerWebApp(app, { dir, publicOrigin: ORIGIN });
    expect(() => {
      registerWebApp(app, { dir, publicOrigin: ORIGIN });
    }).toThrow();
  });
});

describe('webAppOptions (production wiring of the server configuration)', () => {
  const auth = { publicOrigin: ORIGIN };

  it('takes PUBLIC_ORIGIN from the validated authentication settings and maps provider hosts', () => {
    const logger = { warn: vi.fn() };
    const options = webAppOptions(
      { auth, web: { dir, required: true } },
      ['player.vimeo.com'],
      logger,
    );
    expect(options).toEqual({
      dir,
      publicOrigin: ORIGIN,
      videoFrameOrigins: ['https://player.vimeo.com'],
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("a provider host equal to the application's own host stops the process", () => {
    const options = webAppOptions(
      { auth, web: { dir, required: true } },
      ['noetelia.example.org'],
      { warn: vi.fn() },
    );
    expect(() =>
      buildApp({ readiness: ready, ...(options === undefined ? {} : { web: options }) }),
    ).toThrow(/own origin/u);
  });

  it('serves the API only, with a warning, when the optional default is absent', () => {
    const logger = { warn: vi.fn() };
    const absent = join(root, 'nothing-here');
    expect(
      webAppOptions({ auth, web: { dir: absent, required: false } }, [], logger),
    ).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('does not degrade silently when WEB_DIR names a directory without a build', () => {
    const logger = { warn: vi.fn() };
    const absent = join(root, 'nothing-here');
    const options = webAppOptions({ auth, web: { dir: absent, required: true } }, [], logger);
    expect(options).toBeDefined();
    expect(() =>
      buildApp({ readiness: ready, ...(options === undefined ? {} : { web: options }) }),
    ).toThrow(/does not exist/u);
  });

  it('serves nothing when the configuration has no web section', () => {
    expect(webAppOptions({ auth }, [], { warn: vi.fn() })).toBeUndefined();
  });
});
