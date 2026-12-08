# Planning baseline owner review — PR #1

> **Status:** Draft for baseline review (2026-12-08). Owner checklist for approving the planning baseline; recommendations below are not decisions or implementation authorization.

## Purpose and approval boundary

Use this checklist to review PR #1 against `DECISION_LOG.md` (latest applicable decision first), accepted ADRs, the requirement catalogs, and then the other drafts. The original brief is immutable. The review reconciles settled policy; it does not introduce new approved decisions, change D-065's milestones, apply repository settings, or claim product tests have run.

- [ ] Disposition every Section A item: approve a recommendation, choose an alternative, or explicitly delegate/defer it with its owning milestone. Record substantive choices in the decision log and affected contracts.
- [ ] Approve the Section B design directions in bulk, except named objections and Section A choices. This does **not** approve nonexistent numeric values, schemas, library pins or test results; those still require the specified contract/review evidence.
- [ ] Apply/verify Section C in its stated sequence. Pending settings are not verified live settings.
- [ ] Review Section D and the protected-file exception. Approving this documentation baseline is separate from authorizing implementation, board/card creation, merging PR #1 or releasing software.

## A. Gaps requiring an owner decision

Items are consolidated by decision, not repeated for each document. “Before” identifies the affected acceptance gate, not permission to implement. Exact numeric profiles not present in the drafts remain unset.

