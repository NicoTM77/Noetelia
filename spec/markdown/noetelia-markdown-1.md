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
   A raw control character is found by a pass over the whole source (code, math and attribute strings
   included) and a numeric reference wherever references are decoded (§4.1; not in code, math or
   attribute values); in every other check the character or reference is treated as an ordinary
   non-whitespace character, so it never hides or causes another error. A decoded AST string
   therefore never contains a `Cc` character other than `TAB` and, where the field allows it, `LF`.
4. **Positions.** Locations count **Unicode code points**, not UTF-16 units or bytes. `line` and
   `column` are 1-based (`column` counts code points since the line start); `offset` is the 0-based
   code-point offset in the normalized source; ranges are half-open.
5. **Limits** (v1 defaults, `limit_exceeded` with `details.limit`): container nesting depth ≤ 16
   (`nesting_depth`; blockquote, list item, callout, details and claim container each add one level),
   inline nesting depth ≤ 16 (also `nesting_depth`; emphasis, strong, link, internal link and text
   directive each add one level; counted per inline content and separately from the container depth,
   §4.9), table columns ≤ 32 (`table_columns`), TeX source of one math node ≤ 4096 code points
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
indentation) on a line of their own yield `thematic_break`, with CommonMark's precedence: a thematic
break interrupts a paragraph, and `***`, `___`, `* * *` and `- - -` are therefore thematic breaks even
directly below a paragraph line. The only line that is not a thematic break there is a *setext
underline* — a line of `=` characters, or of `-` characters without internal spaces, directly below
paragraph text — which is a setext heading and therefore an error (§3.9). So `Text` followed by `---`
is `heading_not_allowed`, while `Text` followed by `***`, `___` or `- - -` is a paragraph and a
thematic break.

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

**`$$` around nothing is not a math block.** If the trimmed content between an opening `$$` line and
its closing `$$` line is empty — the two lines are adjacent, or only blank lines lie between them
(`$$` + `$$`, or `$$` + blank line + `$$`) — the pair is not display math (a `math_block` never has an empty
`tex`). Both delimiter lines stay literal text: the pair yields one `paragraph` whose children are
`text` `"$$"`, `softbreak`, `text` `"$$"`; the blank lines between them are not part of it. No error is
reported, and the paragraph does not merge with the neighbouring blocks. The pair is still recognised
by its opening line: an opening line without a closing line is `unterminated_math_block` as before,
and in the summary profile the pair is `profile_violation` (`construct` `math_block`, §7.2). The
single-line form `$$$$` or `$$ $$` has no content either and is ordinary paragraph text (§4.4).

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
of the innermost open container end the paragraph. A closing fence closes its container first (it is
never a lazy continuation line).

**Literal content wins.** Inside an open fenced code block (§3.4) or display math block (§3.5) every
line up to that block's own closing line is content: a colon-only line or a `::`/`:::` directive line is
never a closing fence or an opener there. So documenting directive
syntax inside a callout works with a plain code fence, and a code fence that is never closed inside a
container swallows the container's closing fence (both `unterminated_fence` and, as the container then
lacks its fence, `unterminated_container` are reported). The closing fence of an outer *directive*
container does not end an inner fenced code block; the closing of a blockquote or list item (CommonMark
container end) does, as in CommonMark.

**Block starts** are recognised in this order within the content of the innermost container: (1) the
content or closing line of an open fence or display math block; (2) a closing colon fence of the
innermost directive container; (3) a code fence opener; (4) display math (`$$`); (5) a directive line;
(6) the CommonMark constructs in CommonMark's order (thematic break, ATX heading, blockquote, list
item, table, reference definition, indented code, paragraph).

### 3.9 Disabled block constructs (always errors)

| Construct | Error |
|---|---|
| ATX heading (`# …` to `###### …`, space or end of line after the hashes) and setext heading (a `=…` or `-…` underline without internal spaces below a paragraph line; `***`/`___` are thematic breaks, §3.3) | `heading_not_allowed` |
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

