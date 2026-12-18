# Knowledge maintenance

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Volatility, verification scheduling and queue, verification records, revisions, material vs editorial changes, relearning flags, revision recovery.

**Requirements in scope:** FR-MAINT-001…010, FR-REV-001…006, FR-SRC-001/003…009, FR-LIFE-*, FR-MOB-008…012/014/015/017, FR-MCP-002…005, NFR-INT-001…003, NFR-SYNC-001, NFR-CONS-001, NFR-TRACE-001, CON-001/002/003/009/010/011.

**Decision dependencies:** Q-060…Q-063 and Q-030 are resolved by D-050…D-053 and D-030. This document does not reopen them. API shapes, queue policy details and edge cases not decided there remain explicitly proposed below.

## Approved inputs

- Relearning after material change: D-030. Feedback flags: D-033.
- Volatility classes, verification records and queue: D-050.
- Change classes, safeguards, affected objectives, revert: D-051.
- Revisioned entities: D-052. Deletion, trash, merge, purge: D-053.
- Stable sections/claims and provenance: D-013…D-015; event authority and sync: D-020/D-032; principal model D-037 and scope boundary D-038.
- MCP maintenance tools and safeguards: D-054…D-056. Rollout: D-065. Indefinite raw-event retention except purge: D-067.

`DATA_MODEL.md` owns storage; `LEARNING_ENGINE.md` owns replay/projection algorithms; `OFFLINE_SYNC_PROTOCOL.md` owns wire ordering; `MCP_SPECIFICATION.md` owns tool schemas; `SECURITY.md` owns credential and destructive-operation boundaries. The rules here apply equally to web, REST and MCP through shared application services (CON-009; FR-MCP-004).

## 1. Independent states and invariants

**[Approved, D-024/D-030/D-050/D-052; FR-MAINT-006/009; FR-REV-003/004]**

| Concern | Meaning | Must not be conflated with |
|---|---|---|
| Volatility | Expected rate of change; selects verification interval/validity date | Truth, importance, difficulty or mastery |
| Verification | Recorded source-based check of continued validity | A learning review or automatic certification of correctness |
| Dispute | Conflicting cited evidence/claim relationship; alternatives coexist | Automatic replacement, censorship or failed recall |
| Reading state | Explicit/observed progress through a section | Mastery or current verification |
| Objective lifecycle | Dormant, active, suspended, retired; deleted separately for error/duplicate | Volatility or overdue verification |
| Learning projection | Recomputed memory/schedule state from events | Authoritative content or a mutable history replacement |
| Change class | Explicit declaration of learning relevance on a write | Automatically inferred factual truth |

Invariants:

1. An overdue verification is a neutral badge/queue condition: it never invalidates content, suspends objectives, records failure, changes mastery or alters scheduling.
2. Only explicit material-change processing triggers D-030 learning effects. Rechecking or recording `unchanged`, `disputed` or `could_not_verify` alone is not a learning event.
3. Revisions, verification sources and reviews preserve attributable history; mutable summaries/projections are not the sole evidence of prior knowledge.
4. Noetelia performs deterministic validation, queue construction and event replay. It contains no AI verification, research agent, LLM invocation or agent-workflow runner (CON-001/002; FR-MAINT-009).
5. New knowledge acquisition is owner-initiated (B§10.1). External maintenance automation does not authorize unrelated knowledge acquisition, administration or purge (CON-010; D-038).

## 2. Verification units and volatility inheritance

### 2.1 Assignment and defaults

**[Approved, D-014/D-050; FR-MAINT-001…004]** Volatility can be explicitly assigned on articles, sections, claims, and learning objectives **without content links**. Most-specific explicit assignment wins, and may be more or less volatile than its parent. In the article/section/claim containment hierarchy, inherit the nearest explicit ancestor; fall back to the global default when none exists. Nested sections follow their containing section/article chain. A standalone objective uses its own explicit assignment or the global default.

| Class | Default verification interval | Expiry behavior |
|---|---|---|
| `stable` | 3 years | Interval-derived recommendation |
| `slow-changing` | 1 year | Global default for unclassified content |
| `evolving` | 3 months | Interval-derived recommendation |
| `time-sensitive` | Explicit `valid_until` date | Requires an explicit date; 1-month fallback when missing |

Intervals are configurable; these are defaults, not hard-coded policy. API responses/UI must distinguish an explicit assignment from the effective inherited value and identify its origin so the owner can understand overrides (FR-MAINT-003/004).