| ID | Gap / affected documents | Recommended default and rationale |
|---|---|---|
| **BR-01** | **Absolute refresh-token lifetime.** D-034 defines rotating device refresh tokens and a default idle expiry, not an absolute lifetime. `SECURITY.md` §2.3 / SEC-P2; `API_SPECIFICATION.md` §4; `OFFLINE_SYNC_PROTOCOL.md` §8. Resolve before device-auth acceptance in v0.5.0. | Select an explicit finite absolute lifetime with SEC-P2, independently of idle expiry; expiry requires reauthentication but never discards offline events. This closes the missing lifecycle boundary without restricting offline study. |
| **BR-02** | **Recovery of media bytes.** D-067's nightly database dump + media manifest does not itself capture media bytes. `DEPLOYMENT.md` §7/§10; `DATA_MODEL.md` §7–9; `SECURITY.md` §5–6; `TESTING_STRATEGY.md` §10. Capture/GC consistency, independent storage and pre-purge/pre-revocation backup restoration also need disposition. | Capture every dump-referenced media object, including revision references, coordinate with GC/purge, verify against the manifest and test a restore from independent storage. A manifest cannot recreate missing bytes or prove the approved RPO/RTO. |
| **BR-03** | **Maintenance priority and failed/disputed verification.** D-050 supplies the factor product and outcomes, but no weights/normalization, failed-attempt retry schedule, or complete unverified/feedback-only/zero-dependent handling. `KNOWLEDGE_MAINTENANCE.md` §2–4 / KM-P1…P3; `MCP_SPECIFICATION.md` §§4/11. | Only successful verification advances the verification clock; unresolved results remain queued without learning penalties. Approve explicit weights/retry rules with stable-ID ties and nonzero treatment of flag-only/unverified items, so these cannot disappear from the queue. |
| **BR-04** | **Default citation style/catalog.** D-045 selects the processor/licence, not default styles or the shipped CSL catalog. `SOURCE_PROVENANCE.md` open points; `KNOWLEDGE_MANAGEMENT.md` §8; `TECHNOLOGY_EVALUATION.md` §2; `UX_REQUIREMENTS.md` settings/export flows. | Offer a small reviewed catalog: APA 7 author-date as default and IEEE numeric as an alternative, subject to style-file licence validation. This covers two useful citation families without an unbounded catalog. |
| **BR-05** | **PostgreSQL job-queue library.** D-042 intentionally leaves pg-boss versus Graphile Worker to implementation. `ARCHITECTURE.md` §6/§8; `TECHNOLOGY_EVALUATION.md` §5; `DATA_MODEL.md` §2. | Leave the library selection to a bounded implementation comparison of retries, transactions, scheduling and native deployment under D-007/D-042. No additional owner technology decision is needed unless approved constraints change. |
| **BR-06** | **Optional trash retention versus owner-only purge.** D-053 permits configurable retention but restricts permanent purge to interactive owner `admin`. `KNOWLEDGE_MAINTENANCE.md` §9; `DATA_MODEL.md` §8; `SECURITY.md` §5. | Keep automatic emptying disabled; initially treat retention as an eligibility/reminder filter for owner-confirmed purge. This preserves the explicit administrative boundary until any unattended destruction is separately approved. |
| **BR-07** | **Audit revision references after purge.** D-048 retains append-only audit indefinitely while D-053 removes revisions/content. `DATA_MODEL.md` §9; `SECURITY.md` §7 / SEC-P6; `KNOWLEDGE_MAINTENANCE.md` §9. | Retain opaque entity/revision identifiers and purge markers without retaining purged payload or cascading audit deletion. This preserves attribution without defeating content removal; approve the exact referential design. |
| **BR-08** | **Bulk revert scope.** The earlier R-007 credential/time-window bulk-revert suggestion exceeded D-051's per-change revert. R-007 is corrected, but any bulk feature remains a scope choice. `RISK_REGISTER.md` R-007; `KNOWLEDGE_MAINTENANCE.md` §8; `SECURITY.md` §7. | Retain per-change revert only and defer bulk revert unless separately requested. This avoids implying an unapproved destructive API while retaining the approved recovery capability. |
| **BR-09** | **Upload malware-scanning disposition — conflicting proposals.** `TECHNOLOGY_EVALUATION.md` §5–6 makes scanning conditional/optional; `SECURITY.md` §5 / SEC-P5 proposes offline scanning and quarantine. D-016 does not settle this; neither proposal is silently promoted. `TESTING_STRATEGY.md` §7 must follow the disposition. | Prefer quarantine until validation and a viable offline scan pass; validate resource/licence/update/failure behavior before selection. If infeasible, require an explicit documented applicability/exception decision rather than equating MIME checks or sanitization with malware scanning. |
| **BR-10** | **T-006 session PRNG/seed contract.** D-029 settles seeded deterministic representations, but exact session/generator PRNG, stream, seed derivation/encoding, persistence and candidate order are not frozen. `LEARNING_ENGINE.md` §4; `EXERCISE_ENGINE.md` §3; `UX_REQUIREMENTS.md` §3; `OPEN_QUESTIONS.md` T-006. | Retain the PCG32 proposal, with canonical candidate ordering, rejection sampling and persisted algorithm/version/seed; approve exact vectors before v0.4.0 conformance. One shared contract avoids language-specific random defaults. |
| **BR-11** | **T-010 per-step scenario evidence.** Scenarios ship after 1.0, but all eleven schemas are due in v0.4.0 and spec v1 freezes in v0.5.0. `EXERCISE_ENGINE.md` §4/§6; `LEARNING_ENGINE.md` §4; `TESTING_STRATEGY.md` §2; `OPEN_QUESTIONS.md` T-010. | Attribute answered-step evidence explicitly to objectives, retain traversal, emit none for skipped steps, and fold scheduling to one review per objective/session except approved learning/relearning steps. Decide schema implications before freeze without bringing wave-3 runtime forward. |
| **BR-12** | **Scheduler/scoring policy constants and evidence formulas.** FSRS-6 is approved, but the exact weight artifact, steps, timing/rounding/day boundary, spread encoding, urgency, representation thresholds, evidence/recent-lapse windows and type scoring boundaries are incomplete. `LEARNING_ENGINE.md` §§2–4; `EXERCISE_ENGINE.md` §§2–3; `TESTING_STRATEGY.md` §2. | Approve one versioned language-neutral policy bundle with per-field tolerances and boundary vectors before v0.4.0; complete mastery-display refinements by v0.6.0. Do not inherit undocumented library defaults. |
| **BR-13** | **Responsive thresholds and browser performance budgets.** D-066 approves server targets, not end-to-end rendering or frontend loading budgets. `UX_REQUIREMENTS.md` §§5–6; `TESTING_STRATEGY.md` §§8–9. | Use content-driven mobile-first breakpoints and explicit measured browser budgets selected during UX review, preserving WCAG 2.2 AA. Do not relabel server p95 latency as browser completion time or invent numeric targets in this review. |
| **BR-14** | **Private vulnerability-reporting channel.** No working private channel is confirmed. `SECURITY.md` §7.1 / SEC-P7; `../CONTRIBUTING.md`; Section C below. | Owner enables and verifies GitHub private vulnerability reporting, then publishes its usable instructions. This avoids directing sensitive reports to public Issues or inventing a contact address/SLA. |
| **BR-15** | **D-061 CODEOWNERS enforcement verification.** Zero general approvals plus required Code Owner review must be verified; D-061's fallback is one approval on `main` only, potentially leaving a `develop` gap. `GIT_WORKFLOW.md` §5–6; `PROJECT_MANAGEMENT.md` §3; `CI_CD.md` §2. | Test sensitive-path and ordinary PRs on both branches at ruleset setup; use only the recorded `main` fallback if needed and return any `develop` gap for owner disposition. A checked setting is not proof of enforcement. |
| **BR-16** | **D-065 full MCP in v0.3.0 versus later capabilities.** The full D-054 surface includes objectives/exercises, learning readouts, paths and maintenance scheduled in later milestones. `IMPLEMENTATION_ROADMAP.md` §2 dependencies; `MCP_SPECIFICATION.md` §4; `TESTING_STRATEGY.md` §6. | Define shared contracts/integrity foundations early and explicitly clarify staged feature acceptance if desired, without changing user-facing release allocation silently. A stub or unsupported tool cannot count as full v0.3.0 acceptance. |
| **BR-17** | **Spec-v1 freeze versus later feature semantics.** v0.5.0 freeze depends on later wave-2, maintenance, material-change, graph/path and wave-3 schema semantics. Revision/write safeguards also cannot wait for v0.7.0 UX. `IMPLEMENTATION_ROADMAP.md` §2; `MOBILE_INTEGRATION_REQUIREMENTS.md` M1–M12; `REQUIREMENTS_TRACEABILITY.md` §3. | Specify the cross-feature wire contracts and integrity foundations ahead of their consumers, while retaining D-065 runtime milestones. Approve what “v1 frozen” includes rather than promising a complete mobile contract with deferred semantics. |
| **BR-18** | **Sync closure/cursor/clock contract.** Selection changes, dependency closure, snapshot consistency, cursor retention/compaction, bounds, equal-time ordering, clock correction and complete nonapplication codes are not exact. `OFFLINE_SYNC_PROTOCOL.md` §§3–10; `DATA_MODEL.md` §7; `API_SPECIFICATION.md` §10. | Approve selection-bound resumable snapshots/pages, retained pending events, payload-mismatch conflict and one deterministic time/order policy before v0.5.0. Keep tombstones until reviewed compaction/resync safety is proven; unlimited offline study does not require immortal cursors. |
| **BR-19** | **REST/MCP wire conventions and compatibility.** Route/tool/resource schemas, HTTP/error mappings, scope combinations, REST conditional-write/idempotency adoption, output limits, OpenAPI dialect, support/deprecation periods and MCP evaluation thresholds remain incomplete. `API_SPECIFICATION.md` §§2–12; `MCP_SPECIFICATION.md` §§5–11; `SECURITY.md` SEC-P3; `spec/README.md`. | Reuse the shared categories and domain rules, prefer `ETag`/`If-Match` for REST and explicit retriable-create idempotency, and publish one reviewed operation/scope/schema matrix. Delegate exact contracts to the owning specs; do not invent endpoint names or implicit scope inheritance. |
| **BR-20** | **Remaining security profiles.** Session/cookie/throttle values, token format/revocation/key lifecycle, CSP/outbound rules, file/export limits/isolation, secret/database/backend-link/backup controls and operational-log retention need disposition. `SECURITY.md` SEC-P1…P6; `DEPLOYMENT.md` §§4–7; `TESTING_STRATEGY.md` §7. BR-01/02/07/09 own their specific sub-decisions. | Review the remaining profiles explicitly before affected feature acceptance and complete ASVS applicability/evidence by v0.8.0. Unspecified values and private networking are not security waivers. |
| **BR-21** | **Merge/unmerge and revert edge cases.** D-053 already settles reversible unchanged-event union replay; routing of later/offline events, equal-time/shared-session collisions, unmerge after new history, and dependent later revisions still need a joint contract. `DATA_MODEL.md` §§5–8; `KNOWLEDGE_MAINTENANCE.md` §8–9 / KM-P5; `MCP_SPECIFICATION.md` §8; `OFFLINE_SYNC_PROTOCOL.md` §6–7. | Preserve original events/attribution, deduplicate union UUIDs and represent invalidation/routing append-only with expected-revision conflicts. Freeze edge-case vectors before accepting recovery tools rather than replacing union replay with ad hoc state merging. |
| **BR-22** | **Claim `supports` relationship catalog.** D-018 permits claim `supports` edges but omits `supports` from the enumerated core list. This is not the citation stance of the same name. `DOMAIN_MODEL.md` §2/open points; `KNOWLEDGE_MANAGEMENT.md` §5/open points; relationship schemas. | Confirm a directed claim-to-claim `supports` core edge with no additional algorithmic meaning. This reconciles the permitted edge without renaming approved `follow_up`/`related` types. |
| **BR-23** | **Remaining implementation library/pin choices.** OAuth authorization server, Argon2id/image/sanitization tooling, FSRS adapter, scanner/action pins and exact MCP compatibility evidence are not finalized. `TECHNOLOGY_EVALUATION.md` §5; `SECURITY.md` §2; `MCP_SPECIFICATION.md` §2; `CI_CD.md` §8. Queue/scanning policy are separately BR-05/09. | Delegate bounded primary-source/licence/native-architecture/compatibility checks to implementation under approved constraints. Return only exceptions or changed architecture for owner approval; a draft mention is not a selected dependency. |
| **BR-24** | **Provenance/Markdown contract details.** Exact directive/AST grammar, citation anchoring/locators, coverage formula, historical source-revision reference mechanism and alias normalization/collisions remain proposals. `SOURCE_PROVENANCE.md` §§3–4/open points; `KNOWLEDGE_MANAGEMENT.md` §§1–3/open points; `DATA_MODEL.md` §2/§5. | Use eligible-prose-paragraph uncovered share with explicit exclusions/empty state, pin historical source revisions, and publish versioned syntax/fixtures. This makes provenance deterministic without inventing claim-body storage or a second section identity. |
| **BR-25** | **Automation identity/settings and routine merge actor.** S-05's earlier “Off” proposal needs reconciliation with D-057 automated back-merge PRs, their check triggers and credential boundary; ordinary task/back-merge merge actor and some workflow conventions remain open. `GIT_WORKFLOW.md` §§4–6; `CI_CD.md` §§3/6; `RELEASE_MANAGEMENT.md` §2. | Choose the least-privilege automation identity that creates back-merge PRs and reliably triggers required validation; authorize no automated approvals. Keep releases owner-merged and explicitly choose who merges ordinary/back-merge PRs. |
| **BR-26** | **Planning-PR reviewer path.** D-061 requires every PR's reviewer-agent review in Kanban, but D-060 defers the implementation board until owner authorization. `GIT_WORKFLOW.md` §5; `PROJECT_MANAGEMENT.md` §3; `IMPLEMENTATION_ROADMAP.md` Step 0. | Owner explicitly accepts an independent documented planning review for PR #1 or names an existing permitted review path; do not create implementation cards/board to make the policy appear satisfied. |
| **BR-27** | **Protected `AGENTS.md` refresh blocked.** Its source ordering does not state the controlling precedence and its Git guidance still calls approved delivery/review policy pending. The tool denied the protected-file edit; it was not retried or bypassed. `../AGENTS.md` §§1/3; `GIT_WORKFLOW.md` §5; `../CONTRIBUTING.md`. | Have the owner apply the narrow precedence/DCO/reviewer/CODEOWNERS refresh through an authorized protected-file path. Until then, follow the explicit precedence in this review and `docs/README.md`, not an inferred ordering of the navigation list. |