The destination is decoded first (backslash escapes and the character references of §4.1, as in
CommonMark; the stored and the checked string is the decoded one). Its **scheme** is a leading
`[A-Za-z][A-Za-z0-9+.-]*` followed by `:`; scheme names are case-insensitive and are **stored lower-cased**
(`HTTPS://Example.org/A` is stored as `https://Example.org/A`: only the scheme is folded, the rest is
stored as written — no host or path case folding, no percent-decoding, no trailing-slash change). The
checks run in this order, the first failure being the error of the link (§7.2):

1. `link_title_not_allowed` — a title after the destination.
2. By scheme:

| Scheme | Node | Rules |
|---|---|---|
| `noetelia` | `internal_link` | `noetelia:<kind>/<id>`; `kind` ∈ `article`, `section`, `objective`, `source`, `path` (lower-case, FR-KB-005); `id` is the text after `kind/` up to the first `/`, `?` or `#` and is a lower-case UUIDv7; nothing may follow it. Failures in this order: `unknown_kind`, `invalid_id`, `unexpected_suffix` (`invalid_internal_link`). Targets are IDs, never titles. |
| `http`, `https` | `link` | `scheme://host[:port]` then optional `/`, `?` or `#` and a rest; host `[A-Za-z0-9.-]+` (non-empty), port 1–5 digits; the rest consists of the ASCII graphic characters U+0021–U+007E **except** `<`, `>`, `"`, `\`, `^`, `` ` ``, `{`, `\|`, `}` (so a space, or any of these, is not allowed; non-ASCII MUST be percent-encoded); no credentials; ≤ 2048 characters |
| `mailto` | `link` | `mailto:` + address `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}` and nothing else (no query), ≤ 2048 characters |
| any other scheme | — | `url_scheme_not_allowed` (`details.scheme`, lower-cased; covers `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`, …) |
| none (relative path, `#fragment`, `//host`, `?query`, empty) | — | `invalid_url`, reason `relative` |

3. For `http`, `https` and `mailto`, the rules above are judged by `invalid_url` with `details.reason`,
   **the first that applies** in the order: `non_ascii` (any code point above U+007F anywhere in the
   destination, host included), `userinfo` (`user@` or `user:pw@` before the host), `malformed` (any other
   violation of the table: empty host, bad port, a character outside the allowed set, extra mailto parts),
   `too_long` (more than 2048 code points). `relative` is the reason of a destination without scheme.

The destination may be written `<…>` (so that it may contain spaces, which then fail as `malformed`) or
bare; both forms are the same destination. **Autolinks** `<https://…>`, `<http://…>`, `<mailto:…>` and
`<local@domain.tld>` (CommonMark autolink syntax) produce a `link` whose text is the part between the
angle brackets, and go through the same checks (an e-mail autolink yields a `mailto:` url and the address
as text; an autolink of another scheme is `url_scheme_not_allowed`). Bare URLs in text are not linked.

### 4.6 Breaks

`softbreak` and `hardbreak` as in §3.2. Table cells and directive labels (and every single-line field,
§5.2) are single-line and contain none (a label that is not closed on its line is
`unterminated_label`, §5.1). The AST therefore never has a `softbreak` or `hardbreak` in a `table_cell`,
a caption, a callout title or a details summary.

### 4.7 Images

Markdown image syntax `![alt](destination)` is an error (`markdown_image_not_allowed`): media are
referenced by ID with the `image` directive (§5), which carries mandatory alternative text or the
explicit `decorative` flag (D-016). A `!` that does not start an image is text.

### 4.8 Raw HTML

