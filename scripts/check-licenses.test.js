import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED_LICENSES, evaluateReport, isAllowedExpression } from './check-licenses.js';

test('D-007 permissive licences and MPL-2.0 are allowed', () => {
  for (const id of [
    'MIT',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'Apache-2.0',
    'ISC',
    '0BSD',
    'Zlib',
    'MPL-2.0',
  ]) {
    assert.ok(isAllowedExpression(id), id);
  }
  assert.equal(ALLOWED_LICENSES.size, 8);
});

test('copyleft and source-available licences are rejected (D-007)', () => {
  for (const id of [
    'GPL-3.0-only',
    'GPL-2.0-or-later',
    'LGPL-3.0-or-later',
    'AGPL-3.0-or-later',
    'EPL-2.0',
    'SSPL-1.0',
    'BUSL-1.1',
    'Elastic-2.0',
    'Commons-Clause',
    'Unknown',
    'UNLICENSED',
    '',
  ]) {
    assert.equal(isAllowedExpression(id), false, id);
  }
});

test('SPDX expressions: OR needs one allowed alternative, AND needs all', () => {
  assert.ok(isAllowedExpression('(MIT OR GPL-3.0-only)'));
  assert.ok(isAllowedExpression('GPL-3.0-only OR Apache-2.0'));
  assert.ok(isAllowedExpression('MIT AND Zlib'));
  assert.equal(isAllowedExpression('MIT AND GPL-3.0-only'), false);
  assert.equal(isAllowedExpression('GPL-3.0-only OR LGPL-2.1-only'), false);
  assert.ok(isAllowedExpression('(MIT AND (BSD-3-Clause OR GPL-2.0-only))'));
  assert.equal(isAllowedExpression('GPL-2.0-only WITH Classpath-exception-2.0'), false);
});

test('malformed expressions throw instead of passing', () => {
  assert.throws(() => isAllowedExpression('(MIT'));
  assert.throws(() => isAllowedExpression('MIT OR'));
  assert.throws(() => isAllowedExpression('MIT)'));
});

test('report evaluation: violations, exceptions and unparsable licences', () => {
  const result = evaluateReport({
    MIT: [{ name: 'left-pad', versions: ['1.3.0'] }],
    'GPL-3.0-only': [{ name: 'copyleft-lib', versions: ['2.0.0'] }],
    'AGPL-1.0': [{ name: 'citeproc', versions: ['2.4.63'] }],
    '(MIT': [{ name: 'broken-meta', versions: ['0.0.1'] }],
    Unknown: [{ name: 'no-licence', versions: ['1.0.0'] }],
  });
  assert.equal(result.checked, 5);
  assert.deepEqual(result.exempted, ['citeproc@2.4.63 (AGPL-1.0) — exception D-045 / ADR-0005']);
  assert.deepEqual(result.violations.sort(), [
    'broken-meta@0.0.1 ((MIT)',
    'copyleft-lib@2.0.0 (GPL-3.0-only)',
    'no-licence@1.0.0 (Unknown)',
  ]);
});