## B. Proposed details introduced in the drafts (approve in bulk unless objected)

These are grouped by owning document and section. Section A takes precedence where it names an unresolved value, alternative or scope conflict. Bulk approval means agreement with a design direction and its review obligation, **not** automatic selection of exact values or authorization to implement.

### `ARCHITECTURE.md`
- §6/§8: consistent export snapshots, persistent job results/polling, idempotent retries/backoff, non-PDF concurrency and queue-record retention. PDF concurrency is already fixed at one job; queue library remains BR-05.

### `TECHNOLOGY_EVALUATION.md`
- §3: supplemental alternatives are analysis, not a record of additional owner rejections.
- §5–6: implementation-time licence/architecture/pin checks and unselected supporting libraries; malware-scanning alternatives remain BR-09, not a bulk-approved omission.

### `DEPLOYMENT.md`
- §§3–6/§10: configuration/mount/CLI names, health timings and operator configuration validation.
- §§7–8/§10: production digest pinning, independent/encrypted backup storage, checksums/signatures and per-upgrade tested downtime/rollback mechanics. Media-byte recovery remains BR-02.

### `DATA_MODEL.md`
- §§2–5/open points: logical table/column/index layout, typed snapshots, constrained polymorphic references, citation-source joins, historical source pins and virtual-exercise event provenance.
- §§5–8/open points: append-only invalidation/routing and tombstone retention; exact replay/purge choices remain BR-07/18/21. SQL names are not new wire identifiers.

