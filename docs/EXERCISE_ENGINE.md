# Exercise engine

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Exercise type registry, per-type schemas, deterministic evaluation rules, representation generation, explanations and references.

**Requirements in scope:** FR-EX-*, FR-EVAL-*; FR-OBJ-002/004; FR-ENG-004; FR-MOB-006/014/015; NFR-ACC-001, NFR-CONS-001.

All eleven type schemas are specified in `spec/schemas/exercises/` in the first exercise-engine milestone, v0.4.0, before the corresponding runtime implementations. Wave 1 ships in v0.4.0 and wave 2 in v0.6.0; both are in 1.0. Wave 3 starts immediately after 1.0. **[Approved, D-028, D-065]** The native SwiftUI client is a separate project; this document specifies equivalent schemas/evaluation contracts only (CON-003).

## 1. Shared contract

Each exercise definition is a versioned JSON object with a stable type identifier and type-schema version, objective reference, evidence dimension, authored/generated provenance, prompt/content, answer model or deterministic answer key, explanation, remediation references, and any type-specific interaction and evaluation configuration. **[Approved, D-021, D-028, D-029, D-059]** Each review event references the exact exercise and objective revisions and generator version where relevant (D-052).

**[Proposed]** Illustrative common envelope (field names are proposed; normative JSON Schema belongs in `spec/`):

```json
{
  "schema_version": 1,
  "type": "single_choice",
  "objective_id": "uuid",
  "evidence_dimension": "recognition",
  "source": {"kind": "authored"},
  "prompt": {"format": "NoeteliaMarkdown", "value": "..."},
  "answer": {},
  "explanation": {"format": "NoeteliaMarkdown", "value": "..."},
  "remediation": {"section_ids": [], "claim_ids": [], "source_ids": [], "prerequisite_ids": []}
}
```

Persisted types and all answer/evaluation parameters are validated at write boundaries. Evaluation is pure and deterministic for a schema/policy version and submitted answer; it returns normalized result (`correct`, `partial`, `wrong`), score where applicable, and grade input. Auto-grade to FSRS is performed by D-022 policy, never by client-specific heuristics. Free-text answer entry is prohibited except numeric input. **[Approved, D-022, D-028]** (FR-EVAL-001…005)

Every type supports explanation and remediation links; all controls work by keyboard and screen reader, with a non-drag alternative. **[Approved, D-028]** (NFR-ACC-001)

## 2. Type contracts

The shapes below state required semantic data; exact JSON property names and machine-readable schemas are **[Proposed]** until committed as D-059 artifacts. For every type, correct/partial/wrong evaluation and accessibility behavior must have per-type vectors.

| Type / wave | Answer and evaluation contract | Default evidence |
|---|---|---|
| `flashcard` / 1 | Prompt and answer are revealed; no typed response. User selects Again/Hard/Good/Easy (or configured Again/Good). | recall; self-assessed |
| `single_choice` / 1 | Non-empty option set, exactly one correct option ID. Submitted ID is compared exactly. | recognition |
| `multiple_selection` / 1 | Option IDs with a defined correct set. Exact-set correctness; partial score is policy-versioned. | recognition |
| `numerical_input` / 1 | Numeric answer model: value, unit, tolerance and accepted range as applicable. Normalize supported unit; exact/tolerance/range match deterministic. | recall |
| `numerical_slider` / 1 | Numeric min, max and increment; selection constrained to legal grid. Scored against numeric answer model and tolerance. | recognition when options constrain answer; recall for option-free slider, per D-022 |
| `ordering` / 2 | Stable item IDs and correct ordered ID list. Compare order; partial-score rule versioned. | application or recall, authored within allowed type dimensions |
| `matching` / 2 | Two item sets and correct pair mapping. Deterministic pair comparison; partial score versioned. | recognition or application as allowed |
| `categorization` / 2 | Items and category IDs with correct item→category map. Deterministic mapping comparison and versioned partial score. | application |
| `selection_fill_blank` / 2 | Text/Noetelia Markdown template with stable blank IDs and authored option IDs per blank; each blank has correct option ID(s). Compare selections by blank. | recognition |
| `image_hotspot` / 3 | Image asset reference plus named target regions/objects and coordinate/region answer contract. Must be authored; evaluation uses defined target containment/equivalence. | application |
| `interactive_scenario` / 3 | Authored, finite directed graph of steps, choices, and terminal outcomes; each choice transition and per-step evidence mapping is explicit. Deterministic traversal and result aggregation. | application |

Type dimension defaults and allowed overrides need per-type definitive tables in the schemas; suggested defaults above are **[Proposed]** where D-021/D-022 do not determine them. Numerical unit normalization rules, slider endpoint/grid inclusion, numeric precision, hotspot geometry/edge inclusion, scoring thresholds/partial formulas, and scenario score aggregation are also **[Proposed]** and require explicit cross-language semantics before vectors can be normative (FR-EVAL-003/004).

### 2.1 Evaluation and grading bridge

Dimension-aware grade table, approved by D-022:

| Dimension | Fully correct | Partial / close | Wrong |
|---|---|---|---|
| Recognition | Hard | Again | Again |
| Recall (numeric input / option-free slider) | Good | Hard (second, wider tolerance) | Again |
| Application | Good | Hard if partial score meets the versioned threshold | Again |

