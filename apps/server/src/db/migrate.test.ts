import { describe, expect, it } from 'vitest';

import { migrationProvider } from './migrate.ts';

describe('migration registry', () => {
  it('uses ordered, gapless NNNN_slug names and forward-only migrations', async () => {
    const all = await migrationProvider.getMigrations();
    const names = Object.keys(all);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual([...names].sort());
    names.forEach((name, index) => {
      expect(name).toMatch(/^\d{4}_[a-z0-9_]+$/u);
      expect(Number(name.slice(0, 4))).toBe(index + 1);
      expect(all[name] !== undefined && 'down' in all[name]).toBe(false);
    });
  });
});
