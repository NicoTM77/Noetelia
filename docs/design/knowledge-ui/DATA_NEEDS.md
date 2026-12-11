# Knowledge UI — per-screen data needs for the v0.2.0 REST contract

> **Status:** Draft, published early for card 14 (v0.2-14, issue #45) by card 3 (v0.2-3, issue #34).
> Planning input only: it states what the screens must be able to show and do. It does **not**
> add, rename or approve an endpoint, field or error; the contract stays owned by
> `docs/API_SPECIFICATION.md`, `spec/openapi/` and card 14. Operation keys below are the
> capability keys of `spec/openapi/scope-matrix.json`, not routes.
> **Design context:** [README.md](README.md) (screens, states, shell). **Requirements:**
> `docs/UX_REQUIREMENTS.md` §1, FR-KB-*, FR-ORG-*, FR-REV-*, FR-SRCH-*, D-013…D-019, D-043,
> D-051…D-053.

## How card 14 should use this list

1. Every row is a **need**, with an ID (`UN-<screen>-nn`) to cite in the OpenAPI operation,
   a conformance vector or a gap decision. "In-scope gaps block merge" (card 14): a row marked
   **GAP** is something the screen cannot be built without and the current baseline does not
   define.
2. A need is satisfied by a field, parameter, header, status code, error code or documented
   empty result. If the contract chooses a different mechanism, say so on the row, so card 11
   can adapt. Any **UI-facing amendment** after merge goes through a separate PR with UX
   sign-off (card 14 body).
3. Needs are written against the approved conventions in `spec/openapi/rest-conventions.json`
   (cursor pagination `items`/`next_cursor`, `limit` 1–200 default 50, `application/problem+json`,
   strong `ETag` + `If-Match`, error registry). No new convention is requested.
4. The web client never trusts the UI's own hiding of actions: the server enforces scopes.
   The UI only needs to know *what to show*.

Legend — **R** read, **W** write; **UN** = UI need; **GAP** = not defined by the baseline
(see §9 for the consolidated gap list); **OK** = already covered by `rest-conventions.json`,
the scope matrix or an approved spec, so card 14 only has to carry it through.

---

## 0. Cross-cutting needs (all screens)

| ID | Need | Status |
|---|---|---|
| UN-X-01 | `auth.session.get`: principal kind, display name, effective scopes (to decide which actions are offered; `admin` decides whether Purge is offered) and the CSRF token for session writes. | OK (session endpoint); scope list in response: **confirm** |
| UN-X-02 | Every list response is `{items, next_cursor}`; the end of the list is `next_cursor` absent/null. The UI never needs a total count; where it shows "N results"/"N items" it needs an explicit optional `total` or says "50+" (see UN-SEARCH-06). | OK |
| UN-X-03 | Error body is `application/problem+json` with `code`, `retryable`, `retry_after_seconds`, `request_id`, `errors[]` (JSON Pointer `path`), `current` on `stale_revision`, `required_scopes` on `insufficient_scope`. The UI branches on `code`/`retryable`, never on `title`/`detail` text, and shows `request_id` in a "Details" disclosure. | OK |
| UN-X-04 | `412 stale_revision`: the UI must **not retry automatically**. It needs `current.revision` to offer "Reload latest" and (in the editor) "Keep my edits and compare". | OK (`current` required) |
| UN-X-05 | `428 precondition_required` and `403 csrf_failed` are treated as client bugs / expired session: the UI shows the generic "Couldn't save. Reload the page and try again." state (README §5; a lost session is `401 unauthenticated`, handled separately). Needs `401 unauthenticated` vs `403` distinction on every operation. | OK |
| UN-X-06 | Every entity representation carries its `revision`/`ETag` token, `created_at`, `updated_at` (RFC 3339), so lists can show "Updated 3 days ago" and every write can send `If-Match` without a second GET. | **GAP** (field names) |
| UN-X-07 | Every list that can be filtered returns a defined **empty page** (`items: []`, no `next_cursor`) for "no data" and for "filters match nothing"; the UI differentiates the two from its own request (filters present or not). No special empty-state payload requested. | OK |
| UN-X-08 | Language: each article has a content language (`de`/`en`); the UI needs it on list/get/search results to set `lang` on rendered content (WCAG 3.1.2) and hyphenation. Section-level override where present. | **GAP** (field on list/search items) |
| UN-X-09 | Rate limiting: `429 rate_limited` with `retry_after_seconds`; `503 unavailable` retryable. UI shows retry timing; no auto-retry loops beyond one user-visible "Try again". | OK |
| UN-X-10 | **No server API for theme/appearance.** The Light/Dark/System choice is a device-local preference stored in the browser only (README §7). Nothing is requested from the contract. | n/a |

---

## 1. Library — folders, tags and article list (`/library`)

Screen: folder tree + tag list as navigation, article list as the main region, "New article".

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-LIB-01 | Folder tree: `id`, `name`, `parent_id`, ordered children, and for each folder `article_count` (home items) and `article_count_with_descendants` including cross-listed items, counted once (D-017). Alternative: the client builds the tree from a flat list; then the flat list must be complete in ≤ a few pages and ordered deterministically (parent, then name). | `folder.list` | **GAP** (counts; ordering) |
| UN-LIB-02 | Root level and "Unfiled" cannot exist (every article has a mandatory home folder, D-017): the UI never needs an "unfiled" bucket. Confirm. | `folder.list` | confirm |
| UN-LIB-03 | Tag list: `id`, `name` (display case, case-insensitively unique), `article_count`, aliases (D-054). Sorted by name; optional sort by count. | `tag.list` | **GAP** (counts, aliases) |
| UN-LIB-04 | Article list item: `id`, `title`, `description` (short, plain text), `language`, `home_folder` (`id`, `name` and the **breadcrumb path** or enough to build it), `cross_listed` flag when shown inside a folder it is not homed in (marked, D-017), `tags[]` (names), `updated_at`, `revision`. | `article.list` | **GAP** (fields) |
| UN-LIB-05 | Article list filters: `folder` (+ `include_descendants` default true, `home_only`), `tag` (repeatable, AND), `sort` (`updated_at` desc default, `title`), `q`-free (full text is Search). Cursor binds filters (`cursor_parameter_mismatch` is already specified). | `article.list` | **GAP** (parameter names) |
| UN-LIB-06 | Reading state per article in the list (`not_started` / `in_progress` / `completed`, derived from sections, D-024) as an optional extra. It is learning data: either `article.list` includes it only when the caller has `learning:read`, or the UI omits it in v0.2. **Decision requested**; the UI is designed to work without it (README §4.1). | `article.list` | **GAP** (decision) |
| UN-LIB-07 | Create article from Library: required fields the "New article" dialog collects: `title`, `home_folder`, `language`. Validation errors per field (`errors[].path`). | `article.create` | **GAP** (required set) |
| UN-LIB-08 | Folder/tag management (rename, move, create, soft-delete) with `If-Match`; deleting a non-empty folder returns a typed error naming blockers (children / articles count) so the dialog can say what blocks it. | `folder.*`, `tag.*` | **GAP** (blocker details) |
| UN-LIB-09 | Empty library (no folders yet) and "no articles in this folder/tag" are plain empty pages (UN-X-07). | list ops | OK |

## 2. Article reading (`/articles/:id`, `/articles/:id/sections/:sid`)

Screen: reading-first article with TL;DR, section tree/outline, progressive detail, provenance.

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-READ-01 | `article.get`: metadata (title, description, language, TL;DR as AST or Markdown-derived AST), `home_folder` + breadcrumb, `cross_listings[]`, `tags[]`, `revision`/`ETag`, `updated_at`, and the **normalized AST** of the body (dialect version carried). The browser renders the AST with the shared renderer; no HTML from the server (card 4 body). | `article.get` | OK (AST); fields **GAP** |
| UN-READ-02 | Section tree: for each section `id`, `parent_id`, position, `title`, optional `summary` (AST/plain), and the section body AST. Whether the article response embeds the whole tree or sections are fetched individually, the reading view must show the whole article without N+1 requests for a typical article (≤ 3 levels recommended by D-013). | `article.get`, `section.list`/`section.get` | **GAP** (embed vs list) |
| UN-READ-03 | Progressive detail needs `summary` and body as separate fields (FR-KB-007) so the "Summaries / Full detail" switch is client-side only, no refetch. | `article.get` | OK (distinct fields per D-013) |
| UN-READ-04 | Per-section **reading state** and an explicit "Mark section complete" write (`learning:write`). Both are learning-domain data (D-024). **Decision requested** whether v0.2 includes them in the knowledge UI. If not, the reading view omits state and completion controls in v0.2 and the design keeps their slot (README §4.2). | learning ops | **GAP** (decision) |
| UN-READ-05 | Resolved internal links: each `noetelia:` link in the AST needs a **display title + type + exists/trashed flag** so the renderer can show the target title and mark broken/trashed links (FR-KB-005). Either the AST carries resolved titles, or a batch resolve operation exists (`get` by many ids). Broken target: stable marker, not an error response. | `article.get` / resolve | **GAP** |
| UN-READ-06 | Citations/claims: for each `citation`/`claim` node, enough source metadata to render the inline marker and the bibliography entry: source `id`, title, authors, year, URL, `kind` (quote/paraphrase/synthesis), `stance`, locator, passage. Formatted bibliography strings (citeproc-js) are produced client-side or by an operation; either is acceptable (D-045) — **state which**. | `source.get`, `article.get` | **GAP** |
| UN-READ-07 | Provenance coverage per article/section (share of claims with citations, FR-SRC / D-014) as a number pair the UI labels "n of m claims cited" — no combined score. | `article.get` | **GAP** (v0.2 or later?) |
| UN-READ-08 | Media in content: for each `image`/`audio`/`video` node the media `id`, content type, intrinsic dimensions (to reserve space, CLS ≤ 0.1), `alt`/`decorative`, caption, attribution/licence; a same-origin authenticated URL form for `<img src>`; responsive rendition list or `srcset`-able variants (D-016). | `media.read` | **GAP** (dimensions, renditions) |
| UN-READ-09 | Unavailable media: a `media.read` for a missing/removed file has a defined outcome (404 `not_found` vs. 410/503) the UI maps to an "Image unavailable" placeholder that keeps alt text and caption, with a retry only when the outcome is `retryable`. | `media.read` | **GAP** (outcome; card 2/7) |
| UN-READ-10 | Backlinks / "Linked from" (derived mentions, D-018) and explicit relationships (prerequisite, follow-up, related…) shown in the context pane. Each item: relationship `type`, direction, other entity `id`, `title`, `entity_type`, `strength` for prerequisites. | `relationship.list` | **GAP** (filter by entity; derived backlinks in v0.2?) |
| UN-READ-11 | "History" link: latest revision number/time/principal/class (one object) so the header can show "Edited 2 h ago by Axiom" without a second request. | `article.get` | **GAP** |
| UN-READ-12 | Trashed or missing article route: `404 not_found` for a missing or non-visible id; a **trashed** article opened by direct URL is also `404` in `article.get`, and the UI offers "Open Trash" only if the app can tell it is trashed. **Decision requested**: distinct `state` or plain 404. | `article.get` | **GAP** (decision) |

## 3. Editor (`/articles/:id/edit`, new-article variant)

Screen: CodeMirror source editor, live preview (client-side shared parser/renderer), outline, assistive pickers, save dialog.

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-EDIT-01 | Load the **canonical Markdown source** of the whole article (title, description, TL;DR and section bodies in one editable document, D-019 "whole-article saves map headings back to hidden section IDs") plus the `ETag`. Hidden section IDs: the editor must receive the heading→section-ID mapping so the outline can show stable section identity without exposing IDs in the text. | `article.get` | **GAP** (source field; mapping) |
| UN-EDIT-02 | Save: `PUT/PATCH` with `If-Match`, the new source, **`change_class`** (`editorial`/`refined`/`superseded`) and `reason` (required for the latter two). Default class `editorial` is applied by the UI (D-051). | `article.update` | **GAP** (field names) |
| UN-EDIT-03 | **Server validation, all errors at once** (D-054 style): each error needs the *source location* (start/end line, column, offset) so the editor can underline the span and the error list can jump to it. Today `rest/error.schema.json` `ValidationItem` has only a JSON Pointer `path` and `message`; the parser's located errors (`content/validation-error.schema.json`) carry `location`, `code`, `rule`, `details`. Request: carry the located parser error in `errors[]` for source-body violations (or a documented extension member). | `article.update`/`create` | **GAP — in scope, blocks UI** |
| UN-EDIT-04 | **Validate without saving**: the live preview and linting use the shared client parser; the server is authoritative on save. Request either (a) none — UI shows client diagnostics while typing and server diagnostics after "Save"; or (b) a dry-run/`validate` capability for references the client cannot resolve (unknown IDs, trashed targets, media types). Choose (a)/(b); the design works with (a). | — | **decision** |
| UN-EDIT-05 | Material-change safeguards (D-051): `editorial` rejected when the server finds a material change, warnings (numbers/units changed). Needs: a distinguishable `domain_rule` item/`code` with the **reason code**, and for `superseded` a **dry run** returning "affected objectives/effects" before the confirming write. v0.2 has no learning engine: confirm what the dry run returns (empty set + notice?) and its shape. | `article.update` | **GAP** (shape) |
| UN-EDIT-06 | Save dialog diff: the dialog shows old vs new. The UI computes the diff client-side from the loaded source and the edited source (diffs are display-only, D-052); no server diff requested. | — | OK |
| UN-EDIT-07 | Result of a successful save: the new `revision`/`ETag`, the new revision's number, and the section ID mapping (new headings get IDs) so the editor can update the outline without a reload. | `article.update` | **GAP** |
| UN-EDIT-08 | Link picker: search for articles/sections/objectives/sources/paths by title with `entity_type` filter and result `id`, `title`, `entity_type`, breadcrumb; keyboard-driven, debounced. Reuses `search.query` with an `entity_type` filter and a title-prefix/typo-friendly mode. | `search.query` | **GAP** (entity_type filter, prefix mode) |
| UN-EDIT-09 | Source/citation picker: `source.list` with text filter (title/author/tag), item `id`, `title`, authors, year, type, URL; "Create source" inline (`source.create`) with required fields; also claims picker (`claim.list` for the current article). | `source.*`, `claim.*` | **GAP** (text filter on `source.list`) |
| UN-EDIT-10 | Media upload from the editor: `media.upload` accepts a file; the UI needs (a) upload progress (client-side from XHR/fetch streams), (b) the resulting media `id` + content type + dimensions + the server's **alt-text requirement** (alt mandatory unless decorative; enforced by directive grammar), (c) failure outcomes with `retryable`: timeout, **expired upload** (pending upload expired before finalize), `413 payload_too_large`, `415 unsupported_media_type` (with accepted types listed), content-sniff mismatch (declared vs actual type), SVG policy rejection. The retryable ones (timeout, expired upload) must be distinguishable by `code` and `retryable: true`, and a **retry must be safe** (no duplicate/dangling record; card 7's barrier test). | `media.upload` | **GAP — in scope (cards 2/7/14)** |
| UN-EDIT-11 | Upload size and type limits so the dialog can say them **before** upload (max bytes, accepted types). Either in `GET /api/meta` or in the error only. **Decision requested**; the UI can fall back to error-only. | `meta.get` | **GAP** (optional) |
| UN-EDIT-12 | Draft protection: the UI keeps unsaved edits in memory (and optionally `sessionStorage`) only; nothing server-side. Confirm no server drafts in v0.2. | — | confirm |
| UN-EDIT-13 | New article: `article.create` returns the entity with `ETag`; the editor then switches to edit mode on the created id. Idempotency: the UI sends an `Idempotency-Key` on create so a retried create never duplicates (rest-conventions). | `article.create` | OK |
| UN-EDIT-14 | Soft delete of a section/article from the editor: the `If-Match` delete; when dependents exist (objective links, citations, relationships) the response is a typed conflict listing the **dependent counts/kinds** and the reassignment choices (D-013/D-014; `dry-run-confirmation` safeguard in the scope matrix). | `section.delete`, `article.delete` | **GAP** (dependents payload; dry-run shape) |

