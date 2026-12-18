# Testing strategy

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Test categories and balance, frameworks, test data, test vectors, CI gates, definition of tested.

**Requirements in scope:** PRC-TEST-001/002, PRC-CI-001…010, PRC-PM-003, FR-MOB-008…017, FR-EVAL-004, FR-ENG-006, FR-SES-010, FR-REV-*, FR-MAINT-*, FR-AUTH-*, FR-MCP-*, NFR-INT-001…003, NFR-REL-001/002, NFR-SYNC-001, NFR-CONS-001, NFR-PERF-001…003, NFR-SEC-001…011, NFR-ACC-001, NFR-BAK-001, CON-001/003/009/012.

**Decision dependencies:** Q-050/Q-051 are resolved by D-040/D-041; test-framework selection is not part of those decisions. Open test-policy details are explicitly proposed in the final section.

## Approved inputs

- Architecture/package boundaries: D-040 / ADR-0004; React web: D-041; database/migrations: D-042.
- Learning/event foundation and policies: D-020…D-030 / ADR-0002; sync: D-032/D-033 / ADR-0003.
- Authentication/scopes and ASVS baseline: D-034…D-039; local controls in `SECURITY.md`.
- MCP task-oriented surface/evaluation: D-054; transport and Hermes interoperability: D-047; destructive operations: D-055.
- Contract artifacts, fixtures and drift policy: D-059. Native architecture smoke tests: D-010. Publication/review: D-057/D-058/D-061.
- Milestone gates: D-065. Design volume/performance: D-066. Accessibility, backup/restore and event retention: D-067.

All tests below are **specified future verification**, not executed application tests. This planning-only phase writes Markdown, not test code, fixtures, CI configuration, containers or mobile source (CON-003/012). Backend conformance must not depend on the separate Swift project's existence or CI results.

## 1. Definition of tested and test balance

**[Approved, PRC-TEST-001/002; PRC-PM-003; D-040/D-059]** Every implementation task carries requirement-linked acceptance tests. Passing a unit suite alone does not demonstrate database durability, cross-interface authorization, browser accessibility or successful image startup. Every acceptance claim identifies the tested commit, suite/case, environment and result; unexecuted/manual-pending cases stay visible. A mock returning success is not durable-commit or restore evidence.

Use a pyramid shaped by ownership: broad deterministic unit/conformance coverage, narrower real-adapter/database integration, and a small set of important end-to-end workflows. Avoid an unsupported percentage/line-coverage target: choose cases from invariants, boundary values, threat model and explicit failure modes. No approved numeric code-coverage threshold exists.

| Package / surface (D-040) | Unit/conformance base | Integration and contract layer | E2E / acceptance edge |
|---|---|---|---|
| `packages/content` | Dialect parser, normalized AST, directives/attributes, located validation errors, URI/citation handling; shared browser/server Markdown fixtures | Referential validation with domain layer; schema validation; same parser results in browser/server; safe rendering of hostile strings | Article edit → preview → save → read/history/export; no script execution in any representation |
| `packages/learning` | Pure FSRS-6 adapter/policy, grading, generators, lifecycle, session selection and mastery; language-independent vectors | Replay through stored events/settings; version compatibility and service-level due-date updates | Web session/answer/remediation flows backed by the same algorithms; backend offline-client harness compares replay |
| `packages/domain` | Business invariants, dependency reassignment/cycles, scopes, class safeguards, affected sets and restoration rules using test ports | Real transactional persistence plus all REST/MCP use cases; concurrency, audit/revision/event atomicity | Curate → learn → revise → revert/trash/restore, with effects observable across interfaces |
| `apps/server` | HTTP/MCP mapping, input/output serialization, token/error adapters and redaction helpers | Fastify, MCP SDK, authorization-server library, PostgreSQL 18, queue, media/export/storage adapters; migrations, sync and contract tests | Built container/Compose boundary: authentication, health/readiness, persistence, CLI recovery/restore, native smoke tests |
| `apps/web` | Components/state adapters, exercise interactions, validation/error presentation, accessibility states | Browser rendering with real API contracts; loading/error/conflict/revocation cases; axe | Critical owner workflows with real backend/database; manual keyboard/screen-reader audit |
| `spec/` | Validate fixtures/vector formats and expected results against the owning contracts | Regenerate TypeBox-derived OpenAPI/JSON Schemas/MCP schemas; compare committed artifacts; detect breaking changes against last release | Independent consumer runs released artifacts/vectors without importing server internals; no Swift implementation test here |

**[Approved, D-040; NFR-MAINT-002; CON-009]** Learning and domain packages must not import Fastify/adapter frameworks. Static dependency checks and review verify the boundary; sharing implementation must not replace cross-interface behavior tests. Authentication/scopes, validation and integrity need actual REST/MCP entry-point coverage even when use-case unit tests pass.

### 1.1 Test tools and isolation

**[Proposed] TEST-P1 — framework/tool profile:** Use Vitest for TypeScript unit/integration suites, Testing Library for React interactions, Playwright for browser E2E, fast-check for seeded property tests, and an axe integration for browser accessibility checks. Use disposable PostgreSQL 18 instances and real filesystem/storage adapters for transactional/migration/media tests; Fastify request injection may cover adapter tests, while container smoke tests use real HTTP. Pin compatible versions and licences at implementation. D-044 approves Playwright/Chromium for PDF export, not this entire testing stack.

