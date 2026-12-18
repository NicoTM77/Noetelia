import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { ApiError } from './problem.ts';

/**
 * Opaque keyset cursors (docs/API_SPECIFICATION.md §7). A cursor carries the sort position of the
 * last item of a page and is bound to the operation, the filter and sort parameters and the
 * principal it was issued for. It is signed, so a tampered or foreign cursor is `invalid_cursor`,
 * and presenting a genuine cursor with other parameters is `cursor_parameter_mismatch`. Cursors
 * have no time-based expiry; they become invalid only when the signing key changes.
 */

/**
 * User text takes part in a sort order, and so in the cursor, only as its first
 * `TEXT_KEY_LENGTH` code points (articles whose titles share them follow in ID order). Titles are
 * up to 200 (articles) or 500 (sources) code points of any Unicode, and the key of a tag or folder
 * name can reach 1024 characters after NFKC, so a cursor carrying the whole text could pass the
 * 1024-character `Cursor` limit (`^[A-Za-z0-9_-]{1,1024}$`) and make the next page unreadable.
 * The bound is the maximum length of a name, so names keep their exact order; the largest
 * possible cursor (64 four-byte characters) stays far below the limit (asserted by the full-walk
 * tests, `cursor-bounds.integration.test.ts`). `source.usages` bounds its title key further
 * (32) because its cursor also carries a section path.
 */
export const TEXT_KEY_LENGTH = 64;

export type CursorPosition = readonly (string | number)[];

export interface CursorBinding {
  readonly operation: string;
  /** Filter and sort parameters in canonical form; a different value is a different binding. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly principalId: string;
}

const SIGNATURE_LENGTH = 43; // base64url of 32 bytes

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, member]) => member !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${canonical(member)}`).join(',')}}`;
  }
  return serialize(value) ?? 'null';
}

function bindingHash(binding: CursorBinding): string {
  return createHash('sha256').update(canonical(binding)).digest('hex');
}

function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

function invalid(): ApiError {
  return new ApiError('invalid_request', {
    errors: [
      { location: 'query', path: '/cursor', code: 'invalid_cursor', message: 'Invalid cursor.' },
    ],
  });
}

export function encodeCursor(
  key: Buffer,
  binding: CursorBinding,
  position: CursorPosition,
): string {
  const payload = Buffer.from(JSON.stringify({ b: bindingHash(binding), k: position })).toString(
    'base64url',
  );
  return `${payload}${sign(key, payload)}`;
}

/** The position inside a cursor issued for exactly this binding. */
export function decodeCursor(key: Buffer, binding: CursorBinding, raw: string): CursorPosition {
  if (raw.length <= SIGNATURE_LENGTH) throw invalid();
  const payload = raw.slice(0, -SIGNATURE_LENGTH);
  const presented = Buffer.from(raw.slice(-SIGNATURE_LENGTH));
  const expected = Buffer.from(sign(key, payload));
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    throw invalid();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid();
  const { b, k } = parsed as Record<string, unknown>;
  if (
    typeof b !== 'string' ||
    !Array.isArray(k) ||
    !k.every((part) => typeof part === 'string' || typeof part === 'number')
  ) {
    throw invalid();
  }
  if (b !== bindingHash(binding)) {
    throw new ApiError('invalid_request', {
      errors: [
        {
          location: 'query',
          path: '/cursor',
          code: 'cursor_parameter_mismatch',
          message: 'The cursor was issued for other parameters.',
        },
      ],
    });
  }
  return k;
}

/** `JSON.stringify` yields `undefined` (not a string) for `undefined`, functions and symbols. */
function serialize(value: unknown): string | undefined {
  return JSON.stringify(value);
}
