// Evidence page: editor + live preview + theme switch under the enforced CSP.
// The variant is the first path segment (see e2e/server.ts):
//   /nonce/   editor in the light DOM, style-src 'self' 'nonce-…'        (candidate A)
//   /shadow/  editor in an open shadow root, style-src 'self'            (candidate B)
//   /control/ editor in the light DOM, style-src 'self', no nonce        (negative control)
import katex from 'katex';
import './styles.css';
import 'katex/dist/katex.min.css';

import { parse } from '../../../content/src/index.ts';
import type { DocumentNode } from '../../../content/src/index.ts';
import { renderDocument, type RenderContext } from './render-ast.ts';
import {
  applyStoredPreference,
  effectiveTheme,
  onThemeChange,
  readPreference,
  setPreference,
} from './theme.ts';
import type { ThemePreference } from './theme.ts';

const SAMPLE = `Intro with **strong**, *emphasis*, \`code\` and math $E = mc^2$.

$$
\\int_0^1 x\\,dx = \\tfrac12
$$

[Example](https://example.org/path?q=1) and [Article](noetelia:article/0190a8c4-5e2b-7c3d-8a1f-a47000000001).

`;

const variant = window.location.pathname.split('/')[1] ?? '';
const editorHost = document.getElementById('editor');
const preview = document.getElementById('preview');
const themeSelect = document.getElementById('theme');
if (editorHost === null || preview === null || !(themeSelect instanceof HTMLSelectElement)) {
  throw new Error('evidence page markup is incomplete');
}

const previewElement: HTMLElement = preview;
applyStoredPreference();
themeSelect.value = readPreference();
themeSelect.addEventListener('change', () => {
  setPreference(themeSelect.value as ThemePreference);
});

const config = (await (await fetch('/config.json')).json()) as { videoFrameOrigins: string[] };
const context: RenderContext = {
  mediaUrl: (id) => `/media/${id}`,
  routeHref: (kind, id) => `#/${kind}/${id}`,
  videoFrameOrigins: config.videoFrameOrigins,
};

function show(source: string): void {
  const result = parse(source);
  if (result.ok) {
    renderDocument(result.ast, previewElement, context);
  } else {
    const list = document.createElement('ul');
    for (const error of result.errors) {
      const item = document.createElement('li');
      item.textContent = `${error.code}: ${error.message}`;
      list.appendChild(item);
    }
    previewElement.replaceChildren(list);
  }
}

// The editor is a lazy chunk (D-078): this also exercises Vite's dynamic-import preload helper
// under the CSP.
const { createEditor } = await import('./editor.ts');

let parent: HTMLElement | ShadowRoot = editorHost;
let nonce: string | undefined;
if (variant === 'shadow') {
  parent = editorHost.attachShadow({ mode: 'open' });
  const mount = document.createElement('div');
  mount.style.height = '100%'; // CSSOM, allowed under style-src
  parent.appendChild(mount);
  parent = mount;
} else if (variant === 'nonce') {
  const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]');
  nonce = meta?.nonce === '' ? undefined : meta?.nonce;
}

const editor = createEditor({
  parent,
  nonce,
  doc: SAMPLE,
  theme: effectiveTheme(),
  onChange: show,
});
onThemeChange((theme) => {
  editor.setTheme(theme);
});
show(SAMPLE);

// Test hook of the evidence page only: render a hand-built (hostile) AST.
(globalThis as { renderAst?: (ast: DocumentNode) => void }).renderAst = (ast) => {
  renderDocument(ast, previewElement, context);
};
document.documentElement.setAttribute('data-ready', variant);

// Test hook of the evidence page only, deliberately the *forbidden* way: KaTeX HTML string put
// into the DOM with innerHTML. The tests use it to show why `renderToString` is not allowed
// (its markup carries `style` attributes, which style-src refuses).
(globalThis as { innerHtmlProbe?: (tex: string) => void }).innerHtmlProbe = (tex) => {
  const host = document.createElement('div');
  host.innerHTML = katex.renderToString(tex, { throwOnError: false, trust: false });
  previewElement.appendChild(host);
};

// Test hook of the evidence page only: dynamic code evaluation from the page's own script. (An
// `evaluate` from the test runner is exempt from the CSP eval check, so it cannot be used.)
(globalThis as { evalProbe?: (code: string) => unknown }).evalProbe = (code) => {
  const results: Record<string, boolean> = {};
  try {
    (0, eval)(code);
    results['eval'] = true;
  } catch {
    results['eval'] = false;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    new Function(code)();
    results['function'] = true;
  } catch {
    results['function'] = false;
  }
  return results;
};