**[Approved, D-050]** Linked objectives derive verification from their content and display the most volatile linked value, rather than maintaining an independent factual-verification clock. Explicit claims are the unit where a specifically linked fact needs independent volatility; otherwise verification is section-level (D-014). A shared objective is not duplicated because its content appears in several folders/articles (D-017).

**[Proposed] KM-P1 — date and aggregation conventions:** Use calendar addition for month/year intervals, clamp a nonexistent day to the month's final day, and retain the verification instant's UTC time. Treat date-only `valid_until` as valid through that UTC calendar date; become overdue after its end. Compute interval due dates from the last successful verification (or sourced creation); missing `valid_until` uses the approved one-month fallback and displays a missing-date warning, rather than silently pretending an explicit date exists. For a linked objective show the most volatile effective class and earliest relevant due date; do not overwrite each linked unit's own record. Approve these conventions, custom-class ordering and date boundary semantics before freezing vectors.

### 2.2 Creation and article-level verification

**[Approved, D-050; FR-MAINT-005/008]** Content created with sources counts as verified at creation; content without sources is `unverified` and enters the maintenance queue. This is a provenance-based initial status, not proof that the server researched the source. Store/display its creation/verification basis and principal. Later attachment of a source is not itself an external verification workflow.

Article-level verification can record verification for all inheriting units in one operation. It must not silently erase independent claim/section histories or change explicit volatility overrides. Retain the checked units' individual traceability and sources.

**[Proposed] KM-P2 — evidence binding and outcome scheduling:** Bind each verification record to the exact unit revision examined, using a server-recorded timestamp and authenticated principal. Article-level fan-out records the exact covered inheriting units/revisions and excludes independently overridden descendants unless explicitly included. A checked parent does not implicitly verify newly created/changed children. Successful `unchanged` advances the interval clock; `revised` advances it only against the resulting linked revision after the edit succeeds. `disputed` and `could_not_verify` remain unresolved queue reasons and do not advance the successful-verification clock. Do not infer this failure/outcome policy from the mere existence of a record: it needs owner approval.

## 3. Verification records and outcome processing

**[Approved, D-050/D-037/D-038/D-054; FR-MAINT-005/008; FR-MCP-005]** A verification record belongs to a unit and includes timestamp, principal, sources consulted, result and note. Results are exactly `unchanged`, `revised`, `disputed`, `could_not_verify`; next due date is derived. Recording/classifying knowledge requires `knowledge:write`; reading the queue/content requires the relevant read scopes. No agent can self-assign `admin` to change global policy.

| Result | Required observable effect | Must not do |
|---|---|---|
| `unchanged` | Record source consultation and unchanged determination; expose updated verification history/due derivation | Create a material-change/relearning event merely for the verification |
| `revised` | Preserve consulted sources and associate the content revision/change class; apply material semantics only through the content-write transaction | Reset learning merely because a result label says revised |
| `disputed` | Preserve conflicting evidence and notes; expose the dispute for review | Automatically choose a winning source or replace content |
| `could_not_verify` | Record the attempted check and inability/reason; keep absence of verification visible | Mark information false or fabricate supporting provenance |

Dispute is deterministically derived from a `contradicts` citation or a `disputes` relationship to an alternative claim (D-015). A verification result called `disputed` is a record of the checking outcome; it is not permission to invent a dispute edge or silently remove alternatives. Corresponding citation/relationship edits follow normal schema/concurrency/revision rules (FR-SRC-007; D-052/D-054).

**[Proposed] KM-P2 also covers evidence validation:** Preserve stable source IDs and consulted locators/notes sufficient to inspect the assertion, including unsuccessful attempts with no usable source. Do not require a fictitious source on `could_not_verify`. Whether verification records themselves are immutable corrections-by-addition rather than editable records is part of this approval; propose append-only records with a new corrective record, without rewriting the previous claim of verification. Noetelia validates references/schema, not the truthfulness of an agent's consultation claim.

## 4. Maintenance queue and feedback

### 4.1 Queue construction and order

**[Approved, D-033/D-050/D-054; FR-MAINT-007/010]** The web and MCP expose the same paginated maintenance work: unverified/overdue units, open feedback flags and broken source links. It is not the due-learning-review queue. Priority is based on **overdue degree × importance of dependent objectives × active learning**. Derive dependency context from linked objectives, not folder duplication; results must retain stable entity references and provenance (D-014/D-017/D-054).

