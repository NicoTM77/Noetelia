# Noetelia Markdown — dialect 1.0

> **Status:** **[Specified: BR-24]** — completes the directive/AST grammar left open by ADR-0001 under
> D-079; it becomes binding when the owner approves the specification PR. Owners of the surrounding
> semantics: [`KNOWLEDGE_MANAGEMENT.md`](../../docs/KNOWLEDGE_MANAGEMENT.md) §1–3,
> [`SOURCE_PROVENANCE.md`](../../docs/SOURCE_PROVENANCE.md). Companions: [`provenance-1.md`](provenance-1.md)
> (citations, coverage, source pins), [`names-1.md`](names-1.md) (tag aliases),
> [`README.md`](README.md) (fixtures and conformance). Licence: Apache-2.0 (D-011).

Requirement and decision anchors: FR-KB-003…005/009/010, FR-SRC-004/009, NFR-EXT-002, NFR-SEC-005;
D-012…D-016, D-019, D-059, D-079; ADR-0001. The key words MUST, MUST NOT, SHOULD and MAY are used in
the RFC 2119 sense.

## 1. Scope and structure of the contract

Section bodies are stored as **Noetelia Markdown source** (ADR-0001, decision 1). The server parses and
validates every write against the dialect version in effect and derives the **normalized AST**
(decision 3). Clients render the AST; they never parse Markdown and never produce HTML from content.

The contract has three parts:

| Part | Artifact |
|---|---|
| Source grammar and validation rules | this document |
| Normalized AST | `schemas/content/ast.schema.json` (+ §6 of this document) |
| Located errors and conformance fixtures | `schemas/content/validation-error.schema.json`, §7, `fixtures/` |

**Baseline.** Where this document does not say otherwise, the behaviour of **CommonMark 0.31.2** and the
GFM **table** extension applies. Everything this document disables (§3.9, §4.8) is an error, never a
silent fallback. No other extension (strikethrough, task lists, footnotes, extended autolinks,
definition lists, front matter, emoji shortcodes) exists; their syntax is plain text.

**Profiles.** The `body` profile is the grammar of a section body (§3–§5). The `summary` profile is
the grammar of the single-paragraph inline fields (article TL;DR, section summary): exactly the inline
constructs of §4 — no directives, no other block than one paragraph (§7.4). Headings never occur in
a body: sections are separate entities with their own stable IDs (D-013). The whole-article editing
view and `update_article` split a document at headings and map them to section IDs *before* any body is
parsed; that mapping is owned by the API/MCP contracts, not by the dialect.

**Version.** The dialect version is a string `major.minor` (this document: `1.0`), stored with each body
(NFR-EXT-002) and echoed in `ast.dialect_version`. A parser accepts a source declared with its own
major and a minor no greater than its own; anything else is `unsupported_dialect_version`. A minor
release only adds optional attributes, directive names or enumeration values that older sources do not
use; a major release may change or remove syntax and ships with a source migration (ADR-0001, D-059).
Changes to this document are recorded in `../CHANGELOG.md`.

**Layers.** Validation has two layers (§7.3). *Layer 1* is a pure function of the source text, the profile
and the dialect version and yields the AST or syntax errors. *Layer 2* checks references against a
snapshot of application data (the *validation context*) and yields referential errors. The AST never
contains data from layer 2.

## 2. Source text

1. **Encoding.** Sources are Unicode text. Byte-level UTF-8 validity is enforced at the API boundary;
   this document works on code points. A byte-order mark is not part of the text.
2. **Line endings.** `CRLF` and lone `CR` are normalized to `LF` before parsing; the stored source uses
   `LF`. No other rewriting of the source ever happens (no trimming, no re-flow).
3. **Characters.** Control characters (Unicode `Cc`) other than `TAB` and `LF` MUST NOT occur
   (`invalid_character`); neither may a numeric character reference (§4.1) to one, to `U+0000`, to a
   surrogate or to a non-character. `TAB` is whitespace. No Unicode normalization is applied to text.
4. **Positions.** Locations count **Unicode code points**, not UTF-16 units or bytes. `line` and
   `column` are 1-based (`column` counts code points since the line start); `offset` is the 0-based
   code-point offset in the normalized source; ranges are half-open.
