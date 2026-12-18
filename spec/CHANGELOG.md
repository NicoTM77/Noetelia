# Changelog — Noetelia contract artifacts (`spec/`)

Contract changes are recorded here (D-059). The layout is created; no contracts have been published yet.

## Unreleased

- Bounded text keys in cursors (card t_eb97dd24, finding O1 of t_674fbbcb): an order by user text
  (`article.list` and `source.list` `sort=title|-title`, `folder.list` and `tag.list` by name)
  compares only the first 64 code points of the text, then `id`, and the cursor carries the same
  bounded key, so `next_cursor` always conforms to `Cursor` (a 200-code-point title of four-byte
  characters made page 2 of `article.list?sort=title` a `400 too_long`). Names are at most 64 code
  points, so their order only changes for keys that expand beyond 64 characters under NFKC; titles
  that share their first 64 code points now follow in `id` order instead of by the rest of the
  title. `docs/API_SPECIFICATION.md` §7 states the rule; the `sort` descriptions of `article.list`
  and `source.list` in `v1.yaml` say so. No schema member changes; nothing is released and v1 is
  not frozen before v0.5.0.
- Article revision numbering and exact Markdown round trip (card t_af343a84, FR-REV-001/002/006,
  FR-KB-003/010): compatible additions to `v1.yaml`, behaviour documented in
  `API_SPECIFICATION.md` §14.3. `SectionSnapshot` and `ArticleSnapshot` gain the optional member
  `layout` (new schemas `SectionLayout` and `DocumentLayout`: the heading line and the blank lines the
  author wrote around the texts of a whole-article document; absent when canonical and in every
  snapshot written before). Composing the snapshots with the layout gives the source of the
  document byte for byte, as `article.get?include=document` does. An article created with a title
  and no text has no revision (`latest_revision` and `save.revision_id`/`revision_number` `null`);
  its first write with text is Revision 1. A save that changes neither text nor layout writes
  nothing. No existing member changes; nothing is released and v1 is not frozen before v0.5.0.

- `source.usages` (card t_674fbbcb, gap G-5 of `API_SPECIFICATION.md` §14.4, owner-approved):
  new operation `GET /sources/{source_id}/usages` (52 operations), paginated and read-only, one
  `SourceUsage` row (`article_id`, `article_title`, `section_id`, `section_title`,
  `citation_count`) per live section whose current saved body cites the source, with the scope
  matrix entry `source.usages` (`knowledge:read`; session, device, agent). A compatible addition;
  no existing member changes.
- v0.2.0 knowledge REST contract (spec card v0.2-14, issue #45), DRAFT pending UX sign-off, the
  independent review and the owner's code-owner approval: new `openapi/v1.yaml` (OpenAPI 3.1.2, 51
  operations of v0.1.0 and v0.2.0 bound to `scope-matrix.json`: routes, request and response
  schemas, pagination and empty states, applicable errors with examples, the media limits of
  `media-policy.json`), hand-maintained until the TypeBox generator exists (D-059). REST error body:
  validation items gain the optional members `span`, `rule`, `hint` and `details` (located Markdown
  errors, per-code data) and the error body the optional member `accepted_media_types`
  (`error.schema.json`). Owner decision G-1 (D-086): `claim.create`, `claim.update` and `claim.delete`
  are removed from `scope-matrix.json` (with their R7 vectors in `vectors/rest/scope-decisions.json`
  and the R7 tables of `API_SPECIFICATION.md` §4.2); claims are derived from the section body, and
  a section write that removes a claim with dependents (`disputes`/`supports` relationships,
  citations) answers `409 dependents_require_confirmation` (`details.claim_ids`,
  `details.dependents`) unless the matching `X-Confirmation-Token` is sent (proposal P-2; the
  relationships are soft-deleted with the claim).
  Owner decision D-6 (D-086): the dry-run confirmation token travels in the `X-Confirmation-Token` header
  and the delete reason in `X-Delete-Reason`, never in the URL or a query string, bound to
  operation, target, `If-Match` revision, session and request fingerprint (headers are not part of
  the fingerprint); new item codes
  `confirmation_invalid`, `change_class_not_applicable` and the document-grammar codes (rule
  namespace `NDG`); section writes return the new article revision (`affected_articles`, each entry with the
  required `previous_revision`: a client adopts the new token only if it equals its baseline,
  otherwise it re-reads the article); `X-Delete-Reason` is sized for 500 code points when
  percent-encoded (6000 octets);
  `trash.purge` answers `200` with a `PurgeResult` (retained-media count, withdrawal and unlink
  times) instead of `204`. The whole-article document grammar (P-1) is a proposal awaiting the
  owner's approval with the PR.
  Not breaking: nothing has been released and v1 is not frozen before v0.5.0 (D-068); the new
  members are compatible additions (`API_SPECIFICATION.md` §3.1).