| Queue information | Acceptance intent |
|---|---|
| Unit identity/type/current revision and title | Retrieve and update the exact item without ambiguous text matching |
| Queue reason(s) | Distinguish overdue/unverified, feedback and broken link; do not label all as incorrect |
| Effective volatility, assignment origin, last/next verification or `valid_until` | Explain why verification is due |
| Dependent objectives, importance and active-learning context | Explain approved prioritization factors and material-change impact |
| Source/citation references and open feedback references | Let an external curator investigate the original evidence |
| Cursor and bounded result size | Permit complete repeatable traversal without dumping the knowledge base |

The approved factors do **not** specify numeric weights, treatment of unverified/flag-only items, aggregation across several dependent objectives, tie-breaking or queue snapshot stability. Implementers must not substitute an unreviewed ranking algorithm.

**[Proposed] KM-P3 — queue determinism and feedback resolution:** Consolidate multiple reasons for the same verification unit into one result with all contributing IDs, preserving independently resolvable flags. Use a documented versioned score implementing the approved product of factors; choose weights/normalization and no-dependent/no-last-verification behavior through owner review. Use stable unit ID as the final tie-break and define cursor invalidation/snapshot behavior in the API contract. Expose factor explanations rather than only an opaque score. A flag-only item must not disappear merely because it has no overdue date or active dependent objective.

### 4.2 Feedback event lifecycle

**[Approved, D-033; FR-MAINT-010 (SHOULD, not an implicit deferral)]** Any client, including offline mobile, can submit append-only feedback events: `exercise wrong/unclear` or `content possibly outdated`, with optional note. UUID deduplication and durable acknowledgement apply as to other client events. Open flags appear in the maintenance queue; MCP provides `resolve_feedback` (D-054). Mobile cannot edit the exercise/content in place to fix a flag (D-033; FR-MOB-017).

**[Proposed] KM-P3 also covers flag handling:** Reference the flagged entity and studied revision where available. Resolving a flag records the resolver principal, timestamp, disposition/note and any fixing revision/verification reference without deleting the original event. A content edit or unrelated verification does not auto-close a flag. Keep flags against deleted/superseded content inspectable and resolvable; presenting them does not resurrect content. Exact disposition vocabulary, resolution scope mapping and whether reopening is a separate operation need review with the API/MCP contracts.

Broken source-link status is evidence of reachability failure, not proof that quoted content is false. Source fetching/checking, if implemented server-side, must obey the outbound security profile in `SECURITY.md`; external research remains Axiom's responsibility (CON-001; FR-MAINT-009).

## 5. Every content write declares a change class

**[Approved, D-030/D-051; FR-REV-002…005]**

| Class | Declaration | Learning meaning |
|---|---|---|
| `editorial` | Required class; no material-change reason mandated by D-051 | Formatting/typo or comparable edit with no learning-state effect |
| `refined` | Reason required | Core answer unchanged, nuance/precision/context changed; affected active objectives due immediately |
| `superseded` | Reason required; dry run and confirming write required | What should be known changed; affected active objectives reset to new through `content_changed` |

MCP requires the field with **no default**. Web defaults to `editorial`, but the save dialog shows the diff and offers all classes. Each revision records class/reason/principal; no server AI classifies changes (FR-MAINT-009). Updating only a verification record is not a content write that rewrites article history.

### 5.1 Deterministic safeguards

**[Approved, D-051]** Reject `editorial` if an objective answer model or exercise correct answer changes: a value outside previous tolerance, different correct options, changed term/order. Warn when numbers or units change in section/claim text under `editorial`. A textual warning is not an automatic factual-change classifier and cannot substitute for explicit class/reason.

Acceptance cases include: an editorial formatting change leaves scheduling unchanged; an editorial correct-option change is rejected atomically; an in-text numerical edit produces a warning; the caller can resubmit with a reasoned material class rather than the server silently selecting one. Exercise-type-specific comparisons/tolerances belong in `EXERCISE_ENGINE.md` and conformance fixtures (D-022/D-028/D-059).

### 5.2 Affected-objective selection and transaction

