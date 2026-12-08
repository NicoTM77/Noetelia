# Names and aliases — normalization and collisions (1.0)

> **Status:** **[Specified: BR-24]** — completes the alias syntax, normalization and collision rules left
> open by `KNOWLEDGE_MANAGEMENT.md` §4 and its open points, under D-079; binding when the owner approves
> the specification PR. Licence: Apache-2.0 (D-011).

Anchors: D-018 (tags flat, case-insensitively unique, renamable, mergeable; unknown names return similar
tags), D-054 (`organize` manages aliases), D-052/D-048 (tag operations are audit-logged, not
revision-snapshotted), `DATA_MODEL.md` §2–3 (unique normalized aliases). These rules do not change those
semantics.

**Scope.** Aliases exist for **tags**, the only entity for which the approved documents define them
(`DATA_MODEL.md` §2 Organization: "tag aliases"). The normalization function of §1 is the single
definition of "case-insensitive" for tag names, aliases and tag lookup. An alias resolves to its canonical
tag; it is never a tag, never has assignments and never a target of another alias.

## 1. Normalization

For an input string `s`:

1. If `s` contains a control character (Unicode `Cc`, including tab and newline) → `invalid_name`
   (`reason: control_character`).
2. **Display form** — NFC, then every run of `Zs`/`Zl`/`Zp` characters replaced by one `U+0020`, leading
   and trailing `U+0020` removed. Case is preserved. Empty → `invalid_name` (`reason: empty`); longer than
   **64 code points** → `invalid_name` (`reason: too_long`). The display form is what is stored and shown.
3. **Key** — NFKC of `s`, then the Unicode default full lower-casing (locale-independent; `U+0130` →
   `i` + `U+0307`; final-sigma rule applies, so `ΟΔΟΣ` → `οδος`), then the whitespace collapsing of step 2.
   `ß` is **not** expanded to `ss` (case-insensitive, not case-fold). The key is the uniqueness and
   lookup identity; it is derived, never stored as authority, and may be longer than 64 code points.

Implementations without NFKC or default lower-casing MUST use ICU/Unicode tables of the same Unicode
version family; vectors `vectors/names.json` (`normalize` cases) pin the observable behaviour.

**Format characters (decision recorded for the owner, security-adjacent).** Only `Cc` is rejected.
Format characters (`Cf`: zero-width space, joiners, soft hyphen, bidirectional controls) and other
default-ignorable code points are **kept** in the display form and the key. The consequences are
accepted for 1.0: two tag names that render identically can be distinct tags, and a display name can
contain bidirectional controls. They are kept because rejecting `Cf` would also reject legitimate text
(ZWJ in emoji sequences, ZWNJ in Persian and Indic scripts). Consumers MUST therefore render tag names
and aliases as isolated plain text (bidi isolation, no markup interpretation, §8 of
`noetelia-markdown-1.md` applies by analogy). Tightening this — rejecting `Cf` outside an allow-list — is
an owner decision that can be made in a minor version without invalidating stored names that contain none.

## 2. Collision rules

1. **One namespace.** Keys of tag names and of aliases share one namespace: no key is owned twice.
2. **Create tag** — a key owned by a tag name or an alias → `name_collision`
   (`details.with`: `{kind:"tag", id}` or `{kind:"alias", tag_id}`). No automatic reuse or merge.
3. **Add alias to tag T** — in order: T exists (`tag_not_found`), valid name, key equals T's own name key
   (`alias_equals_target`), key owned by any tag name or alias — including an alias of T itself —
   (`alias_collision`, same `details.with`), T already has **20** aliases (`alias_limit`, `details.max`).
4. **Remove alias** — by key; unknown alias → `alias_not_found`.
5. **Rename T** — new key must not be owned by another tag's name or alias (`name_collision`). A key equal
   to T's own name (case-only change) or to one of T's own aliases is allowed; in the latter case that
   alias is consumed. The previous name is **not** kept as an alias automatically; callers add it
   explicitly.
6. **Merge S into T** — `merge_self` if equal; T survives and receives S's assignments (deduplicated).
   S's display name and aliases become aliases of T unless their key already belongs to T (name or alias);
   the 20-alias limit is not applied to a merge. S disappears. Reversibility and audit follow D-048/D-053.
7. **Delete tag** — its aliases disappear with it.
8. **Resolve** — lookup by key: tag names first, then aliases; result `{tag_id, matched_via}` with
   `matched_via` ∈ `name`, `alias`; no match → `tag_not_found`, after which the caller returns the
   deterministic similar-tag suggestions of D-018. Lookup normalizes the input exactly as §1.
9. **Stable order** — aliases are listed ordered by key (Unicode code point order), tags by id.

Error codes map onto the five REST/MCP categories: `invalid_name`, `alias_equals_target`, `alias_limit`,
`merge_self` → `validation`; `name_collision`, `alias_collision` → `conflict`; `tag_not_found`,
`alias_not_found` → `not_found`. Reference vectors: `vectors/names.json`; the reference evaluator
(`packages/content/src/spec-conformance/reference.ts`) reproduces every case.
