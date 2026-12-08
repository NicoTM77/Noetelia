# Requirements traceability

> **Status:** Draft. Brief and requirement-family coverage below maps to the drafted owning
> designs, planned verification and D-065 milestones. These are not test execution results or
> approved detailed designs. Remaining specification/owner gaps stay explicit; implementation
> and implementation-task creation still require separate owner authorization.

## 1. Brief → requirements → owning specification

| Brief | Topic | Requirements / constraints | Owning spec | Decision baseline / remaining detail |
|---|---|---|---|---|
| B§1.1 | Existing environment | CON-008 | PROJECT_MANAGEMENT | D-002/D-005…D-011; owner settings pending in GIT_WORKFLOW §5–6 |
| B§1.2 | Project scope, mobile boundary | CON-003, PROJECT_SCOPE §1–2 | PROJECT_SCOPE | Contracts, not mobile code |
| B§1.3 | Working principles | CON-012, docs/README §1 | docs/README | Planning only; no task creation |
| B§2 | Vision, philosophy | P1–P8 | PROJECT_VISION | Qualitative success proposals remain proposals |
| B§3.1 | Web application | FR-WEB-001/002 | UX_REQUIREMENTS | D-019/D-041; detailed UX proposals remain open |
| B§3.2 | REST API | FR-API-001…003 | API_SPECIFICATION | D-057/D-059; exact endpoint/wire contracts pending |
| B§3.3 | MCP server | FR-MCP-001 | MCP_SPECIFICATION | D-047/D-054…D-056 |
| B§4 | Strict AI separation | CON-001/002 | PROJECT_SCOPE | D-026 clarifies local user-triggered numerical fitting only |
| B§5.1 | Articles, sections, media, editing | FR-KB-001…010 | KNOWLEDGE_MANAGEMENT | D-012/D-013/D-016/D-019; dialect/AST details pending |
| B§5.2 | Sources/provenance | FR-SRC-001…009 | SOURCE_PROVENANCE | D-014/D-015/D-045 |
| B§5.3 | Organization | FR-ORG-001…007 | KNOWLEDGE_MANAGEMENT | D-017/D-018 |
| B§5.4 | Bounded graph | FR-GRAPH-001…007 | KNOWLEDGE_MANAGEMENT, UX_REQUIREMENTS | D-046; graph/list UI details remain proposed |
| B§5.5 | Learning paths | FR-PATH-001…006 | KNOWLEDGE_MANAGEMENT, LEARNING_ENGINE | D-031 |
| B§6.1–6.2 | Objectives/importance | FR-OBJ-001…008 | LEARNING_ENGINE | D-021/D-023/D-027 |
| B§6.3 | Exercise types | FR-EX-001, FR-EX-010…022 | EXERCISE_ENGINE | D-028/D-065; all schemas early, wave 3 runtime after 1.0; T-010 open |
| B§6.4 | Evaluation/remediation | FR-EVAL-001…005, FR-EX-030 | EXERCISE_ENGINE | D-022; per-type partial scoring/thresholds pending |
| B§6.5 | Varied representations | FR-EX-040…043 | EXERCISE_ENGINE, LEARNING_ENGINE | D-021/D-029; exact generator/seed rules pending |
| B§7.1–7.2 | Scheduling/mastery | FR-ENG-001…006 | LEARNING_ENGINE | D-020…D-023/D-027; scheduler constants and evidence windows pending |
| B§7.3 | Lifecycle | FR-LIFE-001…006 | LEARNING_ENGINE | D-024 |
| B§7.4 | Sessions | FR-SES-001…010 | LEARNING_ENGINE | D-025; T-006 exact reproducible randomization still open |
| B§7.5 | Remediation | FR-REM-001 | LEARNING_ENGINE, UX_REQUIREMENTS | D-031 |
| B§8 | Dashboard | FR-DASH-001…004 | UX_REQUIREMENTS, LEARNING_ENGINE | D-027; exact evidence windows/display details pending |
| B§9.1 | Volatility | FR-MAINT-001…006 | KNOWLEDGE_MAINTENANCE | D-050; interval/date arithmetic and queue factors pending |
| B§9.2 | Revisions/material changes | FR-REV-001…006 | KNOWLEDGE_MAINTENANCE, DATA_MODEL | D-030/D-051…D-053; restore/unmerge/audit-purge details pending |
| B§9.3 | External maintenance | FR-MAINT-007…010, CON-010 | KNOWLEDGE_MAINTENANCE, MCP_SPECIFICATION | D-033 adds feedback (FR-MAINT-010); D-050/D-051; no embedded workflow |
| B§10 | Axiom/MCP | FR-MCP-002…005, CON-010 | MCP_SPECIFICATION | D-054…D-056; per-tool schemas, limits and evaluation corpus pending |
| B§10.1 | User-led acquisition | CON-010, FR-MCP-005 | PROJECT_SCOPE | Agent configuration governs autonomy, D-038/D-055 enforce security |
| B§11 | Search | FR-SRCH-001…005 | KNOWLEDGE_MANAGEMENT, API_SPECIFICATION | D-043/D-067 |
| B§12 | Mobile obligations | CON-003, FR-MOB-001…017 | MOBILE_INTEGRATION_REQUIREMENTS, OFFLINE_SYNC_PROTOCOL | D-032…D-034/D-059; M1–M12 index separates prose from artifacts |
| B§13 | Authentication/security | FR-AUTH-001…008, NFR-SEC-001…011, CON-005/011 | SECURITY | D-034…D-039; local first, OIDC after 1.0; ASVS profile details pending |
| B§14 | Deployment/recovery | CON-004, NFR-DEP-001…006, NFR-BAK-001 | DEPLOYMENT | D-009/D-010/D-016/D-042/D-048/D-067 |
| B§15 | Export | FR-EXP-001…006 | KNOWLEDGE_MANAGEMENT | D-044/D-045; exact export limits/isolation pending |
| B§16 | Technology | NFR-MAINT-001…003 | TECHNOLOGY_EVALUATION, ARCHITECTURE | D-040…D-049; queue/auth/media/parser library details remain open |
| B§17 | API/data architecture | FR-API-004…006, NFR-INT-* | DOMAIN_MODEL, DATA_MODEL, API_SPECIFICATION | D-037/D-040/D-042/D-059 |
| B§18 | Quality | NFR-* | NON_FUNCTIONAL_REQUIREMENTS | D-039/D-066/D-067; detailed proposed verification in TESTING_STRATEGY |
| B§18.1 | Tests | PRC-TEST-001/002 | TESTING_STRATEGY | Planned coverage, not executed tests |
| B§18.2 | CI | PRC-CI-001…004 | CI_CD | D-008/D-058; check names configured after skeleton reports them |
| B§19 | Git | CON-007, PRC-GIT-001…005 | GIT_WORKFLOW | D-057/D-061; pending owner settings, naming/cleanup/template choices |
| B§20 | Publication | CON-006, PRC-CI-005…010 | CI_CD | D-009/D-010/D-057/D-058; public images, two native architectures |
| B§21 | Release | PRC-REL-001…004 | RELEASE_MANAGEMENT | D-057/D-058; automated back-merge identity/trigger details pending |
| B§22 | Project management | PRC-PM-001…004 | PROJECT_MANAGEMENT, IMPLEMENTATION_ROADMAP | D-002/D-060…D-064; board only after approval |
| B§23 | Documentation | NFR-DOC-001…003 | docs/README | Authority order and draft status preserved |
| B§24–25 | Planning | CON-012 | OPEN_QUESTIONS | D-065 scope is not implementation authorization |

