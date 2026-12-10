import { describe, expect, it } from 'vitest';

import {
  clearedSessionCookie,
  cookieValues,
  originAllowed,
  SESSION_COOKIE,
  sessionCookie,
} from './http.ts';

const ORIGIN = 'https://noetelia.example';

describe('session cookie attributes (SEC-P1)', () => {
  const header = sessionCookie('TOKEN', 2_592_000);
  const attributes = header.split('; ');

  it('uses the __Host- prefix with Secure, Path=/ and no Domain', () => {
    expect(SESSION_COOKIE.startsWith('__Host-')).toBe(true);
    expect(attributes).toContain('Secure');
    expect(attributes).toContain('Path=/');
    expect(header.toLowerCase()).not.toContain('domain');
  });

  it('is HttpOnly, SameSite=Lax and expires with the absolute timeout', () => {
    expect(attributes).toContain('HttpOnly');
    expect(attributes).toContain('SameSite=Lax');
    expect(attributes).toContain('Max-Age=2592000');
    expect(header.startsWith(`${SESSION_COOKIE}=TOKEN;`)).toBe(true);
  });

  it('clears the cookie with the same scope attributes', () => {
    const cleared = clearedSessionCookie();
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Path=/');
    expect(cleared).toContain('Secure');
    expect(cleared).toContain('HttpOnly');
    expect(cleared.startsWith(`${SESSION_COOKIE}=;`)).toBe(true);
  });
});

describe('cookie parsing', () => {
  it('finds the named cookie among others', () => {
    expect(cookieValues(`a=1; ${SESSION_COOKIE}=tok; b=2`, SESSION_COOKIE)).toEqual(['tok']);
  });

  it('reports every occurrence so duplicates can be refused', () => {
    expect(cookieValues(`${SESSION_COOKIE}=one; ${SESSION_COOKIE}=two`, SESSION_COOKIE)).toEqual([
      'one',
      'two',
    ]);
  });

  it('ignores look-alike names and malformed pairs', () => {
    expect(
      cookieValues(`x${SESSION_COOKIE}=bad; ${SESSION_COOKIE}x=bad; novalue`, SESSION_COOKIE),
    ).toEqual([]);
    expect(cookieValues(undefined, SESSION_COOKIE)).toEqual([]);
  });
});

describe('origin check of the CSRF defence', () => {
  it('accepts exactly the configured origin', () => {
    expect(originAllowed({ origin: ORIGIN }, ORIGIN)).toBe(true);
  });

  it.each([
    'https://evil.example',
    'http://noetelia.example',
    'https://noetelia.example:8443',
    'https://noetelia.example.evil.example',
    'null',
    '',
  ])('rejects Origin %j', (origin) => {
    expect(originAllowed({ origin }, ORIGIN)).toBe(false);
  });

  it('decides on Origin when both headers are present', () => {
    expect(
      originAllowed({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }, ORIGIN),
    ).toBe(false);
  });

  it('falls back to Sec-Fetch-Site: only same-origin passes', () => {
    expect(originAllowed({ 'sec-fetch-site': 'same-origin' }, ORIGIN)).toBe(true);
    expect(originAllowed({ 'sec-fetch-site': 'same-site' }, ORIGIN)).toBe(false);
    expect(originAllowed({ 'sec-fetch-site': 'cross-site' }, ORIGIN)).toBe(false);
    expect(originAllowed({ 'sec-fetch-site': 'none' }, ORIGIN)).toBe(false);
  });

  it('fails closed when neither header is present', () => {
    expect(originAllowed({}, ORIGIN)).toBe(false);
  });
});