5. **Limits** (v1 defaults, `limit_exceeded` with `details.limit`): container nesting depth ≤ 16
   (`nesting_depth`; blockquote, list item, callout, details and claim container each add one level),
   table columns ≤ 32 (`table_columns`), TeX source of one math node ≤ 4096 code points
   (`math_length`). The request-size limit of a whole body belongs to the API contract
   (`API_SPECIFICATION.md` §8); the error cap is §7.2.

## 3. Block grammar (body profile)

Blocks are paragraphs, quotes, lists, code, math, tables, breaks and directives. A body is a sequence of
blocks; the empty or whitespace-only source is the empty document (`children: []`).

### 3.1 Containers

`blockquote` (`>` prefix, CommonMark lazy continuation), `list_item`, `callout`, `details` and
`claim_block` contain blocks. All CommonMark container rules apply to quotes and lists, with these
constraints: bullet markers are `-`, `*`, `+`; ordered markers are one to nine digits followed by `.`
or `)`; a change of marker character or delimiter starts a new list; `list.start` is the first item's
number (`null` for bullet lists); `list.tight` follows the CommonMark tight/loose definition; the
marker character and delimiter are not preserved; list item content is always blocks (a `paragraph`
even in tight lists).

### 3.2 Paragraphs

Consecutive non-blank lines form a `paragraph` whose inline content is parsed per §4. Leading
whitespace of each line and trailing whitespace of the paragraph are removed. A newline inside a
paragraph is a `softbreak`, or a `hardbreak` after two or more trailing spaces or a trailing backslash.

### 3.3 Thematic break

`---`, `***` or `___` (three or more of one character, optional internal spaces, up to three spaces of
indentation) on a line of their own **preceded by a blank line or a block start** yield
`thematic_break`. The same underline directly below a paragraph line is a setext heading and therefore
an error (§3.9).

### 3.4 Fenced code

A fence is three or more backticks or tildes, opened at indentation 0–3, closed by a line of at least
the same fence character and length; the closing fence MUST exist (`unterminated_fence`). The info
string is empty or exactly one **language tag**; the tag is lower-cased and MUST match
`[a-z0-9][a-z0-9_+#.-]{0,31}` (`invalid_code_info`: reason `extra_tokens` for further words,
`invalid_language` for a malformed tag). The content is literal: no inline parsing, no directive or
math recognition. `code_block.value` joins the content lines with `LF` without a trailing newline;
indentation up to the opening fence's indentation is removed from each line.

### 3.5 Display math

A display math block is a line that begins with `$$` (indentation 0–3) at a block start. Either the line
is `$$ tex $$` (single-line form: starts and ends with `$$`, non-empty content between), or the line is
exactly `$$` and the block ends at the next line that is exactly `$$` (`unterminated_math_block` when
there is none). `math_block.tex` is the trimmed content, lines joined by `LF`; it is TeX source and is
never interpreted by the parser. `$$` anywhere else is not a math delimiter (§4.4).

### 3.6 Tables

GFM tables: a header row, a delimiter row (`:---`, `:---:`, `---:`, `---`, outer pipes optional) and
body rows. A table starts only at a block start (it does not interrupt a paragraph) and ends at the first
blank line or the start of another block construct. Cell content is inline (§4); `\|` is a literal pipe.
Every body row and the delimiter row MUST have exactly as many cells as the header row
(`table_column_mismatch`; a delimiter-like line with a different cell count is an error rather than
turning the table into a paragraph); at most 32 columns. `table.align` has one entry per column
(`null`, `left`, `center`, `right`); the first `table_row` has `header: true`, all others `false`.
Cells are never blocks, so an empty cell has `children: []`.

### 3.7 Directive blocks

Leaf and container directives (§5) occupy their own lines. An opening line, a closing fence or a leaf
directive line **interrupts** a paragraph, a list item and a table; no blank line is needed before it.

### 3.8 Interruption and laziness

CommonMark paragraph continuation applies except that the line forms of §3.3–§3.7 and the closing fence
of the innermost open container end the paragraph. A closing fence always closes its container first
(it is never a lazy continuation line).

### 3.9 Disabled block constructs (always errors)

