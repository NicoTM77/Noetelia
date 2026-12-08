// PROBE (not for merge): a failing integration test.
import { expect, test } from 'vitest';

test('probe: failing integration test', () => {
  expect('integration').toBe('broken');
});
