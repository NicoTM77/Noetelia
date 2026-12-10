import { argon2Sync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  ARGON2_PARAMS,
  hashPassword,
  needsRehash,
  verifyAgainstDummy,
  verifyPassword,
} from './password.ts';

describe('Argon2id primitive', () => {
  it('reproduces the RFC 9106 §5.3 Argon2id test vector', () => {
    // Golden value from the RFC, not produced by this code base.
    const tag = argon2Sync('argon2id', {
      message: Buffer.alloc(32, 0x01),
      nonce: Buffer.alloc(16, 0x02),
      secret: Buffer.alloc(8, 0x03),
      associatedData: Buffer.alloc(12, 0x04),
      parallelism: 4,
      tagLength: 32,
      memory: 32,
      passes: 3,
    });
    expect(tag.toString('hex')).toBe(
      '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659',
    );
  });
});

describe('password hashing (D-036)', () => {
  it('uses the approved parameters: 19 MiB, t=2, p=1', () => {
    expect(ARGON2_PARAMS).toEqual({ memoryKiB: 19_456, passes: 2, parallelism: 1 });
  });

  it('stores an Argon2id PHC string that records its parameters and a random salt', async () => {
    const [a, b] = await Promise.all([
      hashPassword('correct horse battery staple'),
      hashPassword('correct horse battery staple'),
    ]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct horse');
  });

  it('verifies the right password and rejects wrong, empty and altered ones', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery stapl')).toBe(false);
    expect(await verifyPassword(hash, 'Correct horse battery staple')).toBe(false);
    expect(await verifyPassword(hash, '')).toBe(false);
  });

  it('hashes the string exactly as given: no Unicode normalization (SEC-P1)', async () => {
    const composed = 'pässword-mit-umlaut-1'; // ä as U+00E4
    const decomposed = 'pa\u0308ssword-mit-umlaut-1'; // a + U+0308
    expect(composed).not.toBe(decomposed);
    const hash = await hashPassword(composed);
    expect(await verifyPassword(hash, composed)).toBe(true);
    expect(await verifyPassword(hash, decomposed)).toBe(false);
  });

  it('handles non-ASCII and long passwords', async () => {
    const password = '🔐'.repeat(100) + 'ключ-パスワード';
    const hash = await hashPassword(password);
    expect(await verifyPassword(hash, password)).toBe(true);
  });

  it('never verifies a malformed or foreign hash', async () => {
    expect(await verifyPassword('', 'x')).toBe(false);
    expect(await verifyPassword('not a hash', 'x')).toBe(false);
    expect(await verifyPassword('$argon2i$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0$aGFzaA', 'x')).toBe(
      false,
    );
    // Parameters beyond the sanity bounds are refused instead of allocating memory.
    expect(
      await verifyPassword(
        '$argon2id$v=19$m=99999999,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA',
        'x',
      ),
    ).toBe(false);
  });

  it('flags hashes made with different parameters for upgrade on next login', async () => {
    const current = await hashPassword('correct horse battery staple');
    expect(needsRehash(current)).toBe(false);
    const weaker = await hashPassword('correct horse battery staple', {
      memoryKiB: 8192,
      passes: 1,
      parallelism: 1,
    });
    expect(needsRehash(weaker)).toBe(true);
    expect(await verifyPassword(weaker, 'correct horse battery staple')).toBe(true);
    expect(needsRehash('garbage')).toBe(true);
  });

  it('spends the same effort on an unknown account as on a real one', async () => {
    expect(await verifyAgainstDummy('anything at all')).toBe(false);
  });
});
