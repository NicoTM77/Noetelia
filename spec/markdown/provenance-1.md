# Provenance in Noetelia Markdown 1.0 — citations, anchoring, coverage, source pins

> **Status:** **[Specified: BR-24]** — completes the provenance mechanics left open by
> `SOURCE_PROVENANCE.md` §3–4 and its open points, under D-079; binding when the owner approves the
> specification PR. Companions: [`noetelia-markdown-1.md`](noetelia-markdown-1.md) (grammar, AST, errors),
> [`names-1.md`](names-1.md). Licence: Apache-2.0 (D-011).

Anchors: FR-SRC-003…009, FR-KB-004, NFR-TRACE-001; D-014, D-015, D-052; `DATA_MODEL.md` §2 (Sources) and
§5 (Revisions).

## 1. What is authoritative

The **section body** is the single authoritative statement of which text is cited, by what kind of
citation, from which sources and at which locator. The `claim`, `citation` and `citation_source` rows of
`DATA_MODEL.md` §2 are **derived** from the body's AST in the same transaction as the section revision
(`claim.id` = the claim directive's `id`; `citation.id` = the citation directive's `id`; `kind`, `stance`,
`passage`→`verbatim_passage`, `note`, `target_type`/`target_id`, `ast_position`; one `citation_source` row
per `src` with `locator_json`). There is no second authoritative copy. Claim metadata that is *not* in the
body (volatility, verification, objective links) stays separate (D-014). Citations of learning objectives
and exercises have no body: they use the same data shape (`schemas/content/citation.schema.json`) with a
null `ast_position`.

## 2. Citation data

### 2.1 Fields

| Field | Directive attribute | Rule |
|---|---|---|
| `id` | `id` | lower-case UUIDv7, unique in the body (and, in layer 2, not owned by another section) |
| `kind` | `kind` | `quote` (verbatim, requires `passage`), `paraphrase`, `synthesis` (FR-SRC-004) |
| `stance` | `stance` | `supports` (default), `contradicts`, `qualifies`, `background` (D-015); materialized in the AST |
| `sources[]` | `src` (repeatable) | `quote` and `paraphrase`: exactly one; `synthesis`: one to ten (D-015). Several independent sources for one statement are several citations on the same span |
| `passage` | `passage` | the verbatim source text of a `quote`; `null` for other kinds. User-authored excerpt kept as data; the source need not be copied locally |
| `note` | `note` | optional single-line remark (≤ 500 code points) |

A citation certifies neither the source nor the quoted statement (`SOURCE_PROVENANCE.md` §3). The
displayed citation text is rendered from the source's CSL-JSON and the style setting, never stored in
the body (D-045, D-075).

### 2.2 Source reference

`src` is the internal URI `noetelia:source/<uuid>` optionally followed by `#` and a locator (§2.3), always
written as a quoted value. Anything else is `invalid_source_reference` (including `noetelia:article/…`
and unprefixed UUIDs). The UUID MUST resolve to an existing source (layer 2 `unknown_reference`;
`SOURCE_PROVENANCE.md` §7).

### 2.3 Locator

A locator is the pinpoint inside the source (FR-SRC-009). Syntax: `key=value` pairs joined by `&`, after
`#`; values are percent-encoded UTF-8; each key at most once.

| Key | AST `locator` field | Value |
|---|---|---|
| `pages` | `pages: {from, to\|null}` | a page label or `from..to` range; labels are free text (`12`, `iv`, `A-3`), the separator is `..` |
| `chapter`, `section`, `figure`, `table`, `paragraph` | same name, string | a label, 1–100 code points |
| `timestamp` | `timestamp: {start, end\|null}` | seconds from the start of the audio/video, `start` or `start..end`, decimal `[0-9]+(\.[0-9]+)?`, `end ≥ start` (D-016: video ranges are locators) |

Decoded values contain no control characters. A locator has at least one key; an absent fragment means
`locator: null`. Errors (`invalid_locator`, `details.reason`, `details.key` where §7.4 of the grammar
says): `duplicate_key`, `unknown_key`, `empty` (`#` alone), `invalid_value` (malformed percent-encoding,
empty or out-of-range value, bad number, a pair without `=`, an empty pair such as `pages=1&&figure=2`),
`range_order` (`end` < `start`; `timestamp` only — page labels are free text and are not ordered).
The key set is closed for dialect 1.0; new keys arrive in a minor version. Locator values are not
validated against the source's content.