- Media storage and purge safeguards (SEC-P5; spec card v0.2-2, issue #33), pending the owner's
  code-owner approval; the owner decided the open points O-1…O-9 on 2026-12-11 (D-085):
  new `openapi/media-policy.json` (per-type upload byte limits and decoded bounds, processing and
  expiry timings, the `pending`/`live`/`withdrawn`/`retiring` state machine, metadata-only audit
  keys, media response headers, media outcomes with per-outcome `retry_how` and `idempotency`), and
  the decided constants `copy_model` (Option A: one copy per upload, no deduplication or adoption),
  `collection` (host CLI `noetelia media gc`, dry run, schedule off by default), `purge` (no
  expedite; disclosures at confirmation; backup retention up to six months), `export`,
  `endpoint_acceptance` and `retry_policy` (user-initiated retries only), `schemas/media/` and
  `vectors/media/lifecycle.json` (layout extension of D-059). REST: error registry gains
  `attachment_unavailable` (409), `upload_expired` (409, retryable by the user), `upload_timeout`
  (408, retryable by the user; 408 joins `transient`) and `media_file_missing` (500), plus the
  optional entry member `retry_mode` (`user`) on the two user-retryable codes; their response
  vectors carry no `Retry-After`; error body gains the optional members `attachments` and `limit`
  (`attachment_unavailable` requires `attachments`); `rest-conventions.json` `media` gains
  `upload_limits_file`. Not breaking: nothing has been released and v1 is not frozen before v0.5.0
  (D-068); the new codes and members are compatible additions (`API_SPECIFICATION.md` §3.1).

- REST scope matrix: new operation `auth.link.redeem` (unauthenticated, throttled): exchanges the
  single-use CLI setup/recovery link for the owner password and a first session (D-036, FR-AUTH-006;
  card v0.1-8). Pending owner approval; not breaking, v1 is not frozen before v0.5.0 (D-068).
- Directory layout per `spec/README.md` (D-059).
- Noetelia Markdown dialect 1.0, normalized AST and provenance (BR-24, D-079; spec card v0.1-6), pending
  owner approval: grammar, directive registry (`claim`, `cite`, `image`, `audio`, `video`, `callout`,
  `details`), normalized AST, located-error catalogue `NMD-E001…E038` and two validation layers
  (`markdown/noetelia-markdown-1.md`); citation data, locator syntax, span anchoring, section provenance
  coverage formula and pinned source revisions (`markdown/provenance-1.md`); tag-name/alias normalization
  and collision rules (`markdown/names-1.md`). Adds `schemas/content/` (8 schemas), `markdown/fixtures/`
  (valid → AST, invalid → errors) and `markdown/vectors/` (coverage, source pins, names). Layout
  extension of D-059: the vectors live beside the fixtures in `markdown/vectors/`. The schemas are
  hand-authored references until the TypeBox generation of D-059 reaches content; the generated schemas
  must reproduce them or amend them with a changelog entry. Not breaking: nothing has been released and
  v1 is not frozen before v0.5.0 (D-068).
- Review round 1 of the Markdown/AST card (still unreleased): total check order for errors inside one
  construct (§7.2: constructs, per-directive order, attribute walk in source order, recovery, 100-error
  cap); URL scheme stored lower-cased, allowed URL characters aligned between prose and AST schema,
  autolinks and link destinations never `raw_html` (§4.5, §4.8); `***`/`___` below paragraph text are
  thematic breaks, only `=`/`-` underlines are setext (§3.3); literal fence/math content wins over
  colon fences (§3.8); locator check order (`provenance-1.md` §2.3); per-code closed `details` in
  `validation-error.schema.json`; character and single-line rules enforced by `ast.schema.json`; new
  fixtures (`directive-precedence`, `errors-truncated`, `unterminated-fence-in-container`,
  `directive-syntax-in-code`, `links-normalization`, `table-citations`) and extended ones; Cf/bidi note in
  `names-1.md`.
- Review round 2 of the Markdown/AST card (still unreleased): the Markdown conformance suite and its
  reference evaluators run in `packages/contract-tests` (`markdown-contract.test.ts`,
  `markdown-reference.ts`), as `docs/ARCHITECTURE.md` §3 states; the fixtures and vectors stay in
  `markdown/` (documented in `README.md`); new fixture `invalid/invalid-character-in-url` and a CRLF/CR
  normalization check for every fixture input (§2.2).
- Parser policies of the Markdown card v0.1-9 (still unreleased; owner-approved 2026-12-09, D-081):
  (a) empty constructs — a paragraph, emphasis, strong, link or internal link without content, an
  empty quote, list item, callout, details or claim container, a list whose items are all omitted —
  are omitted from the AST without an error (`noetelia-markdown-1.md` §6.1); required labels are
  judged after omission (`missing_label` unchanged), and a block citation whose immediately preceding
  source sibling was omitted is `citation_missing_anchor`, never re-anchored to an earlier block
  (`provenance-1.md` §3.3, which also states that a citation after a sibling rejected by an error adds
  no error); (b) inline nesting is bounded: emphasis, strong, link, internal link and text directive
  nest at most 16 levels, counted per inline content and independently of the container depth, and
  the 17th is `limit_exceeded` (`nesting_depth`) at its first token and is skipped (§2.5, §4.9, §7.2,
  §7.4); (c) an opening `$$` line and a closing `$$` line with no content between them (or only blank
  lines) are literal paragraph text, not a math block (§3.5). New fixtures `valid/empty-constructs`,
  `valid/empty-math`, `valid/inline-nesting-limit`, `invalid/citation-after-omitted-sibling` and
  `invalid/limit-inline-nesting-depth`. Clarifications of contract text that was silent; no existing
  fixture result changes. Not breaking: nothing has been released and v1 is not frozen before v0.5.0
  (D-068).
- REST wire conventions (BR-19, REST part; spec card v0.1-5), pending owner approval: error body and
  code registry shared with the MCP categories, `ETag`/`If-Match`, `Idempotency-Key`, cursor
  pagination, request limits, authentication-error behaviour, versioning/deprecation policy,
  OpenAPI 3.1.2 dialect and the v0.1.0–v0.2.0 operation/scope matrix. Adds `schemas/rest/`,
  `openapi/rest-conventions.json`, `openapi/scope-matrix.json` and `vectors/rest/`.
  Includes rule R7 (agent principals are not offered operations that carry the D-051/D-055 write
  safeguards until their REST wire form exists: every delete, content updates, `section.create`,
  `claim.create`, `revision.revert`) and the binary media exception (`media.upload`/`media.read`).
  Not breaking: no contract has been released yet and v1 is not frozen before v0.5.0 (D-068).
