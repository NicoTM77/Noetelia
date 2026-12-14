import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CSS_PATH,
  checkStructure,
  contrastRatio,
  evaluatePairings,
  loadTokens,
  WEB_CSS_PATH,
  renderCss,
} from './ui-tokens.js';

const tokens = loadTokens();

test('contrast ratio matches published WCAG reference values', () => {
  assert.equal(contrastRatio('#000000', '#FFFFFF').toFixed(2), '21.00');
  assert.equal(contrastRatio('#FFFFFF', '#FFFFFF').toFixed(2), '1.00');
  // #767676 on white is the well-known smallest grey that reaches 4.5:1 (4.54).
  assert.equal(contrastRatio('#767676', '#FFFFFF').toFixed(2), '4.54');
  assert.ok(
    contrastRatio('#777777', '#FFFFFF') >= 4.4 && contrastRatio('#777777', '#FFFFFF') < 4.5,
  );
  // Symmetric in its arguments.
  assert.equal(contrastRatio('#0A5379', '#F6F7F9'), contrastRatio('#F6F7F9', '#0A5379'));
});

test('light and dark define the same tokens with valid values', () => {
  assert.deepEqual(checkStructure(tokens), []);
});

test('every real foreground/background pairing meets its minimum in both themes', () => {
  const results = evaluatePairings(tokens);
  assert.ok(results.length >= 150, `only ${results.length} pairings`);
  const failing = results.filter((r) => !r.pass);
  assert.deepEqual(
    failing.map((r) => `${r.theme}: ${r.fg} on ${r.bg} ${r.ratio.toFixed(2)} < ${r.min}`),
    [],
  );
});

test('the editor colours are covered on every background the editor draws', () => {
  const pairs = new Set(tokens.pairings.map((p) => `${p.fg}|${p.bg}`));
  const syntax = Object.keys(tokens.themes.light).filter((n) => n.startsWith('syn.'));
  assert.ok(syntax.length >= 10);
  for (const name of syntax) {
    for (const bg of ['editor.bg', 'editor.line-active', 'editor.selection']) {
      assert.ok(pairs.has(`${name}|${bg}`), `${name} on ${bg} is not checked`);
    }
  }
  for (const key of [
    'editor.fg|editor.bg',
    'editor.fg|editor.selection',
    'editor.fg|editor.match.bg',
    'editor.fg|editor.match-active.bg',
    'editor.gutter.fg|editor.gutter.bg',
    'editor.cursor|editor.bg',
    'editor.lint.underline|editor.bg',
    'editor.lint.underline|editor.line-active',
    'editor.lint.underline|editor.selection',
    'editor.lint.underline|editor.match.bg',
    'editor.lint.underline|editor.match-active.bg',
  ]) {
    assert.ok(pairs.has(key), `${key} is not checked`);
  }
});

test('rule M-1: matched text is editor.fg, so no syntax colour is drawn on a match background', () => {
  const matchBackgrounds = ['editor.match.bg', 'editor.match-active.bg'];
  const onMatch = tokens.pairings.filter((p) => matchBackgrounds.includes(p.bg));
  assert.ok(onMatch.length >= 4);
  for (const p of onMatch) {
    assert.ok(
      p.fg === 'editor.fg' || p.fg === 'editor.lint.underline',
      `${p.fg} on ${p.bg}: only editor.fg and the lint underline appear on a match (README §7.4)`,
    );
  }
  for (const theme of ['light', 'dark']) {
    for (const bg of matchBackgrounds) {
      const text = contrastRatio(tokens.themes[theme]['editor.fg'], tokens.themes[theme][bg]);
      const underline = contrastRatio(
        tokens.themes[theme]['editor.lint.underline'],
        tokens.themes[theme][bg],
      );
      assert.ok(text >= 4.5, `${theme} editor.fg on ${bg}: ${text.toFixed(2)}`);
      assert.ok(underline >= 3, `${theme} lint underline on ${bg}: ${underline.toFixed(2)}`);
    }
  }
});

test('focus ring, control boundary and link pairings exist for each surface', () => {
  const pairs = new Set(tokens.pairings.map((p) => `${p.fg}|${p.bg}`));
  for (const bg of ['bg.canvas', 'bg.surface', 'bg.raised', 'bg.topbar', 'bg.sunken']) {
    assert.ok(pairs.has(`border.focus|${bg}`), `focus ring on ${bg}`);
    assert.ok(pairs.has(`text.primary|${bg}`), `primary text on ${bg}`);
  }
  for (const bg of ['bg.canvas', 'bg.surface', 'bg.raised']) {
    assert.ok(pairs.has(`border.control|${bg}`), `control boundary on ${bg}`);
  }
});

test('a failing pairing is detected (the check can fail)', () => {
  const broken = structuredClone(tokens);
  broken.themes.dark['text.secondary'] = '#3A4350';
  const failing = evaluatePairings(broken).filter((r) => !r.pass);
  assert.ok(failing.length > 0);
  assert.ok(failing.every((r) => r.theme === 'dark' && r.fg === 'text.secondary'));
});

test('structure problems are reported', () => {
  const broken = structuredClone(tokens);
  delete broken.themes.dark['bg.canvas'];
  broken.themes.light['text.primary'] = 'black';
  broken.pairings.push({ fg: 'text.primary', bg: 'bg.nope', min: 4.5, use: 'x' });
  broken.pairings.push({ fg: 'text.primary', bg: 'bg.scrim', min: 4.5, use: 'y' });
  const problems = checkStructure(broken);
  assert.ok(problems.some((p) => p.includes('dark: missing token bg.canvas')));
  assert.ok(problems.some((p) => p.includes('invalid value black')));
  assert.ok(problems.some((p) => p.includes('unknown token bg.nope')));
  assert.ok(problems.some((p) => p.includes('bg.scrim is not an opaque')));
});

test('the generated stylesheet is current and follows OS dark mode only unless Light is chosen', () => {
  const css = renderCss(tokens);
  assert.equal(readFileSync(CSS_PATH, 'utf8'), css);
  assert.match(
    css,
    /@media \(prefers-color-scheme: dark\) \{\n {2}:root:not\(\[data-theme='light'\]\)/,
  );
  assert.match(css, /:root\[data-theme='dark'\] \{/);
  assert.equal((css.match(/--nt-bg-canvas:/g) ?? []).length, 3);
  assert.doesNotMatch(css, /!important/);
});

test('the application ships the same generated token sheet as the prototype (no drift, card v0.2-11)', () => {
  assert.equal(readFileSync(WEB_CSS_PATH, 'utf8'), renderCss(tokens));
  assert.equal(readFileSync(WEB_CSS_PATH, 'utf8'), readFileSync(CSS_PATH, 'utf8'));
});