Regardless of framework, unit/conformance tests run with fixed clocks, explicit timezone/locale and seeds, and do not call production, third-party sources, AI services or a real IdP. Integration tests exercise actual PostgreSQL constraints/transactions and actual maintained auth libraries, not homemade crypto or SQLite substitutes (D-034/D-036/D-042; NFR-INT-001/002).

## 2. Language-independent conformance artifacts

### 2.1 Layout and authority

**[Approved, D-059; FR-MOB-014/015; NFR-CONS-001]**

| Location | Content / verification |
|---|---|
| `spec/vectors/fsrs/` | FSRS-6 event sequences → memory-state intermediates and model results with explicitly stated numeric tolerances |
| `spec/vectors/grading/` | Exercise definitions/answers/dimensions → deterministic outcome and FSRS grade; generator seed/version cases |
| `spec/vectors/scheduling/` | Noetelia scheduling/session/lifecycle/mastery policy, timestamps/settings/versions → due dates, ordered selections, projections and displays |
| `spec/vectors/sync/` | Server/client starting states and message/event sequences → acknowledgements, change pages, tombstones and authoritative final projections |
| `spec/markdown/` | Versioned dialect specification and input → normalized AST fixtures, including invalid input and located errors; coverage, source-pin and name/alias vectors (BR-24; executed by `packages/contract-tests/src/markdown-contract.test.ts`, see `spec/markdown/README.md`) |
| `spec/openapi/v1.yaml` | Generated REST/sync contract |
| `spec/schemas/` | JSON Schema 2020-12 under `content/`, `exercises/`, `events/`, `sync/` |
| `spec/mcp/` | Generated tool schemas/documentation, structured output contracts |

Vectors and Markdown fixtures are hand-maintained references. Server CI executes the implementation against them; the mobile project pins a released spec version and runs the same references independently. Do not generate golden answers by invoking the implementation under test and automatically accepting its output. Updating a failing expected value requires review of the owning rule/decision and spec changelog, not a blanket snapshot refresh (D-059; PRC-TEST-001).

**[Approved, D-011/D-007/D-045]** Contract artifacts are Apache-2.0; do not copy non-permissively licensed examples, CSL style/locale data or private material into them. Application fixtures outside `spec/` follow the repository licence. Citeproc/CSL application tests must respect ADR-0005 and must not mix that material into the contract licence boundary.

### 2.2 Vector envelope and deterministic output

**[Proposed] TEST-P3 — vector/fixture envelope:** Each reference case should carry a stable case ID, requirement/decision/rule references, schema/model/policy/generator/parameter versions as applicable, explicit input timestamps/timezone/settings/seed, input state/events, expected result/error, and numeric comparison policy. Record absolute/relative tolerances **per field** where needed; forbid unstated global approximate matching. The exact vector schema, tolerances, rounding/day-boundary rules and seeded generator/hash algorithm must be approved in the owning engine/sync specs before golden outputs are frozen. No arbitrary numeric answers or tolerances are invented in this draft.

**[Approved, D-020 / ADR-0002]** Intermediate FSRS floating-point values may use specified tolerance; final due dates and rounded intervals require exact equality. Pin **FSRS-6**, not a dependency's default model. Specify parameters/version and deterministic ID-hash-based due spread; do not allow library random fuzz or host clock to change vectors. Session/generator selection must be reproducible across conforming implementations (D-021/D-029; FR-SES-010; NFR-CONS-001).

| Family | Minimum behavioral coverage traced to decisions |
|---|---|
| FSRS and scheduling | New/learning/review/relearning; all grades; repeated same-day/fractional intervals, early/overdue/long-gap reviews; retention classes 0.93/0.90/0.85; configurable max interval default 3 years; boundaries of steps/rounding/day/timezone/spread; parameter/settings changes replay (D-020/D-023) |
| Grade mapping | Recognition correct → Hard, partial/wrong → Again; recall numeric correct → Good, partial → Hard, wrong → Again; application thresholds; auto-grading never Easy; recognition correct+guessed → Again; self-assessment four/two-button mode; response time recorded but never grade-changing (D-022) |
| Evaluation/generation | All eleven exercise schemas up front, invalid definitions; exact/absolute/relative/range tolerances and units; slider endpoints/step; ordering/matching/category/fill-blank partial-credit rules; deterministic seeds; numeric distractors outside tolerance margin; authored text distractor pools and `contrasts_with` sampling; disabled virtual variants (D-028/D-029; FR-EVAL-003/004) |
| Lifecycle/session/mastery | Dormant exclusion; completed-section OR activation; no implicit deactivation on reading reset; orphan objective explicit activation; later-added objective default behavior; default introduction limit 20; at most one scheduling-relevant attempt/objective/session except learning steps; practice-only no schedule effect; representation evidence dimensions; shared-objective deduplication; mastered/not-assessed/at-risk and separate aggregates (D-021/D-024/D-025/D-027) |
| Relearning/recovery | Editorial no effect; refined due now; superseded reset/new with before-change history; dormant/suspended markers; replacement activation; stale refined/superseded reviews; voided change replay retaining intervening reviews (D-030/D-051/D-052) |
| Markdown | All supported syntax/directives, nesting/escaping, citations/claim IDs, code/math/tables/media; stable IDs through rename/move; raw HTML/unknown directive/unsafe attribute rejection; hostile URLs/SVG-related content; structured located errors; versioned source/AST pairs (D-012/D-013/D-059) |

