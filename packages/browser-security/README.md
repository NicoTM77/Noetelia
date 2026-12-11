# `@noetelia/browser-security`

Reference header profile and enforced-CSP browser evidence for the knowledge UI
([`docs/SECURITY.md`](../../docs/SECURITY.md) §4.3, SEC-P4; evidence note
[`docs/research/2026-12-11-browser-csp-evidence.md`](../../docs/research/2026-12-11-browser-csp-evidence.md)).
Private workspace package, not shipped.

| Path | Purpose |
|---|---|
| `src/headers.ts` | The CSP and the other response headers of the application document, assets, API and bootstrap script, as code. The web-serving card consumes it (or ports it exactly). |
| `e2e/app` | Evidence page: CodeMirror 6 editor, shared parser, reference AST renderer, KaTeX, theme switch and `theme-init.js`, built with Vite as the application will be. |
| `e2e/server.ts` | Serves the page with the profile (variants `nonce`, `shadow`, `control`, `inline-bootstrap`, `late-bootstrap`, `no-csp`) and two loopback "third-party" origins that log requests. |
| `e2e/*.spec.ts` | Playwright specs for Chromium, Firefox and WebKit. A fixture fails a test on any CSP violation, page error or console error/warning. |

```
pnpm --filter @noetelia/browser-security run test            # unit tests (no browser needed)
pnpm --filter @noetelia/browser-security exec playwright install --with-deps chromium firefox webkit
pnpm --filter @noetelia/browser-security run test:browsers   # builds the page, starts the server, runs the matrix
```

`EVIDENCE_PORT` (default 4173) is the port of the page; the next two ports are the stand-in origins.
The evidence page is a harness: card v0.2-11 moves these tests onto the real UI.
