import { describe, expect, it } from 'vitest';

import { DEFAULT_THROTTLE } from '../config.ts';
import { lockoutSeconds, normalizeSourceAddress } from './throttle.ts';

describe('lockout progression (SEC-P1)', () => {
  const { accountFreeFailures: free, maxDelaySeconds: max } = DEFAULT_THROTTLE;

  it('has the approved defaults: 3 free account failures, 10 free source failures, 900 s cap', () => {
    expect(DEFAULT_THROTTLE).toEqual({
      accountFreeFailures: 3,
      sourceFreeFailures: 10,
      maxDelaySeconds: 900,
      windowSeconds: 3600,
    });
  });

  it('locks nothing for the first three failures, then 2, 4, 8 … seconds', () => {
    expect([1, 2, 3].map((n) => lockoutSeconds(n, free, max))).toEqual([0, 0, 0]);
    expect([4, 5, 6, 7, 8].map((n) => lockoutSeconds(n, free, max))).toEqual([2, 4, 8, 16, 32]);
  });

  it('is capped at 900 seconds and cannot overflow', () => {
    expect(lockoutSeconds(12, free, max)).toBe(512);
    expect(lockoutSeconds(13, free, max)).toBe(900);
    expect(lockoutSeconds(1000, free, max)).toBe(900);
    expect(lockoutSeconds(Number.MAX_SAFE_INTEGER, free, max)).toBe(900);
  });

  it('applies the same progression to the source address after 10 free failures', () => {
    const sourceFree = DEFAULT_THROTTLE.sourceFreeFailures;
    expect(lockoutSeconds(10, sourceFree, max)).toBe(0);
    expect(lockoutSeconds(11, sourceFree, max)).toBe(2);
    expect(lockoutSeconds(20, sourceFree, max)).toBe(900);
  });
});

describe('source address normalization', () => {
  it('treats IPv4-mapped IPv6 and IPv4 as one source', () => {
    expect(normalizeSourceAddress('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(normalizeSourceAddress('192.0.2.7')).toBe('192.0.2.7');
  });

  it('lower-cases IPv6 addresses', () => {
    expect(normalizeSourceAddress('2001:DB8::1')).toBe('2001:db8::1');
  });
});