## 2. Requirement → test → release

The selectors below cover catalogued requirements only (`*` = every existing ID in that
family, not permission to invent IDs). Owning designs are listed in §1 and `docs/README.md`.
**Verification** references the planned sections of [TESTING_STRATEGY.md](TESTING_STRATEGY.md),
not existing test files or passed runs. **Release** uses D-065's approved milestone allocation;
cross-cutting controls apply from first relevant implementation, with complete hardening
verification at v0.8.0 before owner-authorized v1.0.0. No row authorizes implementation.

| Requirement selector | Planned verification / observable coverage | Release allocation / remaining boundary |
|---|---|---|
| `FR-KB-*` | §1/2/4/8: parser/AST fixtures, stable section IDs, concurrent editing, rendering, revision and accessible authoring flows | v0.1 parser/contracts; v0.2 knowledge UI/content |
| `FR-SRC-*` | §1/4/6/8: multi-source locators, quote/paraphrase/synthesis, conflicts and provenance retrieval; content/private-copy integrity | v0.2; export consumers v0.7 |
| `FR-ORG-*` | §1/4/8: folder descendants/cross-listing deduplication, tag inheritance, relationship integrity and cycle errors | v0.2 |
| `FR-GRAPH-*` | §8/9: bounded expansion/filtering/navigation, mastery styling and equivalent list/tree; graph load | v0.6 |
| `FR-PATH-*` | §1/2/8: prerequisite cycle/gap/satisfaction/order rules, path progress and MCP creation | v0.6; early MCP dependence needs owner disposition (§3) |
| `FR-OBJ-*` | §2/4: one state per objective, multiple links/representations, importance vs. difficulty, replayed evidence | v0.4 core; v0.6 insights; early MCP dependency (§3) |
| `FR-EX-*` | §2/8: all eleven type contracts, seeded generators, evidence dimensions, deterministic scoring, explanations and keyboard alternatives | All eleven schemas v0.4; wave 1 v0.4; wave 2 v0.6; FR-EX-017/020 runtime 1.x immediately after 1.0 |
| `FR-EVAL-*` | §2/8: numerical boundaries/units/tolerances, non-typing interactions, grade mapping and exact vector results | v0.4 wave 1; v0.6 wave 2; wave 3 in 1.x |
| `FR-ENG-*` | §2/4/5: pinned FSRS-6, event replay, dimension-sensitive grade mapping, parameters/policy versions, honest mastery estimates | v0.4 core/vectors; v0.6 mastery; optimizer after 1.0 |
| `FR-LIFE-*` | §2/5/8: dormant/active/suspended/retired, explicit completion, multi-link OR activation, no implicit deactivation | v0.4; sync v0.5 |
| `FR-SES-*` | §2/8/9: scope/eligibility/limits, omitted-objective eligibility, deterministic order and practice-only effects | v0.4; T-006 exact PRNG/policy still open |
| `FR-REM-*` | §2/8: failed-answer route to answer, explanation, stable content, sources and prerequisites | v0.4 core; v0.6 path/graph depth |
| `FR-DASH-*` | §2/8/9: coverage vs. retention, unassessed evidence, mastery/at-risk, filters and no prohibited gamification | v0.6 |
| `FR-MAINT-*` | §4/5/6/8: verification inheritance/outcomes/queue, offline feedback delivery and attributed resolution; no AI workflows | v0.7; feedback wire contract before v0.5 freeze; MCP sequencing gap (§3) |
| `FR-REV-*` | §4/5/8: snapshots, attribution, editorial/refined/superseded, revert/void, intervening reviews, trash/restore/merge | v0.2 revisions/trash; v0.7 material-change workflow; write-integrity foundations must precede callers |
| `FR-SRCH-*` | §1/3/8/9: German/English full-text/filters, AST-derived search text, scope parity and local-search contract | v0.2 server; v0.5 mobile contracts |
| `FR-EXP-*` | §1/7/8: portable Markdown/media, PDF article/flashcard/worksheet/path, no external fetch/script/private-copy leakage | v0.7 |
| `FR-WEB-*` | §1/8: complete core workflows without agents; accessible responsive error/conflict/loading states | Cumulative v0.2…v0.7; audit v0.8 |
| `FR-API-*` | §3/5/7: generated OpenAPI drift/break detection, auth/error/conflict semantics, independent offline consumer | Foundation plus feature endpoints; v1 freeze v0.5; later feature contracts need advance definition (§3) |
| `FR-MCP-*` | §6/7: Hermes interoperability, shared integrity/scopes, atomic/idempotent batches, confirmation/revision safety, provenance, evaluation tasks | v0.3 full surface per D-065; later-capability acceptance conflict unresolved (§3); MCP OAuth 1.x |
| `FR-MOB-*` | §2/3/5: independent render/evaluate/schedule/session vectors; retries/reordering/skew/obsolete versions; durable ack; unbounded offline resync | v0.4 learning/schema foundations; v0.5 sync/spec-v1 freeze; later semantics need advance contracts |
| `FR-AUTH-*` | §7/8: local setup/recovery/password/session controls, PKCE/refresh/revocation, principals/scopes and negative cross-interface cases | v0.1 local; v0.3 agent; v0.5 devices; FR-AUTH-001 OIDC 1.x |
| `NFR-MAINT-*` | §1/3/12: dependency/licence checks, architecture import boundaries and ADR-linked review | v0.1 onward, all releases |
| `NFR-EXT-*` | §2/3/4: versioned documents/types, old-major preservation and breaking-change checks | v0.1 contracts onward; v0.5 freeze |
| `NFR-INT-*` | §4/5/7: real database constraints/transactions, UUID idempotency, concurrency conflicts, interface parity | v0.1 foundations onward, before each dependent feature |
| `NFR-REL-*` | §5/11: interruption/restart/retry recovery; real health/readiness and migrations | v0.1 health; v0.5 sync; per-release smoke |
| `NFR-SEC-*` | §7/12 plus SECURITY control map: ASVS 5.0.0 L2 applicability, auth/scopes, hostile content/media, redaction, supply chain and proxy trust | From first relevant feature; v0.8 complete verification; D-036/D-039 exception remains explicit |
| `NFR-ACC-*` | §8: axe in CI, keyboard/screen-reader alternatives, WCAG 2.2 AA manual audit | Each web feature; v0.8 manual audit |
| `NFR-UX-*` | §8: responsive desktop/tablet/phone-sized flows and accessible failure/feedback handling | Each web feature; v0.8 audit |
| `NFR-PERF-*` | §9: D-066 design-volume load, p95 article/answer/search/session/sync targets on reference hardware | v0.8, no performance claim before execution |
| `NFR-SYNC-*` | §5: duplicate/reordered/interrupted pushes/pulls and long-offline snapshot fallback without event loss | v0.5 |
| `NFR-CONS-*` | §2/5: versioned vectors, stated intermediate tolerances and exact due dates/ordered outputs | v0.4 learning; v0.5 sync; before later contracts freeze |
| `NFR-TRACE-*` | §1/4/6/8: supported spans resolve to sources; missing provenance is visibly uncovered | v0.2 knowledge; v0.3 MCP; v0.7 export |
| `NFR-DEP-*` | §4/10/11: Compose/persistence/proxy/private-network operation, native architectures, safe migrations | v0.1 foundation; each release; operator verification v0.8 |
| `NFR-BAK-*` | §10: actual database/media restore, nightly/retention policy, D-067 RPO/RTO and integrity | Recovery design from foundation; v0.8 drill before 1.0 |
| `NFR-UPG-*` | §4/10/11: empty/previous-release migrations, tested supported upgrades and pre-upgrade recovery | From first upgradeable release; each supported upgrade |
| `NFR-OBS-*` | §7/11: pino JSON/request IDs/redaction, live/ready, optional authenticated metrics with no telemetry | v0.1 foundation; ongoing |
| `NFR-DOC-*` | §12/13: requirement-linked evidence, current owning documents, reproducible public-safe records | Every PR/release; this planning coverage is not product acceptance |
| `PRC-TEST-*` | §1…13: task acceptance and all required unit/integration/contract/E2E/recovery categories | Every implementation task; no tests executed in this Markdown pass |
| `PRC-CI-*` | §3/11/12: PR gates, nonpublishing PRs/tags, both native builds, failure/stale/tag guards, scans/attestations | v0.1 pipelines; owner checks/settings prerequisites (§3) |
| `PRC-GIT-*` | §12: branch/source/review/merge strategy, isolated worktrees and exact-head checks | Before implementation; owner ruleset verification still pending |
| `PRC-REL-*` | §11/12: explicit owner readiness/version, consistent package/tag/image/release, retry/hotfix/back-merge | v0.1 release path and every release; S-05 identity/trigger gap (§3) |
| `PRC-PM-*` | §12/13: card/Issue/PR requirement links, milestones, review/merged-CI completion and authorization boundary | Board/cards only after explicit owner approval; every task thereafter |