| Construct | Error |
|---|---|
| ATX heading (`# …` to `###### …`, space or end of line after the hashes) and setext heading (`===`/`---` underline below a paragraph line) | `heading_not_allowed` |
| Indented code block (a block-start line indented by four or more spaces and not part of a list item or lazy continuation) | `indented_code_not_allowed` |
| HTML block or any raw HTML (§4.8) | `raw_html` |
| Link reference definition (`[label]: destination`) | `reference_definition_not_allowed` |

`#hashtag` (no space) is text.

## 4. Inline grammar

### 4.1 Text, escapes and character references

Backslash escapes work for every ASCII punctuation character. Decoded character references are
exactly: decimal `&#N;`, hexadecimal `&#xH;` and the named references `&amp;`, `&lt;`, `&gt;`, `&quot;`,
`&apos;`. Every other `&name;` stays literal text (no HTML entity table exists in this dialect). Adjacent
`text` nodes are merged, except at the boundary a wrapped citation span creates (`provenance-1.md` §3.1).
`text.value` is never empty.

### 4.2 Emphasis and strong

CommonMark delimiter-run rules for `*` and `_` produce `emphasis` and `strong`. There is no
strikethrough: `~~x~~` is text.

### 4.3 Code spans

CommonMark code spans produce `code` (a code span takes precedence over every other inline construct
that begins inside it). Content is literal; `<`, `$` and `:` inside a code span are plain characters.

### 4.4 Inline math

A single `$` opens inline math when the next character is neither whitespace nor `$` and the previous
character is not a backslash. It closes at the first later `$` on the same line that is not escaped
(`\$`), not preceded by whitespace and not followed by a digit or another `$`. Content is raw TeX
(`math_inline.tex`, non-empty, ≤ 4096 code points) and is not parsed. A `$` without a valid partner is
the literal character, as is any run of two or more `$` in inline position. Hence `costs $5 and $10`
is plain text and `\$` yields `$`.

### 4.5 Links

Only inline links `[text](destination)` exist. The destination is either `<…>` or a non-empty run
without spaces and with balanced parentheses (CommonMark). A title is an error
(`link_title_not_allowed`). Reference links (`[a][b]`, `[a][]`, `[a]`) are not links: their text stays
literal. Link text is inline content without links, citations or claims.

The destination, after unescaping, determines the node:

| Destination | Node | Rules |
|---|---|---|
| `noetelia:<kind>/<uuid>` | `internal_link` | `kind` ∈ `article`, `section`, `objective`, `source`, `path` (FR-KB-005); `uuid` is a lower-case UUIDv7; no query, fragment or further path (`invalid_internal_link`: reasons `unknown_kind`, `invalid_id`, `unexpected_suffix`). Targets are IDs, never titles. |
| `http://…`, `https://…` | `link` | host `[A-Za-z0-9.-]+`, optional port, optional path/query/fragment of ASCII characters only (non-ASCII MUST be percent-encoded), no credentials, ≤ 2048 characters |
| `mailto:local@domain.tld` | `link` | simple address form `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`, no query |
| any other scheme | — | `url_scheme_not_allowed` (`details.scheme`, lower-cased; covers `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`, …) |
| no scheme (relative path, `#fragment`, `//host`) or a violated rule above | — | `invalid_url` with `details.reason` ∈ `relative`, `malformed`, `userinfo`, `non_ascii`, `too_long` (checked in this order) |

`link.url` and the internal target are stored exactly as written after unescaping: no case
folding, no percent-decoding, no trailing-slash change. **Autolinks** `<https://…>`, `<http://…>` and
`<local@domain.tld>` (CommonMark autolink grammar) produce a `link` whose text is the part between the
angle brackets (an e-mail autolink yields `mailto:`); an autolink with another scheme is
`url_scheme_not_allowed`. Bare URLs in text are not linked.

### 4.6 Breaks

`softbreak` and `hardbreak` as in §3.2. Table cells and directive labels are single-line and contain
none.

### 4.7 Images

Markdown image syntax `![alt](destination)` is an error (`markdown_image_not_allowed`): media are
referenced by ID with the `image` directive (§5), which carries mandatory alternative text or the
explicit `decorative` flag (D-016). A `!` that does not start an image is text.

### 4.8 Raw HTML

Raw HTML is disabled (NFR-SEC-005). A `<` immediately followed by an ASCII letter, `/`, `!` or `?`
that is not a valid autolink (§4.5) is `raw_html`, **whether or not it forms a complete tag**; the error
covers the `<` only. Write `\<` or `&lt;` (or use math/code) for a literal less-than sign. A `<`
followed by anything else (space, digit, `=`) is plain text. No HTML is ever allowed through, no
sanitizer is involved.

