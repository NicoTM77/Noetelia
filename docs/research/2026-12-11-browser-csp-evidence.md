# Browser-security evidence: CodeMirror, KaTeX, theme bootstrap and outbound requests under an enforced CSP

> **Status:** Research note and evidence for the specification in
> [`../SECURITY.md`](../SECURITY.md) §4.3 (SEC-P4, BR-20). Not a decision itself; the owner adopted
> §4.3 in D-084 (the matrix and the link-check minimum policy with conditions).
>
> **Date:** 2026-12-11 · **Card:** v0.2-1 (issue #32) · **Code:**
> [`packages/browser-security`](../../packages/browser-security/) · **Hand-off:** card v0.2-11

## Question

The knowledge UI is a React SPA served from the application's own origin with CodeMirror 6 (D-019),
KaTeX and a Light/Dark/System theme (D-041; card v0.2-11). Which policy can the server enforce
**without** `'unsafe-inline'`, and does the editor still behave in every browser of the matrix?

## Method

`packages/browser-security` contains

- `src/headers.ts`: the header profile as code (23 unit tests);
- `e2e/app`: an evidence page built with Vite exactly as the application is expected to be built
  (lazy editor chunk, `html.cspNonce`, `assetsInlineLimit: 0`), with CodeMirror 6 (Markdown, history,
  autocomplete, search, highlight style, theme tokens as CSS custom properties), the shared parser
  `@noetelia/content`, a reference AST renderer, KaTeX, the theme switch and the bootstrap script;
- `e2e/server.ts`: a small server that applies the profile per variant and runs two loopback
  "third-party" origins that log every request they receive (a video provider that is allow-listed in
  `frame-src`, and an "attacker" origin that is not);
- Playwright specs that drive Chromium, Firefox and WebKit. A fixture records every
  `securitypolicyviolation` event (also from frames), page error, console error **and warning** and
  request from before the first script of the page.

Variants (path prefix): `/nonce/` (editor in the light DOM, `style-src 'self' 'nonce-…'`), `/shadow/`
(editor in a shadow root, `style-src 'self'`), `/control/` (light DOM, no nonce: must break),
`/inline-bootstrap/` (inline theme script: must be refused), `/late-bootstrap/` (bootstrap waits for the
application module: must flash), `/no-csp` (a page with no policy: the outbound vectors must arrive).

## Environment

Playwright **1.65.2** (pinned; 1.66.0 was inside the repository's `minimumReleaseAge` window and was not
admitted), Linux x86-64, headless, browsers as downloaded by that Playwright version:
**Chromium 159.0.8154.6, Firefox 159.0, WebKit 27.2** (Playwright's WebKit build, not Safari). Node 26.12.1,
pnpm 12.26.0, Vite 8.4.1, `@codemirror/view` 6.44.2, `style-mod` 4.1.5, KaTeX 0.19.1. The agent host lacks
the system libraries Firefox and WebKit need, so they were provided from unpacked Debian packages through
`LD_LIBRARY_PATH` (no system change); CI installs them with `playwright install --with-deps`.

Commands (from the repository root, after `pnpm install`):

```
pnpm --filter @noetelia/browser-security run test        # 23 unit tests
pnpm --filter @noetelia/browser-security run test:browsers   # 63 browser tests
node --test scripts/eslint-web-sinks.test.js              # 46 lint-rule tests
```

## Results

All 63 browser tests passed: **21 per engine** (Chromium, Firefox, WebKit), 0 failed, 0 flaky, 0 skipped
(`test-results/report.json`: expected 63, unexpected 0, flaky 0). The same full run also passed `pnpm lint`,
`pnpm format:check`, `pnpm typecheck`, `pnpm test` (all packages) and `pnpm test:scripts`.

| Spec | What it proves | Result |
|---|---|---|
| `csp-editor.spec.ts` (nonce, shadow × 3 engines) | Base theme, our theme tokens, syntax token colours, gutter, active line, tooltip, search match and panel have the **computed** values; typing updates the preview with KaTeX; the autocomplete popup is visible, inside the viewport, selected-row colour correct, navigable, inserts; search panel finds and highlights; Dark, System (emulated OS change) and explicit Light behave; contrast ≥ 7:1 (editor text) and ≥ 4.5:1 (gutter); no violation, no page error, no console error/warning, only same-origin requests | 6/6 |
| `csp-controls.spec.ts` | Control: light-DOM editor without nonce is refused (`style-src-elem`) and unstyled (`.cm-scroller` is `display: block`) in all three; shadow editor has `adoptedStyleSheets` and no `<style>`; nonce variant has exactly one `<style>`, a fresh nonce per response, no placeholder left, `.nonce` readable and attribute hidden; injected inline `<script>`, `onload` handler, `style` attribute, un-nonced `<style>`, `eval`, `new Function` and `javascript:` URL are all refused and report their directive, while CSSOM styling still applies; inline bootstrap script is refused | 18/18 |
| `csp-render.spec.ts` | Hostile text, links (`javascript:`, mixed case, newline-split, `data:`, `vbscript:`), ids, code language, media ids (path traversal), callout kind and citation strings render inert; hostile citation kind/stance and internal-link kind are dropped (a refused internal link keeps its label) and free text stays text in `alt`/`title`; TeX (`\href`, `\url`, `\includegraphics`, `\html*`, `\input`, macro bomb) does nothing and requests nothing; `\color` works through the CSSOM; `renderToString` + `innerHTML` is refused; video facade makes no request before the click, one request after, unlisted/invalid providers never load; 18 outbound vectors all refused, with a no-policy control showing they fire | 21/21 |
| `theme.spec.ts` | `data-theme` is set before the first paint although the application module is delayed 600 ms; the control variant shows a flash is detected; System needs no JavaScript; Light survives a dark OS; unavailable storage causes no error; the choice persists across reload | 18/18 |

### Why the nonce is needed (measured)

`style-mod` 4.1.5 (`StyleSet`): `if (!root.head && root.adoptedStyleSheets && CSSStyleSheet)` adopts a
constructable style sheet, else creates a `<style>` element (with the nonce when given). A *document* has
`head`, so CodeMirror in the light DOM always appends one `<style>` element; a *shadow root* has none, so it
adopts a sheet. The negative control confirms it in all three engines:

| Engine | `/control` (light DOM, no nonce) | `/nonce` | `/shadow` |
|---|---|---|---|
| Chromium 159 | `style-src-elem` violation, `.cm-scroller` `display: block` | no violation, `flex` | no violation, `flex` |
| Firefox 159 | same | same | same |
| WebKit 27.2 | same | same | same |

### Outbound vectors (18) against an unlisted origin

Requests that reached the origin **without** a policy (`/no-csp`): Chromium 17, Firefox 15, WebKit 16
(fetch, xhr, beacon, websocket, eventsource, image, script, stylesheet, iframe, object, embed, video, audio,
form, module import for all three; `ping` and `prefetch` in Chromium, `ping` in WebKit; `<base>` makes no
request by itself). With the application document policy: **none** of the 18 reached it in any engine; the
violation reports covered `connect-src`, `img-src`, `script-src`, `style-src`, `frame-src`, `object-src`,
`media-src`, `form-action` and `base-uri`.

## Findings that shaped the specification

1. **CodeMirror needs a style nonce in the light DOM** (above). `EditorView.cspNonce` is the documented
   mechanism; Vite's `html.cspNonce` supplies the `<meta property="csp-nonce">` and the placeholder.
2. **Colours as CSS custom properties** make theme changes free of style injection; the only
   theme-dependent code is the `EditorView.darkTheme` facet in a `Compartment` (the base theme's
   `&light`/`&dark` rules; measured through the gutter border).
3. **`katex.renderToString` is incompatible with the policy**: its markup has `style` attributes
   (16 `style-src-attr` violations in Chromium and zero strut height). `katex.render` builds the DOM and sets
   styles through the CSSOM, which `style-src` does not restrict; so does CodeMirror (`style.cssText`).
4. **Vite inlines small assets as `data:` URLs** by default; `font-src 'self'` and `img-src 'self'` refuse
   them, hence `build.assetsInlineLimit: 0`.
5. **Playwright's `evaluate` is exempt from the CSP `eval` check** (CDP `allowUnsafeEvalBlockedByCSP`); the
   enforcement test therefore calls `eval`/`new Function` from the page's own timer callback.
6. **CodeMirror ignores completion keys for 75 ms** after the popup opens (`interactionDelay`); tests wait.
7. **`Permissions-Policy: bluetooth=()` is an unrecognised feature in Chromium** and prints a console
   warning; the zero-warning assertion caught it and the feature was removed from the list.
8. **WebKit prints a console note** that the document is not cross-origin isolated when `COOP: same-origin`
   is set without `COEP`; COEP is deliberately not used (it would break provider iframes). The note is
   informational and appears on repeated navigations, not in the tests' single-load flows.
9. **Other libraries (source scan only):** `react-aria-components` 1.23.0 adopts a constructable style sheet
   in `TokenField` only; `@tanstack/react-router` uses `dangerouslySetInnerHTML` in its SSR script/head
   assets (not for an SPA); `react-dom`, `@tanstack/react-query` do not create `<style>` elements. Card
   v0.2-11 verifies the real UI at runtime.

## Limits

The page is a harness and the renderer a reference implementation; the real UI card repeats the tests on
the real UI. Playwright WebKit/Firefox on Linux are not Safari or Firefox on user machines; no real Safari
(macOS, iOS), assistive-technology, IME or touch run was made, and floor versions were not tested. Trusted
Types and a CSP reporting endpoint were not evaluated. The server-side link-check profile is specified
(`SECURITY.md` §4.3.3), not implemented.

## Hand-off to card v0.2-11

See `SECURITY.md` §4.3.7. In short: serve the document with `documentHeaders({ styleNonce, publicOrigin,
videoFrameOrigins })`, replace the Vite placeholder per response, mount CodeMirror in the light DOM with
`EditorView.cspNonce`, use `katex.render` and the renderer rules, keep `assetsInlineLimit: 0`, run the
four evidence specs against the real UI in the three engines with the same strict assertions and the
negative controls, and do the manual smoke before each minor release on real Safari (macOS, iOS/iPadOS; Chrome on Android only if Android is promised), and own the fail-closed production `publicOrigin` handling (D-084).