Automatic grading never returns Easy. A correct recognition answer with “guessed” set becomes Again. Response time is recorded, displayed and used for time-budget estimates, not grade mapping. **[Approved, D-022]** Self-assessment behavioral anchors and optional two-button mode are specified in `LEARNING_ENGINE.md` (D-022).

The definition must declare which answers qualify as fully correct, partial/close, or wrong. Partial-score and threshold policy is versioned. Never infer answer equivalence from locale, string similarity, fuzzy matching, or AI. **[Approved, D-022; CON-001]**

## 3. Answer models and generated representations

Supported structured objective answer models: numeric (value, unit, tolerance), term↔definition pair, ordered list, and set/category membership. **[Approved, D-029]**

Deterministic virtual generators: numeric → numerical input, slider and choice; term → flashcard in both directions; list → ordering; set → categorization. Generated representations are not persisted as authored exercises; they are reproducibly derived from answer model using generator version and seed, displayed and individually disableable per objective. Record generator version on review. **[Approved, D-029]**

Numeric distractors are generated by explicit rules and outside tolerance by a specified margin. Text distractors are never generated; use an authored pool or correct answers from objectives connected by `contrasts_with`. Choose a seeded subset so choices vary. Complex/free-form representations such as scenarios and hotspots are authored. **[Approved, D-029]**

Seed derivation, randomness primitives, canonical ordering and recording of the presented representation are fixed by **D-069** (representation seed = `SHA-256(session_seed ‖ objective_id ‖ kind)`). The numeric distractor margin and per-generator algorithms remain **[Proposed]** (BR-12). Add vectors for each generator, distractor eligibility, exclusion within tolerance, seed repeatability, and generated event provenance (D-059).

## 4. Branching scenarios and evidence attribution

Scenario content is a finite authored graph with stable step and choice identifiers, explicit terminal nodes, no implicit AI/runtime generation, and deterministic transition rules. **[Approved, D-028, D-029, CON-001]**

**[Approved, D-070]** Each step declares `objective_refs[]` and evidence dimension (default: scenario primary objective, `application`). Choices are author-classified `best`/`acceptable`/`wrong` with feedback. One review per objective per run: any `wrong` → Again, else any `acceptable` → Hard, else Good. Only traversed steps produce evidence; only active objectives are scheduled (inactive ones receive evidence statistics only). A `scenario_run` record stores traversal and per-step outcomes; per-objective review events reference it. The schema is part of `spec/` v1 in v0.4.0; runtime/UI remains wave 3.

## 5. Accessibility and remediation

- Never make drag/drop the only interaction; provide keyboard-operable move/select controls and an equivalent structured alternative for ordering, matching, categorization and hotspots. **[Approved, D-028; D-067]**
- Ensure logical focus order, visible focus, labels/instructions, announced validation and result changes, and screen-reader access to prompt, controls, selected/correct state, explanation and remediation. **[Approved, D-028, D-067]**
- Images require accessible text/description and hotspot targets need a list-based alternative; media follows D-016 alt-text requirements.
- After answer submission expose answer/result, explanation, relevant article sections, original sources and prerequisite knowledge (FR-REM-001, FR-EX-030). Remediation identifiers resolve to stable entities and remain valid across edits (D-013, D-015).

## 6. Waves and conformance

| Wave | Types | Release allocation |
|---|---|---|
| 1 | Flashcard, single choice, multiple selection, numerical input, numerical slider | v0.4.0; included in 1.0 |
| 2 | Ordering, matching, categorization, selection-based fill-in-the-blank | v0.6.0; included in 1.0 |
| 3 | Image hotspot, branching interactive scenario | 1.x; starts immediately after 1.0 |

All eleven schemas are produced in the first exercise-engine milestone, v0.4.0, irrespective of implementation wave. **[Approved, D-028, D-065]** Scenario evidence attribution is fixed by D-070.

Store schemas as JSON Schema 2020-12 under `spec/schemas/exercises/`, stable major-version `$id`; preserve supported older schemas and detect breaking changes. Golden per-type evaluation and generation vectors are stored under `spec/vectors/grading/` and relevant generator vectors under `spec/vectors/scheduling/` per D-059. CI must validate server implementation against vectors; Swift client testing remains separate (CON-003, FR-MOB-015).

Minimum vector dimensions: valid/invalid schema, canonical answer, wrong answer, partial cases, dimension-grade mapping, guessed recognition, numeric boundaries/tolerance/units, exact order/pair/category mappings, blanks, hotspot boundaries, scenario branch/terminal path, missing/disabled distractors, deterministic generated outputs and explanations/remediation references.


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

- **[Proposed]** Common JSON envelope and per-type field names/requiredness; schemas are authoritative only once delivered under D-059.
- **[Proposed]** Type dimension defaults and allowed override sets where decisions do not define them.
- **[Proposed]** Numeric parsing, unit conversion, rounding, slider grid/endpoints, tolerance and distractor margin.
- **[Proposed]** Partial scoring formulas and thresholds per type; hotspot geometry and boundary treatment.
- **[Proposed]** Generator algorithms, seed derivation, PRNG/version and canonical ordering.
- **[Proposed]** Exact accessibility interaction pattern for each complex control, subject to WCAG 2.2 AA verification.

## Inconsistencies and gaps

- D-028 requires all eleven schemas and test vectors, but does not state property-level schemas or the evaluation math for partial outcomes; these need normative detail before implementation.
- D-021 requires per-type evidence defaults and allowed overrides but does not enumerate them. D-022 specifies grade mapping by dimension, not all exercise-specific partial-score rules.
