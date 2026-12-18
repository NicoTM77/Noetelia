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

`test:browsers` builds the application and serves it with the production wiring of `apps/server`
(`scripts/web-e2e-server.ts`, no database), which applies the
production header profile of `packages/browser-security` (fresh nonce per document, `assetHeaders`,
the nonce-less `/theme-init.js`). The API is answered in the browser by `e2e/api.ts` (`page.route`),
so each state (412, upload timeout, missing media, purge) is provoked deterministically.

## First-run flow on a real deployment

`e2e/` answers the API in the browser, which is right for provoking a 412 or a timeout and wrong
for proving that a first-time owner can use the product. `e2e-real/` is the other half: it starts
the built server against a throw-away PostgreSQL database and an empty media directory
(`apps/server/scripts/real-e2e-server.ts`; the owner is created like an operator does it, with
`noetelia auth setup`), and then does everything through visible controls: sign in (the Library
opens), first folder (leads into New article), edit, create a source inside Insert citation, cite
it, upload an image and see it in the live preview before saving, callout, the unsaved-work guard,
save, read, Recent changes (the sidebar stays; the entry opens the exact diff), the Sources library
and where a source is cited, editing a source (the shared record) and editing one citation (only
that use; the source's `ETag` is unchanged). The test fails on any API answer of 4xx/5xx, which is
what exposed the broken small images and a malformed request. Run it with
`TEST_DATABASE_URL=… pnpm --filter @noetelia/web run test:real` (Chromium; it builds first).

`e2e-real/trash-and-editing.spec.ts` (card t_86cdd6f7, runs after the first-run flow because that one
expects an empty deployment) is the same kind of test for polished editing and Move to Trash: a new
article opens clean (Save disabled, also by keyboard), type and insert, the outline nests by heading
level, the first text save is Revision 1 in Reading and History, the reopened editor holds exactly
the submitted source with Save disabled, then Move to Trash (cancel sends nothing, confirm lands in
the Library, Trash lists it with its reason, Restore brings it back).

Rules that this flow turned up and the code now keeps:

- A citation with no text of its own supports the text before it; at the start of a paragraph there
  is none and the parser reports `citation_missing_anchor` (provenance-1 §3.2). The Insert citation
  dialog therefore asks what the citation supports unless text precedes the cursor.
- The server makes image renditions of 320, 640, 1280 and 2560 px, never wider than the stored
  image; a missing one is `404`. Pages ask only for the renditions the media record lists
  (`src/lib/media.ts`) and the editor's preview uses the upload response, so an image shows before
  the article is saved.
- The Library sidebar is navigation only and is shared by the list and Recent changes
  (`src/screens/LibraryFrame.tsx`), so the context does not drop and the current destination is
  marked with `aria-current`.

## Rules that the code and tests keep

- **Policy:** no inline script, style or handler; no `innerHTML`-style sink (`eslint-web-sinks.js`);
  `build.assetsInlineLimit: 0`; the Vite nonce placeholder `__CSP_NONCE__` is replaced per response.
- **Theme:** `src/styles/tokens.css` is generated from `docs/design/knowledge-ui/tokens.json`
  (`node scripts/ui-tokens.js write`). System means no `data-theme`, so the OS decides live.
- **Writes:** every write sends `If-Match`; a 412 is shown once with its choices and is never
  retried by the code. Nothing retries automatically (`retry: false`).
- **Save only when something changed:** the editor compares the exact text with what it opened or
  last saved (`source !== baseline`); the button is disabled when they are equal and the keyboard
  path says so instead of opening the dialog. Whitespace counts. Nothing is filtered or renumbered
  in the UI: the first text save of a text-less article is whatever revision number the server
  answers (`save.revision_number`), and a save that changes nothing answers `200` with a `null`
  revision (`API_SPECIFICATION.md` §14.3).
- **The preview follows edits, not the cursor:** `onEdit` of the editor fires for a changed text only;
  `src/editor/previewScroll.ts` finds the place and moves the preview region's own `scrollTop`
  (`e2e/editing-polish.spec.ts` has the cursor-only control).
- **Move to Trash:** `article.delete` through `src/screens/MoveToTrashDialog.tsx`: dry run, then the
  write, `If-Match` on both, the token only after the effects were shown, never a success on 412, 404,
  403 or a network failure. Permanent deletion stays in Trash and needs the typed title.
- **Copy:** all user-facing text is in `src/lib/strings.ts` (English, sentence case, no blame).
- **Session:** a `401` with nothing to lose goes to the server's sign-in page. While editor text or
  uploaded files are unsaved the page stays: the shell shows "Your session ended. Sign in again."
  with a sign-in link that opens in a new tab, and returning to the tab confirms the session and
  takes a fresh CSRF token (`src/lib/session.ts`, `src/app/SessionNotice.tsx`).
- **Uploads:** the body transfer is bound by inactivity (60 s without upload progress; every
  progress event resets it) and the attempt by 1260 s, above the server's 1200 s request deadline,
  so the server's `408 upload_timeout` decides. The last progress event (`loaded == total`) ends
  the idle bound for good, because Firefox fires `xhr.upload.load` only together with the response.
  A healthy slow upload is never cut off (`src/lib/upload.test.ts`; over a real connection in
  Chromium, Firefox and WebKit: `e2e/upload-network.spec.ts`, a 65 s answer).

## Deviations from D-041 (owner decision points)

D-041 (Approved) names TanStack Router, React Aria Components and Tailwind CSS. This card delivers
none of the three. AGENTS.md requires an owner decision for a deviation from an approved decision;
none has been made, so each point below is open and is repeated in the pull request.

| D-041 names           | Delivered                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                      | Options                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| TanStack Router       | A small History-API router, `src/app/nav.tsx` (blockers for unsaved work, scroll and focus handling)                                                                                                                                                                           | `@tanstack/react-router` depends on `isbot`, licensed Unlicense, which is not on the D-007 allow-list                                                                                                                                                                    | (a) approve a D-007 exception for `isbot` and swap the router (local to `src/app/`); (b) amend D-041 to the History-API router |
| React Aria Components | Native elements and small components: `<dialog>` in `src/components/Modal.tsx`, `<progress>` in the upload dialog, radio inputs in `src/components/Appearance.tsx`, tabs in the editor. Keyboard, focus and screen-reader behaviour is covered by the Playwright and axe tests | No licence blocker was found (Apache-2.0). The implementer chose native elements and fewer moving parts. The bundle was **not** measured with React Aria; the initial JavaScript is 109.6 KB gzip against the D-078 budget of 250 KB, so size is not a reason against it | (a) amend D-041 to native elements; (b) a follow-up card that adopts React Aria Components where it improves a widget          |
| Tailwind CSS          | Hand-written CSS (`src/styles/app.css`, 1.8k lines) over the generated design tokens (`src/styles/tokens.css`, `docs/design/knowledge-ui/tokens.json`), 192 contrast pairings checked by `scripts/ui-tokens.js`                                                                | The tokens are the single source of the Light/Dark/System themes and of the contrast gate; utilities would duplicate them. No licence blocker (MIT). Not measured against Tailwind                                                                                       | (a) amend D-041; (b) a follow-up card that adopts Tailwind over the same tokens                                                |

Because Tailwind is not used, the Tailwind floor note of `docs/SECURITY.md` §4.3.6 is replaced by a
statement of the CSS features that the UI uses; no browser floor is claimed.

## Serving

`apps/server` serves this build (`apps/server/src/web/app.ts`, `registerWebApp`) from `/app/web` in
the image, or from `WEB_DIR`, with `documentHeaders` of `@noetelia/browser-security` and a fresh
nonce per document. The process refuses to start without a valid `PUBLIC_ORIGIN` and refuses a
video provider host equal to its own (`docs/SECURITY.md` §4.3.7, `docs/DEPLOYMENT.md` §4).
`test:browsers` builds the packages and the UI and starts `apps/server/scripts/web-e2e-server.ts`
(the same wiring, no database) so that every browser test runs under the production profile.
