// Link destination checks (noetelia-markdown-1.md §4.5) and shared value patterns.

import { cpLength } from './text.ts';
import type { InternalLinkKind } from './types.ts';

export const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const INTERNAL_KINDS: readonly string[] = ['article', 'section', 'objective', 'source', 'path'];

export type DestinationCheck =
  | { type: 'link'; url: string }
  | { type: 'internal'; kind: InternalLinkKind; id: string }
  | { type: 'error'; code: 'url_scheme_not_allowed'; details: { scheme: string } }
  | { type: 'error'; code: 'invalid_url'; details: { reason: UrlReason } }
  | { type: 'error'; code: 'invalid_internal_link'; details: { reason: InternalReason } };

export type UrlReason = 'relative' | 'non_ascii' | 'userinfo' | 'malformed' | 'too_long';
export type InternalReason = 'unknown_kind' | 'invalid_id' | 'unexpected_suffix';

const MAX_URL_LENGTH = 2048;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const MAILTO_ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const AUTHORITY = /^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;
// ASCII graphic U+0021-U+007E except < > " \ ^ ` { | }
const REST_CHARS = /^[!#-;=?-[\]_a-z~]*$/;

function hasNonAscii(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) if (s.charCodeAt(i) > 0x7f) return true;
  return false;
}

/** The first violated reason of an http(s) or mailto URL, in the order of §4.5 step 3. */
function webReason(url: string, scheme: string): UrlReason | null {
  if (hasNonAscii(url)) return 'non_ascii';
  const afterScheme = url.slice(scheme.length + 1);
  if (scheme === 'mailto') {
    if (!MAILTO_ADDRESS.test(afterScheme)) return 'malformed';
  } else if (!afterScheme.startsWith('//')) {
    return 'malformed';
  } else {
    const body = afterScheme.slice(2);
    const end = body.search(/[/?#]/);
    const authority = end < 0 ? body : body.slice(0, end);
    const rest = end < 0 ? '' : body.slice(end);
    if (authority.includes('@')) return 'userinfo';
    if (!AUTHORITY.test(authority) || !REST_CHARS.test(rest)) return 'malformed';
  }
  return cpLength(url) > MAX_URL_LENGTH ? 'too_long' : null;
}

/**
 * Judges a decoded link destination (§4.5). Only the scheme is folded to lower case; the rest of
 * a valid destination is returned as written.
 */
export function checkDestination(decoded: string): DestinationCheck {
  const m = SCHEME.exec(decoded);
  if (m === null) return { type: 'error', code: 'invalid_url', details: { reason: 'relative' } };
  const scheme = (m[1] ?? '').toLowerCase();
  const rest = decoded.slice(scheme.length + 1);
  if (scheme === 'noetelia') return checkInternal(rest);
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') {
    const reason = webReason(decoded, scheme);
    if (reason !== null) return { type: 'error', code: 'invalid_url', details: { reason } };
    return { type: 'link', url: scheme + decoded.slice(scheme.length) };
  }
  return { type: 'error', code: 'url_scheme_not_allowed', details: { scheme } };
}

function checkInternal(rest: string): DestinationCheck {
  const slash = rest.indexOf('/');
  const kind = slash < 0 ? rest : rest.slice(0, slash);
  if (!INTERNAL_KINDS.includes(kind)) {
    return { type: 'error', code: 'invalid_internal_link', details: { reason: 'unknown_kind' } };
  }
  const afterKind = slash < 0 ? '' : rest.slice(slash + 1);
  const end = afterKind.search(/[/?#]/);
  const id = end < 0 ? afterKind : afterKind.slice(0, end);
  if (!UUID7.test(id)) {
    return { type: 'error', code: 'invalid_internal_link', details: { reason: 'invalid_id' } };
  }
  if (end >= 0) {
    return {
      type: 'error',
      code: 'invalid_internal_link',
      details: { reason: 'unexpected_suffix' },
    };
  }
  return { type: 'internal', kind: kind as InternalLinkKind, id };
}

/** `https` URL of the `video` directive (§5.2): the stored URL, or null for any violation. */
export function checkHttpsUrl(value: string): { url: string; host: string } | null {
  const m = SCHEME.exec(value);
  if (m === null || (m[1] ?? '').toLowerCase() !== 'https') return null;
  if (webReason(value, 'https') !== null) return null;
  const body = value.slice(value.indexOf(':') + 3);
  const end = body.search(/[/?#]/);
  const authority = (end < 0 ? body : body.slice(0, end)).toLowerCase();
  const host = authority.replace(/:[0-9]+$/, '');
  return { url: `https${value.slice(5)}`, host };
}
