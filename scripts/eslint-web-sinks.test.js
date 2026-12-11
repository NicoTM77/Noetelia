// The web application's forbidden DOM sinks (docs/SECURITY.md §4.3.1 item 1): each spelling
// below is reported exactly once, and the safe forms are not. Uses the same rule list as
// eslint.config.js (eslint-web-sinks.js), without type information.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { webSinkRestrictions } from '../eslint-web-sinks.js';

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
  // markup assignment sinks
  'innerHTML assignment': 'el.innerHTML = html;',
  'innerHTML compound assignment': 'el.innerHTML += html;',
  'innerHTML bracket': "el['innerHTML'] = html;",
  'innerHTML template literal': 'el[`innerHTML`] = html;',
  'outerHTML assignment': 'el.outerHTML = html;',
  'outerHTML bracket': "el['outerHTML'] = html;",
  'srcdoc property': 'iframe.srcdoc = html;',
  'srcdoc bracket': "iframe['srcdoc'] = html;",
  // markup-parsing calls
  insertAdjacentHTML: "el.insertAdjacentHTML('beforeend', html);",
  'insertAdjacentHTML bracket': "el['insertAdjacentHTML']('beforeend', html);",
  createContextualFragment: 'const f = range.createContextualFragment(html);',
  setHTMLUnsafe: 'el.setHTMLUnsafe(html);',
  parseHTMLUnsafe: 'const d = Document.parseHTMLUnsafe(html);',
  'new DOMParser': "const d = new DOMParser().parseFromString(html, 'text/html');",
  'window.DOMParser': 'const p = new window.DOMParser();',
  // document.write
  'document.write': 'document.write(html);',
  'document.writeln': 'document.writeln(html);',
  'window.document.write': 'window.document.write(html);',
  'document bracket write': "document['write'](html);",
  // React
  dangerouslySetInnerHTML: 'const x = <div dangerouslySetInnerHTML={{ __html: html }} />;',
  'srcDoc prop': 'const x = <iframe srcDoc={html} />;',
  // KaTeX
  'katex.renderToString': 'const html = katex.renderToString(tex);',
  'katex bracket renderToString': "const html = katex['renderToString'](tex);",
  'katex renderToString import': "import { renderToString } from 'katex';",
  // attributes
  'setAttribute style': "el.setAttribute('style', 'color: red');",
  'setAttribute STYLE': "el.setAttribute('STYLE', 'color: red');",
  'setAttribute srcdoc': "el.setAttribute('srcdoc', html);",
  'setAttribute onclick': "el.setAttribute('onclick', 'x()');",
  'setAttribute template literal': "el.setAttribute(`style`, 'color: red');",
  'setAttributeNS style': "el.setAttributeNS(null, 'style', 'color: red');",
  'setAttributeNS onload': "el.setAttributeNS(null, 'onload', 'x()');",
  'bracket setAttribute style': "el['setAttribute']('style', 'color: red');",
  // string evaluation
  eval: "eval('1');",
  'window.eval': "window.eval('1');",
  'globalThis bracket eval': "globalThis['eval']('1');",
  'new Function': "new Function('return 1');",
  'Function call': "Function('return 1')();",
  'window.Function': "new window.Function('return 1');",
  'string setTimeout': "setTimeout('x()', 0);",
  'string setInterval': "setInterval('x()', 0);",
  'window.setTimeout string': "window.setTimeout('x()', 0);",
  'window.setInterval string': "window.setInterval('x()', 0);",
  'template literal setTimeout': 'setTimeout(`x()`, 0);',
  'concatenated setTimeout': "setTimeout('x' + '()', 0);",
};

for (const [name, code] of Object.entries(FORBIDDEN)) {
  test(`reports ${name}`, () => {
    assert.equal(problems(code).length, 1, code);
  });
}

test('every report points to the rule section that owns it', () => {
  for (const code of Object.values(FORBIDDEN)) {
    for (const message of problems(code)) assert.match(message, /SECURITY\.md §4\.3\.1/, code);
  }
});

test('allows the safe forms', () => {
  const safe = [
    "el.textContent = value; el.setAttribute('href', url); el.style.color = 'red';",
    "el['textContent'] = value; el[key] = value; el[innerHTML] = value;",
    'katex.render(tex, el, { trust: false });',
    "import katex from 'katex'; import { render } from 'katex';",
    'setTimeout(() => { done(); }, 0); window.setTimeout(handler, 10); setInterval(tick, 5);',
    "const x = <p style={{ color: 'red' }}>{text}</p>;",
    "el.setAttribute('class', 'a'); el.setAttribute('data-x', 'y'); el.setAttribute(name, 'y');",
    "el.setAttributeNS(null, 'class', 'a'); el.setAttribute('alt', text);",
    'stream.write(chunk); stream.writeln(line); doc.write(x);',
    'const t = document.createTextNode(text); const f = document.createDocumentFragment(); f.append(t);',
    'const range = document.createRange(); range.selectNodeContents(el);',
    'const x = <iframe src={url} title={title} />;',
  ];
  for (const code of safe) assert.deepEqual(problems(code), [], code);
});