## 4. Search (`/search?q=…`)

Screen: always-visible labelled search entry in the top bar; results page with filters; keyboard results list.

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-SEARCH-01 | Request: `q` (web-search syntax: phrases, `-exclusion`, `OR`, D-043), filters `folder` (+ descendants/home-only), `tag[]`, `entity_type[]`, `language`, plus learning-derived filters (reading state, mastery) only if the caller has `learning:read` — the v0.2 UI offers only the knowledge filters. Cursor pagination. | `search.query` | **GAP** (parameter names) |
| UN-SEARCH-02 | Result item: `entity_type`, `id`, `title`, **`snippet` as structured highlight ranges (text + `[start,end)` offsets) — not as HTML** — `matched_field` (title/TL;DR/summary/body/tag/source…), `language`, containing article (`id`, `title`) and section (`id`, `title`) for section hits, breadcrumb path, `tags[]`. Rendering highlighted `<mark>` from ranges avoids any HTML sink in the browser (SEC). | `search.query` | **GAP — in scope** |
| UN-SEARCH-03 | Query syntax errors (unbalanced quote, only exclusions, too long) → `400 invalid_request` with an `errors[]` item at path `/q`, usable as inline help text; never a 500. | `search.query` | **GAP** (codes) |
| UN-SEARCH-04 | Typo suggestions for no-result queries: up to 3 title/tag suggestions (pg_trgm, D-043), as `suggestions[]` on the empty page. | `search.query` | **GAP** (member) |
| UN-SEARCH-05 | Search excludes trashed and purged content and shows restored content again (card 10 tests). The UI relies on it and has no "include trash" toggle in v0.2. | `search.query` | OK |
| UN-SEARCH-06 | Result count: the results header says "Results" without an exact number when `total` is absent; if `total` (or `total_estimate`) exists the UI shows it. **Optional.** | `search.query` | optional |
| UN-SEARCH-07 | Search latency: server p95 < 300 ms (D-066); UI shows a loading state after 150 ms and keeps the previous results visible while a new query loads. No contract need. | — | n/a |

