import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing with Argon2id (D-036, docs/SECURITY.md §2.1/§2.2): at or above the OWASP
 * minimum of 19 MiB memory, time cost 2, parallelism 1. The implementation is Node's maintained
 * `node:crypto` Argon2 (OpenSSL/RFC 9106), so no extra dependency is added (D-007).
 *
 * Hashes are stored as PHC strings that record their own parameters, so the parameters can be
 * raised later: `needsRehash` tells the login path to upgrade a hash after a successful login.
 */

export interface Argon2Params {
  /** Memory cost in KiB. */
  readonly memoryKiB: number;
  /** Time cost (passes). */
  readonly passes: number;
  readonly parallelism: number;
}

/** SEC-P1 baseline: 19 MiB, t=2, p=1 (OWASP minimum, approved by D-036). */
export const ARGON2_PARAMS: Argon2Params = { memoryKiB: 19_456, passes: 2, parallelism: 1 };

const SALT_BYTES = 16;
const TAG_BYTES = 32;
/** Upper bounds when parsing a stored hash, so a corrupted value cannot demand unbounded memory. */
const MAX_MEMORY_KIB = 1_048_576;
const MAX_PASSES = 20;
const MAX_PARALLELISM = 16;

const argon2Async = promisify(argon2);

interface ParsedHash extends Argon2Params {
  readonly salt: Buffer;
  readonly tag: Buffer;
}

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,8}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{22,})$/u;

function parseHash(phc: string): ParsedHash | undefined {
  const match = PHC_PATTERN.exec(phc);
  if (match === null) return undefined;
  const memoryKiB = Number(match[1]);
  const passes = Number(match[2]);
  const parallelism = Number(match[3]);
  if (
    memoryKiB < 8 * parallelism ||
    memoryKiB > MAX_MEMORY_KIB ||
    passes < 1 ||
    passes > MAX_PASSES ||
    parallelism < 1 ||
    parallelism > MAX_PARALLELISM
  ) {
    return undefined;
  }
  return {
    memoryKiB,
    passes,
    parallelism,
    salt: Buffer.from(match[4] ?? '', 'base64'),
    tag: Buffer.from(match[5] ?? '', 'base64'),
  };
}

function derive(password: string, salt: Buffer, params: Argon2Params, tagLength: number) {
  return argon2Async('argon2id', {
    message: Buffer.from(password, 'utf8'),
    nonce: salt,
    parallelism: params.parallelism,
    tagLength,
    memory: params.memoryKiB,
    passes: params.passes,
  });
}

function b64(buffer: Buffer): string {
  return buffer.toString('base64').replace(/=+$/u, '');
}

/**
 * Hashes a password exactly as given (UTF-8 bytes, no Unicode normalization: SEC-P1) with a fresh
 * random salt.
 */
export async function hashPassword(
  password: string,
  params: Argon2Params = ARGON2_PARAMS,
): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await derive(password, salt, params, TAG_BYTES);
  return `$argon2id$v=19$m=${String(params.memoryKiB)},t=${String(params.passes)},p=${String(params.parallelism)}$${b64(salt)}$${b64(tag)}`;
}

/** Constant-time verification against a stored PHC string; malformed hashes never verify. */
export async function verifyPassword(phc: string, password: string): Promise<boolean> {
  const parsed = parseHash(phc);
  if (parsed === undefined) return false;
  const tag = await derive(password, parsed.salt, parsed, parsed.tag.length);
  return tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);
}

/** True when the stored hash was made with weaker or different parameters than `target`. */
export function needsRehash(phc: string, target: Argon2Params = ARGON2_PARAMS): boolean {
  const parsed = parseHash(phc);
  if (parsed === undefined) return true;
  return (
    parsed.memoryKiB !== target.memoryKiB ||
    parsed.passes !== target.passes ||
    parsed.parallelism !== target.parallelism
  );
}

let dummyHash: Promise<string> | undefined;

/**
 * Verifies `password` against a throw-away hash made with the current parameters, so that a
 * login for an unknown account or an account without a password costs the same time as a real
 * one (uniform answers, API_SPECIFICATION §4.3). Always returns false.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hashPassword(randomBytes(24).toString('base64'));
  await verifyPassword(await dummyHash, password);
  return false;
}