### `DOMAIN_MODEL.md`
- §§1/3/open points: conceptual context/aggregate groupings and transactional implementation decomposition, not separate deployments. Claim `supports` catalog remains BR-22.

### `KNOWLEDGE_MANAGEMENT.md`
- §§1–3/open points: versioned directive/AST syntax and fixtures; alias normalization/collision rules. Settled taggable types, folder deduplication and exact core relationship names are not proposals.

### `SOURCE_PROVENANCE.md`
- §§3–4/open points: CSL validation/locator shapes, inline anchoring, deterministic coverage formula/exclusions and source-revision pinning mechanism. BR-04/24 retain their exact choices.

### `LEARNING_ENGINE.md`
- §2: `ts-fsrs` adapter/pin, explicit weight artifact, policy timing/rounding/spread and recent-evidence windows.
- §§3–4/open points: new-queue ties, urgency/representation/evidence formulas and PCG32 session/generator seed proposal. Approve final values via BR-10/12, not hidden defaults.

### `EXERCISE_ENGINE.md`
- §§1–3: common envelope/field names, per-type evidence defaults/allowed overrides, numeric/unit/grid/tolerance rules, partial scoring, geometry, generator ordering/seeds and distractor margins.
- §§4–5/open points: per-step evidence and scheduling aggregation (BR-11), plus accessible complex-control interaction patterns subject to WCAG verification.