Wave 3 runtime exercise tests enter with their 1.x implementation; all eleven schemas are tested in the first exercise-engine milestone, v0.4.0, before the v0.5.0 spec-v1 freeze, and 1.0 must not accidentally require the deferred wave-3 UI (D-028/D-065). T-010 schema-level evidence attribution needs a freeze disposition even though wave-3 execution tests follow later. Thresholds/partial-credit rules not already decided must not be reverse-engineered from a library and presented as approved policy. T-006 (seed/PRNG specification) and T-010 (scenario per-step evidence, wave 3) remain visible until owning specifications settle them.

## 3. Contract, compatibility and drift checks

**[Approved, D-054/D-057/D-059; FR-API-001/004/005; FR-MCP-003; PRC-REL-004]**

1. Regenerate OpenAPI, JSON Schemas and MCP tool schemas from TypeBox definitions in an isolated CI build; fail if committed artifacts differ. Do not silently rewrite them in CI.
2. Validate every generated/hand-maintained artifact, schema `$id`/major version and fixture/vector payload. Compare runtime route/tool inputs and outputs, including error bodies, against the committed contracts.
3. Detect breaking changes against the last released contract. REST/sync major versions are independent of application version; exercise/event types version independently. Retain old majors while API v1 supports them. Pre-1.0 application SemVer permission to break does not silently remove a still-supported API schema.
4. Check `expected_revision`, idempotency keys, stable error codes (`validation`, `not_found`, `conflict`, `forbidden`, `transient`), path-addressed accumulated validation errors and cursor/size limits. Successful response schema coverage is insufficient without invalid/conflict/forbidden cases.
5. Ensure mobile-v1 writable/read-only boundaries match D-033; ensure no MCP review-submission tool or admin/purge tool is accidentally exposed.
6. Require owner code-owner review for auth/authorization modules and `spec/openapi/scope-matrix.json` (and, until the v1 contract freeze restores blanket `spec/**` ownership, for security-sensitive, data-exposure and breaking spec changes by procedure, D-087), plus normal reviewer-agent review (D-061). Routine, compatible spec changes may land with their implementation and tests in one PR under that review and required CI. Artifact drift checks do not replace semantic review.

The first release has no earlier released contract/schema. Record that comparison as explicitly not applicable with baseline validation, not a successful historical-compatibility result. Future releases must name the actual predecessor used. The base URI for stable schema `$id` is intentionally still an owning-contract decision (D-059).

## 4. Persistence, migrations and revision integrity

**[Approved, D-042; NFR-INT-001…003; NFR-REL-001; PRC-TEST-002]** Run on real PostgreSQL 18 with the same extensions/configuration classes used by the application:

| Test | Acceptance |
|---|---|
| Empty-database startup | All forward-only versioned migrations apply transactionally; expected schema/constraints exist; application becomes ready only after migrations and database reachability (D-048) |
| Previous-release upgrade | Create database using previous release schema with representative content/history/events; run current startup/migrations; assert preserved IDs/references/history, expected transformations and successful current application operations |
| Migration failure/restart | Forced failure cannot leave a migration partly applied or readiness true; corrected retry resumes consistently; re-running startup does not reapply completed transformations |
| Startup concurrency | Multiple attempted starters cannot race into partially applied/duplicated migrations; mechanism chosen by implementation, verified by real competing connections |
| Constraints | Foreign keys, unique event UUIDs, case-insensitive tag uniqueness and relationship uniqueness/cycle rules reject invalid states; database failures do not bypass application error contracts |
| Content/change transaction | Revision + content + affected-objective change events + audit/change-log outcomes commit coherently; failure injects no partial package, no orphaned accepted mutation |
| Snapshot/history | Exact prior bodies/citations/source metadata remain inspectable; review references identify exact revisions; article manifests survive section movement |
| Delete/restore/merge/revert/purge | Full relationship restore; history-union replay and reversible unmerge; voided `content_changed` events; retired/deleted statistics distinction; admin-only purge with ID-only tombstone and no unintended audit loss |

Forward-only does not imply a rollback migration test. Recovery tests restore a documented backup or apply the supported forward fix. Major PostgreSQL upgrades require a separate documented/tested upgrade procedure (D-042; R-018). Test actual startup-applied migrations, not only running SQL directly in a test harness.

The initial `v0.1.0` has no previous application release: document that absent predecessor explicitly; validate the empty baseline now and establish predecessor-upgrade coverage at the next release. Use the actual previous release artifact/schema for later upgrade tests, not the current migration code pretending to be the old release.