**Order of checks.** The pairs are examined left to right and the first defect ends the check (one
`invalid_locator` per `src`): `empty` (the fragment is empty); then, per pair, where the *key* is the
text before the first `=` (the whole pair when there is none): an empty pair, or a pair whose key is
empty (`=5`), is `invalid_value` without `key`; otherwise `unknown_key` (the key is not in the table), `duplicate_key` (the key occurred in an
earlier pair), `invalid_value` (a pair without `=`, or a bad value), `range_order`. A pair is always
judged as a whole before the next pair is looked at, so `pages=1&pages=2&line=3` is `duplicate_key`
(the second `pages`), and `line=3&pages=` is `unknown_key`.
`invalid_source_reference` (§2.2) is checked before any locator rule. A `src` whose base is
`noetelia:source/<uuid>` is valid for §2.2 whatever follows `#`.

## 3. Anchoring

A citation supports a **span** of its parent: the AST node `citation` is a leaf placed after the supported
inline siblings, and `anchor: {start, end}` is the half-open range of **sibling indexes** in the same
`children` array that it supports (`end ≤` its own index; the range contains no citation). A block citation
supports one preceding sibling block.

### 3.1 Text form with label (wrapped span)

`:cite[supported text]{…}` — the label's inline content is emitted as sibling nodes followed by the
citation; `anchor` covers exactly those nodes. Adjacent `text` nodes are *not* merged across the start of
the span, so a span may begin inside running text. An empty label `[]` is the same as no label.

### 3.2 Text form without label (bare)

`text:cite{…}` — let `k` be the citation's index and `p` the index of the closest preceding **citation**
sibling (`−1` if none). The candidate range is `[p+1, k)`.

* If it contains at least one node that is not *blank* (blank = `softbreak`, `hardbreak` or a `text` made of
  whitespace only), `anchor` is `{start: p+1, end: k}`: the run of content since the previous citation or
  the start of the parent. Place a citation after every sentence to get sentence-level spans.
* Otherwise the citation **shares** the anchor of the closest preceding citation (several citations on one
  span, e.g. `A.:cite{…} :cite{…}`); with no preceding citation it is `citation_missing_anchor`.

A bare citation is never anchored across a parent boundary: as the first child of `emphasis`, `strong`,
a `claim` or a table cell it is `citation_missing_anchor`.

### 3.3 Block form

`::cite{…}` on its own line supports the **immediately preceding sibling block** (`anchor` =
`{start: i−1, end: i}`), whatever its kind — paragraph, list, quote, code, table, image. Consecutive block
citations share that block. A block citation that is the first block of its container is
`citation_missing_anchor`. To cite a whole callout or quote, place the citation after the container.

The supported block is the immediately preceding sibling **in the source**, and the anchor indexes are
those of the AST (`noetelia-markdown-1.md` §6.1, decision D-081):

* If that sibling was **omitted** because it has no content (an empty quote, an empty
  callout, details or claim container, a list whose items are all empty, or a paragraph that is only a
  textless link), the citation has
  nothing to support and is `citation_missing_anchor`. It never re-anchors to an earlier block and never
  shares the anchor of a citation that stands before the omitted block.
* If that sibling was **rejected because of an error** (it is then in no AST), the citation reports no
  error of its own: the sibling's error is already reported (one defect, one error).

### 3.4 Target

The **target** of a citation is the nearest enclosing `claim_span`/`claim_block`
(`{type:"claim", id}`), otherwise the section (`{type:"section"}`), exactly D-014. A citation that wraps a
claim from outside therefore attaches to the section; put the citation inside the claim to attach it to
the claim. Without explicit claims, citations still give sentence-level traceability.

### 3.5 Stored position

`citation.ast_position` is the JSON object `{"pointer": "<RFC 6901 pointer of the citation node in the
AST>", "start": n, "end": m}`, computed when the revision is written. It belongs to that revision's AST
and is never reused for another revision.