## 5. Revisions and recent changes (`/articles/:id/history`, `/changes`)

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-REV-01 | Revision list for an entity (article; sections within the article manifest): `id`, ordinal number, `created_at`, `principal` (kind: owner/agent/device + display name, never a token value), `change_class`, `reason` (may be null), `restores` (revision id/number when it is a restoring revision), and a short **change summary** (e.g. "3 sections changed", "title") if cheap. Cursor-paginated, newest first. | `revision.list` | **GAP** (fields) |
| UN-REV-02 | Revision detail: the **full snapshot** (canonical Markdown source and metadata) so the client can show a read-only view and compute the diff against the previous/current revision (D-052: snapshots authoritative, diffs for display only). One `revision.get` per compare side. | `revision.get` | **GAP** (snapshot payload) |
| UN-REV-03 | Revert: `revision.revert` conditional on the **entity's** current `If-Match`, `change_class`/`reason` where required; success returns the new restoring revision and the entity `ETag`. Stale revert (entity changed since the page loaded) → `412 stale_revision` with `current` → UI offers "Reload history" (no automatic retry, UN-X-04). | `revision.revert` | **GAP** (body) / OK (412) |
| UN-REV-04 | Revert **effects preview** (D-051: reverting voids associated `content_changed` events): in v0.2 there are no objectives; confirm the dialog may state "Restores the content of revision N as a new revision. History is kept." without an effects list. If the response can carry `voided_events_count`, the UI will show it. | `revision.revert` | confirm |
| UN-REV-05 | Recent-changes feed: item = revision summary (UN-REV-01) + `entity` (`type`, `id`, `title`, `is_trashed`), filters `principal`, `change_class`, `from`/`to` (period), cursor pagination. | `change.list` | **GAP** (params, fields) |
| UN-REV-06 | A revision whose entity is now **trashed or purged**: the feed item still lists, with `is_trashed` true; purged entities do not appear (purge removes revisions, D-053). | `change.list` | confirm |
| UN-REV-07 | Principal filter options: a list of principals that have written (for the filter dropdown), or a free `principal_kind` enum (`owner`/`agent`). **Decision requested**; the UI is designed for the enum (2 values + "any"). | `change.list` | **GAP** |