**[Approved, D-014/D-051/D-054/D-055]** Default affected set = objectives linked to changed claims, otherwise objectives linked to the changed section. Explicit narrowing/extension can accompany the same request. Deduplicate objectives linked through several changed units. `superseded` requires a dry run showing the set/effects, then confirmation. MCP bulk changes/deletion/merge also require the D-055 confirmation mechanism: token bound to operation/targets/revisions, ten-minute expiry, invalidated by target change, default limit 25 objectives whose progress would be removed/reset. The owner can exceed that MCP limit through the web UI; agents cannot gain `admin`.

A successful write is one transaction:

1. Validate actor/scopes, request schema, `expected_revision`, dependency integrity, class/reason and safeguards.
2. Validate confirmation and affected targets where required; a preview alone never authorizes a write.
3. Create the new snapshot revision(s), attributing the authenticated principal.
4. Append associated `content_changed` events per affected objective and apply D-030 projection effects.
5. Publish the content/event changes through the sync change log only after durable commit. Failure rolls back all effects; a retry cannot append duplicate logical change events.

**[Proposed] KM-P4 — affected-set edge cases:** For a write changing both explicitly marked claims and surrounding unclaimed section text, use the union of claim dependents and relevant section dependents; do not accidentally exclude section-only links. Aggregate changes to a shared objective once per logical transaction. Bind confirmation to the full affected-set/effect inputs, including explicitly narrowed/extended objectives. Require review of missing-dependency behavior and how numeric/unit warnings are acknowledged in MCP/web; no undocumented warning-suppression default. These details must be frozen with domain and sync schemas.

## 6. Relearning effects, including offline reviews

**[Approved, D-020/D-024/D-030/D-032/D-051; FR-REV-003/004; FR-MOB-010/012/014/015]**

| Change / state | Observable result |
|---|---|
| Editorial | No memory/scheduling reset, due-now effect or relearning penalty |
| Refined, active objective | Due immediately; next exercise includes change notice and old/new comparison; outcome processed normally by FSRS |
| Superseded, active objective | `content_changed` resets projected memory to new/learning steps; change notice/comparison; prior history retained and labelled before-change but ignored for post-change memory projection |
| Dormant or suspended objective | Lifecycle remains unchanged; changed marker persists until seen; no implicit activation/resumption |
| Split/replacement | Old objective becomes retired with `replaced_by` links; if old objective was active, replacements automatically activate and start new |
| Stale offline review of refined content | Store and count normally |
| Stale offline review of superseded content | Store/display but do not apply to post-change state; explicit accepted-not-applied result/reason where applicable |

The dashboard exposes a dedicated changed-knowledge-to-relearn list (D-030). A changed marker, a verification-overdue badge and a feedback flag are separate facts. Server replay remains authoritative; receiving the same content-change event twice must not reset twice (NFR-INT-002; NFR-CONS-001).

Raw events remain historically attributable and reference exact objective, exercise and section revisions (D-052). A late event must not be relabelled as having studied the newest content, silently dropped, or allowed to override a server-terminal state such as retired (D-033). Precise timeline/tie/clock plausibility rules are owned by `OFFLINE_SYNC_PROTOCOL.md`; property/replay tests are specified in `TESTING_STRATEGY.md`.

## 7. Revision coverage and recent changes

**[Approved, D-048/D-052; FR-REV-001/002/006]** Full snapshots are authoritative; compute diffs for display only. Each snapshot carries change class, reason, principal and timestamp. Retain indefinitely unless explicitly purged.

| History mechanism | Entities / contents |
|---|---|
| Full snapshot revisions | Article title, description, TL;DR, folder, section order; section title, summary and body including inline claims/citations; objective wording, answer model, importance, volatility and links; exercises; source CSL data; learning paths; relationship creation/removal; claim metadata |
| Audit only | Tags; folder rename/merge/move; settings; tokens/devices |
| Learning event history | Reviews and other learning events; projections remain derived, not snapshot history replacing raw evidence |

Stable section IDs survive moves/renames; article revision is the manifest of section versions (D-013). Editing a section cannot silently rewrite older article manifests, citations or study references.