## 5. Directives

### 5.1 Syntax

```
text-directive   = ":" name ( label [ attributes ] / attributes )
leaf-directive   = "::" name [ label ] [ attributes ] *SP EOL            ; own line, indentation 0-3
container-open   = ":::" *":" name [ label ] [ attributes ] *SP EOL      ; fence of n >= 3 colons
container-close  = n*":" *SP EOL                                         ; exactly n colons
name             = %x61-7A *( %x61-7A / DIGIT / "_" / "-" )
label            = "[" inline-content "]"        ; balanced brackets, "\[" and "\]" escape
attributes       = "{" *SP [ attribute *( 1*SP attribute ) ] *SP "}"
attribute        = key [ "=" value ]
key              = %x61-7A *( %x61-7A / DIGIT / "_" / "-" )
value            = bare / quoted
bare             = 1*( ALPHA / DIGIT / "_" / "." / "-" )
quoted           = DQUOTE *( unescaped / "\" ( DQUOTE / "\" / "n" ) ) DQUOTE
```

* **Text directive recognition.** A `:` that is not adjacent to another `:`, followed by a name that is
  immediately followed by `[` or `{`, starts a text directive. Any other colon — `12:30`, `a:b`, `:)`,
  `C++::f`, `http://h:80` — is text; `\:` always is. Inside code spans, code blocks and math nothing is
  recognized.
* **Block recognition.** A line (indentation 0–3 within its container) that starts with exactly two
  colons and a name is a leaf directive; three or more colons and a name open a container; a line of
  only colons (three or more) is a closing-fence candidate.
* **Attributes** are on one line. A bare value contains no `:`, `/`, `#` or whitespace — quote it.
  Quoted values support only the escapes `\"`, `\\` and `\n`; character references are **not** decoded
  and Markdown is not parsed inside attribute values. Keys are unique except `src` of `cite`
  (`duplicate_attribute`). A flag (key without `=`) is allowed only where the registry says so.
* **Containers.** The fence of a container MUST be strictly shorter than the fence of every enclosing
  container, and a closing fence MUST have exactly the same number of colons as the innermost open
  container (`malformed_directive` reasons `fence_length`, `stray_fence`). End of the enclosing block or
  document with an open container is `unterminated_container`. Unregistered or invalid container openers
  still open a container, so one defect yields one error.
* A directive that cannot be parsed (unterminated label or string, empty value, junk in the attribute
  list, text after a leaf directive) is `malformed_directive` with `details.reason` ∈
  `unterminated_label`, `attribute_syntax`, `trailing_content`, `stray_fence`, `fence_length`.

### 5.2 Registry

A directive name outside this registry is `unknown_directive`; a registered name used in a form it does
not have is `directive_context` (`details.reason: wrong_form`). IDs are lower-case UUIDv7 (D-042).
`!` marks a required attribute.

| Name | Form | Attributes | Label | Node |
|---|---|---|---|---|
| `claim` | text | `id`! | required: the claim text (inline) | `claim_span` |
| `claim` | container | `id`! | none | `claim_block` |
| `cite` | text | `id`!, `kind`!, `stance`, `src`! (repeatable), `passage`, `note` | optional: the supported span | `citation` |
| `cite` | leaf | same as text form | none | `citation_block` |
| `image` | leaf | `media`!, `alt` **or** `decorative`! (flag), `attribution`, `licence` | optional caption | `image` |
| `audio` | leaf | `media`!, `title`! | optional caption | `audio` |
| `video` | leaf | `title`!, exactly one of `media` / `url` | optional caption | `video` |
| `callout` | container | `kind`! ∈ `note`, `tip`, `warning`, `important` | optional title | `callout` |
| `details` | container | — | required summary | `details` |

Value rules (`invalid_attribute_value` when violated; missing/unknown/duplicate/conflicting attributes
are `missing_attribute`, `unknown_attribute`, `duplicate_attribute`, `conflicting_attributes`;
a missing label is `missing_label`):