### `UX_REQUIREMENTS.md`
- §§1–4: navigation/routes/settings grouping, confirmation copy, objective-evidence and session-progress presentation.
- §§5–6: responsive layouts, loading/error/retry treatment and browser measurement budgets; BR-13 owns thresholds and measurable values.

### `API_SPECIFICATION.md`
- §§2–3/§5: JSON/date/nullability/evolution/envelope conventions, capability groupings and compatible-addition/deprecation policy; these are not an approved endpoint map.
- §§7–9/§11–12: parameter-bound cursor paging, REST error-category reuse, `ETag`/`If-Match`, non-event create idempotency and representative success/error examples. Exact status/code/schema/retention values remain BR-19.

### `OFFLINE_SYNC_PROTOCOL.md`
- §§2–5/§7–8/§10: independently resumable phases, deterministic dependency closure, atomic page/checkpoint application, scoped snapshot installation preserving pending events, payload-mismatch conflict, machine-readable nonapplication reasons and distinct recovery states. BR-18 owns exact bounds/time/retention/selection mechanics.

### `MCP_SPECIFICATION.md`
- §§1/4–7/§9: bounded provenance-rich descriptions/resources, catalogue-change review, explicit schema requiredness/limits and safe retry/error details.
- §§10–11: acceptance/evaluation checklist and corpus/metrics; remaining merge edges and exact per-tool values remain BR-19/21. Existing approved tool names, error categories, resource URIs, scopes and confirmation limits are unchanged.

### `SECURITY.md`
- SEC-P1…P6: explicit lifecycle/token/scope/header/file-isolation/operations profiles, clock-controlled tests and deployment evidence; unresolved choices stay in BR-01/02/07/09/19/20.
- §7.1 / SEC-P7: private reporting, enabled and verified by the owner before advertising it (BR-14).

### `KNOWLEDGE_MAINTENANCE.md`
- §2 / KM-P1: calendar/date/inheritance/linked-due aggregation; §3 / KM-P2: revision-bound attributable verification, article fan-out, evidence/idempotency and success/failure clocks.
- §4 / KM-P3: queue consolidation/ties/cursors and attributed feedback resolution; §5 / KM-P4: mixed claim/section affected-set union and full confirmation binding; §8 / KM-P5: conflict-safe atomic revert/restore/unmerge metadata. BR-03/06/07/21 retain undecided semantics.

### `TESTING_STRATEGY.md`
- §1.1 / TEST-P1: Vitest, Testing Library, Playwright E2E, fast-check, axe integration and disposable PostgreSQL/filesystem isolation; pins/licences checked during implementation.
- §§6/12 / TEST-P2: suite allocation, external owner-authorized Axiom usability evaluation and additional dependency severity gates; §2.2 / TEST-P3: vector envelope/per-field comparison policy; §9 / TEST-P4: measured load methodology; §§5/13 / TEST-P5: deterministic generated data, fault injection, shrinking and evidence storage/retention. Neither test listing nor baseline approval proves tests passed.

### `CI_CD.md`
- §1/§8: validation/publication job boundaries, concrete reported check names, nonpublication triggers and remaining scanner/action selection.
- §7: isolated cache keys/invalidation and review-artifact retention. Existing exact-head/publication/DCO/security requirements are approved policy, not proposed gates.