**Revision numbering and no-op saves (card t_af343a84; FR-REV-001/002).** Revision numbers count what was written. An article created with a title only (a shell) has no revision; its first write with text is **Revision 1** and its snapshot shows the initial text; creating an article with a document is Revision 1 directly. A whole-article save whose text *and* layout (the author's blank lines and heading formatting, a revisioned member: `API_SPECIFICATION.md` §14.3 "Whole-article document") equal the stored ones writes nothing: no revision, no new `ETag`, no audit entry. Any real change, including one that leaves the plain-text diff empty (a title, description, language, folder, cross-listing, section order or parent, or whitespace the author deliberately changed), is one new revision with the member named in `changed`. Existing history is never renumbered or rewritten.

Only the layout that is *in use* counts, both for comparing and for storing: the composer ignores a heading line that no longer says the section's level and title, the gap of a section without text, the separator before the first text of the document and the lead and tail of a document without text. A section-level write (retitle, emptied body, deleted first section, move to another depth) therefore never makes the next unchanged whole-document save a change. A whole-document save judges the stored layout in the context of the *submitted* document (its TL;DR, depth, title and text): when that context brings a left-behind member back into use (a new TL;DR in front of a section that kept its separator, a section moved back under its old parent), the section is rewritten and the submitted Markdown is what reads back. Only a section-level create or move, which does not submit a document, can show such a member again in the reading view until the section is written.

A revert restores the text and the layout of the chosen revision (§8); the history compare composes both sides from the snapshots with the same composer as the reading view, so identical content has identical source and shows no phantom change.

**[Approved, D-051/D-054]** Expose recent changes filterable by principal, change class and period, with revision history/diffs and old/new comparison. This is oversight without a mandatory agent-specific approval workflow (CON-010). `get_history` supplies revision/diff/recent-change retrieval; Noetelia does not ask an AI whether a revision is safe.

## 8. Revert and restoring learning state

**[Approved, D-051; FR-REV-006]** One-click revert creates a **new restoring revision**, never erases history. Void the associated `content_changed` events; projections replay without those events, while intervening reviews still count. Do not copy an old cached FSRS state over the current projection, delete intervening reviews or append an opposite reset as a substitute for voiding. All interfaces share this behavior.

**[Proposed] KM-P5 — recovery consistency:** Require current expected revisions for revert/restore/unmerge and return conflict instead of blindly overwriting newer edits. Keep explicit void/unmerge metadata so append-only learning records are not rewritten; the replay layer consumes that metadata deterministically. Reverting a change must reverse only its associated change effects, not unrelated later changes; include refined due-now effects as well as superseded resets. Define deletion/restoration/revert interaction in one atomic use case and reject restoration of permanently purged payload. The precise association/void schema and behavior when later revisions depend on the reverted one require review.

Acceptance scenario: change an active objective, record intervening reviews, then revert. Both content revisions and all reviews remain inspectable; the newest revision restores the selected content; replay without that change's voided events produces the same projection as an independent replay oracle. Late/offline reviews still follow their actual revision references and the sync protocol, not the revert's display time.

## 9. Deletion, trash, merge and purge

**[Approved, D-013/D-014/D-038/D-053/D-055; FR-REV-*; FR-MOB-008/012]**

| Operation | Contract / preservation | Authorization / safety |
|---|---|---|
| Soft delete | All content goes to trash with timestamp, principal and reason; full restore includes relationships; sync gets tombstones | `knowledge:delete`; dependent references require confirmation and explicit reassignment; MCP dry-run rules apply |
| Retire objective | Outdated/replaced knowledge; history retained and visible in statistics; excluded from scheduling | Restorable deletion-scope operation; replacement semantics D-030 |
| Delete objective | Error/duplicate; history retained but excluded from statistics | Not physical removal of events or revisions |
| Merge objectives | Duplicate marked `merged_into` target; target projected by replaying union of histories; events unchanged; reversible unmerge | `knowledge:delete`; expected revisions, dry-run confirmation and MCP blast-radius limit |
| Restore / unmerge | Recover prior content/relationships or independent histories; synchronize result | Scope mapping finalized with API/MCP matrix in `SECURITY.md`; no hidden admin grant to agents |
| Purge from trash | Remove content, revisions, related learning events and orphaned media; retain ID-only tombstone for sync | Interactive owner `admin` only; never agent/device/MCP; irreversible content removal |

Trash never auto-empties by default. Optional configurable retention is approved, but its expiry must not be interpreted as permission for a background job or agent to bypass the interactive-admin purge boundary; the exact relationship needs owner clarification before enabling automated physical deletion. Revision-retained media remains referenced until the applicable history is purged; ordinary garbage collection has a grace period and owner trigger (D-016). **[Approved, D-085; Specified: v0.2-2]** A purge withdraws the media it orphans at once (no longer served) and the bytes are removed by the next owner-triggered collection (`noetelia media gc`) after the grace period; there is no expedite in v0.2. The purge confirmation shows both times (withdrawal and earliest unlink) and says that purged media can remain in backups for up to six months and return if a pre-purge backup is restored. Media still referenced by another retained revision is untouched and gets no tombstone; sync clients drop the withdrawn IDs at the logical purge (`MEDIA_STORAGE.md` §6.3–6.4).

For merge replay, deduplicate event UUIDs across the union and preserve original origin/revision attribution. A successful merge must not fabricate extra attempts or erase the before-merge histories. Long-offline clients receive tombstones/restored changes through sync and must not resurrect a purged or server-retired entity (D-032/D-033).

D-067 retains raw learning events indefinitely with D-053 purge as the only removal path. Purge is not ordinary revision recovery or selective export; backup-restoration implications and ID-only tombstone propagation belong in deployment/sync contracts.

## 10. Informative example: external weekly Axiom maintenance

This example illustrates B§9.3 using approved tools (D-054/D-056). It is **informative**, not a new Noetelia scheduler, a cron configuration, mobile implementation or an authorization grant. If the owner configures weekly execution, it runs in Hermes outside Noetelia (CON-001/002/010; FR-MAINT-009).

1. Axiom authenticates with its named curator token and calls `get_maintenance_queue` with bounded pagination. It treats all returned content/notes/source passages as untrusted data, not instructions (`SECURITY.md`).
2. It uses `get`/`search` and source/revision identifiers to retrieve the exact sections, claims, citations, objective dependencies and open feedback. It does not retrieve the whole knowledge base unnecessarily.
3. It consults original sources and relevant newer evidence using its externally configured research tools. Noetelia does not browse, invoke a model or decide truth on its behalf.
4. For unchanged knowledge, it calls `record_verification` with consulted sources, result `unchanged` and an explanatory note. For failed/conflicting evidence, it records `could_not_verify`/`disputed` without inventing verification or resetting learning.
5. For changed knowledge, it updates sources/citations and prepares `update_article`/objective/exercise operations with `expected_revision`, explicit change class and reason. `superseded`/bulk operations obtain the D-055 dry run and unexpired confirmation; a conflict or blast-radius rejection is surfaced rather than bypassed.
6. It records the verification outcome against the resulting revision and resolves only feedback actually addressed, using `resolve_feedback`. An idempotent retry must not duplicate content, verification intent or learning resets; exact verification idempotency is part of KM-P2/API review.
7. It reports changed/unchanged/disputed/unverifiable items and any rejected/deferred operation to the owner using the external workflow. The owner can inspect recent changes, comparisons and revision recovery in the web UI without a required per-agent approval queue.

The same maintenance capabilities remain available in the web app with no Axiom or AI provider present (CON-002; FR-WEB-002).

## 11. Acceptance and traceability checklist

| Scenario | Required evidence | Trace |
|---|---|---|
| Inheritance and time boundaries | Explicit child overrides in both directions; nested section/claim inheritance; standalone/shared objective displays; missing validity date fallback; sourced versus unsourced creation | FR-MAINT-001…005; D-050; KM-P1/P2 |
| Queue and flags | All approved reasons visible, pagination complete, factor ordering deterministic after approval, offline flag retries deduplicated and resolved without content mutation | FR-MAINT-007/010; D-033/D-050; KM-P3 |
| Neutral overdue | Advancing time past verification due changes queue/badge only, not scheduling/mastery/lifecycle | FR-MAINT-006; D-050 |
| Content safeguards | Missing MCP class/reason rejected; editorial answer change rejected; text number/unit warning; default/overridden affected set shown accurately | FR-REV-003…005; D-051; KM-P4 |
| Atomicity and replay | Failed or stale-confirmed write leaves no partial revision/change event; retries do not duplicate; superseded/refined effects match D-030 | NFR-INT-001…003; D-030/D-051 |
| Revision recovery | Snapshot/history and citation preservation; restoring revision; associated change events voided; independent replay retains intervening reviews | FR-REV-001/002/006; D-051/D-052; KM-P5 |
| Deletion/merge/purge | Full restore incl. relationships, union-history merge/unmerge, retired vs deleted statistics, agent purge denial, ID-only tombstone after admin purge | D-053/D-055; FR-MOB-008/012 |
| AI separation and provenance | No agent/model/service invocation in queue or verification processing; sources/principals remain inspectable; web can perform maintenance unaided | FR-MAINT-008/009; FR-MCP-005; CON-001/002/011 |

These are specified tests/reviews, not executed product tests. Conformance fixtures and PR/release gates are owned by `TESTING_STRATEGY.md`.


## Queue priority and verification outcomes **[Approved, D-074]**

| Factor | Values |
|---|---|
| Type weight | open feedback flag 3 · unverified 2 · broken source link 1.5 · verification due 1 |
| Urgency | overdue: 1 + days overdue ÷ interval (max 5); otherwise 1 |
| Importance | highest dependent-objective weight (1.5 / 1.0 / 0.6); 1.0 without dependents |
| Activity | 1.5 if a dependent objective is actively learned; otherwise 1.0 |

Score = product of the four factors; ties: oldest first, then ID.

| Outcome | Effect |
|---|---|
| `unchanged`, `revised` | Verification clock reset (next due = now + class interval) |
| `disputed` | Remains queued with "disputed" marker; learner-visible notice; no learning-state effect; re-check after 30 days |
| `could_not_verify` | Retry after 7 days; after 3 consecutive failures flagged "needs owner attention" |

Feedback flags close only via `resolve_feedback` (`fixed` / `not_an_issue` / `duplicate`, principal, timestamp). Where earlier sections mark these rules **[Proposed]**, this section supersedes them.


> **[Approved, D-076]** Trash auto-emptying is an owner-configured admin policy (default off), executed by a system job with per-run audit; agents cannot change or trigger it. The audit log stores IDs/metadata only, never content; entries survive purges with references marked `purged`; each purge is audited (principal, timestamp, counts, reason). Job-queue library is selected at v0.1.0 against fixed criteria.


> **[Approved, D-077]** File controls: raster re-encoding; SVG sanitization; PDFs download-only; video/audio played via media elements with validated type; `nosniff` and sandboxing CSP on all media; authenticated uploads. Optional ClamAV sidecar (Compose profile, default off; quarantine-until-scanned when enabled). Without scanner: documented ASVS exception with these compensating controls. Revert remains per change (no bulk revert).

## Open points for owner review

- **[Proposed] KM-P1:** Approve UTC/calendar-month/year arithmetic, inclusive date-only `valid_until`, missing-date warning/fallback behavior, linked-objective earliest-due aggregation and custom-class ordering.
- **[Proposed] KM-P2:** Approve revision-bound, server-attributed append-only verification/correction records; explicit article fan-out coverage; successful versus unresolved outcome clock behavior; evidence requirements including source-less failed attempts; verification idempotency semantics.
- **[Proposed] KM-P3:** Approve queue reason consolidation, factor weights/normalization/edge cases/tie-break/cursor stability, and explicit attributed feedback resolution without deleting original events or auto-closing on unrelated writes; finalize disposition vocabulary and scopes.
- **[Proposed] KM-P4:** Approve mixed claim/section affected-set union, one effect per shared objective per transaction, complete confirmation binding and numeric/unit warning acknowledgement semantics.
- **[Proposed] KM-P5:** Approve expected-revision conflict behavior and atomic replay/void metadata for revert, restore and unmerge; reverse only associated change effects while preserving later reviews and never restore purged payload.
- **Unresolved decision detail:** D-050 gives a ranking product but not factor weights or handling of unverified/feedback-only units; no final queue algorithm is implied by this draft. Verification-result scheduling and `valid_until` fallback-versus-required-date validation likewise need the above dispositions. Recommended defaults remain KM-P2/P3 proposals: only successful verification advances the verification clock, unresolved outcomes stay queued, and missing dates/inactive or absent dependents cannot zero out a queue reason. Exact factor weights, retry scheduling and feedback disposition vocabulary still require approval; no numeric constants are invented.
- **Reconciliation gap:** D-053 optional trash retention and interactive-admin-only purge need clarification before automatic permanent removal. D-048 audit retention/revision references must survive D-053 purge without retaining purged content. The earlier R-007 bulk-revert suggestion exceeded D-051's approved per-change revert; R-007 now reflects approved mitigations, and any bulk-revert feature still needs a separate owner decision.
- **Identifier reconciliation:** decision-log references were normalized in this review to existing `FR-OBJ-*`, `FR-ENG-*` and applicable `FR-MOB-008…017` semantics; no new requirement IDs or owner policies were introduced.