| Attribute | Value |
|---|---|
| `id`, `media` | lower-case UUIDv7 |
| `kind` (cite) | `quote`, `paraphrase`, `synthesis`; `stance`: `supports` (default), `contradicts`, `qualifies`, `background` |
| `src` | source reference with optional locator, `provenance-1.md` §2.2 (`invalid_source_reference`, `invalid_locator`) |
| `passage` | 1–2000 code points; `\n` allowed; required exactly when `kind=quote` (`citation_passage`) |
| `note`, `attribution`, `licence` | 1–500 (`note`) / 1–200 code points, single line |
| `alt` | 1–500 code points, single line; mutually exclusive with `decorative` (`conflicting_attributes`); `decorative` takes no value |
| `title` (audio, video) | 1–200 code points, single line |
| `url` (video) | `https` URL per §4.5, ≤ 2048; `media` and `url` are mutually exclusive; a missing pair is `missing_attribute` with `details.attribute: media_or_url`; the missing `alt`/`decorative` pair is `alt_or_decorative` |

Citation arity: `quote` and `paraphrase` take exactly one `src`, `synthesis` one to ten
(`citation_sources_count`, `details: {kind, count}`; zero `src` is `missing_attribute`). Claim and
citation `id` values are unique within a body (`duplicate_id`).

### 5.3 Placement

* Block directives may stand wherever blocks may (document, quote, list item, callout, details, claim
  container). They never occur inside table cells, labels or the summary profile.
* `claim` (text) and `cite` (text) may stand in paragraph and table-cell inline content, inside
  `emphasis`/`strong` and, for `cite`, inside a `claim`. They MUST NOT stand inside link text, inside
  another directive's label (except a `claim` inside the label of a wrapping `cite`), or in the summary
  profile (`directive_context`, `details.reason` `not_allowed_here` / `not_allowed_in_profile`).
* A claim MUST NOT contain a claim (`nested_claim`), whatever the forms.
* Labels of `image`, `audio`, `video`, `callout` and `details` hold plain inline content (formatting,
  code, math and links, no directives).
* Anchoring and target resolution of citations are specified in `provenance-1.md` §3; a citation with
  nothing to support is `citation_missing_anchor`.

## 6. Normalized AST

`schemas/content/ast.schema.json` is the machine-readable contract; the AST is a pure function of
(source, profile, dialect version). Every field is always present (no defaults are left implicit: a
`citation` always carries `stance`, absent optional values are `null`, absent captions are `[]`); text
is fully unescaped; there are no source positions, no HTML and no database data. The root is
`{"type":"document","dialect_version":"1.0","profile":"body"|"summary","children":[…]}`.

| Node type | Kind | Fields |
|---|---|---|
| `paragraph` | block | `children` inline |
| `blockquote` | block | `children` blocks |
| `list` | block | `ordered`, `start` (integer or `null`), `tight`, `children` `list_item` |
| `list_item` | block | `children` blocks |
| `code_block` | block | `lang` (lower-case tag or `null`), `value` |
| `math_block` | block | `tex` |
| `table` | block | `align` (per column), `children` `table_row` (first has `header: true`) |
| `table_row` | block | `header`, `children` `table_cell` |
| `table_cell` | block | `children` inline |
| `thematic_break` | block | — |
| `callout` | block | `kind`, `title` (inline, may be empty), `children` blocks |
| `details` | block | `summary` (inline), `children` blocks |
| `claim_block` | block | `id`, `children` blocks |
| `image` | block | `media_id`, `alt` or `null`, `decorative`, `caption`, `attribution`, `licence` |
| `audio` | block | `media_id`, `title`, `caption` |
| `video` | block | `media_id` xor `url`, `title`, `caption` |
| `citation_block` | block | citation fields (below) |
| `text` | inline | `value` |
| `emphasis`, `strong` | inline | `children` inline |
| `code` | inline | `value` |
| `math_inline` | inline | `tex` |
| `link` | inline | `url`, `children` inline |
| `internal_link` | inline | `target` `{kind, id}`, `children` inline |
| `softbreak`, `hardbreak` | inline | — |
| `claim_span` | inline | `id`, `children` inline |
| `citation` | inline | citation fields (below) |

Citation fields (`citation` and `citation_block`): `id`, `kind`, `stance`, `sources[]`
(`{source_id, locator|null}`), `passage|null`, `note|null`, `target` (`{type:"section"}` or
`{type:"claim", id}`) and `anchor` (`{start, end}` — sibling index range, `provenance-1.md` §3).
`citation.schema.json` defines the shared data shape.

