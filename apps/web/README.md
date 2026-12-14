# Noetelia web application (`apps/web`)

The knowledge UI of v0.2.0 (card v0.2-11): Library, article reader, source editor with live
preview, history, Trash, search and settings. React 19, Vite, TanStack Query, CodeMirror 6, KaTeX
(D-041, D-019). Design: [`docs/design/knowledge-ui/`](../../docs/design/knowledge-ui/README.md).
Contract: [`docs/API_SPECIFICATION.md`](../../docs/API_SPECIFICATION.md) §14 and
`spec/openapi/v1.yaml`. Security profile: [`docs/SECURITY.md`](../../docs/SECURITY.md) §4.3.

## Commands

```sh
pnpm --filter @noetelia/web run typecheck   # app and e2e
pnpm --filter @noetelia/web run test        # Vitest + Testing Library (jsdom)
pnpm --filter @noetelia/web run build       # tsc, then vite build to dist/
pnpm --filter @noetelia/web run test:browsers   # Playwright: chromium, firefox, webkit
node scripts/ui-tokens.js check             # design tokens: generated CSS current, 192 contrast pairings
```

`test:browsers` builds the application and serves it with `e2e/server.ts`, which applies the
production header profile of `packages/browser-security` (fresh nonce per document, `assetHeaders`,
the nonce-less `/theme-init.js`). The API is answered in the browser by `e2e/api.ts` (`page.route`),
so each state (412, upload timeout, missing media, purge) is provoked deterministically.

## Rules that the code and tests keep

- **Policy:** no inline script, style or handler; no `innerHTML`-style sink (`eslint-web-sinks.js`);
  `build.assetsInlineLimit: 0`; the Vite nonce placeholder `__CSP_NONCE__` is replaced per response.
- **Theme:** `src/styles/tokens.css` is generated from `docs/design/knowledge-ui/tokens.json`
  (`node scripts/ui-tokens.js write`). System means no `data-theme`, so the OS decides live.
- **Writes:** every write sends `If-Match`; a 412 is shown once with its choices and is never
  retried by the code. Nothing retries automatically (`retry: false`).
- **Copy:** all user-facing text is in `src/lib/strings.ts` (English, sentence case, no blame).
- **Router:** `src/app/nav.tsx` is a small History-API router. `@tanstack/react-router` (named in
  D-041) pulls in `isbot` (Unlicense), which is not on the D-007 allow-list, so it is not used;
  the owner can approve an exception and the swap is local to `src/app/`.

## Serving

`apps/server` does not serve this build yet. When it does, it must use
`documentHeaders({ styleNonce, videoFrameOrigins, publicOrigin })` with `assertPublicOrigin`, so
that a missing or malformed `PUBLIC_ORIGIN` stops the process (`e2e/server.ts` is the reference
wiring, `e2e/policy.spec.ts` the test).
