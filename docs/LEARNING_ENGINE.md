# Learning engine

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Scheduler (algorithm, parameters, versions), evidence model and mastery dimensions, lifecycle/activation, sessions, remediation data, prerequisite logic, statistics; language-independent specification.

**Requirements in scope:** FR-OBJ-*, FR-ENG-*, FR-LIFE-*, FR-SES-*, FR-REM-*, FR-PATH-004/005, FR-MOB-014/015; NFR-CONS-001.

**Approved inputs:** D-020…D-027, D-030…D-032, D-051; ADR-0002. Native SwiftUI is a separate project; this document specifies equivalent client contracts only (CON-003).

## 1. Invariants and authority

- A learning objective owns exactly one scheduling state, representing unaided recall. Exercise representations contribute evidence to that state; per-dimension and per-representation statistics remain separately visible. **[Approved, D-021]** (FR-OBJ-001…004, FR-ENG-004)
- The append-only review/event history is authoritative. Scheduler state, mastery, forecasts, evidence summaries and aggregates are derived projections, reproducible by replay. Server replay is authoritative after synchronization; clients implement the same contract offline. **[Approved, D-020, D-032]** (FR-MOB-008/014/015, NFR-INT-002, NFR-CONS-001)
- Store event identity, objective/exercise/content revision identifiers, occurrence and receipt timestamps, evidence dimension, outcome, guessed flag, response time, scheduling participation, model/parameter/policy versions, and generator version when applicable. Retain raw learning events indefinitely except owner-authorized purge. **[Approved, D-020, D-029, D-033, D-052, D-067]**
- Session generation, evaluation, scheduling and replay must be deterministic for the same versioned inputs. Normative machine-readable schemas and golden vectors belong in `spec/` per D-059. Intermediate floating-point scheduler values use vector-defined tolerances; rounded intervals and due dates compare exactly (ADR-0002).

## 2. Scheduler and policy

Use FSRS-6, pinned to the specified 21-weight model with explicit default weights; never rely on a library default model or unrecorded parameters. FSRS is unchanged by Noetelia policy. **[Approved, D-020/ADR-0002]** (FR-ENG-001…006). **[Proposed]** Use `ts-fsrs` with FSRS-6 explicitly selected; the adapter/library pin and exact 21-weight parameter artifact still need review. The independent Swift port must match Noetelia vectors; this is a backend contract, not mobile implementation scope (CON-003).

The Noetelia policy version explicitly governs learning/relearning steps, elapsed-time/day-boundary and timezone conventions, interval rounding, maximum interval, deterministic interval spread, state initialization/reset and grade mapping. Pin all policy parameters in synchronized settings and include their versions in event/projection provenance. Do not substitute library fuzz or implicit defaults. **[Approved, D-020, D-023]** Detailed constants not stated in decisions are **[Proposed]**; see owner review.

Importance determines configurable target retention defaults: *must remember* 0.93, *should remember* 0.90, *nice to know* 0.85. Global maximum interval defaults to three years and is configurable. No per-objective target override. Changes to targets or max interval cause immediate projection replay. **[Approved, D-023]** (FR-OBJ-005…008, FR-ENG-003, FR-SES-004)

Deterministic due-date spread uses a hash of stable identifiers, bit-exactly specified in vectors, rather than random fuzz. **[Approved, D-020/ADR-0002]** The exact hash input encoding and interval-spread mapping remain **[Proposed]**.

### 2.1 Grading and evidence

Representations declare evidence dimension (`recognition`, `recall`, `application`); each type has a default and may be overridden only within its type's allowed dimensions. Recognition-only success cannot sustain an objective indefinitely: selection is stage-dependent, favoring recognition for new/weak objectives and recall/application for established objectives. **[Approved, D-021]** (FR-ENG-004, FR-EX-040/042)

Self-assessment anchors: **Again** = not recalled/wrong; **Hard** = partial or great effort; **Good** = correct recall; **Easy** = immediate and certain. Optional two-button setting maps Again/Good. Auto-grading never yields Easy. **[Approved, D-022]**

| Dimension | Fully correct | Partial/close | Wrong |
|---|---|---|---|
| Recognition | Hard | Again | Again |
| Recall (numeric input or option-free slider) | Good | Hard (second, wider tolerance) | Again |
| Application | Good | Hard when partial score meets its versioned threshold | Again |

A correct recognition answer marked guessed maps to Again; report guesses separately. Record response time for display/time-budget estimates, not grading. **[Approved, D-022]** Partial-score thresholds and per-type partial rules must be explicit, versioned exercise policy, not inferred at runtime (FR-EVAL-004).