Rules the JSON Schema cannot express and that every conforming AST satisfies (checked by the
reference tests on all fixtures): claim/citation `id` unique in a body; `anchor` valid and covering no
citation; `target` equal to the nearest enclosing claim or the section; no citation, claim or link inside
link text; no claim inside a claim; table rows as §3.6; adjacent `text` nodes only at a wrapped-span
boundary; captions, titles and summaries free of directives.

## 7. Validation

### 7.1 Result

`validation-error.schema.json` defines `parse_result`: `{"ok":true,"ast":…}` or
`{"ok":false,"errors":[…],"errors_truncated":bool}`. An error is
`{code, rule, message, hint, location:{start,end}, details?}`. `code`, `rule`, `location` and the
`details` keys of §7.4 are the contract and are compared by conformance tests; `message` and `hint` are
informative, human-readable and may be localized (ADR-0001, decision 2). On the REST/MCP wire these
errors are carried as path-addressed `validation` errors (`API_SPECIFICATION.md` §8).

### 7.2 Order, recovery and cap

Errors are sorted by start offset, then end offset, then rule. **One error per construct** is reported
(the first violated rule of the construct, in the order of §5.2 and §4.5); the parser then continues
after the construct, so independent defects are all reported. Recovery rules: an invalid or unknown
container opener still opens its container; a rejected table or fence is skipped as a whole; an inline
construct in error contributes no node. At most **100** errors are returned; more set
`errors_truncated` (the cap of the REST conventions).

### 7.3 Layer 2 — referential validation

Runs only if layer 1 found no error. Input: the AST and a *validation context*
(`validation-context.schema.json`): the id of the section being validated, the ids of existing
articles/sections/objectives/sources/paths, the kind (`image`/`video`/`audio`) of existing media, the
owning section of existing claim and citation ids, and the configured external-video host allow-list
(D-016). It reports `unknown_reference` (internal link target, `src` source, `media`), `media_kind_mismatch`
(`image` needs `image`, `audio` needs `audio`, local `video` needs `video`), `video_provider_not_allowed`
(host not in the allow-list, case-insensitive exact match) and `id_conflict` (claim or citation id owned
by a different section). Referential errors are never part of the AST. The application builds the
context from live entities, so a reference to a trashed or deleted entity is `unknown_reference`.

### 7.4 Error catalogue

Span vocabulary: *char* — the offending code point (or character reference); *line* — first to last
non-blank character of the line; *construct* — the full inline construct; *destination* — the link
destination without `<>`/parentheses; *head* — the directive's colons and name; *opening* — the whole
directive from its first colon to its last label/attribute character (a block directive: the line);
*attribute* — `key` or `key=value` including quotes; *info* — the fence info string; *setext* — from the
first heading-text character to the last underline character.

