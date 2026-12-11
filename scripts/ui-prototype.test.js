import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// Static checks of the knowledge UI design prototype (docs/design/knowledge-ui/prototype/):
// the theme bootstrap semantics, CSP-clean markup (D-083 profile: no inline code or styles)
// and the "no hard-coded colour" rule behind the shared semantic tokens.
const dir = new URL('../docs/design/knowledge-ui/prototype/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');
const html = read('index.html');
const css = read('prototype.css');
const js = read('prototype.js');
const themeInit = read('theme-init.js');
const tokensCss = read('tokens.css');

function runThemeInit(storage) {
  const attributes = new Map();
  const window = {
    get localStorage() {
      if (storage === 'throws') throw new Error('SecurityError');
      return { getItem: (key) => storage[key] ?? null };
    },
  };
  const document = {
    documentElement: { setAttribute: (name, value) => attributes.set(name, value) },
  };
  vm.runInNewContext(themeInit, { window, document });
  return attributes.get('data-theme') ?? null;
}

test('theme bootstrap applies only an explicit Light or Dark choice', () => {
  assert.equal(runThemeInit({ 'noetelia.theme': 'dark' }), 'dark');
  assert.equal(runThemeInit({ 'noetelia.theme': 'light' }), 'light');
});

test('theme bootstrap leaves System (default, invalid or unreadable storage) to the stylesheet', () => {
  assert.equal(runThemeInit({}), null);
  assert.equal(runThemeInit({ 'noetelia.theme': 'system' }), null);
  assert.equal(runThemeInit({ 'noetelia.theme': 'purple' }), null);
  assert.equal(runThemeInit({ 'noetelia.theme': '' }), null);
  assert.equal(runThemeInit('throws'), null);
});

test('the page is clean under script-src self and style-src self', () => {
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.match(match[1], /\ssrc="[^":/]+\.js"/, 'only relative same-origin scripts');
    assert.equal(match[2].trim(), '', 'no inline script body');
  }
  assert.match(html, /<script src="theme-init\.js"><\/script>/, 'blocking bootstrap, no defer');
  assert.ok(html.indexOf('theme-init.js') < html.indexOf('tokens.css'));
  assert.doesNotMatch(js, /createElement\(['"]style['"]\)|innerHTML|eval\(|new Function/);
});

test('element ids are unique and every id reference resolves', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
  const refs = [
    ...html.matchAll(
      /\s(?:for|aria-controls|aria-labelledby|aria-describedby|popovertarget)="([^"]+)"/g,
    ),
  ].flatMap((m) => m[1].split(/\s+/));
  for (const ref of refs) assert.ok(ids.includes(ref), `dangling reference #${ref}`);
});

test('forms and icons: every control has an accessible name source', () => {
  for (const match of html.matchAll(/<input\b([^>]*)>/g)) {
    const attrs = match[1];
    const id = /\sid="([^"]+)"/.exec(attrs)?.[1];
    const named =
      /aria-label=/.test(attrs) ||
      (id !== undefined && new RegExp(`for="${id}"`).test(html)) ||
      /type="(radio|checkbox)"/.test(attrs);
    assert.ok(named, `input without label: ${attrs.trim()}`);
  }
  // Decorative icons are hidden from assistive technology.
  for (const match of html.matchAll(/<svg class="icon"([^>]*)>/g)) {
    assert.match(match[1], /aria-hidden="true"/);
  }
});

test('components use semantic tokens only: no literal colours in the stylesheet', () => {
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /\b(?:rgb|rgba|hsl|hsla|oklch|lab)\(/);
  const defined = new Set([...tokensCss.matchAll(/(--nt-[a-z0-9-]+):/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--nt-[a-z0-9-]+)\)/g)].map((m) => m[1]));
  const missing = [...used].filter((name) => !defined.has(name));
  assert.deepEqual(missing, []);
});

test('rule M-1: matched editor text is editor.fg, also for syntax spans nested in a match', () => {
  for (const cls of ['t-match', 't-match-active']) {
    const rule = `.cm .${cls},\n.cm .${cls} * {\n  color: var(--nt-editor-fg);\n}`;
    assert.ok(css.includes(rule), `.${cls} and its descendants must use editor.fg`);
  }
  // The specimen shows a match inside a syntax span, the case the rule exists for.
  assert.match(html, /<span class="t-code">[^<]*<span class="t-match">[^<]+<\/span>/);
});

test('motion and forced-colours preferences are honoured', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /:focus-visible \{\n {2}outline: 2px solid var\(--nt-border-focus\)/);
});