Evidence projections report attempts, success rate, trend and last date by dimension and representation; personal difficulty is derived from evidence statistics, not FSRS difficulty alone. These are evidence, not cognitive claims. **[Approved, D-021, D-022]**

### 2.2 Mastery display contract

Expose current recall probability R, memory durability (time until R reaches 0.90), dimension evidence and explicit “not assessed” where a dimension has no representations. Understanding is evidenced only by application representations. Mastery levels use versioned deterministic thresholds: dormant = Not started; learning steps or durability <7 days = Learning; durability ≥7 days = Familiar; ≥90 days plus a recall success = Solid; ≥365 days, recent recall success and application success where applicable = Mastered. Independently flag at-risk when R is below target or repeated recent lapses apply. **[Approved, D-027]** (FR-ENG-005, FR-DASH-001/002)

Group aggregates expose coverage (activated share), mean current R among active objectives, level distribution and importance breakdown separately; do not blend these into one score. Longitudinal series derive from event history; server computes authoritative series and clients may compute current estimates locally. **[Approved, D-027]**

“Recent” and “repeated recent lapses” windows are unspecified in D-027 and are **[Proposed]** pending owner review. Mastery is an estimate, never a claim about cognition.

## 3. Objective and reading lifecycle

Objective lifecycle: `dormant` on creation, `active` (FSRS phases new/learning/review/relearning), `suspended` (explicit user pause, history retained, excluded), `retired` (obsolete/replaced, history retained, excluded). **[Approved, D-024]** (FR-LIFE-001…006)

Reading state is per section: `not_started`, `in_progress` (set on opening), `completed` (explicit user action per section or whole article). Article state derives from sections. Reading state and mastery are independent. **[Approved, D-024]**

A completed section activates dormant objectives linked directly or via claims. Explicit activation is available at objective, section, article, folder, tag or path scope. Multi-article objectives use OR: one completed linked section suffices. Objectives with no article link activate only explicitly. Objectives added to already completed content do not auto-activate by default; dashboard offers one-click activation (a configurable automatic setting may be provided). Resetting reading state never deactivates; suspension is explicit and bulk suspension previews objectives shared with other scopes. **[Approved, D-024]**

Activated objectives enter a new queue; introduce at most configurable N/day (default 20), ordered by learning-path/article order then importance. Exact tie-break beyond those fields is **[Proposed]**. Newly imported/unstarted content is not scheduled automatically. **[Approved, D-024]**

## 4. Sessions and reproducible selection

A session configuration declares scope, eligibility, prioritization, limit, and practice-only mode. Scope supports KB, folders (descendants; overlapping entities counted once; home-only option), articles, sections, tags, paths and applicable filters. Eligibility supports due/overdue, new, failed, or all selected. Limits are time budget, exercise count or unlimited. Defaults include daily review, budgeted smart review, all due, topic/article practice, and saved custom filters. Omitted candidates remain eligible. **[Approved, D-017, D-023…D-025]** (FR-SES-001…008)

Prioritization respects urgency, importance, personal difficulty and weaknesses. Limited selection uses importance-weighted urgency. The decision log assigns this formula to this specification but does not approve a formula; therefore the exact score and tie-breaks are **[Proposed]**. Do not silently label any specific weighting approved.

**[Approved, D-069]** Reproducible randomization uses SHA-256-based derivation (no custom PRNG): shuffle by sorting candidates on `SHA-256(seed ‖ candidate_id)`, subsets as the first k, bounded integers via counter-based hashing with rejection sampling, canonical byte encoding (UUID 16 bytes, length-prefixed UTF-8, fixed-width big-endian integers). The starting client generates a 128-bit session seed recorded in `session_start`; review events also record the presented options, order and generator version.

At session start, dormant objectives prompt activation (then scheduling applies) or practice-only inclusion. By default counted reviews update scheduling in all session types using actual elapsed time; at most one scheduling-relevant attempt per objective per session, except learning/relearning steps. Additional representations are practice events. Practice-only events set `counts_for_scheduling=false`; failures may be explicitly marked for relearning at session end. **[Approved, D-025]** (FR-SES-009/010)

## 5. Material changes, replay and prerequisites

Editorial changes do not affect learning state. `refined` makes affected objectives due immediately; next exercise shows old/new notice and processes outcome normally. `superseded` appends `content_changed`, resets projected state to new/learning steps, retains prior history as “before change” but excludes it from the post-change projection. Dormant/suspended objectives retain state and a changed marker until seen. Split/replacement retires old objective and activates replacements as new if old was active. **[Approved, D-030, D-051]**

A revert creates a restoring revision and voids associated `content_changed` events; projection replay excludes voided events while intervening reviews still count. **[Approved, D-051]** Review events retain studied revisions. Refined offline reviews count; superseded outdated-version reviews remain visible but do not affect post-change state. **[Approved, D-030, D-052]** (FR-REV-003…006, FR-MOB-010)

