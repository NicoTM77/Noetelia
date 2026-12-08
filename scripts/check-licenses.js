#!/usr/bin/env node
// Dependency licence check (D-007, D-045/ADR-0005; docs/CI_CD.md §6; NFR-SEC-007).
//
// Fails when a production dependency (`dependencies`/`optionalDependencies` of any workspace
// package, i.e. what is shipped in the image or served to clients) carries a licence that is not
// on the D-007 permissive allow-list. Development-only tooling is not checked (D-007).
//
// usage: node scripts/check-licenses.js                 (runs `pnpm -r licenses list --prod --json`)
//        node scripts/check-licenses.js <report.json>   (reads a saved pnpm report; used by tests)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// D-007: permissive licences and MPL-2.0 are allowed for shipped components.
export const ALLOWED_LICENSES = new Set([
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'ISC',
  '0BSD',
  'Zlib',
  'MPL-2.0',
]);

// Approved licence exceptions: package name -> decision. Everything else needs an accepted ADR
// before it may be listed here (D-007); the card that adds the dependency adds the entry.
export const EXCEPTIONS = new Map([
  // D-045 / ADR-0005: citeproc-js is used under its AGPL-3.0-or-later option
  // (npm metadata reports an inaccurate "AGPL-1.0", D-045).
  ['citeproc', 'D-045 / ADR-0005'],
]);

/**
 * Evaluates an SPDX licence expression: `OR` = any alternative qualifies, `AND` = all must qualify,
 * parentheses group. `X WITH Y` is kept as one identifier, so it is allowed only if listed verbatim.
 * @param {string} expression
 * @param {ReadonlySet<string>} allowed
 * @returns {boolean}
 */
export function isAllowedExpression(expression, allowed = ALLOWED_LICENSES) {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  // Operators bind: AND tighter than OR.
  function parseOr() {
    let result = parseAnd();
    while (peek()?.toUpperCase() === 'OR') {
      next();
      const rhs = parseAnd();
      result = result || rhs;
    }
    return result;
  }
  function parseAnd() {
    let result = parseAtom();
    while (peek()?.toUpperCase() === 'AND') {
      next();
      const rhs = parseAtom();
      result = result && rhs;
    }
    return result;
  }
  function parseAtom() {
    const token = next();
    if (token === undefined)
      throw new Error(`unexpected end of licence expression "${expression}"`);
    if (token === '(') {
      const inner = parseOr();
      if (next() !== ')') throw new Error(`unbalanced parentheses in "${expression}"`);
      return inner;
    }
    if (token === ')') throw new Error(`unexpected ")" in "${expression}"`);
    let id = token;
    if (peek()?.toUpperCase() === 'WITH') {
      next();
      id = `${id} WITH ${String(next())}`;
    }
    return allowed.has(id);
  }

  if (tokens.length === 0) return false;
  const result = parseOr();
  if (pos !== tokens.length) throw new Error(`cannot parse licence expression "${expression}"`);
  return result;
}

/**
 * @param {Record<string, { name: string, versions?: string[] }[]>} report pnpm licences report,
 *   keyed by the licence string as reported by the package.
 * @returns {{ checked: number, violations: string[], exempted: string[] }}
 */
export function evaluateReport(report) {
  const violations = [];
  const exempted = [];
  const seen = new Set();
  for (const [license, packages] of Object.entries(report)) {
    for (const pkg of packages) {
      const label = `${pkg.name}@${(pkg.versions ?? []).join(',')} (${license})`;
      seen.add(label);
      const exception = EXCEPTIONS.get(pkg.name);
      if (exception !== undefined) {
        exempted.push(`${label} — exception ${exception}`);
        continue;
      }
      let ok;
      try {
        ok = isAllowedExpression(license);
      } catch {
        ok = false; // unparsable or "Unknown" → fail closed
      }
      if (!ok) violations.push(label);
    }
  }
  return { checked: seen.size, violations, exempted };
}

function main() {
  const [input] = process.argv.slice(2);
  const raw =
    input === undefined
      ? execFileSync('pnpm', ['-r', 'licenses', 'list', '--prod', '--json'], {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        })
      : readFileSync(input, 'utf8');
  const report = JSON.parse(raw);
  const { checked, violations, exempted } = evaluateReport(report);
  console.log(`Checked ${String(checked)} production dependencies against the D-007 allow-list.`);
  for (const line of exempted) console.log(`exception: ${line}`);
  if (violations.length > 0) {
    console.error('\nLicences not allowed by D-007 (an approved ADR/exception is required):');
    for (const line of violations) console.error(`  - ${line}`);
    process.exit(1);
  }
  console.log('Licence check passed.');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