### `RELEASE_MANAGEMENT.md`
- §§3–4: operational readiness checklist, failed-run/artifact inventory and owner resume-versus-new-version procedure. D-057 release/hotfix authorization and D-062 milestone closure are already approved.

### `IMPLEMENTATION_ROADMAP.md`
- Step 0: baseline-review exit checklist; §2 dependencies: advance integrity/contracts and explicit MCP/freeze dispositions (BR-16/17).
- §§3–4: candidate work packages/card acceptance template only; no cards or implementation authorization are created by this review.

### `../CONTRIBUTING.md` and inherited workflow conventions
- Contribution/DCO/licensing and sensitive-path review follow D-061/D-063; no new policy is inferred from draft status.
- `GIT_WORKFLOW.md` §§2–4 and Section C: branch/commit naming, isolated-worktree location, cleanup, PR template, ordinary merge actor and proposed repository settings remain for explicit disposition. Older qualitative vision/risk assessments and generalized persisted-document schema-versioning proposals are not silently promoted.

## C. Owner GitHub settings pending

Complete inventory from `GIT_WORKFLOW.md` §§5–6. This review did not apply settings or verify their live state. **Sequence:** S-01 first; structural S-10/S-11 next; add required checks only after the CI skeleton actually reports them. S-12 follows first publication. Proposed/open settings require a choice before application.

| Item | Owner action / verification | Basis / status |
|---|---|---|
| **S-01** | Set default branch to `develop` **before** activating force-push-blocking rulesets. | Approved D-005; pending/unverified. |
| **S-02** | Decide temporary-head-branch auto-deletion, preserving `main`/`develop`. | Proposed; owner choice pending. |
| **S-03** | Enable squash and merge commits; disable rebase. Use squash for tasks and merge commits for release/hotfix/back-merge PRs. | Approved D-057; pending/unverified. |
| **S-04** | Decide read-only repository Actions default; workflows retain `permissions: {}` and explicit per-job grants. | Repository setting proposed; workflow hardening approved D-058. |
| **S-05** | Resolve automated back-merge PR identity/check triggering and the create/approve-PR setting; do not silently change the earlier Off proposal or grant automated approvals. | Open; BR-25, D-057/D-058. |
| **S-06** | Decide/enable Dependabot alerts and security updates. | Proposed; owner choice pending. |
| **S-07** | Verify/select secret scanning and push protection for this **public** repository. | Open; obsolete private-repository availability caveat removed. |
| **S-08** | Set any desired paid usage/storage spending limit or budget; no numeric budget is approved. | Open; standard public-runner basis remains D-010. |
| **S-09** | Choose and verify the Actions allow-list for GitHub-owned/selected third-party actions; retain full-SHA pinning. | Owner policy open; SHA pinning approved D-058. |
| **S-10** | Apply `develop` ruleset: PR, up-to-date required checks after reporting, blocked force pushes/deletion, admin emergency PR-only bypass, no agent-App bypass; verify sensitive-path Code Owner review. | Approved D-008/D-061; pending/unverified. |
| **S-11** | Apply equivalent `main` ruleset plus reported source-branch check (`develop` or `hotfix/*`); verify Code Owner behavior and recorded fallback. | Approved D-008/D-061; pending/unverified. |
| **S-12** | Make the GHCR package public once **after first publication** creates it; verify anonymous pulls. | Approved D-009; cannot complete before package exists. |
| **S-13** | Enable Immutable releases; verify release-tag/asset protection. Do not treat GHCR tags as registry-enforced immutable tags. | Approved D-058; pending/unverified. |
| **S-14** | Grant/verify agent GitHub App **Workflows: Read and write** before implementation. The older permission observation is not accepted completion evidence. | Approved D-064; verification pending. |
| **§5 Code Owners/check setup** | Test sensitive and ordinary PR enforcement on both branches with zero general approvals; if needed use D-061's one-approval-on-`main` fallback and report any `develop` gap. Configure exact reported required checks and actual sensitive module paths when available. | Approved policy; verification pending, BR-15. |
| **New: private reporting** | Enable, verify and publish GitHub private vulnerability reporting instructions; no invented fallback address or response SLA. | Proposed SEC-P7 / BR-14; not represented as an existing setting. |

Planning-review disposition (BR-26) is also pending, but is a process decision rather than an administration setting. Every PR remains subject to reviewer/owner requirements; settings cannot replace the independent review.

## D. Consistency fixes applied in this review