Prerequisite graph: essential `prerequisite_of`, `specializes`, and `part_of` must be acyclic; reject self-loops and cycles with the cycle reported. Helpful prerequisite cycles are allowed and condensed into strongly connected components with deterministic ordering. Edges are unique by source/target/type. **[Approved, D-031]**

Objective prerequisite is satisfied at Familiar or higher and not at risk. Section/article requires completed reading and at least 80% of active objectives Familiar; completed reading suffices if none. Satisfied-but-at-risk prerequisites are suggested for refresh. Derive “study first” by backward traversal of essential prerequisites, default depth 3 configurable, skipping satisfied nodes, deterministic topological ordering (article order, importance, ID); allow saving as editable path. Missing prerequisites appear as placeholder topics in graph/dashboard/MCP; curated-path order conflicts are allowed but flagged. **[Approved, D-031]** (FR-PATH-004/005)

## 6. Optimization and versions

Parameter optimizer is supported architecturally but deferred until after 1.0; default FSRS-6 parameters apply until then. When implemented, it is user-triggered, local and reproducible: exclude practice-only events, fit, show held-out comparison, require confirmation, version the parameter set, replay projections, and allow rollback. Clients consume parameters and do not optimize. **[Approved, D-026]**

Record algorithm, parameters, policy, generator, event schema and projection versions. Any scheduler model change requires ADR plus replay; vectors define tolerances and exact schedule outputs (ADR-0002, D-059). Event retention is indefinite except purge (D-067).

## 7. Acceptance and conformance

CI vectors under `spec/vectors/{fsrs,grading,scheduling}/` must cover FSRS-6 replay, grades by dimension, guessed recognition, response-time neutrality, steps/relearning, target-retention changes, maximum interval, deterministic spread, event ordering, void/revert replay, obsolete content, practice-only and once-per-session constraints, lifecycle activation, prerequisites and session selection. **[Approved, D-020…D-032, D-059]** No mobile code is specified here (CON-003).


## Policy bundle v1 **[Approved, D-071]**

| Parameter | Value |
|---|---|
| FSRS-6 weights | ts-fsrs 6.0.1 defaults, pinned in `spec/` (see D-071 for the exact 21 values) |
| Learning / relearning steps | 1 min → 10 min / 10 min; short-term scheduling enabled |
| Day boundary | 04:00 in the user's time zone; whole-day intervals ≥ 1 day |
| Interval spread | Deterministic (D-069) within 2.5–7 d ±15 %, 7–20 d ±10 %, > 20 d ±5 % |
| Maximum interval | 1,095 days |
| Urgency | importance weight × (1 − R_now / R_target); weights 1.5 / 1.0 / 0.6; ties: due date, ID |
| New queue | path/article order → importance → creation time → ID; max 20/day |
| Representation selection | S < 7 d recognition allowed; 7–30 d recall preferred; ≥ 30 d recall/application only |
| Grading thresholds | close = 2× tolerance → Hard; application partial ≥ 0.5 → Hard; partial = share of correct atomic decisions |
| Numeric distractors | ≥ 2× tolerance from correct value |
| Mastery windows | recent = 90 d; repeated lapses = ≥ 2 within 30 d |

Where earlier sections of this document mark these parameters **[Proposed]**, this table supersedes them.

## Open points for owner review

- **[Proposed]** `ts-fsrs` adapter/library pin and the exact 21 default FSRS-6 weights; learning/relearning step schedule, day boundary/timezone, elapsed-time precision and interval rounding; decisions require explicit numeric conventions (D-020).
- **[Proposed]** Due-date hash encoding/spread mapping and exact importance-weighted urgency formula and tie-breaks (D-020, D-023).
- **[Proposed]** Definition windows for “recent” success/repeated lapses in mastery (D-027).
- **[Proposed]** Tie-breaking within daily new-objective ordering (D-024), stage-dependent representation selection thresholds/tie-breaks (D-021), and evidence window/success/trend/personal-difficulty calculations (D-021/D-022). These must be versioned and frozen with v0.4.0 vectors, with mastery/display details completed by v0.6.0; a description of their purpose is not an executable formula.

## Inconsistencies and gaps

- D-020 delegates scheduler policy details to this specification, but the decision log fixes no values for steps, rounding, day-boundary/time-zone semantics, due-date spread encoding or urgency formula. They remain approval-gated rather than invented.
- D-021 records a recognition-credit example (“at most Hard”) while D-022 fully specifies recognition correct → Hard; this is consistent, but exercise type dimension defaults/allowed overrides need the exercise contract.