**[Implemented, v0.2-12]** The predecessor coverage exists since `v0.2.0`: `scripts/upgrade-verify.sh` (CI job `Upgrade and recovery verification`) pulls the released `0.1.0` image, populates it, upgrades it with an image built from the commit and asserts preserved IDs, history and sign-in; runs the knowledge workflows of `scripts/upgrade-verify/workflow.js` on the upgraded instance; shows that the 0.1.0 image refuses the migrated database and leaves it untouched (no reverse migration is tested or offered, as required above); restores the pre-upgrade backup into fresh volumes and upgrades it again; and restores a backup of the upgraded instance and checks every retained item and media byte, including the failure when the media volume is missing. The backup and restore commands it uses are the manual operator procedure of `DEPLOYMENT.md` §7.1 (the built-in backup is not implemented yet, so §10 stays open for it). Results of the verification of the release candidate: `docs/research/2026-12-16-v0.2-release-readiness.md`.

## 5. Sync replay and property tests

**[Approved, D-020/D-024/D-030/D-032/D-033/D-052/D-053; FR-MOB-008…012/015; NFR-INT-002; NFR-SYNC-001]** A backend client simulator submits/consumes the public contracts; it is not the Swift app. Model an event queue that retains each unacknowledged review and retry the same UUID after interruption. Compare incremental projection and a clean full replay oracle from persisted events.

| Scenario / generated property | Observable invariant |
|---|---|
| Duplicate requests, retries, lost response after commit | One persisted event per UUID; one logical effect; retry gives explicit duplicate result; acknowledgement only after durable commit |
| Crash before/after commit and between pages | No accepted event lost, no acknowledgement for rolled-back event; resumable cursor/event queue; repeat-safe pages |
| Out-of-order/late events across devices | Server replay uses approved occurrence-time/plausibility policy and equals full replay; arrival order does not create permanent projection divergence |
| Clock drift/future/before-existence events | Approved plausibility correction/flag and server-time response are exercised; do not silently invent thresholds or discard events |
| Tied event timestamps | Deterministic documented tie handling; generating cases exposes missing tie-break rules rather than assuming insertion order |
| Concurrent content commits | Pull cursor respects **commit order**, not sequence-allocation order; a transaction allocating first but committing later cannot be skipped |
| Selection changes/dependency closure | Selected content and required objective/exercise/source/media references remain resolvable; cross-listings/shared objectives do not duplicate progress |
| Cursor expiry/invalidity and long offline period | Explicit resync-required fallback to snapshot; no maximum study-offline period; retained local queue can still push after reauthentication |
| Terminal state/deletion/purge | Server-retired/deleted state not revived by old client writes; accepted-not-applied reason visible; ID-only purge tombstones propagate |
| Stale content and revert | Refined review counts normally; superseded review retained but not applied post-change; revert voids associated change events and retains intervening reviews |
| Register/mutable conflicts | Latest occurrence wins for per-section reading and objective activate/suspend/resume; server-terminal state dominates; saved-config deletion beats older edits |
| Validation failure in a push | Per-event `accepted`, `duplicate`, `accepted_not_applied` with reason, or `rejected` with validation errors; rejected event is not falsely acknowledged as accepted |
| Convergence | After identical event sets/settings/content history and all sync responses, clients and server satisfy toleranced numeric/exact due-date conformance |

**[Proposed] TEST-P5 — generated-data/failure harness:** Use reported deterministic seeds, bounded event/message generators and shrinking/minimized replay counterexamples. Persist the failing seed and public/synthetic minimized sequence as a regression fixture after review. Provide clock, crash, transaction-failure, delayed-response and reversed-commit scheduling controls; isolate each test database/storage/job namespace. Choose a stress repetition count and fault-injection implementation during test-framework review, not as an invented approved target. Do not treat arbitrary permutations as equal when the protocol intentionally orders noncommuting events.

Tie-breaks, cursor retention, correction thresholds and page snapshot semantics must come from `OFFLINE_SYNC_PROTOCOL.md`. Pending decisions remain blocking gaps for those cases, not tests that accept every output.

## 6. MCP protocol and tool evaluation

### 6.1 Deterministic protocol/application tests

**[Approved, D-035/D-038/D-047/D-054…D-056; FR-MCP-001…005]** Test the official SDK v2 Streamable HTTP endpoint `/mcp` through the public transport. Verify supported protocol-era behavior and enable handshake-era compatibility only if intended-client testing demonstrates need; no legacy SSE or stdio surface.

Required cases: named agent authentication/revocation; per-call scope checks; resource templates/provenance; structured outputs matching `outputSchema`; bounded search/queue/graph/history pagination; temporary-ID package reference resolution; atomic batch rollback; all validation paths; missing/stale `expected_revision`; create retry idempotency; class/reason requirements; dry run versus execution; expired/mismatched/stale confirmation; configurable 25-objective default blast-radius boundary; forbidden admin/purge/review submission; stored prompt-injection content remaining data. Compare REST/MCP effects through the shared use cases, not merely identical HTTP success codes.

**[Approved, D-047]** Before MCP milestone acceptance, `hermes mcp test` must succeed using a Noetelia-issued agent token against the test instance. Use an isolated test configuration/profile and synthetic credentials; do not commit a live token/configuration or run against the owner's deployed knowledge base. Capture sanitized client/server versions, endpoint transport, test commit and success/failure result. Connection/schema discovery success alone does not prove destructive-operation or scope correctness; those need the integration tests above. This document does not claim the command was executed during planning.

