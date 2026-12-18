# Knowledge UI design (v0.2.0)

> **Status:** Draft for review (card v0.2-3, issue #34). Design input for card v0.2-11 (issue #42)
> and for the REST contract review (card v0.2-14, issue #45). Everything below that is not tied to
> a decision ID is **[Proposed]**: a design choice for the reviewer and owner, not an owner decision.
> It adds no backend, API or `spec/` change. **Owner of the UX requirements:**
> [`docs/UX_REQUIREMENTS.md`](../../UX_REQUIREMENTS.md); this document refines its §1, §5 and §6 for the
> v0.2.0 knowledge screens and does not restate them.

**Approved inputs:** D-041 (React 19, TanStack Router/Query, React Aria Components, Tailwind,
CodeMirror 6, KaTeX; same origin; no SSR, no PWA), D-067 (WCAG 2.2 AA, English UI first,
i18n-ready), D-078 (content-driven breakpoints tested at 360 / 768 / 1024 / 1440 px and at 200 % and
400 % zoom; LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1, initial JS ≤ 250 KB gzip, editor lazy-loaded),
D-019 (source editor with live preview, no WYSIWYG), D-017/D-018 (folders, cross-listing, tags),
D-043 (search), D-051/D-052/D-053 (change classes, revisions, trash and purge), D-013 (hidden
section IDs), D-016 (media), D-083 (the enforced sign-in-page CSP profile).

## 1. What is in this folder

| File | Purpose |
|---|---|
| `README.md` | This design: principles, shell, screens, states, keyboard, theme system, accessibility and hand-off. |
| [`DATA_NEEDS.md`](DATA_NEEDS.md) | Per-screen UI data needs (`UN-*`) published early for card 14; consolidated gap list in its §9. |
| [`tokens.json`](tokens.json) | Source of truth for the semantic design tokens (Light and Dark) and for the contrast pairings. |
| `prototype/` | A static, framework-free prototype of the shell and every screen and state, served under the enforced CSP profile. `tokens.css` is generated from `tokens.json`. |
| `scripts/ui-tokens.js`, `ui-tokens.test.js`, `ui-prototype.test.js` | Contrast check of 192 real pairings (96 per theme), token structure and generated-CSS checks, theme-bootstrap and CSP-cleanliness checks of the prototype. Run by `pnpm test:scripts` in CI. |

Run the prototype: `node docs/design/knowledge-ui/prototype/serve.mjs` and open
`http://127.0.0.1:4177/`. The server sends the sign-in pages' CSP (`default-src 'none'; script-src
'self'; style-src 'self'; connect-src 'self'`, D-083), so an inline script or style would fail
visibly. Regenerate the CSS with `node scripts/ui-tokens.js write`; check with `node scripts/ui-tokens.js check`.

The prototype is a **design specimen, not the product**: no React, no CodeMirror (the editor
pane is a static colour and layout specimen), no data. Card 11 builds the real UI from this
design and from the merged card 14 contract.

## 2. Design direction

**Subject and job.** Noetelia is a private knowledge base that the owner reads, edits and reviews;
most content is written by an agent through MCP (D-019 assumption), so the owner mostly *reads*, then
*reviews changes* and occasionally *edits*. The UI therefore puts **reading first**, makes
**what changed and who changed it** easy to inspect, and keeps destructive actions deliberate.

**Principles (Apple-inspired, web-native).**

- *Clarity and hierarchy*: one primary action per view; type and space carry hierarchy, not
  boxes. Lists are rows with dividers rather than a grid of cards; content width follows a reading
  measure (68ch), not the viewport.
- *Deference*: chrome stays quiet and **opaque** (the top bar is a solid surface with a hairline, no
  translucency or blur). Liquid-Glass-style materials are deliberately not used: the screens are
  text-dense (reader, editor, diffs, lists), where stable surfaces keep contrast measurable and
  rendering cheap. The only layered surfaces are dialogs and drawers over a scrim.
- *Consistency*: the same semantic tokens, controls and state patterns across reader, editor,
  dialogs and the preview (the preview *is* the reader renderer).
- *Direct feedback with forgiveness*: every write has visible progress, a named success and a
  recoverable failure; revisions and Trash make reversal the normal path, so only permanent
  deletion asks for typed confirmation.
- *Web-native*: real links for navigation, native `<dialog>`/popover semantics (React Aria
  Components in the product), no hover-only affordances, no gesture-only actions, standard
  keyboard behaviour.

**Typography** (system fonts: no web-font request, so nothing to add to the CSP or the budget).
Interface text uses the platform UI face. *Reading content* (article body, preview) uses a serif
stack (`Charter`, `Iowan Old Style`, `Sitka Text`, `Cambria`, `Noto Serif`, `DejaVu Serif`,
`Georgia`) at 19 px / 1.7 with a 68ch measure (card t_31c79dd8: Charter first, since Palatino
and Iowan are absent on most Linux and Windows systems and the fallback was a thin face), so
long reading differs from interface chrome; headings inside an article return to the UI face.
The source editor uses the platform monospace. All sizes are `rem`, so browser text scaling works.
**[Proposed]** scale: 13 / 14 / 16 / 18 / 20 / 24 / 32 / 40 px (`scale.text.*`).

**Colour.** A cool, low-chroma neutral palette with one deep cyan-blue accent (`#0A5379` in
Light, `#62BADC` in Dark). The accent marks the current location, the primary action, links and the
text cursor; status colours (danger, warning, success, info) are always paired with an icon and
text (WCAG 1.4.1). Token tables are in §7.

## 3. Application shell

### 3.1 Top bar (opaque, all sizes)

| Area | < 768 px (phone) | 768–1023 px (tablet) | ≥ 1024 px (desktop) |
|---|---|---|---|
| Menu | Text button **Menu** (icon + label) opens a sheet with the primary navigation and the appearance control | not shown | not shown |
| Brand | Product mark and name, links to Library | same | same |
| Primary navigation | In the Menu sheet: Library, Trash, Settings | Text links, icons hidden | Text links with icons |
| Search | A text button **Search** (icon + visible label) goes to the Search page and focuses its field | Visible **Search** label and field, 11–22 rem wide | Visible **Search** label and field with a `/` hint, 22 rem |

- The bar is `position: sticky`, solid `bg.topbar`, 56 px high (`layout.topbar`), with a hairline border.
- **Search is always labelled with the word "Search"**: a `<label>` for the field when it is shown, the
  button text when it is not. The form is `role="search"`; the placeholder ("Titles, text, tags") is
  only a hint.
- A **skip link** ("Skip to content") is the first focusable element.
- Navigation for later milestones (Study, Dashboard, Knowledge graph, Maintenance) is **not shown as
  dead links** in v0.2; each item is added by the milestone that delivers it, in the order of
  UX_REQUIREMENTS §1. **[Proposed]** v0.2 items: Library, Trash, Settings. *Recent changes* lives
  inside Library ("More" in the browse pane) until the Maintenance area exists, because FR-REV-001/006
  need it in v0.2 and UX_REQUIREMENTS §1 lists it as its own screen.
- The active area has `aria-current="page"` on its own page and `aria-current="true"` while the user is
  inside it (article, editor and history belong to Library). The current item is shown by weight, an
  accent tint and the icon, not by colour alone.

### 3.2 Contextual panes

Panes are optional, user-toggled and never required to complete a task. Each toggle is a button
with `aria-expanded` and `aria-controls`, labelled in words ("Hide folders and tags", "Outline",
"Related and sources").

| Pane | Where | ≥ 1024 px | < 1024 px |
|---|---|---|---|
| Browse (folders, tags, Recent changes, Trash) | Library, left | Inline column, 17.5 rem | **Button "Browse folders and tags"** opens a bottom sheet (`<dialog>`) with the same content, so folders, tags and Trash are reachable from Library on phones and tablets |
| Outline | Article, left | Inline column | Left drawer dialog |
| Related and sources (prerequisites, related, linked-from, sources) | Article, right | Inline column, 21 rem | Right drawer dialog |
| Editor outline | Editor, left | Inline column | Third tab ("Outline") |

At 1024–1279 px only **one** article pane is open at a time (opening one closes the other), so the
reading column keeps its measure; from 1280 px (80 rem) both can be open (card t_31c79dd8, Nico's
review: the first cut allowed both only from 1440 px). Whether a pane is open is not persisted;
card 11 may remember it per device (never on the server).

Drawers and sheets use native dialog behaviour: focus moves in, `Esc` closes, focus returns to the
trigger, the page behind is inert, a backdrop click closes.

### 3.3 Page frame and routes

Content max width 100 rem, side padding 12 px (phone) / 24 px. One `<h1>` per page. On every route
change the page title (`document.title`, "Screen – Noetelia"), the focus (the `<h1>`, via
`tabindex="-1"`) and a polite announcement of the title are updated, so client-side routing never
leaves focus on a removed element. **[Proposed]** URLs (card 11 may adjust): `/library`
(`?folder=…&tag=…&scope=home`), `/articles/:id`, `/articles/:id/sections/:sid`,
`/articles/:id/edit`, `/articles/:id/history`, `/search?q=…`, `/changes`, `/trash`, `/settings`.
Folder, tag and query live in the URL (TanStack Router search params) so views are linkable and
survive reload.

### 3.4 Responsive rules (D-078)

Breakpoints are content-driven at 48 rem (768 px) and 64 rem (1024 px), where the top bar and the
two-column layouts need room; 90 rem (1440 px) only allows both article panes. Verified at 320, 360,
640, 768, 1024 and 1440 px (§9): no horizontal page scroll, except inside code, diff and source
regions, which scroll within a focusable container. 320 px equals 400 % zoom of a 1280 px window and
640 px equals 200 %.

Controls are at least 36 px high (24 px minimum for dense secondary buttons, WCAG 2.5.8) and 44 px
under `(pointer: coarse)`. No action requires drag, hover or multi-touch.

## 4. Screens

Each table lists the state and its design. Data needs are referenced as `UN-*`
([DATA_NEEDS.md](DATA_NEEDS.md)). Copy is sentence case, in active voice, says what happened and
what to do, and does not blame the user. Loading placeholders appear after 150 ms and keep the
layout (CLS ≤ 0.1); previous content stays visible while refetching (TanStack Query
`placeholderData`), so the UI never blanks.

### 4.1 Library (`/library`)

Left: Browse pane (folder tree with counts, "Include subfolders" switch, tags with counts, More:
Recent changes, Trash). Main: heading = selected folder, breadcrumb, count, sort, article rows
(title link, description, home folder, language, updated, optional reading state, tags). A
cross-listed article shows the chip **Also listed here** and its home folder (D-017). Primary action:
**New article** (dialog: title, folder, language).

| State | Design |
|---|---|
| Loading | Three skeleton rows after 150 ms; `aria-busy` on the list; visually hidden "Loading articles…" in the status region |
| Empty library | "Your library is empty" with **New article** |
| Empty folder or tag | "No articles here" with the active filters and **Show all articles** |
| Error | Banner "Couldn't load the library." with **Try again** and a *Details* disclosure (request id); the old list stays |
| More pages | "End of list." at the end; a **Load more** button (cursor), no infinite scroll that hides the footer |
| Reading state | Shown only if the contract supplies it for the caller (UN-LIB-06); the layout is complete without it |

Keyboard: a normal list of links; the tree is plain links (no composite widget), so Tab order
equals reading order; `/` jumps to Search.

### 4.2 Article reading (`/articles/:id`)

**Layout (card t_31c79dd8).** The page has two zones. The head (breadcrumb, `h1`, meta line, then
two control rows: **Edit** / **History** / **Move to Trash…** with **Outline** / **Related and sources**, and the
**Show** switch with **Reading width**) sits on the page. The reading text sits in its own bordered
surface below it: the TL;DR, the sections and the sources. The breadcrumb is secondary (small,
muted); the `h1` is the largest text on the page (clamp 2–3 rem) and top-level section headings
are one step below it, in the accent colour and underlined across the whole heading row; deeper
levels step down in size and lose the accent and then the rule. Nested sections get a quiet left
rail. The outline is a tree (`##` under `#`, `###` under `##`) with the same section links. A pane
toggle is an accent-tinted, outlined button with a bar under its label while its pane is open,
and a neutral outline while it is closed; its label ("Hide outline" / "Outline") and
`aria-expanded` carry the state as well.

**Reading width (desktop only).** *Settings → Reading width* and a select in the page head set
the **widest** the article may grow: Narrow 42 rem, Standard 50 rem, Wide 66 rem, Extra wide
82 rem, or **No limit**. It is a cap, stored per device. The whole layout stays in the safe zone
from the left edge of the logo to the right edge of the search box (the page gutters are kept).
Open panes sit at the two edges of that zone, the article takes what is left between them with a
24 px gap on each open side, and centres itself when the cap is below that room. **No limit**
removes only the cap, never the gutters. Below 64 rem the panes are dialogs and the page keeps its
responsive padding; the control is hidden there.

Reading column of 68ch (inside the surface): breadcrumb, `h1`, meta line (edited when and by whom, revision, language),
actions (**Edit**, **History**, **Move to Trash…**, **Outline**, **Related and sources**), a **Summaries | Full detail**
switch (`aria-pressed` buttons; client-side only; announces the new mode), TL;DR, sections with
summary then detail, citations as numbered buttons that open the source, a **Sources** section with
"n of m prose paragraphs cite a source" (never a blended score; the count is of the paragraphs that
can carry a citation, not of explicit claims, which are optional — `API_SPECIFICATION.md` §14.5
UN-READ-07), media with captions and attribution.

- **Quotations and pinpoints.** A citation of kind `quote` supports the sibling nodes of its anchor
  (provenance-1 §3). The reader draws that run between visible quotation marks (inline: `<q>` with
  a tint; a quoted paragraph or block: a rule, a tint and large marks), so where the quoted words
  start and end is visible, and a paraphrase has no marks. The marker of each citation carries
  its own pinpoint: `[1, p. 12]`, `[1, pp. 15–17, fig. 2]`; the same source cited twice shows
  both. The **Sources** list names, under each source, every distinct use (Quotation or
  Paraphrase, pinpoint, note, how many times). The pinpoint is a property of the citation,
  never of the source record.
- **Callouts.** A callout keeps its type colour, box and header in every state. The collapsible
  one (`::::details[Title]` around one `:::callout`) is **one** `<details>` that is the coloured
  box: the header is its `<summary>`, only the text folds. (Before, the whole callout sat inside a
  separate disclosure.)
- **Section summaries.** Each section heading has **Add summary** / **Edit summary** (a quiet
  button right of the heading). The dialog writes `section.update` with `summary_source`, conditional
  on that section's own revision (D-013); the server's profile check (one paragraph of inline text)
  is shown, never guessed. The summary stays visible under the heading in both views; **Summaries**
  hides the rest of that section; a section without a summary keeps its whole text; **Full detail**
  shows both. The article-wide TL;DR (text before the first heading) is not a section summary and
  shows in both. A later document save leaves the stored summary alone (verified against the real
  backend). If no section has one yet, the Summaries view says how to add one. No contract change.
- Internal links show the target title. A link whose target is trashed or missing keeps its text,
  gets a wavy underline *and* a text suffix "(unavailable: moved to Trash)" (UN-READ-05).
- Code blocks and tables that scroll are focusable regions with an accessible name (axe found this).
- Math: KaTeX output with an accessible text alternative.
- **Reading-state slot**: if v0.2 includes it (UN-READ-04), each section heading gets "Mark section
  complete"; opening sets in progress (D-024). The design leaves the slot; nothing else depends on it.

| State | Design |
|---|---|
| Loading | Title skeleton plus three paragraph lines; content does not shift when it arrives |
| Not found / trashed | "This article isn't available. It may have been deleted or the link is wrong." with **Back to Library** (and **Open Trash** when the contract can say it is trashed, UN-READ-12) |
| Media unavailable | Dashed placeholder keeps alt text and caption, says "Image unavailable. The file could not be loaded." and offers **Try again** only when the failure is retryable (UN-READ-09) |
| Error | Banner as in 4.1; the rendered article stays |

**Move to Trash… (card t_86cdd6f7, `article.delete`, D-053, FR-KB-009).** A quiet button with the
trash icon beside **Edit** and **History**, offered to an interactive session that holds
`knowledge:delete` (the interactive session holds every scope, `API_SPECIFICATION.md` §4.2 R3, and the
real session answer carries no principal, so an absent principal is the owner's session; the server
decides, and a refusal is shown). It opens an `alertdialog` titled **Move “*Title*” to Trash?**:
the article leaves the Library and search, its sections and relationships go with it, **you can
restore it from Trash**, and an optional **Reason** (sent in `X-Delete-Reason`, shown beside the entry in
Trash). **Cancel** has the initial focus; `Esc` and Cancel send nothing, and the focus returns to the
button. Moving to Trash is reversible, so one confirmation is enough (only permanent deletion asks for
the title, §4.6). The confirmed action follows the rule of Save (D-051/D-055): a dry run
(`dry_run=true`, which also checks `If-Match`); with no dependents the real `DELETE` follows at once;
with dependents the dialog becomes **Review the effects**, lists them ("2 relationships to other
items") and waits for **Confirm and move to Trash**, which sends the dry run's token in
`X-Confirmation-Token` (a `confirmation_invalid` repeats the check and shows it again, never reusing
the token). Success closes the dialog, shows the toast "Moved “…” to Trash. You can restore it
there." and opens the **Library at the article's home folder**, without the article. Failures are
never success: **412** "This article changed since you opened it." with **Reload article** (nothing
retried, nothing moved); **404** closes the dialog and the page now says the article is not
available; **403** "You don't have permission…"; an unreachable server keeps the dialog open with the
article untouched.

### 4.3 Editor and live preview (`/articles/:id/edit`)

**Layout.** ≥ 1024 px: source and preview side by side, optional outline column on the left.
< 1024 px: ARIA tabs **Write | Preview | Outline** (arrow keys, Home/End). A status line ("Unsaved
changes", "Saved as revision 15", "Checking…") is a polite live region. Actions: **Insert** menu
(Internal link…, Citation…, Claim, Image or media…, Callout), **Upload media**, **Discard changes**,
**Save…**. **Save…** is available only while the text differs from what was opened or last saved
(card t_86cdd6f7): it is disabled on open, after a save and when edits are undone completely, and
enabled again by any real change, a deliberate space included; `Ctrl/Cmd+S` on a clean editor does
nothing but say "There is nothing to save." The comparison is the exact text, so what the editor
holds and what a reopened editor shows are the same characters (the server stores the raw Markdown
and returns it unchanged, `API_SPECIFICATION.md` §14.3). **Outline** (column or tab) is a tree by
heading level, as in reading mode: `##` is indented under `#`, `###` under `##`, and it follows every
edit; each entry moves the caret to its heading.

**Blank article and the summary.** A new article opens with its title as the first heading
(`# Title`, the unsaved-changes baseline, so nothing is saved until the author changes something),
so the first paragraph is a section's text and may carry a citation. Text before the first heading is
the plain-text summary (TL;DR): no directive is allowed there (`NMD-E020`). Insert → Citation, Claim,
Callout and Image or upload from such a position open "Put this text under a heading first" instead
of inserting something that cannot be saved; **Add heading and continue** inserts `# <title>` at the
top and carries on. A directive typed there by hand shows the same explanation in the problem list.

**Source editor (CodeMirror 6, lazy-loaded).** Soft wrap, line numbers aligned to logical lines,
active-line highlight, visible selection, search with match highlighting, lint underlines from parser
errors. Colours come only from `editor.*` and `syn.*` tokens (§7.4).

**Live preview.** The browser parses with the shared parser and renders with the *same* renderer and
`.reader` styles as reading mode, debounced (≈ 150 ms) and off the typing path. Preview updates are
**not announced**; only the problem count is.

**The preview follows the edit (card t_86cdd6f7).** A change of the text (typing, also at the end of
the document, an insert from Insert or Upload media, an edit of an insert, undo) brings the place it
was made into view in the preview, once the preview shows it: the section comes from the heading
above the edit, the block from how many blocks the section's text parses to up to the edit
(`src/editor/previewScroll.ts`), and a text that does not parse on its own is placed by its share of
the section's lines. A place already well inside the preview does not move it; one that is not is
centred (a block taller than the preview shows its end). Only the preview's own scroll position
changes: never the page, the caret or the focus. A move of the cursor or the selection is not an edit
and never scrolls it. Below 1024 px an edit made on the Write tab is shown when the Preview tab is
opened; text with problems keeps the last good preview and waits.

**Problems.** A "N problems" region lists parser and server errors with line numbers; each item is a
button that moves the caret to the span ("line 5: Citation kind “guess” is not allowed…"). Underlines
are never the only indicator. Server validation after Save appears in the same list (UN-EDIT-03).
Dialog fields show their message under the control with `aria-invalid` and `aria-describedby`.

**Tab key.** Tab and Shift+Tab move focus out of the editor by default (no keyboard trap, WCAG
2.1.2). The setting "Tab indents text in the editor" turns on `indentWithTab`. `Control+Shift+M`
toggles it, in both directions, **with the Control key on every platform, also on a Mac**. The first
binding was CodeMirror's `Mod-Shift-m`, which on a Mac is Command+Shift+M: Chrome's own
profile-menu shortcut, which the page never sees. The help line under the editor names the
binding ("Press Control+Shift+M or use the button…"; the Control-key note is kept in the shortcut
list of Settings, not repeated here) and sits next to a **Tab indents text** toggle button (`aria-pressed`) that does the same
without a shortcut, so the setting is reachable wherever a key is intercepted. Automated checks
ran in Chromium on Linux; real macOS Safari and Chrome were not available to the card and need the
owner's or reviewer's check.

**Editing inserts in place (card t_31c79dd8).** The dialogs of Insert are also the editing
dialogs. *Citation* has **Edit** in the list **Citations in this article**. With the cursor in a
**claim**, **callout** (also the collapsible form), **image / audio / video** or **internal link**,
a line under the editor says so and offers **Edit …**; the list **Other inserts in this article**
lists them all, each with its own **Edit**. (The toolbar button **Edit insert…**, which duplicated
these, was removed in card t_86cdd6f7; both lists keep their own disclosure.) The dialog is the Insert dialog filled with what the insert says now:
the callout dialog (kind, text, collapsible, title), the claim dialog (statement; the ID and
its citations stay), a small media dialog (alternative text, or the title of audio/video, and
*Decorative*; the file, caption and credit stay) and the link picker (only the destination
changes; the words stay). Each edit replaces exactly that insert in the text, and only if it is
still where the dialog found it. A citation edit changes that citation only, never the shared
source. In a **Quote** the marked article text *is* the verbatim passage: the dialog shows it as
"Quoted text" and does not ask for it again; a quote that was saved without marked text (it supports
the text before it) keeps the passage field.

**Assistive pickers** (link, citation, claim, media) are dialogs with a search field and a listbox
(React Aria `ComboBox`/`ListBox`), `Enter` inserts at the caret, `Esc` cancels and returns the caret.
They need no pointer.

**Save dialog** (D-051). `Save…` or `Ctrl/Cmd+S` (only when there is something to save) opens it: change-class radio group (**Editorial**
default, **Refined**, **Superseded**, each with a one-line effect), reason (required for Refined and
Superseded), an expandable **Changes** list with `+`/`−` markers, **Keep editing** and **Save**. For
Superseded the dialog shows the dry-run result before the confirming write (UN-EDIT-05). If the server
rejects `editorial` because the change is material, the dialog re-opens on the class group with the
reason ("This change alters a correct answer, so it can't be saved as Editorial. Choose Refined or
Superseded.").

**Conflict (412).** An alert banner: "This article changed since you opened it. Your edits are still
here and have not been saved." with **Compare with revision 15**, **Copy my text** and **Discard my
edits and reload**. There is **no automatic retry or merge**, and the user's text is never removed.

**Media upload.** A file input (accepted types in the hint) and one row per upload: name,
determinate progress (`role="progressbar"`, labelled), status text. Failures use the stable `code`
and `retryable` flag, never text parsed from `detail` (UN-EDIT-10):

| Failure | Retryable | Copy |
|---|---|---|
| Timeout or connection lost | yes | "Upload failed: the connection timed out. Nothing was added. You can try again." + **Retry upload** |
| Upload expired before it was finished | yes | "Upload failed: the upload expired before it was finished. Nothing was added. You can try again." + **Retry upload** |
| Too large | no | "This file is larger than the allowed size (N MB)." |
| Type not allowed, or content does not match the type | no | "This file type isn't supported. Use PNG, JPEG, WebP, GIF, SVG, MP4, M4A or PDF." |
| Session ended | no | "Your session ended. Sign in again, then retry." |

Screen readers: the failure appears as an alert (`role="alert"`) the moment it occurs. Focus is **not**
moved (the user may be typing alt text), except when the focused element disappears, in which case it
moves to **Retry upload**. Retry announces "Retrying upload…" then "Uploaded." in the status region. Alt
text is required unless "Decorative image" is checked.

### 4.4 Search (`/search?q=…`)

The top bar field submits to this page. The page repeats the query in a labelled field ("Search for")
with syntax help (phrases in quotes, `OR`, `-exclusion`, D-043), filters (folder with subfolders, type,
tags) and results. A result row: title link, type, location, matched field, snippet with `<mark>`
rendered from range data (UN-SEARCH-02), tags. A status line announces the result count after each
search (polite). Cursor "Load more".

| State | Design |
|---|---|
| Loading | Previous results stay (`aria-busy`); a skeleton only for the first search |
| No results | "No results for “…”." with the active filters, **Clear filters** and, if provided, "Did you mean *forgetting curve*?" (UN-SEARCH-04) |
| Query syntax error | Inline field error: "Close the quote to search for a phrase." (UN-SEARCH-03) |
| Error | Banner with **Try again**; the query is kept |

`/` focuses the field from anywhere outside text inputs (a single-key shortcut that Settings can turn
off, WCAG 2.1.4); `Enter` submits; results are plain links.

### 4.5 Revisions and recent changes (`/articles/:id/history`, `/changes`)

Two panes ≥ 1024 px (revision list and compare), stacked below. A revision row: number, change class,
relative time, principal (name or kind), reason, and "Restores revision N" where applicable. Filters:
change class and principal (and period in the global feed, UN-REV-05). The compare view shows revision N
against N−1 as a **unified diff** computed client-side from the two snapshots (D-052). Added and removed
lines carry `+` / `−` signs *and* different backgrounds; removed text is not struck through (legibility).
**Restore revision N…** confirms: "This adds a new revision with the content of revision N. Nothing is
deleted: you can restore any revision again." (per-change revert only, no bulk revert, D-051). A stale
restore (412) shows "This article changed after you opened its history." with **Reload history**, no
automatic retry.

| State | Design |
|---|---|
| Loading | Skeleton rows; the compare area says "Select a revision" until one is chosen |
| Empty | "No earlier revisions." |
| Error | As 4.1; the list is preserved |
| Entity now in Trash | Row says "In Trash" with a link; purged entities do not appear (UN-REV-06) |

### 4.6 Trash (`/trash`)

Rows: type chip (Article, Section, …), title, location, who deleted it and when, reason, **Restore** and
**Delete permanently…** (offered only once `/auth/session` has loaded an interactive owner session: the real answer carries no principal, which is the owner's own session and holds `admin` under API_SPECIFICATION §4.2 R3; an explicit principal must be a session with `admin`; a missing, loading or failed session offers nothing). Buttons repeat the item name in
visually hidden text ("Restore *Interleaving…*") so identical buttons are distinguishable.

- An article gets here from **Move to Trash…** on its page (§4.2), with the reason it was given.
- **Restore** is immediate (reversible, no confirmation): the row is removed, a toast and the status
  region say "Restored “…”. 1 item left in Trash.", and focus moves to the next row's first button, or
  to the heading when the list is empty. A blocked restore explains why (UN-TRASH-01/02).
- **Delete permanently…** opens an `alertdialog`: "This cannot be undone." with an impact list (revisions,
  relationships, images no other article uses; UN-TRASH-03), the field "Type the title to confirm", and
  **Cancel** (initial focus) / **Delete permanently** (`aria-disabled` until the title matches;
  activating it early announces why and focuses the field). The backdrop does not close this dialog;
  `Esc` cancels and loses nothing. Success removes the row and announces it.
- **Stale target** (412): "This item changed since you opened the page. Nothing was changed." with
  **Reload list**; no automatic retry. **404**: the row is removed with "Item no longer in Trash."
- Empty: "Trash is empty." (no automatic emptying by default, D-053/D-076; a retention notice appears only
  if the owner enabled one, UN-TRASH-06).

### 4.7 Settings (appearance and keyboard in this card)

Appearance (three-option radio group, §7) and Keyboard (single-key shortcuts on/off, Tab indents on/off,
**Show all shortcuts**). Other settings belong to later milestones.

## 5. Cross-cutting patterns

Errors map from the stable `code`/`category`, never from `title`/`detail` text (UN-X-03):

| Code | UI |
|---|---|
| `invalid_request` | Field errors from `errors[].path`; a summary banner when a path has no visible field |
| `unauthenticated` | "Your session ended. Sign in again." with a sign-in link; unsaved text is kept in memory |
| `insufficient_scope`, `principal_not_permitted` | The action is not offered; if reached: "You don't have permission to do this." |
| `csrf_failed`, `precondition_required` | "Couldn't save. Reload the page and try again." (a client defect) with the request id |
| `not_found` | "This item isn't available." with a route back |
| `stale_revision` | The 412 pattern of the screen; **no automatic retry** |
| `state_conflict` | The typed reason (blocking dependents, parent in Trash) |
| `rate_limited`, `unavailable` | "Try again in N seconds." / "Noetelia isn't answering." with **Try again**, one user-initiated retry at a time |
| `internal_error` | "Something went wrong on the server." with the request id under *Details* |

**Success feedback** is named, short and matches the action ("Saved as revision 15.", "Restored “…”."),
shown in the status region and a transient toast (5 s; never the only channel).

**Preserved input.** Unsaved editor text, dialog fields and filters survive recoverable failures; leaving
the editor with unsaved changes asks "Leave without saving?" (route blocker and `beforeunload`).

**Performance posture (D-078).** Editor, diff and KaTeX are lazy chunks; skeletons reserve dimensions;
image dimensions come from the contract (UN-READ-08); animation is limited to dialog entrance and skeleton
shimmer and is removed under `prefers-reduced-motion`.

## 6. Keyboard and focus

| Keys | Action | Scope |
|---|---|---|
| `Tab` / `Shift+Tab` | Skip link → brand → navigation → Search → page content | Everywhere |
| `/` | Focus Search | Outside text inputs; can be turned off |
| `?` | Show shortcuts | Same |
| `Ctrl/Cmd+S` | Open the Save dialog (nothing happens while there are no changes) | Editor |
| `Ctrl/Cmd+K` | Insert internal link (**[Proposed]**) | Editor |
| `Control+Shift+M` | Toggle Tab-indents (the Control key, also on a Mac) | Editor |
| `Esc` | Close dialog, drawer or menu; focus returns to the trigger | Everywhere |
| `←` `→` `Home` `End` | Move between Write / Preview / Outline | Editor tabs |

- **Focus ring**: 2 px `border.focus` outline with 2 px offset on every focusable element, ≥ 3:1 against
  all surfaces it appears on (pairings in `tokens.json`); drawn inward in segmented controls and list rows
  so it is never clipped.
- Single-character shortcuts are inactive while a text field has focus and can be disabled (WCAG 2.1.4).
- No keyboard traps: dialogs trap by design and always have a visible Close/Cancel and `Esc`; the editor
  does not trap Tab (§4.3).
- After an action removes the focused element (restore, dismiss), focus moves to the logical next element
  and the result is announced.
- The sticky top bar never hides a focused element or an anchor target (`scroll-padding-block-start`).

## 7. Theme system: Light, Dark and System

### 7.1 Behaviour

- **Three choices**: *System* (default), *Light*, *Dark*, as a radio group in Settings → Appearance and in
  the phone Menu sheet, with the status line "Saved on this device only."
- **System follows the operating system live**, without a reload and without script, because the
  stylesheet resolves it with `prefers-color-scheme`.
- **An explicit choice ignores the OS**, also when the OS changes later.
- **Device-local**: stored in `localStorage` under `noetelia.theme` (`light` | `dark`; absent = System). It
  is not a server setting and is not synced between devices (UN-X-10). Other tabs of the same browser
  follow through the `storage` event.
- **Safe fallback**: an invalid stored value is treated as System. If storage is unavailable (blocked,
  privacy mode, quota) the choice still applies in memory for the tab and the status line says "Dark
  selected. Your browser blocks saving, so this applies until you close the tab." Nothing throws.
- `color-scheme: light dark` (meta and CSS) makes native controls, scrollbars and canvas match. Forced
  colours mode is respected (`forced-colors: active` uses system colours; current items keep a non-colour
  indicator). Print uses the Light tokens.

### 7.2 Mechanism (generated `prototype/tokens.css`)

```
:root { color-scheme: light; --nt-…: light values }
@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { color-scheme: dark; dark values } }
:root[data-theme='dark'] { color-scheme: dark; dark values }
```

System is "no attribute", so the media query decides; `data-theme` exists only for an explicit choice.

### 7.3 No flash of the wrong theme

An explicit choice must apply **before first paint**. Under the enforced CSP (no inline script,
`script-src 'self'`) this is a tiny same-origin classic script (`theme-init.js`, 0.7 KB) loaded
**blocking in `<head>` before the stylesheet**: it reads the key inside `try/catch` and sets `data-theme`
only for `light` or `dark`. System needs no script. Verified (§9): with an explicit Dark choice and an OS
set to Light, the page background is `#0F1318` at DOMContentLoaded, first paint, first contentful paint
and load. Card 11 serves this file as a static asset beside the bundle and keeps it before the CSS link;
it is not part of the lazy-loaded editor chunk.

> **Hand-off to card 1 (v0.2-1; owner approval pending).** CodeMirror 6 injects `<style>` elements at
> runtime. Under `style-src 'self'` that is blocked unless a nonce (`EditorView.cspNonce`) or another
> documented mechanism is used. This design does **not** assume `'unsafe-inline'`. It requires that
> editor colours come from CSS custom properties defined in the external stylesheet, so a theme change is
> an attribute/stylesheet change and never a style injection, and asks card 1 to confirm the mechanism and
> the supported browser matrix. Until then the prototype shows editor colours as a static specimen.

### 7.4 Tokens

`tokens.json` holds 61 colour tokens per theme and the non-colour scale (type, space, radius, target
sizes, layout, motion, z-index). Names are semantic and shared by reader, editor, preview and dialogs;
components contain no literal colour (enforced by `ui-prototype.test.js`).

| Group | Tokens |
|---|---|
| Surfaces | `bg.canvas` (page), `bg.surface` (reader, lists), `bg.raised` (dialogs, menus), `bg.sunken` (wells, chips), `bg.topbar`, `bg.hover`, `bg.selected`, `bg.scrim` |
| Text | `text.primary`, `.secondary`, `.placeholder`, `.link`, `.link-visited`, `.accent`, `.on-accent`, `.on-danger` |
| Lines | `border.subtle` (decorative), `border.control` (≥ 3:1, control boundaries), `border.focus` |
| Accent | `accent.base`, `.hover`, `.subtle` |
| Status | `danger.base/fg/bg`, `warning.fg/bg`, `success.fg/bg`, `info.fg/bg` (callouts, banners) |
| Content | `mark.*` (search highlight), `diff.add.*`, `diff.del.*`, `code.*`, `skeleton.*` |
| Editor | `editor.bg/fg`, `editor.gutter.bg/fg`, `editor.line-active`, `editor.selection`, `editor.cursor`, `editor.match.bg`, `editor.match-active.bg`, `editor.lint.underline` |
| Syntax | `syn.heading`, `.link`, `.url`, `.directive`, `.directive-attr`, `.code`, `.math`, `.quote`, `.marker`, `.invalid` |

Callouts map note → info, tip → success, warning → warning, important → danger; each also has an icon and
a text title, so the kind never depends on colour. Directive colours follow the Noetelia Markdown
registry (`spec/markdown/noetelia-markdown-1.md` §5.2): `claim`, `cite`, `image`, `audio`, `video`,
`callout` and `details` share `syn.directive` and `syn.directive-attr`.

**Rule M-1 — matched text uses `editor.fg`.** Search matches (`editor.match.bg`, `editor.match-active.bg`)
are guaranteed 4.5:1 against `editor.fg` only. Inside a match the syntax colour is therefore dropped: text
is `editor.fg`, even where the match sits inside a syntax span (a code span, a link). The selected-text
backgrounds keep their `syn.*` colours because those pairings are checked. The wavy lint underline keeps
`editor.lint.underline`, checked at 3:1 on the match, current-match and selection backgrounds. The CodeMirror
theme implements this as `.cm-searchMatch, .cm-searchMatch * { color: var(--nt-editor-fg) }`, with
selectors strong enough to beat the highlight classes; the prototype shows a match inside a code span
and the selector also covers syntax spans nested inside a match; `ui-prototype.test.js` pins both.

### 7.5 Contrast checks for real pairings

`scripts/ui-tokens.js` computes WCAG 2.x contrast for 96 pairings in each theme (192 checks) and fails CI
below the minimum: **4.5:1** for text, including every syntax colour on **each** background that carries
syntax colours (normal, active line, selection), and `editor.fg` on every editor background including both
search-match backgrounds (rule M-1, §7.4: matched text is `editor.fg`, so no syntax colour is ever drawn on
a match background); **3:1** for focus rings, control boundaries, the text cursor, lint underlines (on the
normal, active-line, selection, match and current-match backgrounds) and the primary-button fill. Pairings
come from components actually rendered (secondary text on `bg.hover` and `bg.selected`, link on `code.bg`,
`text.primary` on every callout background, `syn.*` on `editor.selection`). Tests also prove the check can
fail (a darkened token is detected), that Light and Dark define identical token sets, and that no `syn.*`
pairing appears on a match background.

Lowest text pairing: 4.92:1 (Dark `syn.url` on `editor.selection`). Lowest non-text pairing: 3.57:1 (Dark
`editor.lint.underline` on `editor.match-active.bg`, minimum 3:1; Dark lint underline retuned from
`#FF8A7F` to `#FFA89E` to reach it); next lowest 4.40:1 (Dark `border.control` on `bg.raised`). Not covered by token checks: disabled controls (exempt), the
scrim/dialog edge and skeleton shimmer (decorative). axe's computed-colour audit of the rendered
prototype is clean in both themes (§9). Card 11 re-runs the token check on its generated CSS and axe on
real screens, including the CodeMirror theme actually shipped.

## 8. Accessibility mapping (WCAG 2.2 AA, D-067)

| Criterion | Design response |
|---|---|
| 1.3.1, 4.1.2 | Landmarks (`header`, labelled `nav`s, `main`, labelled `aside`s), one `h1`, real lists, labelled groups and dialogs, `aria-current`, `aria-pressed`, `aria-expanded` |
| 1.4.1 | Status never by colour alone (icon + text); diffs use `+`/`−`; links in text are underlined; broken links carry text |
| 1.4.3, 1.4.11 | §7.5; focus ring and control boundaries ≥ 3:1 |
| 1.4.4, 1.4.10, 1.4.12 | `rem` sizing; no page scroll sideways at 320 px; text-spacing override not yet tested (§9) |
| 1.4.13 | No hover-only content; the Insert popover dismisses with `Esc` and is keyboard reachable |
| 2.1.1, 2.1.2, 2.1.4 | §6 |
| 2.4.1, 2.4.3, 2.4.6, 2.4.7, 2.4.11 | Skip link; logical order; descriptive headings and page titles; visible focus; sticky bar does not obscure focus |
| 2.5.3, 2.5.8 | Visible labels are in accessible names ("Search", "Menu"); targets ≥ 24 px (36 px controls, 44 px coarse pointer) |
| 3.2.x | No change of context on input; route changes announce |
| 3.3.1–3.3.3, 3.3.7 | Inline errors with remedies; labelled fields; entered data kept after failures |
| 4.1.3 | Status region for saved, restored, result counts and upload; alerts for failures |

## 9. Verification performed (this card)

Executed on the delivered files; figures come from actual runs.

- `node --test scripts/ui-tokens.test.js scripts/ui-prototype.test.js`: 17 tests pass (`pnpm test:scripts`:
  48 pass); `pnpm lint` and `pnpm format:check` clean. Mutation checks: an inline `style`, a literal hex
  colour and a dangling `aria-describedby` each fail the intended test; a token darkened below 4.5:1 fails
  the contrast test.
- **axe-core 4.14.1** (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, `best-practice`) on the final prototype:
  84 runs = Library, Article (outline pane open), Editor (Write tab, or Preview tab below 1024 px), Editor with the 412
  banner, Search, History, Trash, Settings, States, plus the open Purge, Save, Upload, Browse and Shortcuts dialogs ×
  Light and Dark × 1440, 768 and 360 px: no violations. An earlier run found two real defects (a `role="img"`
  container holding a focusable button; a scrollable code block that was not focusable), now fixed.
- **Enforced CSP** (D-083 profile): screens load with 0 `securitypolicyviolation` events and 0 script errors.
- **Theme** (Chromium with emulated `prefers-color-scheme`): explicit Dark with OS Light is dark at all paint
  milestones; System follows an OS change live; explicit Light and Dark ignore the OS; an invalid stored value
  falls back to System; with `localStorage` throwing, the choice applies and the status explains why.
- **Keyboard**: `Enter` opens a dialog, `Esc` closes it and returns focus to the trigger; purge confirmation is
  gated until the title matches; `/` focuses Search; Tab order is skip link → brand → navigation → Search → content.
- **Reflow**: no horizontal page overflow at 320, 360, 640, 768, 1024 and 1440 px on all eight screens.
- Screenshots at 360 / 768 / 1024 / 1440 px (Light and Dark) were inspected during design; they are supporting
  evidence only, are not committed (binary files in a public repository) and can be reproduced from the prototype.
- Browser: HeadlessChrome 158 on Linux. **Not done**: Firefox, Safari, real touch devices, any screen reader,
  forced-colours rendering, the text-spacing override (WCAG 1.4.12), 200 % text-only scaling, and performance
  budgets (the prototype has no application bundle to measure). These belong to card 11 and the 0.8 audit and are
  not claimed here.

## 10. Hand-off to card 11 and open points

**Implementation notes.**

- Map tokens to Tailwind through CSS variables (`colors.canvas = 'var(--nt-bg-canvas)'`); generate the CSS from
  `tokens.json` (or reuse `renderCss` from `scripts/ui-tokens.js`) so there is one source, and fail CI on drift.
- React Aria Components: `Modal`/`Dialog` for dialogs, drawers and sheets; `Tabs`; `RadioGroup`;
  `ComboBox`/`ListBox` for pickers; `ToggleButton` for the detail switch; `ProgressBar`. The prototype's native
  dialog behaviour is the target (focus in, `Esc`, restore focus, inert background).
- CodeMirror theme: `EditorView.theme` built from the `--nt-editor-*` and `--nt-syn-*` properties, with the nonce
  decision from card 1; soft wrap; `indentWithTab` off by default.
- Data: build against the merged card 14 contract and the rows in [DATA_NEEDS.md](DATA_NEEDS.md); a GAP row that
  card 14 resolves differently changes the matching screen here.

**Tests card 11 owns** (from its card): no-flash with an explicit choice, live OS changes only in System,
storage-unavailable fallback, contrast of rendered pairings including editor colours, axe per screen and state,
keyboard and focus, zoom/reflow and responsive behaviour at 360 / 768 / 1024 / 1440 px and 200 % / 400 %, the
enforced-CSP editor interaction test across the supported browser matrix, purge confirmation, 412 without
automatic retry, unavailable media, and the screen-reader-announced retryable upload failure (timeout and
expired upload).

**Open points for the reviewer and owner** (all **[Proposed]**):

1. v0.2 navigation: Library, Trash, Settings; Recent changes inside Library; later areas added by their milestones.
2. Opaque top bar and no glass materials (rationale in §2).
3. Serif reading face at 18 px / 68ch from a system font stack, no web-font download.
4. Typed-title confirmation for permanent deletion (and none for restore or revert).
5. Single-key shortcuts (`/`, `?`) on by default with a Settings switch; Tab leaves the editor by default.
6. Whether v0.2 shows reading state and "Mark section complete" (UN-LIB-06, UN-READ-04): the design works either way.
7. CSP mechanism for CodeMirror styles and the supported browser matrix: card 1.
8. The GAP rows in DATA_NEEDS.md §9: card 14.