## 6. Trash (`/trash`)

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-TRASH-01 | Item: `entity_type` (article, section, folder, tag, source, claim, relationship…), `id`, `title`/label, `deleted_at`, `deleted_by` (principal), `reason` (may be null), `parent` context for sections (article id/title) and folders, `revision`/`ETag` (for `If-Match`), and `restorable` flag with a reason code when a restore is blocked (parent trashed or purged, name collision). Cursor-paginated, newest first; filter `entity_type`. | `trash.list` | **GAP** (fields; blocked-restore reasons) |
| UN-TRASH-02 | Restore: `If-Match` + empty body; success returns the restored entity ref (so the UI links "Open") and the number of relationships restored (for the confirmation toast, optional). Restore that needs a parent (section of a trashed article) → typed conflict naming the parent. | `trash.restore` | **GAP** (blocked cases) |
| UN-TRASH-03 | Purge confirmation: before the confirmation dialog the UI needs a **purge impact summary** for the item: number of revisions, relationships, media files that would become orphaned, and dependent reading/learning data (counts only). `Purge` offered only with `admin`; the dialog requires typing the item title (or "PURGE") to confirm; success removes the row; the audit is metadata-only (no content in responses). **Decision requested** where the summary comes from (field on `trash.list` item vs. `GET` impact vs. dry-run header). | `trash.purge` | **GAP — in scope** |
| UN-TRASH-04 | Stale target on restore/purge: `412 stale_revision` with `current`; the UI reloads the row and **does not retry automatically** (UN-X-04). Already purged/restored by someone else → `404 not_found`: the UI removes the row and announces "Item no longer in Trash". | `trash.*` | OK |
| UN-TRASH-05 | A non-owner/agent/device principal cannot purge: `403 principal_not_permitted`/`insufficient_scope`; the UI never offers it, but handles it. | `trash.purge` | OK |
| UN-TRASH-06 | Retention policy (D-076, default off): if the owner set auto-empty, Trash shows a notice "Items older than N days are removed automatically". Needs the setting readable by the UI (`admin` settings read) or `meta.get`. Optional in v0.2; the notice is omitted when absent. | settings | optional |