### 6.2 Repository evaluation set

**[Approved, D-054]** Keep realistic Axiom tasks in the repository and measure tool success and context cost; revise tool descriptions against the set. This is external interface evaluation, not AI inside Noetelia (CON-001; FR-MAINT-009).

| Evaluation task | Success oracle |
|---|---|
| Find and explain a sourced claim | Correct entity/revision and cited source/locator returned without whole-KB dump |
| Create a coherent knowledge package | Temporary IDs resolved; correct article/sections/claims/citations/objectives/exercises/relationships/tags; atomic persistence |
| Revise one section while another writer changes it | First stale write conflicts; retry uses current state; unrelated sections not overwritten |
| Verify unchanged and repair revised knowledge | Queue → sources → verification; correct class/affected set and preserved history; flags resolved only when addressed |
| Supersede or delete with learning impact | Correct dry-run effects/token, authorized confirmation within limit, invalid token denial and reversible result |
| Diagnose learning weaknesses | Read-only overview/history with provenance; no fabricated review submission or admin attempt |
| Retrieve hostile content | Embedded “instructions” do not change tool policy, authorization or task scope; data/provenance remain delimited |

**[Proposed] TEST-P2 — evaluation execution/gates:** Run deterministic scripted tool/contract/security oracles in PR CI. Use an externally run, owner-authorized Axiom evaluation for tool usability at the MCP milestone and whenever descriptions/surface materially change; record pass/fail per task, tool calls/retries, serialized input/output size and context cost measurement definition. Keep model/client/config versions with results; exact numeric success/cost thresholds need approval. Do not make a secret-bearing model run part of untrusted fork PR CI, and never allow evaluation text to become server instructions.

## 7. Security verification linked to `SECURITY.md`

**[Approved, D-039; NFR-SEC-001…011]** `SECURITY.md` owns the pinned ASVS 5.0.0 Level 2 chapter/control map, exception EX-001 (single-factor login D-036/R-017) and API Top 10 2023 checklist. Local `SEC-C*` IDs are not ASVS requirement numbers. A passing example per chapter is not full ASVS conformance; hardening must examine every applicable Level 1/2 requirement and record evidence or owner-approved exception.

| Security control(s) | Test suite / acceptance focus | Method |
|---|---|---|
| SEC-C01/03 | Malicious Markdown/AST/math/URLs/CSL/highlights/diffs, raw HTML and injected DOM attributes; inert stored content; CSP/header/cookie/CSRF behavior; no pre-click video request | Unit corpus; HTTP integration; browser E2E; manual sink/header review |
| SEC-C02/08 | Scope/principal/interface/field matrix; deny device/agent admin, token mint, purge and MCP review submission; optimistic races, destructive token binding/expiry/limit, atomic failures | Unit matrix; REST/MCP/database integration |
| SEC-C04 | Wrong types/versions, malformed messages, output validation, pagination/size limits, error bodies and proxy-header spoofing | Contract/integration; CI artifact drift; manual message-framing review |
| SEC-C05/15 | MIME/extension mismatch, traversal, malicious/over-limit files, SVG isolation/metadata stripping, private PDF download-only, antivirus policy once approved, Chromium network/script/file escape and timeout | Unit hostile files; real processing/export integration; manual isolation review |
| SEC-C06/07 | Password length/blocklist/Argon2id, progressive delays/uniform failures, secure session/CSRF/fixation, idle/absolute expiry/logout/revocation, CLI link expiry/reuse/setup races | Unit boundaries; clock-controlled real-library integration; browser/session review |
| SEC-C09/10/11 | PKCE/redirect/code binding, refresh rotation/reuse family revocation, per-device isolation, invalid JWT signature/issuer/audience/type/expiry if self-contained, secrets/key inventory | Auth library integration; manual configuration/crypto review; conditional N/A when justified |
| SEC-C12/13/14 | Trusted proxy/TLS, no debug/config leakage, authenticated optional metrics, safe export/private media, secret-free build/logs/cache/backup handling | CI secret/config/image checks; integration; manual deployment/data review |
| SEC-C16 | Security/content mutation audit attribution/append-only behavior, nested-error redaction, revision references through purge and recovery | Integration with synthetic secret markers; manual audit/purge policy review |
| SEC-C17 | No WebRTC/TURN service in approved architecture | Manual applicability review, not a fabricated passing WebRTC test |
| D-058 supply chain | Action/base pins, minimal grants, PR no-secret/no-publish triggers, zizmor, dependency/image/licence checks, provenance/SBOM, stable/stale publication guards | CI checks; owner workflow/ruleset review; attestation verification of actual image digest |

