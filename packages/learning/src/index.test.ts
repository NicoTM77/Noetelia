import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from './index.ts';

describe('@noetelia/learning', () => {
  it('exposes its package name from the public entry point', () => {
    expect(PACKAGE_NAME).toBe('@noetelia/learning');
  });
});