Raw HTML is disabled (NFR-SEC-005). A `<` immediately followed by an ASCII letter, `/`, `!` or `?`
is `raw_html`, **whether or not it forms a complete tag**; the error covers the `<` only. Two kinds of `<`
are exempt because they belong to link syntax and are judged by §4.5 alone: the `<` that opens an
**autolink** (CommonMark autolink syntax, whatever its scheme — `<javascript:x>` is
`url_scheme_not_allowed`, not `raw_html`), and every `<` inside the **destination of an inline link**,
bare or bracketed, i.e. after `](` (`[a](<https://example.org>)`, `[a](https://example.org/a<b)`): the
link consumes its destination before anything in it is examined, so such a `<` (or an escaped `\<`,
which decodes to `<`) is at most `malformed` under §4.5 and is never `raw_html`.
Write `\<` or `&lt;` (or use math/code) for a literal less-than sign. A `<` followed by anything else
(space, digit, `=`) is plain text. No HTML is ever allowed through, no sanitizer is involved.

### 4.9 Inline nesting depth

Inline constructs nest only through `emphasis`, `strong`, `link` (an autolink is a `link`),
`internal_link` and text directives (§5; the label of a directive is nested one level inside it). Each of
these constructs adds one level, and **at most 16 levels** may be nested (decision D-081; the same
`limit_exceeded` limit `nesting_depth` as the containers of §2.5, `max` 16).

* **Counting.** The depth is counted per *inline content* — one paragraph, one table cell, one block
  directive label (callout title, details summary, caption) — starting at 0 for its outermost
  construct. The container depth of §2.5 (blocks) and the inline depth are independent: a paragraph
  inside 16 nested containers may itself hold 16 nested inline levels. A construct is at level *n*
  when it is nested inside *n − 1* of the constructs above; so 16 nested levels are valid and the
  17th is the first to be rejected. `text`, `code`, `math_inline` and breaks are leaves and add no
  level.
* **Error.** The construct at level 17 is rejected with `limit_exceeded` (`details.limit`
  `nesting_depth`, `max` 16), located at its first token: the delimiter characters of the opening of an
  `emphasis` or `strong` (one or two), the `[` of a link or internal link, the `<` of an autolink, the
  head of a text directive (§7.4). One error is reported per rejected construct; it is not repeated
  for the constructs it would have contained.
* **Recovery.** The rejected construct is skipped as a whole, to its end, and the text after it is
  examined as usual (§7.2). The checks that need the finished inline structure are not run inside it:
  the directive checks of §7.2 (check 5.2 onward: unknown directive, placement, attributes, anchoring),
  the depth errors of constructs it would have contained, and the node itself. The errors found while
  the text is *recognised* do not depend on the depth and are reported as usual, also for the rejected
  construct and inside it: `invalid_character`, `raw_html`, `markdown_image_not_allowed`,
  `malformed_directive` (§5.1), `link_title_not_allowed` and the URL errors of §4.5. So a link at
  level 17 whose destination is `ftp://example.org` yields `limit_exceeded` and
  `url_scheme_not_allowed`, and a `<b>` inside a rejected emphasis is still `raw_html`, while an
  unknown directive inside it is not reported.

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
  (`duplicate_attribute`). A flag (key without `=`) is allowed only where the registry says so
  (`decorative`); a flag written where a value is required, or a value given to a flag, is
  `invalid_attribute_value`. An empty bare value (`id=`) is `malformed_directive`
  (`attribute_syntax`); an empty quoted value (`title=""`) is a value and is judged by its rule.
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
| `url` (video) | `https` URL per §4.5 (scheme stored lower-cased), ≤ 2048; any violation — another scheme, a relative or malformed URL, credentials, non-ASCII, too long — is `invalid_attribute_value` on the `url` attribute (never `invalid_url`/`url_scheme_not_allowed`, which belong to Markdown links); `media` and `url` are mutually exclusive; the missing pair is `missing_attribute` with `details.attribute: media_or_url`; the missing `alt`/`decorative` pair is `missing_attribute` with `details.attribute: alt_or_decorative` |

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
boundary; captions, titles and summaries free of directives; no `softbreak`/`hardbreak` in a
`table_cell`, caption, callout title or details summary (§4.6). The schema itself enforces the character
rules of §2.3 on every string (no `Cc` character except `TAB` and, where allowed, `LF`) and the
single-line rule of §5.2 (`alt`, `note`, `title`, `attribution`, `licence`).

