// PROBE (not for merge): a failing unit test.
import { expect, test } from 'vitest';

test('probe: failing unit test', () => {
  expect(1 + 1).toBe(3);
});