All edits are Markdown only. The twenty newly drafted documents (nineteen under `docs/` plus root `CONTRIBUTING.md`) now use the exact common status line, preserving explanatory content. The rows below describe substantive changes as well as status-only corrections. Relative-link targets were checked; the index now includes this review and the root contribution guide. `REQUIREMENTS_TRACEABILITY.md` is the actual traceability filename in this repository; no separate `TRACEABILITY.md` was invented.

| File | Fixes applied |
|---|---|
| `API_SPECIFICATION.md` | Common status; replaced obsolete security/sync placeholder claims; clarified device-local selection is also stored per device; distinguished approved MCP error requirements from proposed REST adoption. |
| `ARCHITECTURE.md` | Common status; browser-originated external video after interaction; removed unsupported single-process restriction; REST/MCP policy labels; one PDF job; canonical Markdown versus AST/PDF exports; explicitly proposed job mechanics. |
| `CI_CD.md` | Common status; added DCO check and D-062 milestone closure/explicit unfinished-issue rollover. |
| `DATA_MODEL.md` | Common status; multi-source citations/kinds/stance/quote/spans; eliminated duplicated authoritative claim-body assumptions; one user/home-folder semantics; per-user state; source/virtual-representation event metadata; commit order and proposed storage/invalidation details. |
| `DECISION_LOG.md` | Corrected cross-reference-only drift to `FR-OBJ-*`, `FR-ENG-*`, applicable mobile IDs, `NFR-OBS-*`, exercise IDs and R-018; linked resolved follow-ups to later decisions and recorded existing feedback/contribution artifacts. No new decision, identifier renumbering or owner policy was introduced. |
| `DEPLOYMENT.md` | Common status; removed GHCR registry-immutability implication; distinguished approved dump/manifest from missing media-byte recovery; restore mechanics explicitly proposed; offline-study/reachability/security boundaries clarified. |
| `DOMAIN_MODEL.md` | Common status; exact `follow_up`/`related` names and `example_of`; relationship/tag/citation semantics; per-user state; retired versus deleted statistics; independent section concurrency; dormant/suspended change handling. |
| `EXERCISE_ENGINE.md` | Common status; wave milestones corrected to v0.4/v0.6/post-1.0; all eleven schemas in v0.4; exposed T-010 freeze dependency without approving the proposal. |
| `FUNCTIONAL_REQUIREMENTS.md` | Replaced resolved-question references; reconciled content/AST, learning/activation/waves, change reasons, mobile writes, initial local login/principals, and indefinite event retention except purge; kept T-006 unresolved. |
| `GIT_WORKFLOW.md` | Replaced stale Area-7 pending policy with D-057 delivery/merge strategy and D-061 reviews; public-repository settings; complete pending/unverified S-01…S-14 checklist, phased checks and automation/enforcement gaps. |
| `GLOSSARY.md` | Corrected lifecycle, dimension/evidence and practice-only terminology while preserving genuinely proposed version mechanics. |
| `IMPLEMENTATION_ROADMAP.md` | Common status; separated approved allocation from proposed decomposition; planning-only Step 0; explicit MCP/freeze/write-integrity dependency gaps without reallocating D-065 milestones. |
| `KNOWLEDGE_MAINTENANCE.md` | Common status; maintained approved priority factors while marking weights/failure scheduling open; clarified per-change-only revert and corrected stale cross-reference-drift notes. |
| `KNOWLEDGE_MANAGEMENT.md` | Common status; removed invented folder tag inheritance/open taggable matrix; restored section manifest/move/delete behavior, media metadata/allow-list, deduplicated folder scope, exact relationship names and raw-HTML prohibition. |
| `LEARNING_ENGINE.md` | Common status; FSRS-6 versus proposed adapter distinction; exact weights/policy/representation/evidence gaps explicit; D-027 “not assessed” condition corrected. |
| `MCP_SPECIFICATION.md` | Confirmed common status; corrected claims that merge rules are wholly unspecified—D-053 already mandates reversible unchanged-event union replay; left genuine edge cases open. |
| `MOBILE_INTEGRATION_REQUIREMENTS.md` | Replaced stale artifact paths/placeholders with D-059 layout and M1–M12 deliverable/evidence index; distinguished drafted prose from undelivered machine-readable artifacts. |
| `NON_FUNCTIONAL_REQUIREMENTS.md` | Reconciled approved architecture/ASVS/rendering/sizing/performance/deployment/recovery/migrations/observability/PM policy; marked adversarial-content trust boundary approved by D-039/D-063, not an undecided proposal. |
| `OFFLINE_SYNC_PROTOCOL.md` | Common status; distinguished D-033's required nonapplication reason from proposed stable code vocabulary. |
| `OPEN_QUESTIONS.md` | Separated resolved agenda items from unapplied owner settings and remaining specification details; retained genuine T-006/T-010 and cross-milestone/review gaps. |
| `PROJECT_MANAGEMENT.md` | Distinguished historical settings observations from current verified state; D-060…D-063 board/card/Issue/PR/profile/review/milestone/contribution lifecycle. |
| `PROJECT_SCOPE.md` | D-002 Project clarification; D-065 scope/exclusions and D-067 language phasing. |
| `PROJECT_VISION.md` | Replaced obsolete pending performance-target implication with D-066/D-067 references; qualitative success proposals remain proposals. |
| `README.md` (this directory) | Updated document map/statuses, precedence and approved scope/spec layout; corrected data ownership to logical schema; indexed baseline review and contribution guidance. |
| `RELEASE_MANAGEMENT.md` | Common status; explicit owner hotfix authorization; D-062 issue assignment, milestone closure and unfinished-issue rollover. |
| `REQUIREMENTS_TRACEABILITY.md` | Replaced obsolete open/placeholder mappings with drafted design/planned verification/D-065 release coverage; explicit evidence/contract/dependency limits and normalized identifier references. |
| `RISK_REGISTER.md` | Updated OIDC outage and selected PDF/backup/security/learning mitigations; replaced unapproved bulk-revert implication with approved per-change recovery. |
| `SECURITY.md` | Common status; proposed private reporting without an invented contact; opaque post-purge audit-reference proposal; corrected trust-boundary and bulk-revert labeling. |
| `SOURCE_PROVENANCE.md` | Common status; one-or-more-source citations, exact kinds/stances/quote passages and AST span attachment; deterministic dispute/coverage visibility; history/grammar/style details remain proposed/open. |
| `TECHNOLOGY_EVALUATION.md` | Common status; initial native authorization versus later upstream OIDC; optional scanning remains a proposal; analysis versus owner rejections; no implied mobile storage choice. |
| `TESTING_STRATEGY.md` | Common status; explicit MCP dependency and T-010 freeze timing; removed superseded placeholder/identifier-drift assertions; no runtime evidence claimed. |
| `UX_REQUIREMENTS.md` | Common status; corrected unassessed evidence semantics; cross-client determinism remains required while exact seed policy is open. |
| `adr/0001-article-content-format.md` | Resolved obsolete parser/tooling follow-ups; corrected requirement references without reopening the accepted format. |
| `adr/0002-scheduling-foundation.md` | Corrected current requirement IDs and resolved stack references; preserved exact policy/vector follow-ups. |
| `adr/0003-sync-architecture.md` | Corrected affected reliability requirement IDs. |
| `adr/0004-backend-stack.md` | Reconciled resolved database/frontend follow-ups and requirement references. |
| `adr/0005-citeproc-js-licence.md` | Added affected existing requirement references. |
| `../CONTRIBUTING.md` | Common status; removed obsolete placeholders; linked private-reporting guidance; D-061 sensitive-path/reviewer policy and unverified enforcement caveat. |
| `../README.md` | Refreshed planning/public status and navigation to decision log, scope, traceability and this owner checklist. |
| `../spec/README.md` | Corrected D-059 layout, versioning/consumption/licensing and early-schema/freeze obligations; planned artifacts are not claimed delivered. |
| `BASELINE_REVIEW.md` | Created this consolidated owner-decision/proposal/settings/fix checklist. |

**Unapplied exception:** `../AGENTS.md` was read but its protected-file edit was denied. No alternate write path or permission bypass was attempted (BR-27). `source/ORIGINAL_BRIEF.md` remains unchanged. No code, Kanban cards, GitHub Issues, Git staging/commits/pushes/branch changes or repository settings were created or changed by this review.

### Verification boundary

Executed documentation checks: all twenty drafted-document statuses plus this review are exact and unique; 91 active-document relative links resolve (including the contribution-guide security anchor); fenced blocks and this review’s three tables are balanced; literal decision/requirement references resolve; all 229 catalogued requirements across 43 families have family-level traceability. `git diff --check` passes. The original brief and protected `AGENTS.md` are unchanged, no changes are staged, and the branch remains `docs/planning-foundation`. These checks are not product acceptance, an ASVS assessment, a mobile conformance run, a backup drill, a live GitHub settings audit or authorization for the next phase.
