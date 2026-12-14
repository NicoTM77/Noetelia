// The production frame-origin gate (v0.2-1 review, D-084, SECURITY.md §4.3.7 item 7), verified
// against the production wiring (apps/server `registerWebApp`, started by
// apps/server/scripts/web-e2e-server.ts) that serves the application document.
// It refuses to start without a valid PUBLIC_ORIGIN and never allows the application's own
// origin as a video frame origin. Plus: the document that is served carries the exact profile.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { expect, test } from '@playwright/test';

const SERVER = fileURLToPath(new URL('../../server/scripts/web-e2e-server.ts', import.meta.url));

interface RunResult {
  /** Exit code; `null` when the process was still running when it was stopped. */
  code: number | null;
  stderr: string;
  /** The process reported that it listens: the configuration was accepted. */
  listening: boolean;
}

function run(env: Record<string, string>, port: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], {
      env: { PATH: process.env['PATH'] ?? '', WEB_E2E_PORT: String(port), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let listening = false;
    let done = false;
    const timer = setTimeout(() => {
      finish(null);
    }, 8000);
    function finish(code: number | null): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve({ code, stderr, listening });
    }
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('web test server on')) {
        listening = true;
        finish(null);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('exit', (code) => {
      finish(code);
    });
  });
}

test.describe('fail closed on PUBLIC_ORIGIN', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'process-level checks run once');

  test('refuses to start without PUBLIC_ORIGIN', async () => {
    const result = await run({}, 4391);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('PUBLIC_ORIGIN');
  });

  for (const bad of ['', 'not a url', 'noetelia.example.org']) {
    test(`refuses to start with the invalid PUBLIC_ORIGIN ${JSON.stringify(bad)}`, async () => {
      const result = await run({ PUBLIC_ORIGIN: bad }, 4392);
      expect(result.code).toBe(1);
    });
  }

  test("refuses a video frame origin equal to the application's own origin", async () => {
    for (const own of [
      'https://noetelia.example.org',
      'https://noetelia.example.org:443',
      'https://NOETELIA.example.org',
    ]) {
      const result = await run(
        { PUBLIC_ORIGIN: 'https://noetelia.example.org', VIDEO_FRAME_ORIGINS: own },
        4393,
      );
      expect(result.code, own).toBe(1);
      expect(result.stderr, own).toMatch(/own origin|bare https origin/);
    }
  });

  test('starts with a valid configuration and a third-party provider', async () => {
    const result = await run(
      {
        PUBLIC_ORIGIN: 'https://noetelia.example.org',
        VIDEO_FRAME_ORIGINS: 'https://player.vimeo.com',
      },
      4394,
    );
    expect(result.listening).toBe(true);
    expect(result.code).toBeNull();
    expect(result.stderr).toBe('');
  });
});

test.describe('the document is served with the production profile', () => {
  test('headers of the document, of the assets and of the theme bootstrap', async ({ request }) => {
    const document = await request.get('/library');
    expect(document.status()).toBe(200);
    const csp = document.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toMatch(/style-src 'self' 'nonce-[A-Za-z0-9+/=]{22,}'/);
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|data:|blob:/);
    expect(document.headers()['x-content-type-options']).toBe('nosniff');

    // a fresh nonce per response, and every placeholder is replaced
    const html = await document.text();
    expect(html).not.toContain('__CSP_NONCE__');
    const again = await request.get('/library');
    const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(csp)?.[1];
    const nonce2 = /nonce-([A-Za-z0-9+/=]+)/.exec(
      again.headers()['content-security-policy'] ?? '',
    )?.[1];
    expect(nonce).toBeTruthy();
    expect(nonce2).not.toBe(nonce);
    // the nonce is in style-src only, never in script-src
    expect(csp.split(';').find((d) => d.includes('script-src'))).not.toContain('nonce');

    const bootstrap = await request.get('/theme-init.js');
    expect(bootstrap.headers()['content-type']).toContain('javascript');
    expect(bootstrap.headers()['cache-control']).toContain('no-cache');
    const noNonce =
      (await request.get('/theme-init.js')).headers()['content-security-policy'] ?? '';
    expect(noNonce).not.toContain('nonce-');
  });

  test('the built document has no inline script and no inline style', async ({ request }) => {
    const html = await (await request.get('/library')).text();
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/<style[\s>]/);
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).not.toMatch(/\sstyle=/);
  });
});

test.describe('frontend budget (D-078)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'build output, checked once');

  test('initial JavaScript is at most 250 KB gzip; the editor is a lazy chunk', async ({
    request,
  }) => {
    const html = await (await request.get('/library')).text();
    const initial = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(
      (m) => m[1] ?? '',
    );
    expect(initial.length).toBeGreaterThan(0);
    let total = 0;
    for (const path of initial) {
      const body = await (await request.get(path)).body();
      total += gzipSync(body).length;
    }
    expect(total, `${String(total)} bytes gzip`).toBeLessThanOrEqual(250 * 1000);
    // the editor (CodeMirror) is a lazy chunk, not part of the initial load
    expect(initial.filter((path) => path.includes('EditorScreen'))).toEqual([]);
  });
});
