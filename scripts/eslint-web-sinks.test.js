// The web application's forbidden DOM sinks (docs/SECURITY.md §4.3.2): each one is reported, and
// the safe forms are not. Uses the same rule list as eslint.config.js, without type information.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { webSinkRestrictions } from '../eslint.config.js';

const linter = new Linter();
const config = [
  {
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: { 'no-restricted-syntax': ['error', ...webSinkRestrictions] },
  },
];

/** @param {string} code */
function problems(code) {
  return linter.verify(code, config, { filename: 'sample.tsx' }).map((m) => m.message);
}

const FORBIDDEN = {
  'innerHTML assignment': 'el.innerHTML = html;',
  'outerHTML assignment': 'el.outerHTML = html;',
  insertAdjacentHTML: "el.insertAdjacentHTML('beforeend', html);",
  'document.write': 'document.write(html);',
  'document.writeln': 'document.writeln(html);',
  dangerouslySetInnerHTML: 'const x = <div dangerouslySetInnerHTML={{ __html: html }} />;',
  'katex.renderToString': 'const html = katex.renderToString(tex);',
  'setAttribute style': "el.setAttribute('style', 'color: red');",
  'setAttribute srcdoc': "el.setAttribute('srcdoc', html);",
  'setAttribute onclick': "el.setAttribute('onclick', 'x()');",
  eval: "eval('1');",
  'new Function': "new Function('return 1');",
  'string setTimeout': "setTimeout('x()', 0);",
  'string setInterval': "setInterval('x()', 0);",
};

for (const [name, code] of Object.entries(FORBIDDEN)) {
  test(`reports ${name}`, () => {
    assert.equal(problems(code).length, 1, code);
  });
}

test('allows the safe forms', () => {
  const safe = [
    "el.textContent = value; el.setAttribute('href', url); el.style.color = 'red';",
    'katex.render(tex, el, { trust: false });',
    'setTimeout(() => { done(); }, 0);',
    "const x = <p style={{ color: 'red' }}>{text}</p>;",
    "el.setAttribute('class', 'a'); el.setAttribute('data-x', 'y');",
  ];
  for (const code of safe) assert.deepEqual(problems(code), [], code);
});
