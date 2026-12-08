// PROBE (not for merge): passes at runtime (vitest strips types), fails `tsc`; excluded from the build.
import { expect, test } from 'vitest';

test('probe', () => {
  const n: number = 'not a number';
  expect(typeof n).toBe('string');
});