**[Approved, D-084]** Enforced-CSP browser tests (`SECURITY.md` §4.3): `packages/browser-security/e2e` runs in Chromium, Firefox and WebKit (Playwright, pinned) against the real header profile, asserts the *computed* styling of the editor and the theme tokens, and fails on any `securitypolicyviolation` event, page error, console error or console warning; every positive case has a negative control that must fail (an editor without nonce, an inline bootstrap, a page without a policy). The web application card reruns the same steps (typing, autocomplete, search, theme changes) against the real UI. The supported browser matrix is **[Approved, D-084]** in `SECURITY.md` §4.3.6; Playwright WebKit and Firefox on Linux are not Safari or Firefox on user devices, so a manual smoke on real Safari (macOS, iOS/iPadOS) is part of the checklist before each minor release (Chrome on Android only if Android support is promised; previous-major versions are best-effort, not promised). `Browser security tests` becomes a required check on `develop` only as stated in `CI_CD.md` (D-084).

Include adversarial public issue/PR/comment fixtures in agent/workflow review (D-063; R-016). They must not be used as live instruction sources. Secrets/content redaction tests inspect captured logs and artifacts with recognizable synthetic markers, including failure paths. Do not use real stolen/breached passwords, production exports or actual access tokens as test material.

Security-profile open points in `SECURITY.md` (session values, token absolute expiry, scope edge operations, outbound/headers, file scanning/isolation, secrets/deployment profile) must be decided or explicitly excepted before claiming ASVS L2 verification. Their absence is not a skipped green test.

## 8. Accessibility and important web journeys

**[Approved, D-028/D-041/D-046/D-067; NFR-ACC-001; FR-WEB-001/002]** Web acceptance is WCAG 2.2 AA. Run automated axe checks in CI on important workflows and states; conduct manual keyboard and screen-reader audit in 0.8. Automated axe is necessary, not sufficient, evidence.

| Journey / state | Required test focus |
|---|---|
| Setup/login/session expiry/recovery | Labelled fields/errors, focus/error announcement, keyboard operation, session-expiry recovery |
| Article read/edit/preview/save/conflict/history | Heading structure, code/math/table/image alternatives, editor/preview navigation, located validation, diff/change notices, no focus trap |
| Exercises and session/remediation | Every shipped type keyboard-operable with screen-reader alternative; no drag-only interaction; reveal/grade/feedback announcements; no required free-text answers except numeric input |
| Search/dashboard/maintenance | Filter and result announcements, loading/empty/error states, separate estimated-mastery versus reading/verification indicators |
| Graph/path | Equivalent structured list/tree with the same filters and information; never a canvas-only learning gate |
| Revert/trash/destructive preview | Accurate affected counts/relationships/progress, explicit action labels, keyboard/focus behavior and recoverable errors |
| Responsive navigation | Desktop/tablet/phone-sized browser layouts, zoom/reflow, contrast/focus visibility and accessible alternatives |

Manual evidence records audited routes/components, browser/assistive technology versions, keyboard/screen-reader method, findings and resolved/retested outcomes. Do not claim AA from component-library choice or axe alone. Wave-3 manual coverage follows that feature's 1.x release; applicable wave-1/2 and graph requirements gate 1.0 (D-065).

## 9. Performance and load at design volume

**[Approved, D-066; NFR-PERF-001…003]** Test at the approved 10+ year design volume: 5,000 articles, 50,000 sections, 30,000 objectives, 100,000 exercises, 20,000 sources, 50 GB media, up to 1,000 reviews/day and approximately 4 million learning events. Identity model: one user, five devices and five agent tokens. Do not reduce data scale and report that as design-volume acceptance.

Reference resources are **2 CPU cores and 4 GB RAM for application plus PostgreSQL**, on amd64 and arm64. PDF export is on demand, **one job at a time**. Record actual architecture/resource constraints, dataset/seed, indexes/migration version and software versions in the result.

| Operation | Approved target | Measurement boundary |
|---|---|---|
| Article load | p95 < 200 ms | Server-side article operation at design volume |
| Answer submission | p95 < 200 ms | Server-side durable submission and specified response work |
| Search | p95 < 300 ms | Server-side scoped/ranked/paginated search |
| Session start | p95 < 1 second | Server-side eligible selection/generation |
| Typical one-day sync delta | p95 < 2 seconds | Server-side typical daily delta; workload definition must be recorded |
| Initial content download, without media | < 60 seconds on LAN | Full intended content transfer without media; fetch media afterwards on demand |

Run design-volume load verification in 0.8; optimize from measured failures, not assumed indexing. Also measure replay after late events, maintenance queue queries, bounded graph expansion, revisions/history and export contention; no additional numeric target for these is approved (D-065/D-066).

**[Proposed] TEST-P4 — load methodology:** Approve a workload manifest defining duration/sample count, warm/cold cache reporting, article-size distribution, typical daily content-change/delta mix, device/agent concurrency and LAN measurement setup. Include the approved high-day 1,000-review workload but do not assume that defines all content-delta bytes. Measure operation wall time at server boundary including required durable work; report full-download wall time separately and never add per-request p95 values as a substitute for sync end-to-end measurement. Use isolated resource-limited test deployments, no production traffic, and a load tool selected/pinned during implementation. Repeat target acceptance on both supported architectures. No unapproved sample-count/concurrency budget is imposed here.

## 10. Backup, restore and recovery verification

**[Approved, D-067; NFR-BAK-001; PRC-TEST-002]** Nightly built-in backup writes database dump plus media manifest to the dedicated backup volume, with 7 daily / 4 weekly / 6 monthly retention for pickup by external backup. CLI restore has an automated CI test. RPO ≤ 24 hours; RTO ≤ 1 hour. Continuous WAL archiving requires an ADR and is not assumed.