## 3. Coverage limits and unresolved gaps

- **No execution evidence:** prose drafts exist, but generated schemas/OpenAPI, vector payloads,
  test cases, CI check names and product results are not supplied by this planning pass.
  Task-level acceptance/evidence IDs must extend this family-level index after authorization.
- **No hidden scope cut:** D-065 governs releases; the v0.3 full-MCP versus later feature
  delivery and v0.5 freeze versus later feature semantics need owner disposition in
  `IMPLEMENTATION_ROADMAP.md`. T-010 is a 1.x runtime issue but can block early schema freeze.
  Revision/classification safeguards must exist before dependent writes, not wait for v0.7 UX.
- **Determinism is not fully specified:** T-006; engine constants/rounding/day/timezone/hash,
  urgency/evidence windows, per-type scoring and seed rules remain in the engine drafts.
  Sync selection/cursor/time/correction/merge routing and exact schemas remain open.
- **Owner settings:** `GIT_WORKFLOW.md` §5–6 retains S-01…S-14, including phased check setup,
  D-061 code-owner enforcement/fallback, S-05 automated-PR identity/trigger policy and S-14
  observation-versus-checklist verification. Planning PR review in Kanban versus no board yet
  is unresolved. Approved targets are not proof of applied settings.
- **Security/data/recovery details:** see the open sections of `SECURITY.md`, `DATA_MODEL.md`,
  `KNOWLEDGE_MAINTENANCE.md`, `DEPLOYMENT.md` and `TESTING_STRATEGY.md`; in particular audit
  revision references versus purge, optional trash retention versus owner-only purge, exact
  scopes/lifetimes/limits, backup/media recovery, and ASVS evidence are not silently waived.
- **Identifier reconciliation:** this review corrected decision/ADR cross-references to existing
  `FR-OBJ-*`, `FR-ENG-*`, applicable `FR-MOB-001…017`, `NFR-OBS-*` and
  `NFR-REL-001/002`/`NFR-INT-*` IDs. No requirement IDs were renamed or invented and no
  owner decision was amended by those cross-reference corrections. Remaining owner review is
  consolidated in [BASELINE_REVIEW.md](BASELINE_REVIEW.md).
