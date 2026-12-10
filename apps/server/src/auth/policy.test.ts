import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  blocklistSize,
  checkPasswordPolicy,
  isBlocklisted,
  parseBlocklist,
  passwordLength,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from './policy.ts';

const GOOD = 'tangerine-orbit-quiet-lantern';

describe('password policy (D-036, SEC-P1)', () => {
  it('fixes the approved bounds: at least 15, at most 256, at least 64 accepted', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(15);
    expect(PASSWORD_MAX_LENGTH).toBe(256);
    expect(PASSWORD_MAX_LENGTH).toBeGreaterThanOrEqual(64);
  });

  it('rejects 14 characters and accepts exactly 15', () => {
    expect(checkPasswordPolicy('xK9#mQ2$vL7!pR', '/p')).toEqual([
      {
        location: 'body',
        path: '/p',
        code: 'too_short',
        message: 'Must have at least 15 characters.',
      },
    ]);
    expect(checkPasswordPolicy('xK9#mQ2$vL7!pRz', '/p')).toEqual([]);
  });

  it('accepts a password of 64 characters and the 256-character maximum, rejects 257', () => {
    expect(checkPasswordPolicy('a1B2'.repeat(16), '/p')).toEqual([]);
    const max = 'q7Zx'.repeat(64);
    expect(passwordLength(max)).toBe(256);
    expect(checkPasswordPolicy(max, '/p')).toEqual([]);
    expect(checkPasswordPolicy(`${max}x`, '/p')).toMatchObject([{ code: 'too_long' }]);
  });

  it('counts Unicode code points, not UTF-16 units or bytes', () => {
    expect(passwordLength('🔐🔐🔐')).toBe(3);
    // 15 emoji = 15 characters (30 UTF-16 units, 60 UTF-8 bytes).
    expect(checkPasswordPolicy('🔐'.repeat(15), '/p')).toEqual([]);
    expect(checkPasswordPolicy('🔐'.repeat(14), '/p')).toMatchObject([{ code: 'too_short' }]);
  });

  it('imposes no composition rules', () => {
    expect(checkPasswordPolicy('onlylowercaseletters', '/p')).toEqual([]);
    expect(checkPasswordPolicy('12345678901234567890'.replace(/(.)/gu, '$1') + 'x', '/p')).toEqual(
      [],
    );
  });

  it('rejects strings that are not well-formed Unicode', () => {
    expect(checkPasswordPolicy(`${GOOD}\ud800`, '/p')).toMatchObject([{ code: 'invalid_format' }]);
  });

  it('never echoes the password in the message', () => {
    const items = checkPasswordPolicy('password1234567', '/p');
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain('password1234567');
  });
});

describe('offline blocklist', () => {
  it('is bundled with the application and large enough to be meaningful', () => {
    expect(blocklistSize()).toBeGreaterThan(10_000);
  });

  it('lists only entries that the length rule would not already reject', () => {
    const text = readFileSync(new URL('./data/password-blocklist.txt', import.meta.url), 'utf8');
    for (const line of text.split('\n')) {
      if (line === '' || line.startsWith('#')) continue;
      expect(Array.from(line).length, line).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
      expect(line, line).toBe(line.toLowerCase());
    }
  });

  it('cites its source and the licence of that source', () => {
    const header = readFileSync(
      new URL('./data/password-blocklist.txt', import.meta.url),
      'utf8',
    ).slice(0, 1200);
    expect(header).toContain('SecLists');
    expect(header).toContain('MIT');
    const licence = readFileSync(new URL('./data/SecLists-LICENSE.txt', import.meta.url), 'utf8');
    expect(licence).toContain('MIT License');
    expect(licence).toContain('Daniel Miessler');
  });

  it('rejects a well-known long password, case-insensitively and ignoring outer whitespace', () => {
    const known = 'passwordpassword';
    expect(isBlocklisted(known)).toBe(true);
    expect(checkPasswordPolicy(known, '/p')).toMatchObject([{ code: 'domain_rule' }]);
    expect(isBlocklisted(known.toUpperCase())).toBe(true);
    expect(isBlocklisted(`  ${known}  `)).toBe(true);
    expect(isBlocklisted(GOOD)).toBe(false);
  });

  it('rejects project-specific strings', () => {
    expect(isBlocklisted('noeteliapassword')).toBe(true);
    expect(isBlocklisted('NoeteliaAdministrator')).toBe(true);
  });

  it('parses the file format (comments, blank lines, one entry per line)', () => {
    const set = parseBlocklist('# comment\n\nalpha-alpha-alpha\nbeta-beta-beta-beta\n');
    expect([...set]).toEqual(['alpha-alpha-alpha', 'beta-beta-beta-beta']);
    expect(checkPasswordPolicy('alpha-alpha-alpha', '/p', set)).toMatchObject([
      { code: 'domain_rule' },
    ]);
    expect(checkPasswordPolicy('alpha-alpha-alpha!', '/p', set)).toEqual([]);
  });
});