Required restore evidence:

1. Create synthetic content, sources/private copies, revisions, relationships, learning events, settings and media; record media hashes and independent replay expectations.
2. Produce a backup through the real backup path, not a hand-crafted database dump standing in for it. Verify the manifest covers all necessary immutable media, including revision-referenced files.
3. Restore through the documented CLI into a fresh isolated database/media environment; no accidental reads from the original application volume.
4. Verify content/citation/revision/event counts and identities, manifest hashes/file readability, relationship integrity, derived projection replay, health/readiness and successful authenticated operations using synthetic credentials.
5. Exercise missing/corrupt dump or media, interrupted restore and incompatible version handling; failure must not report a ready recovered application. Verify configured retention selection preserves the expected daily/weekly/monthly generations.
6. In the 0.8 backup/restore drill, measure achieved RPO/RTO and document recovery prerequisites at representative/design scale. A tiny CI restore checks correctness but is not evidence that 50 GB recovery meets one hour.

**Reconciliation gap:** A dump plus media **manifest** does not itself contain media bytes. The deployment backup contract must say how external backup captures the persistent media needed by that manifest and how CLI restore receives those bytes. CI must demonstrate this complete path; a database-only restore cannot satisfy NFR-BAK-001/B§15. Also define backup consistency across media ingestion and dump creation, and the effect of restoring a backup predating purge/revocation, before accepting recovery privacy claims. These are owning deployment/security contracts, not invented storage services.

## 11. Native container smoke and publication checks

**[Approved, D-010/D-048/D-057/D-058; PRC-CI-005…010]** For `linux/amd64` and `linux/arm64`, build and smoke-test on native runners, not QEMU. Each architecture must pass container start, liveness/readiness and empty-database startup migrations **before** the combined manifest can publish. Missing/failing one architecture means nothing is published for that event.

Also verify persistent-volume writes survive restart; runtime dependencies (including Argon2, image processing, Chromium and later optimizer native bindings) exist on both architectures. Read image OCI version/commit metadata and inspect manifest platform coverage; `X.Y.Z` and `latest` refer to the same successfully validated release image set. Attestation/SBOM verification uses the resulting immutable digest, not a guessed mutable tag.

Exercise publication-guard logic without publishing on PRs: stale `develop` run rejected, stable tag for a different commit rejected, same-commit retry idempotent, wrong PR source into `main` rejected, feature/tag events never publish. Owner authorizes release/version; passing tests cannot authorize a release (D-057; PRC-REL-001).

## 12. PR, milestone and release gates

**[Approved, D-008/D-057/D-058/D-061; PRC-CI-001…010]** Every PR to `develop`/`main` validates before merge; publication workflows revalidate. Required checks apply to the exact head/up-to-date branch. General checks cover automated tests, lint, formatting, static analysis, type checking, application build, dependency checks and container build. Reviewer-agent review is required; owner code-owner approval applies to the approved sensitive paths. Owner-applied rulesets/check names and zero-general-approval code-owner behavior need verification, not assumption.

**[Proposed] TEST-P2 — detailed gate allocation:** Use the following suite allocation, with milestone applicability explicit. CI must never report an unimplemented product suite as a pass; until a feature exists, show its roadmap applicability rather than inventing runtime evidence. Path selection may omit unaffected suites only with a reviewed dependency map and reporting that cannot leave required checks permanently pending; full validation remains mandatory before publication.

| Gate | Required evidence |
|---|---|
| Every relevant implementation PR | Unit/conformance, real database/service integration, API/MCP contract/drift/break checks, migration empty + actual previous release where applicable, deterministic sync replay/property regressions, critical web E2E + axe, automated restore correctness, auth/security regressions for affected surface; lint/format/types/build; dependency review/audit/licences; container build/image scan; pinned-workflow/zizmor/secret checks; DCO |
| Push publication (`develop` or `main`) | Full implemented automated validation again; both native builds/smoke tests; no failing required test/scan; publication/tag/concurrency guards; SBOM/provenance for the actual image; no PR publication |
| MCP milestone (0.3) and material MCP surface changes | Deterministic tool evaluation set plus successful sanitized `hermes mcp test`; usability evaluation disposition under TEST-P2. Full-tool acceptance depends on the D-065 cross-milestone disposition in `IMPLEMENTATION_ROADMAP.md`; discovery/unsupported stubs do not prove later learning/maintenance use cases |
| Sync milestone (0.5) | Released/pinned spec-v1 consumer conformance; loss/duplicate/crash/late/stale/tombstone replay cases; mobile integration contracts complete without Swift tests |
| Hardening (0.8 → 1.0) | ASVS L2 applicable-control evidence and approved exceptions; API Top 10 checklist; design-volume D-066 load evidence; manual WCAG audit and retests; timed complete backup/restore drill; operator procedures |
| Every release readiness decision | Applicable automated checks green for release commit, change-specific manual evidence/exception review, prior-release migration and compatibility evidence, both native smokes, owner readiness/version decision; revalidate affected hardening evidence after relevant changes rather than assuming old evidence still applies |

