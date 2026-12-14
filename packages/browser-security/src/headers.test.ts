import { describe, expect, it } from 'vitest';

import {
  PERMISSIONS_POLICY,
  SIGN_IN_PAGE_CSP,
  apiHeaders,
  assertPublicOrigin,
  assetHeaders,
  bootstrapScriptHeaders,
  documentCsp,
  documentHeaders,
  generateNonce,
} from './headers.ts';

const PUBLIC_ORIGIN = 'https://noetelia.example.org';

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split('; ').map((directive) => {
      const space = directive.indexOf(' ');
      return [directive.slice(0, space), directive.slice(space + 1)] as const;
    }),
  );
}

describe('documentCsp', () => {
  it('is exactly the specified policy without a nonce or video providers', () => {
    expect(documentCsp()).toBe(
      [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        "font-src 'self'",
        "media-src 'self'",
        "connect-src 'self'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
  });

  it('puts the nonce in style-src only, never in script-src', () => {
    const nonce = generateNonce();
    const csp = directives(documentCsp({ styleNonce: nonce }));
    expect(csp.get('style-src')).toBe(`'self' 'nonce-${nonce}'`);
    expect(csp.get('script-src')).toBe("'self'");
  });

  it('lists the configured video provider origins in frame-src and nowhere else', () => {
    const csp = directives(
      documentCsp({
        videoFrameOrigins: ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
        publicOrigin: PUBLIC_ORIGIN,
      }),
    );
    expect(csp.get('frame-src')).toBe('https://www.youtube-nocookie.com https://player.vimeo.com');
    expect(csp.get('img-src')).toBe("'self'");
    expect(csp.get('connect-src')).toBe("'self'");
  });

  it.each([
    'https://*.example.org',
    'https://example.org/path',
    'https://example.org;script-src *',
    "https://example.org 'unsafe-inline'",
    'http://example.org',
    'javascript:alert(1)',
    '*',
    'not an origin',
  ])('refuses the video frame origin %j', (origin) => {
    expect(() => documentCsp({ videoFrameOrigins: [origin], publicOrigin: PUBLIC_ORIGIN })).toThrow(
      TypeError,
    );
  });

  it('accepts a loopback http origin only when a test or development setup opts in', () => {
    const origins = ['http://localhost:4174'];
    expect(
      directives(
        documentCsp({
          videoFrameOrigins: origins,
          publicOrigin: PUBLIC_ORIGIN,
          allowLoopbackHttp: true,
        }),
      ).get('frame-src'),
    ).toBe('http://localhost:4174');
    // production default: no loopback http, even for a loopback host
    for (const origin of ['http://localhost:4174', 'http://127.0.0.1', 'http://[::1]:80']) {
      expect(() =>
        documentCsp({ videoFrameOrigins: [origin], publicOrigin: PUBLIC_ORIGIN }),
      ).toThrow(TypeError);
    }
  });

  it("refuses the application's own origin as a video provider", () => {
    const publicOrigin = 'https://noetelia.example.org';
    for (const origin of [publicOrigin, 'https://noetelia.example.org:443']) {
      expect(() => documentCsp({ videoFrameOrigins: [origin], publicOrigin })).toThrow(TypeError);
    }
    expect(() =>
      documentCsp({
        videoFrameOrigins: ['http://localhost:4173'],
        publicOrigin: 'http://localhost:4173',
        allowLoopbackHttp: true,
      }),
    ).toThrow(TypeError);
    expect(
      directives(
        documentCsp({ videoFrameOrigins: ['https://player.vimeo.com'], publicOrigin }),
      ).get('frame-src'),
    ).toBe('https://player.vimeo.com');
  });

  // Regression tests of the production frame-origin gate (v0.2-1 review, D-084, SECURITY.md
  // §4.3.7 item 7): "publicOrigin not supplied" must never mean "own origin allowed".
  it('fails closed: video provider origins without a publicOrigin are refused', () => {
    for (const publicOrigin of [undefined, '']) {
      expect(() =>
        documentCsp({
          videoFrameOrigins: ['https://player.vimeo.com'],
          ...(publicOrigin === undefined ? {} : { publicOrigin }),
        }),
      ).toThrow(/publicOrigin is required/);
      expect(() =>
        documentHeaders({
          videoFrameOrigins: ['https://player.vimeo.com'],
          ...(publicOrigin === undefined ? {} : { publicOrigin }),
        }),
      ).toThrow(TypeError);
    }
  });

  it('fails closed on an unparsable publicOrigin', () => {
    for (const publicOrigin of ['not a url', 'noetelia.example.org', '//noetelia.example.org']) {
      expect(() =>
        documentCsp({ videoFrameOrigins: ['https://player.vimeo.com'], publicOrigin }),
      ).toThrow(TypeError);
    }
  });

  it('refuses the own origin however it is spelled, never silently allows it', () => {
    for (const origin of [
      'https://noetelia.example.org',
      'https://noetelia.example.org:443',
      'https://NOETELIA.example.org',
    ]) {
      expect(() =>
        documentCsp({ videoFrameOrigins: [origin], publicOrigin: 'https://noetelia.example.org' }),
      ).toThrow(TypeError);
    }
    // a public origin given with a trailing path or slash is still compared as an origin
    expect(() =>
      documentCsp({
        videoFrameOrigins: ['https://noetelia.example.org'],
        publicOrigin: 'https://noetelia.example.org/',
      }),
    ).toThrow(TypeError);
  });

  it('assertPublicOrigin accepts only a bare https origin, or a loopback http one', () => {
    expect(assertPublicOrigin('https://noetelia.example.org')).toBe('https://noetelia.example.org');
    expect(assertPublicOrigin('https://Noetelia.example.org:443/')).toBe(
      'https://noetelia.example.org',
    );
    expect(assertPublicOrigin('http://localhost:4173')).toBe('http://localhost:4173');
    for (const bad of [
      undefined,
      '',
      'not a url',
      'noetelia.example.org',
      'http://noetelia.example.org',
      'https://noetelia.example.org/path',
      'https://noetelia.example.org?x=1',
      'https://user:pw@noetelia.example.org',
      'javascript:alert(1)',
    ]) {
      expect(() => assertPublicOrigin(bad), String(bad)).toThrow(TypeError);
    }
  });

  it('does not require publicOrigin when no provider is configured', () => {
    expect(directives(documentCsp({ styleNonce: generateNonce() })).get('frame-src')).toBe(
      "'none'",
    );
    expect(directives(documentCsp({ videoFrameOrigins: [] })).get('frame-src')).toBe("'none'");
  });

  it.each(['', 'short', "abc'; script-src *", 'AAAAAAAAAAAAAAAAAAAAAA=== '])(
    'refuses the nonce %j',
    (nonce) => {
      expect(() => documentCsp({ styleNonce: nonce })).toThrow(TypeError);
    },
  );

  it('never allows inline code, eval, wildcards or data: URLs', () => {
    const csp = documentCsp({
      styleNonce: generateNonce(),
      videoFrameOrigins: ['https://www.youtube-nocookie.com'],
      publicOrigin: PUBLIC_ORIGIN,
    });
    for (const forbidden of [
      "'unsafe-inline'",
      "'unsafe-eval'",
      "'unsafe-hashes'",
      ' *',
      'data:',
      'blob:',
    ]) {
      expect(csp, forbidden).not.toContain(forbidden);
    }
  });

  it('keeps the sign-in page profile of D-083 unchanged and narrower than the document profile', () => {
    expect(SIGN_IN_PAGE_CSP).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
  });
});

describe('generateNonce', () => {
  it('returns 128 bits of base64 that differ per call', () => {
    const first = generateNonce();
    const second = generateNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(first).not.toBe(second);
  });
});

describe('header sets', () => {
  it('document headers carry the full profile', () => {
    const headers = documentHeaders();
    expect(Object.keys(headers).sort()).toEqual([
      'cache-control',
      'content-security-policy',
      'cross-origin-opener-policy',
      'cross-origin-resource-policy',
      'permissions-policy',
      'referrer-policy',
      'x-content-type-options',
    ]);
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
    expect(PERMISSIONS_POLICY).toContain('camera=()');
    expect(PERMISSIONS_POLICY).not.toContain('*');
  });

  it('hashed assets are immutable, the bootstrap script is revalidated, the API headers leave caching to the REST contract', () => {
    expect(assetHeaders()['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(bootstrapScriptHeaders()['cache-control']).toBe('no-cache');
    expect(apiHeaders()).not.toHaveProperty('cache-control');
    expect(apiHeaders()['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it('every set says nosniff and same-origin resource policy', () => {
    for (const headers of [
      documentHeaders(),
      assetHeaders(),
      bootstrapScriptHeaders(),
      apiHeaders(),
    ]) {
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['cross-origin-resource-policy']).toBe('same-origin');
    }
  });
});
