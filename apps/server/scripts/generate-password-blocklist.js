#!/usr/bin/env node
// Generates apps/server/src/auth/data/password-blocklist.txt (SEC-P1 disposition, D-036).
//
// Usage: node scripts/generate-password-blocklist.js <output> <source.txt>...
//
// Input: SecLists "Passwords/Common-Credentials" files (MIT; see src/auth/data/README.md for the
// pinned commit and file checksums). The output holds every distinct entry that is at least as long
// as the minimum password length (15 characters, counted in Unicode code points), lower-cased, one
// per line, sorted, preceded by '#' comment lines. Shorter entries are omitted because the length
// rule already rejects them. Project-specific strings are appended.
//
// The script runs offline; the application never fetches a blocklist at run time.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const MIN_LENGTH = 15;
const PROJECT_STRINGS = [
  'noetelia',
  'noeteliapassword',
  'noeteliaadministrator',
  'noeteliaownerpassword',
  'noetelia-password',
  'noetelia-admin-password',
];

const [output, ...inputs] = process.argv.slice(2);
if (output === undefined || inputs.length === 0) {
  console.error('usage: generate-password-blocklist.js <output> <source.txt>...');
  process.exit(2);
}

const entries = new Set(PROJECT_STRINGS.filter((entry) => [...entry].length >= MIN_LENGTH));
const stats = [];
for (const input of inputs) {
  const bytes = readFileSync(input);
  let kept = 0;
  for (const line of bytes.toString('utf8').split(/\r?\n/u)) {
    const entry = line.trim().toLowerCase();
    if ([...entry].length >= MIN_LENGTH && !entry.startsWith('#')) {
      entries.add(entry);
      kept += 1;
    }
  }
  stats.push(
    `# source: ${input.split('/').pop()} sha256=${createHash('sha256').update(bytes).digest('hex')} kept=${String(kept)}`,
  );
}

const sorted = [...entries].sort();
const header = [
  '# Noetelia offline password blocklist (D-036, SEC-P1). Generated; do not edit by hand.',
  '# Derived from SecLists (MIT licence, Copyright (c) 2018 Daniel Miessler), see README.md.',
  `# Entries shorter than ${String(MIN_LENGTH)} characters are omitted (rejected by the length rule).`,
  ...stats,
  `# entries: ${String(sorted.length)}`,
];
writeFileSync(output, `${[...header, ...sorted].join('\n')}\n`);
console.log(`wrote ${String(sorted.length)} entries to ${output}`);