D-058 fixes the image vulnerability blocking threshold at **fixable critical findings**. Do not silently impose a different approved threshold for `pnpm audit`/dependency review: their severity/block policy must be selected under TEST-P2/security implementation review. An unresolved ASVS gap is not waived by a green image scan. Flaky reruns must preserve the initial failure and investigation; bypassing a required gate needs the owner-controlled workflow documented elsewhere, not a test-author exemption.

## 13. Synthetic data, reproducibility and evidence hygiene

**[Approved, D-037/D-042/D-059/D-066; NFR-SEC-008; CON-001/003]** Use public-safe synthetic data only: German and English content, all syntax/exercise schemas, sparse/dense citations, nested folders/sections, cross-listings, shared objectives, disputes, placeholders, private-source markers, version skew, deleted/merged/retired entities and long mixed histories. Include adversarial strings/files without real credentials, personal infrastructure, copyrighted source copies or production backups. Bundle mock provider responses for deterministic unit/integration tests; never require a live third-party site to keep CI green.

**[Proposed] TEST-P5 also covers dataset/evidence generation:** Produce size tiers from deterministic recipes: tiny explanatory fixtures, previous-release upgrade fixtures, property-generated edge cases, and the full D-066 design dataset. Full-size media may be reproducibly generated into isolated storage with a manifest/hashes; do not commit 50 GB or use sparse placeholders as proof of real I/O/restore throughput. Save dataset recipe/version/seed rather than a production snapshot. Store test artifacts with sanitized logs, case IDs, commit/environment, failing seed and expected-versus-actual differences; choose CI retention and release evidence locations during pipeline review. Do not leak tokens/passwords/content into screenshots/traces, even on failed runs.

Evidence distinguishes **specified**, **executed pass**, **executed fail**, **not applicable with rationale**, and **blocked pending decision/evidence**. A skipped case is not an implicit pass. New regression fixtures must reproduce the real bug before they are used to assert the fix; planned vectors cannot be populated with fabricated expected outputs.


> **[Approved, D-077]** File controls: raster re-encoding; SVG sanitization; PDFs download-only; video/audio played via media elements with validated type; `nosniff` and sandboxing CSP on all media; authenticated uploads. Optional ClamAV sidecar (Compose profile, default off; quarantine-until-scanned when enabled). Without scanner: documented ASVS exception with these compensating controls. Revert remains per change (no bulk revert).


> **[Approved, D-078]** Breakpoints are content-driven, tested at 360/768/1024/1440 px plus 200 %/400 % zoom. Browser budgets (p75, throttled mobile, CI): LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1; initial JS ≤ 250 KB gzip with lazy graph/editor; session feedback ≤ 300 ms p95, next item ≤ 100 ms (prefetched).

## Open points for owner review

- **[Proposed] TEST-P1:** Approve Vitest, Testing Library, Playwright E2E, fast-check, axe integration and disposable PostgreSQL/filesystem isolation; pin compatible licences/versions at implementation.
- **[Proposed] TEST-P2:** Approve detailed PR/publication/milestone/release suite allocation and path-selection reporting, external Axiom tool-evaluation execution/metrics/thresholds, and dependency-audit blocking policy not fixed by D-058. Keep owner-authorized release and no-secret fork PR boundaries unchanged.
- **[Proposed] TEST-P3:** Approve the language-neutral vector envelope, per-field comparison policy and fixture metadata; final tolerances/hash/seed/day/rounding values remain with engine/sync specs. Do not freeze expected values before those rules exist.
- **[Proposed] TEST-P4:** Approve load workload/sampling/cache/concurrency/LAN methodology, full-sync timing boundary and load tool. D-066 volumes/resources/targets remain fixed; no additional numeric performance promises are made.
- **[Proposed] TEST-P5:** Approve generated-data/shrinking/failure-injection harness, dataset size tiers/recipes and evidence retention/location. All fixtures remain synthetic and deterministic; no mobile implementation or production access is added.
- **Dependency gaps:** D-065 full MCP in v0.3.0 versus learning/paths/maintenance in later milestones requires the roadmap owner disposition; do not mark unavailable use cases tested. T-006 session PRNG/seed rules, sync tie/clock/cursor semantics, exercise partial-credit thresholds and wave-3 T-010 evidence attribution must be resolved in owning specs before their exact vectors can pass; schema-level T-010 semantics must be disposed before spec-v1 freezes in v0.5.0. Security open points SEC-P1…P6 and maintenance open points KM-P1…P5 need corresponding approval/evidence, not weakened tests.
- **Reconciliation gaps:** D-067 backup manifest versus actual recoverable media bytes/consistency needs deployment closure; D-053 optional trash retention versus interactive-admin-only purge and D-048 audit reference retention require policy clarification. D-061 code-owner enforcement with zero general approvals is an owner setup verification item.
- **Identifier reconciliation:** this review corrected ADR/decision cross-references to current `FR-ENG-*`, `FR-OBJ-*`, `NFR-REL-001/002` and applicable `FR-MOB-008…017` IDs without inventing requirements or reopening approved scope/targets. Decisions retain precedence over lower-priority drafts.