### 6.1 Empty constructs are omitted

The schema requires non-empty `children` wherever a node has them; only `table_cell`, the `title` of a
`callout` and the root `document` may be empty (§3.6, §6). A construct that has **no content** after parsing
therefore produces **no node** (decision D-081). Nothing is reported and nothing is emitted in its place.
The omitted constructs, each when no child remains after the omissions inside it (innermost first):

| Construct | Omitted when |
|---|---|
| `paragraph` | all its inline content was omitted (e.g. a paragraph that is only `[](https://example.org)`) |
| `emphasis`, `strong` | no inline child remains (`*[](https://example.org)*`) |
| `link`, `internal_link` | the link text is empty or all its content was omitted (`[](https://example.org)`; a text of spaces is `text`, not empty) |
| `blockquote`, `list_item`, `callout`, `details`, `claim_block` | no child block remains (`>` alone; an empty `:::callout{kind=note}` … `:::`) |
| `list` | every item was omitted; otherwise the remaining items stay in source order |

Further rules:

* **Validation is not affected.** Omission happens after all checks: every error inside an omitted
  construct is still reported with its normal location (`[](ftp://example.org)` is
  `url_scheme_not_allowed`), and only constructs without errors vanish. `list.start` and `list.tight`
  are decided by the source (the first item's number, the CommonMark rule), also when items are omitted.
* **Required labels.** A label that must carry content is judged *after* omission: an empty
  `details` label, an empty `:claim[…]` label or one whose content was all omitted
  (`:::details[[](https://example.org)]`) is `missing_label` (§5.2, §7.2) — omission never replaces that
  error. An empty `:cite[…]` label is the same as no label (`provenance-1.md` §3.1), also when its
  content was all omitted.
* **Not omitted.** A `table_cell` and the `title` of a `callout` may be empty; a cell whose content was
  all omitted stays (`children: []`) and so does the title (`[]`). A body whose blocks were all omitted
  gives the empty document (`children: []`).
* **Indexes and citations.** `anchor` indexes are positions in the `children` array of the AST, so
  omitted siblings do not occupy an index. A block citation whose immediately preceding sibling in the
  source was omitted has nothing to support and is `citation_missing_anchor`; it is never moved to an
  earlier block (`provenance-1.md` §3.3).

## 7. Validation

### 7.1 Result

`validation-error.schema.json` defines `parse_result`: `{"ok":true,"ast":…}` or
`{"ok":false,"errors":[…],"errors_truncated":bool}`. An error is
`{code, rule, message, hint, location:{start,end}, details?}`. `code`, `rule`, `location` and the
`details` keys of §7.4 are the contract and are compared by conformance tests; `message` and `hint` are
informative, human-readable and may be localized (ADR-0001, decision 2). On the REST/MCP wire these
errors are carried as path-addressed `validation` errors (`API_SPECIFICATION.md` §8).

### 7.2 Order, recovery and cap

Errors are sorted by start offset, then end offset, then rule. **One error per construct** is reported:
the **first failing check** of the construct in the fixed order below; later checks of that construct are
not run. The parser continues after the construct, so independent defects are all reported.

**Constructs.** A construct is one of: a character defect (`invalid_character`); an ATX or setext
heading, an indented code line or a reference definition (one line or setext pair); a code fence (its
opening line, info string and termination); a display math block; a table; a block directive opening
line; a text directive; a link or autolink; a Markdown image; a `<` (`raw_html`); a dialect or profile
defect. The **content of a label** (directive label, link text) and the **content of a container** are
constructs of their own: they are examined and report their own errors even when the enclosing
construct is in error. Exceptions: nothing inside a Markdown image, a rejected (skipped, below) block or
a malformed directive's unparsed remainder is examined. Because a result with errors carries no AST,
recovery decides only *which later constructs are examined*, never which nodes exist.

**Check order within a construct** (first failure wins):

1. *Links and autolinks* — `link_title_not_allowed`, then the scheme checks and the `invalid_url`
   reasons in the order of §4.5.
2. *Code fence* — `invalid_code_info` (`extra_tokens` before `invalid_language`), then
   `unterminated_fence`.
3. *Display math* — `unterminated_math_block`, then `limit_exceeded` (`math_length`).
4. *Table* — `limit_exceeded` (`table_columns`, header row), then `table_column_mismatch` for the
   delimiter row, then for the body rows in order (only the first mismatching row is reported).
5. *Directive* (block opening line or text directive) — in this order:
   1. `malformed_directive`, scanning left to right: `fence_length` (container openers only), then
      `unterminated_label`, then `attribute_syntax` (the first offending attribute), then
      `trailing_content` (leaf and container openers only). A closing-fence candidate that closes
      nothing is `stray_fence`.
   2. `unknown_directive`.
   3. `directive_context`, `wrong_form`.
   4. `directive_context`, `not_allowed_in_profile`.
   5. `nested_claim`.
   6. `directive_context`, `not_allowed_here`.
   7. **Attribute walk** — the attributes in source order; for each attribute, in this order:
      `unknown_attribute`; `duplicate_attribute` (a key already seen; `src` of `cite` excepted); its value
      rule (`invalid_attribute_value`, including a flag where a value is required and vice versa); for
      `src`, `invalid_source_reference` then `invalid_locator` (`provenance-1.md` §2.3 gives the order
      inside a locator); for `id` of `claim`/`cite`, `duplicate_id`. The first failing attribute ends the
      walk. A claim or citation `id` with a valid value is registered for `duplicate_id` when its attribute
      is walked, in source order of the `id` attributes of the body, **even if its directive later fails**.
   8. `missing_attribute`, in the order of the *Attributes* column of the registry (§5.2; the pairs
      `alt_or_decorative` and `media_or_url` stand at the position of the pair).
   9. `conflicting_attributes`.
   10. `missing_label`.
   11. `citation_sources_count`.
   12. `citation_passage`.
   13. `citation_missing_anchor` (`provenance-1.md` §3).
   14. `unterminated_container` (container openers only; reported on the opener when its closing fence is
       missing, and only if the opener has no other error — one defect, one error).

**Document-level checks.** `unsupported_dialect_version` is raised before anything else and is the only
error: the source is not parsed. `invalid_character` is found by its own pass (§2.3) and never
suppresses or causes another error. `limit_exceeded` (`nesting_depth`) is raised at the first token of
the container that would be one level too deep and, for inline content, at the first token of the
inline construct that would be at level 17 (§4.9: the opening delimiter, `[`, `<` or directive head);
the two depths are counted independently. In the summary profile `profile_violation` is checked on
the top-level blocks of the document only (every top-level block other than the first paragraph); a
top-level block directive is `directive_context`/`not_allowed_in_profile` instead (check 5.4).

**Recovery.** An invalid or unknown container opener still opens its container (its closing fence is
matched as usual). A construct rejected by `invalid_code_info`, `unterminated_fence`,
`unterminated_math_block`, `table_column_mismatch`, `limit_exceeded` or a profile violation is **skipped
as a whole**: to its closing line, or — when it has none — to the end of the enclosing container or the
document. A `malformed_directive` construct extends to the end of its line: nothing after the point of
failure on that line is examined (a label that was closed before the failure is still examined). An
inline construct in error does not stop the examination of the text around it. An inline construct
rejected by `limit_exceeded` (`nesting_depth`, §4.9) is skipped as a whole, to its end: the checks
that need the finished inline structure are not run inside it, errors found while recognising the text
(§4.9) still are, and the examination resumes with the text after it.

**Cap.** The whole source is examined; the first **100** errors of the sorted list are returned and
`errors_truncated` is `true` if more were found (the cap of the REST conventions). Layer 2 (§7.3) has the
same cap and order, one error per reference: each link destination, each `src`, `media`, `url` or `id`
attribute is its own construct, and an unknown reference is reported before any kind or provider check
of the same reference.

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
| `limit_exceeded` | NMD-E002 | 1 | first token of the construct (`table_columns`: header row line; `math_length`: the math line/construct; inline `nesting_depth`: the opening delimiter of an `emphasis`/`strong`, the `[` of a link, the `<` of an autolink or the *head* of a text directive, §4.9) | `limit`, `max` | §2.5, §4.9 |
| `unsupported_dialect_version` | NMD-E003 | 1 | empty range at 1:1 | `requested` | version outside §1 |
| `profile_violation` | NMD-E004 | 1 | line of each offending top-level block | `construct` | summary profile: a top-level block other than the first paragraph (a block directive is `directive_context` instead, §7.2) |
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
| `video_provider_not_allowed` | NMD-E037 | 2 | attribute (`url`) | `host` (lower-cased) | §7.3 |
| `id_conflict` | NMD-E038 | 2 | attribute (`id`) | `entity`, `id` | §7.3 |

Rule identifiers are stable and never reused. **`details` is part of the contract and is closed:** it
holds exactly the keys listed (no others), a code with `—` has no `details`, and
`validation-error.schema.json` encodes the shape per code (required keys, enumerations, value patterns),
so fixtures are checked against this catalogue by machine. Value domains:

* `limit` ∈ `nesting_depth` (`max` 16), `table_columns` (32), `math_length` (4096);
* `construct` (profile_violation) ∈ `paragraph`, `blockquote`, `list`, `code_block`, `math_block`,
  `table`, `thematic_break`;
* `scheme` — the lower-cased scheme, never `http`, `https`, `mailto` or `noetelia`;
* `invalid_url.reason` ∈ `relative`, `non_ascii`, `userinfo`, `malformed`, `too_long`;
  `invalid_internal_link.reason` ∈ `unknown_kind`, `invalid_id`, `unexpected_suffix`;
  `invalid_code_info.reason` ∈ `extra_tokens`, `invalid_language`;
  `malformed_directive.reason` ∈ `fence_length`, `unterminated_label`, `attribute_syntax`,
  `trailing_content`, `stray_fence`; `directive_context.reason` ∈ `wrong_form`, `not_allowed_in_profile`,
  `not_allowed_here`; `citation_passage.reason` ∈ `missing`, `unexpected`;
  `invalid_locator.reason` ∈ `duplicate_key`, `unknown_key`, `empty`, `invalid_value`, `range_order`
  (`key`: the locator key as written; absent for `empty`; present for `duplicate_key`, `unknown_key`,
  `range_order` (`timestamp`) and for `invalid_value` unless the pair has no key);
* `directive` — the directive name written in the source (for `unknown_directive` any name matching the
  `name` grammar; elsewhere a registered name); `attribute` — the key written in the source, or
  `alt_or_decorative` / `media_or_url` for the missing pairs of `missing_attribute`; each pair
  `(directive, attribute)` of `missing_attribute`, `invalid_attribute_value` and `duplicate_attribute` is
  a registry attribute of that directive (§5.2);
* `entity` ∈ `claim`, `citation` (`duplicate_id`, `id_conflict`); `kind` (`unknown_reference`) ∈
  `article`, `section`, `objective`, `source`, `path`, `media`; `expected`, `actual` (`media_kind_mismatch`)
  ∈ `image`, `audio`, `video` and different; `kind`, `count` (`citation_sources_count`): a `quote` or
  `paraphrase` with `count` ≥ 2, or a `synthesis` with `count` ≥ 11.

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
(`README.md`). The reference tests in `packages/contract-tests/src/markdown-contract.test.ts` check the fixtures, the
schemas and the evaluators for coverage, source pins and names against the vectors in `vectors/`; they
do **not** implement the parser (card 9 does and must pass the same fixtures).