| Code | Rule | Layer | Span | `details` | Raised when |
|---|---|---|---|---|---|
| `invalid_character` | NMD-E001 | 1 | char | — | forbidden control character or reference to one (§2.3) |
| `limit_exceeded` | NMD-E002 | 1 | first token of the construct (`table_columns`: header row line; `math_length`: the math line/construct) | `limit`, `max` | §2.5 |
| `unsupported_dialect_version` | NMD-E003 | 1 | empty range at 1:1 | `requested` | version outside §1 |
| `profile_violation` | NMD-E004 | 1 | line of the first offending block | `construct` | summary profile has a second paragraph or a block other than a paragraph |
| `raw_html` | NMD-E005 | 1 | char (`<`) | — | §4.8 |
| `heading_not_allowed` | NMD-E006 | 1 | line / setext | — | §3.9 |
| `indented_code_not_allowed` | NMD-E007 | 1 | line | — | §3.9 |
| `markdown_image_not_allowed` | NMD-E008 | 1 | construct | — | §4.7 |
| `reference_definition_not_allowed` | NMD-E009 | 1 | line | — | §3.9 |
| `link_title_not_allowed` | NMD-E010 | 1 | construct | — | §4.5 |
| `url_scheme_not_allowed` | NMD-E011 | 1 | destination | `scheme` | §4.5 |
| `invalid_url` | NMD-E012 | 1 | destination | `reason` | §4.5 |
| `invalid_internal_link` | NMD-E013 | 1 | destination | `reason` | §4.5 |
| `unterminated_fence` | NMD-E014 | 1 | opening fence line | — | §3.4 |
| `invalid_code_info` | NMD-E015 | 1 | info | `reason` | §3.4 |
| `unterminated_math_block` | NMD-E016 | 1 | opening `$$` line | — | §3.5 |
| `table_column_mismatch` | NMD-E017 | 1 | line (row or delimiter) | — | §3.6 |
| `unknown_directive` | NMD-E018 | 1 | head | `directive` | §5.2 |
| `malformed_directive` | NMD-E019 | 1 | head (stray fence: the colons) | `reason` | §5.1 |
| `directive_context` | NMD-E020 | 1 | head | `directive`, `reason` | §5.2, §5.3 |
| `unterminated_container` | NMD-E021 | 1 | head | — | §5.1 |
| `unknown_attribute` | NMD-E022 | 1 | attribute | `directive`, `attribute` | §5.2 |
| `missing_attribute` | NMD-E023 | 1 | opening | `directive`, `attribute` | §5.2 |
| `invalid_attribute_value` | NMD-E024 | 1 | attribute | `directive`, `attribute` | §5.2 |
| `duplicate_attribute` | NMD-E025 | 1 | later attribute | `directive`, `attribute` | §5.1 |
| `conflicting_attributes` | NMD-E026 | 1 | later attribute | `directive`, `attributes` (alphabetical) | §5.2 |
| `missing_label` | NMD-E027 | 1 | opening | `directive` | §5.2 |
| `duplicate_id` | NMD-E028 | 1 | later `id` attribute | `entity` (`claim`/`citation`), `id` | §5.2 |
| `nested_claim` | NMD-E029 | 1 | head of the inner claim | — | §5.3 |
| `citation_missing_anchor` | NMD-E030 | 1 | head | — | `provenance-1.md` §3 |
| `citation_sources_count` | NMD-E031 | 1 | opening | `kind`, `count` | §5.2 |
| `citation_passage` | NMD-E032 | 1 | opening | `reason` (`missing`/`unexpected`) | §5.2 |
| `invalid_source_reference` | NMD-E033 | 1 | attribute (`src`) | — | `provenance-1.md` §2.2 |
| `invalid_locator` | NMD-E034 | 1 | attribute (`src`) | `reason`, `key` (if any) | `provenance-1.md` §2.3 |
| `unknown_reference` | NMD-E035 | 2 | destination / attribute | `kind`, `id` | §7.3 |
| `media_kind_mismatch` | NMD-E036 | 2 | attribute (`media`) | `id`, `expected`, `actual` | §7.3 |
| `video_provider_not_allowed` | NMD-E037 | 2 | attribute (`url`) | `host` | §7.3 |
| `id_conflict` | NMD-E038 | 2 | attribute (`id`) | `entity`, `id` | §7.3 |

Rule identifiers are stable and never reused. `reason` values are enumerated where the text above
names them (`invalid_locator`: `duplicate_key`, `unknown_key`, `empty`, `invalid_value`, `range_order`).
`profile_violation.construct` is the node type of the offending block (`paragraph`, `list`, …);
`directive_context.directive` and the other `directive` details name the directive written in the source.

## 8. Consumer obligations (NFR-SEC-005)

A renderer or exporter of the AST MUST: treat every `text`, `code`, `alt`, `title`, `caption`,
`attribution`, `licence`, `passage` and `note` value as plain text and escape it for its output medium;
open `link` URLs only for `http`, `https` and `mailto` and `internal_link` through the application
router; pass `tex` to the math renderer in its non-trusting mode with network, file and URL macros
disabled; load `video` with `url` only behind the click-to-load facade and `media_id` objects only
from the application's media storage (D-016); never evaluate content as markup. Producers MUST NOT
write AST nodes that were not derived by the parser.

## 9. Conformance

A parser conforms to dialect 1.0 if, for every fixture in `fixtures/`, it returns the expected result
(`README.md`). The reference tests in `packages/content/src/spec-conformance/` check the fixtures, the
schemas and the evaluators for coverage, source pins and names against the vectors in `vectors/`; they
do **not** implement the parser (card 9 does and must pass the same fixtures).
