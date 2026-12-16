// Reference implementation of the browser header profile for the application UI
// (docs/SECURITY.md §4.3, SEC-P4). It is the executable form of the specified policy: the
// server card that serves the web application consumes it (or ports it exactly) and the
// browser evidence in `e2e/` runs against headers produced by this module.
//
// Free of Node-specific APIs except `globalThis.crypto` (Web Crypto, present in Node and in
// every supported browser).

/** Sign-in page profile approved by D-083, kept verbatim: it stays the profile of those four URLs. */
export const SIGN_IN_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

/** Powerful browser features the application never uses; disabled for the document and its frames. */
const DISABLED_FEATURES = [
  'accelerometer',
  'camera',
  'display-capture',
  'geolocation',
  'gyroscope',
  'hid',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'serial',
  'usb',
] as const;

export const PERMISSIONS_POLICY = DISABLED_FEATURES.map((feature) => `${feature}=()`).join(', ');

export interface DocumentPolicyOptions {
  /**
   * Per-response nonce for `style-src`. Needed only when CodeMirror is mounted in the light DOM
   * (it appends one `<style>` element to the document, `@codemirror/view` `EditorView.cspNonce`);
   * not needed when the editor is mounted in a shadow root. Never used in `script-src`.
   */
  readonly styleNonce?: string;
  /**
   * Origins of the click-to-load video providers (D-016), derived from the configured provider
   * allow-list. Default: none, so `frame-src 'none'`.
   */
  readonly videoFrameOrigins?: readonly string[];
  /**
   * The application's own origin (`PUBLIC_ORIGIN`). A provider origin equal to it is refused: the
   * frame's sandbox carries `allow-scripts allow-same-origin`, which for a same-origin document
   * lets it remove its own sandbox. Required (fail closed) whenever `videoFrameOrigins` is not
   * empty: the check cannot run without it, and a missing value is never treated as "allowed".
   */
  readonly publicOrigin?: string;
  /** Accept loopback `http` provider origins. Tests and local development only; default false. */
  readonly allowLoopbackHttp?: boolean;
}

const NONCE = /^[A-Za-z0-9+/]{22,}={0,2}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** 128 random bits, base64 (22 characters plus padding), from the platform CSPRNG. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

function assertNonce(nonce: string): void {
  if (!NONCE.test(nonce)) throw new TypeError('CSP nonce must be at least 128 bits of base64');
}

/**
 * The application's own origin (`PUBLIC_ORIGIN`) as the production wiring must treat it: required,
 * a bare `scheme://host[:port]` (no path, query, fragment or credentials), `https`, or `http` for
 * a loopback host only (the same rule as the server's own `PUBLIC_ORIGIN` parser). Returns the
 * normalised origin and throws a `TypeError` otherwise, so that a missing or malformed value stops
 * the process or the response instead of silently skipping the own-origin refusal of
 * `assertFrameOrigin` (SECURITY.md §4.3.7 item 7).
 */
export function assertPublicOrigin(
  value: string | undefined,
  missing = 'PUBLIC_ORIGIN is required',
): string {
  if (value === undefined || value === '') throw new TypeError(missing);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('PUBLIC_ORIGIN is not a URL');
  }
  const bare = url.pathname === '/' && url.search === '' && url.hash === '';
  if (!bare || url.username !== '' || url.password !== '' || url.origin === 'null') {
    throw new TypeError('PUBLIC_ORIGIN must be scheme://host[:port] without path or credentials');
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new TypeError('PUBLIC_ORIGIN must use https (http only for localhost)');
  }
  return url.origin;
}

/**
 * A `frame-src` source: a bare origin (scheme, host, optional port, no path, no wildcard).
 * `https` only; loopback hosts may use `http` only when the caller opts in (tests, development).
 * Never the application's own origin.
 */
function assertFrameOrigin(origin: string, options: DocumentPolicyOptions): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new TypeError(`video frame origin is not an origin: ${origin}`);
  }
  // Fail closed (D-084, card v0.2-11): without the application's own origin the own-origin refusal
  // below cannot be evaluated, so "not supplied" must never mean "allowed".
  const own = assertPublicOrigin(
    options.publicOrigin,
    'publicOrigin is required when video frame origins are configured',
  );
  if (url.origin === own) {
    throw new TypeError(`video frame origin must not be the application's own origin: ${origin}`);
  }
  const loopbackHttp =
    options.allowLoopbackHttp === true &&
    url.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(url.hostname);
  if (
    (url.protocol !== 'https:' && !loopbackHttp) ||
    url.origin !== origin ||
    !/^(?:[a-z0-9-]+\.)*[a-z0-9-]+$|^\[::1\]$/.test(url.hostname)
  ) {
    throw new TypeError(`video frame origin must be a bare https origin: ${origin}`);
  }
  return origin;
}

/** `Content-Security-Policy` of the application document (HTML shell of the single-page app). */
export function documentCsp(options: DocumentPolicyOptions = {}): string {
  const style = ["'self'"];
  if (options.styleNonce !== undefined) {
    assertNonce(options.styleNonce);
    style.push(`'nonce-${options.styleNonce}'`);
  }
  const frames = (options.videoFrameOrigins ?? []).map((origin) =>
    assertFrameOrigin(origin, options),
  );
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src ${style.join(' ')}`,
    "img-src 'self'",
    "font-src 'self'",
    "media-src 'self'",
    "connect-src 'self'",
    `frame-src ${frames.length > 0 ? frames.join(' ') : "'none'"}`,
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Headers of the application document. */
export function documentHeaders(options: DocumentPolicyOptions = {}): Record<string, string> {
  return {
    'content-security-policy': documentCsp(options),
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': PERMISSIONS_POLICY,
    'x-content-type-options': 'nosniff',
    // The document carries the per-response nonce and must never be served from a cache.
    'cache-control': 'no-store',
  };
}

/** Headers of built, content-hashed static assets (scripts, style sheets, fonts, images). */
export function assetHeaders(): Record<string, string> {
  return {
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'public, max-age=31536000, immutable',
  };
}

/** Headers of the unhashed bootstrap script (`/theme-init.js`): always revalidated. */
export function bootstrapScriptHeaders(): Record<string, string> {
  return {
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
  };
}

/**
 * Browser-facing headers of JSON/problem responses: inert if navigated to, never framed. Caching
 * headers belong to the REST contract (docs/API_SPECIFICATION.md §2) and are not set here.
 */
export function apiHeaders(): Record<string, string> {
  return {
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
  };
}