## 4. Provenance coverage

Each section exposes a deterministic indicator of how much of its own prose carries provenance
(D-014; NFR-TRACE-001). Schema: `schemas/content/coverage.schema.json`. Computed from the AST of the
section revision's **body**; TL;DR, summaries, titles and subsections are not part of it. It is derived
data, never stored as authority.

**Eligible paragraphs.** Every `paragraph` node reachable through `blockquote`, `list`/`list_item`,
`callout`, `details` and `claim_block` containers whose *prose text* contains at least one Unicode letter
or number. Prose text is the concatenation of the paragraph's `text` nodes, including those inside
`emphasis`, `strong`, `link`, `internal_link` and `claim_span`; `code`, `math_inline`, citations and
breaks do not count. **Never eligible**: code blocks, display math, tables and their cells, images, audio,
video, thematic breaks, labels (captions, callout titles, details summaries) and paragraphs without prose
text (only code, math, symbols or punctuation). There is deliberately **no author-controlled opt-out**:
uncited content is the author's own explanation and stays visible (D-015).

**Cited paragraphs.** An eligible paragraph is cited iff at least one holds: (a) it contains a `citation`
node anywhere in its inline subtree (the stance and kind are irrelevant: a `contradicts` citation is
provenance too); (b) it is within the anchor of a block citation — the cited sibling block itself, or any
paragraph inside it when that block is a container; (c) it lies inside a `claim_block` whose subtree
contains at least one citation of any form (the claim is cited as a whole).

**Formula.** With `eligible` = number of eligible paragraphs, `cited` = number of cited ones and
`uncited = eligible − cited`:

* `uncited_percent = floor((200·uncited + eligible) / (2·eligible))` — integer arithmetic, the share of
  eligible prose paragraphs **without** any citation, rounded half up (this is the D-014 indicator);
* `state`: `no_eligible_content` (`eligible = 0`; `uncited_percent` is `null`, shown as "no prose to
  cite" — an empty or code-only section is neither 0 % nor 100 %), `fully_cited` (`uncited = 0`),
  `uncited` (`cited = 0`, `eligible > 0`), `partially_cited` otherwise.

**Aggregation.** An article's (or any set of sections') coverage is computed from the **sums** of
`eligible` and `cited` of its sections, never from averaged percentages; sections without eligible
paragraphs contribute nothing. Reference vectors: `vectors/coverage.json` (including a half-up case and
aggregation cases); fixtures named `coverage-*` and the others referenced there.

## 5. Pinned source revisions

Sources are revisioned entities (D-052). To keep historical rendering from silently adopting later edits
of bibliographic metadata, **every content revision that contains citations records the source revision in
force at its creation**:

* The pins are `source_pins` stored in the revision snapshot next to the body and its dialect version
  (`DATA_MODEL.md` §5): an array of `{source_id, source_revision_id}`, one entry for every distinct `src`
  source of the revision's citations, **sorted ascending by `source_id`**
  (`schemas/content/source-pins.schema.json`). Pins are not part of the Markdown source, the AST or the
  citation rows.
* **Creation.** When a revision is written (including a restoring revert), the server computes the pins
  from the AST and the sources' *current* revisions in the same transaction. The same mechanism applies to
  objective and exercise revisions that carry citations. A write that cites a source without a current
  revision is rejected as `unknown_reference`.
* **Invariant.** The pinned source ids equal exactly the cited source ids of the snapshot (no missing
  pin, no extra pin).
* **Rendering.** The current revision of a section is rendered with the *current* source revisions.
  Rendering a historical revision, an export of a historical revision or a review-event study view uses the
  pinned source revisions. If a pinned source revision is no longer retained (explicit purge, D-053), the
  renderer falls back to the current revision and marks the citation `pinned: false` with reason
  `pin_unavailable`; a source cited but absent from the pins yields `not_pinned`.
* **Sync.** Selective sync that includes a historical revision includes its pins and the pinned source
  revisions as dependency metadata (`OFFLINE_SYNC_PROTOCOL.md` dependency closure).

Reference vectors: `vectors/source-pins.json` (compute, verify, resolve).