## 7. Media library and upload states (editor picker, article media)

| ID | Need | Operations | Status |
|---|---|---|---|
| UN-MEDIA-01 | Media listing for the picker ("recent uploads", used-in count) | — | **GAP** (no `media.list` in the scope matrix). Without it the picker offers **Upload new** and paste-by-ID only; this is the design baseline. |
| UN-MEDIA-02 | Reference extraction (`article.update` records media references, card 4): the UI shows "Used in N articles" in a media detail only if `media.read` metadata carries it. | `media.read` | optional |
| UN-MEDIA-03 | Upload failure presentation requires per-failure `code` + `retryable` + (for 415) accepted types; see UN-EDIT-10. A screen reader announcement ("Upload failed: connection timed out. Retry available.") is built from `code`, never from `detail`. | `media.upload` | **GAP** |

## 8. Cross-references and consistency checks the UI performs itself

For card 14's information (no contract change requested):

- Diff computation, outline derivation from headings, preview rendering, client-side parser diagnostics and the Light/Dark/System preference are client-only.
- The editor uses the same parser package as the server (`packages/content`); a parser version mismatch (`unsupported_dialect_version`) is shown as a banner, not an error loop.
- The UI sends `Idempotency-Key` on create operations only; updates use `If-Match`.

## 9. Consolidated GAP list for card 14 (priority order)

Blocks the screens (cannot be designed around):

1. **UN-EDIT-03** located source validation errors in `errors[]`.
2. **UN-SEARCH-02** snippets as highlight ranges, not HTML.
3. **UN-EDIT-10 / UN-MEDIA-03** upload failure codes, `retryable`, accepted types, safe retry.
4. **UN-TRASH-03** purge impact summary.
5. **UN-READ-01/02/05** article representation: source + AST, section tree, resolved internal-link titles.
6. **UN-EDIT-01/02/07** editable source + heading↔section ID mapping, `change_class`/`reason` request fields, save result.
7. **UN-REV-01/02/05** revision and change-feed fields.
8. **UN-LIB-01/03/04/05** folder/tag counts and article list fields/filters.

Needs a decision but the design has a fallback (README names it): UN-LIB-06, UN-READ-04, UN-READ-07,
UN-READ-12, UN-EDIT-04, UN-EDIT-11, UN-REV-04, UN-REV-07, UN-TRASH-06, UN-MEDIA-01.
