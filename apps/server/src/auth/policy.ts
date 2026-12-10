import { readFileSync } from 'node:fs';

import type { ValidationItem } from '../http/problem.ts';

/**
 * Password acceptance rules (D-036, FR-AUTH-006, docs/SECURITY.md §2.1/§2.2): at least 15 and at
 * most 256 characters (Unicode code points, no normalization), no composition rules, and an
 * offline blocklist of common and breached passwords consulted whenever a password is
 * established or changed. No external lookup is made.
 */

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 256;

const BLOCKLIST_FILE = new URL('./data/password-blocklist.txt', import.meta.url);

let blocklist: ReadonlySet<string> | undefined;

/** Parses the generated blocklist file: one lower-case entry per line, `#` comments. */
export function parseBlocklist(text: string): Set<string> {
  const entries = new Set<string>();
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    entries.add(line);
  }
  return entries;
}

function loadBlocklist(): ReadonlySet<string> {
  blocklist ??= parseBlocklist(readFileSync(BLOCKLIST_FILE, 'utf8'));
  return blocklist;
}

/** Number of entries in the bundled blocklist (used by tests and the startup log). */
export function blocklistSize(): number {
  return loadBlocklist().size;
}

/**
 * Case-insensitive match against the blocklist, also ignoring surrounding whitespace, because
 * "password1234567 " is no stronger than "password1234567".
 */
export function isBlocklisted(
  password: string,
  list: ReadonlySet<string> = loadBlocklist(),
): boolean {
  return list.has(password.toLowerCase()) || list.has(password.trim().toLowerCase());
}

/** Code points, not UTF-16 units, so an emoji counts as one character (NIST SP 800-63B-4). */
export function passwordLength(password: string): number {
  return Array.from(password).length;
}

/**
 * Checks a new password against the policy. Messages never include the password. Returns
 * validation items located at `path` (a JSON pointer into the request body).
 */
export function checkPasswordPolicy(
  password: string,
  path: string,
  list?: ReadonlySet<string>,
): ValidationItem[] {
  const item = (code: string, message: string): ValidationItem[] => [
    { location: 'body', path, code, message },
  ];
  if (!password.isWellFormed()) return item('invalid_format', 'Not a valid Unicode string.');
  const length = passwordLength(password);
  if (length < PASSWORD_MIN_LENGTH) {
    return item('too_short', `Must have at least ${String(PASSWORD_MIN_LENGTH)} characters.`);
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return item('too_long', `Must have at most ${String(PASSWORD_MAX_LENGTH)} characters.`);
  }
  if (isBlocklisted(password, list)) {
    return item('domain_rule', 'This password is on the list of common or breached passwords.');
  }
  return [];
}
