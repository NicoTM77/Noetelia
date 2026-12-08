# Mobile integration requirements

> **Status:** Draft. Backend obligations are the `FR-MOB-*` requirements in
> `FUNCTIONAL_REQUIREMENTS.md`; this document owns the **boundary** and the **deliverables index**
> that the separate SwiftUI project consumes (B§12). Prose drafts are not delivered schemas,
> executable vectors, implementation evidence or authorization to begin development.

## 1. Boundary

- The mobile companion is a separate repository with its own lifecycle (CON-003).
- Noetelia delivers **contracts**: specifications, machine-readable schemas, test vectors and
  example payloads. It delivers no Swift code and runs no mobile implementation tests. Server
  conformance/offline-client harness tests remain Noetelia obligations (FR-MOB-015).
- The mobile client must be implementable *without reading Noetelia's source code* (FR-API-006).
- Mobile capabilities (B§12.2): reading/exploring articles; summaries, citations, local media;
  interactive exercises; scheduled/custom sessions; progress/statistics; relationships/paths;
  personal reading/learning progress; selective download/sync; indefinite offline study.
- **[Approved, D-033]** Content, exercises, importance/volatility, learning settings,
  relationships, tags and paths are read-only on mobile in API v1. Client writes are review,
  session, relearn and feedback events; section reading state and activate/suspend/resume;
  saved session configurations; per-device sync selection. Terminal server states cannot be
  overwritten. Rejected events are retained and surfaced, not silently dropped.
- **[Approved, D-034/D-036]** Native login uses system-browser Authorization Code + PKCE at
  Noetelia, initially backed by local password login; OIDC/Authentik follows after 1.0. Noetelia
  issues short-lived access tokens and rotating per-device refresh tokens. Token expiry blocks
  sync, never offline study; re-authenticate and sync the retained queue. Device revocation is
  owner-managed; agents/devices cannot receive `admin` (D-038).
- **[Approved, D-032]** Push events before pulling changes/projections; durable acknowledgements,
  UUIDv7 deduplication, commit-ordered change log and tombstones; server replay is authoritative.
  There is no maximum offline period. Cursor expiry may require a content snapshot, not loss of
  offline reviews. Exact wire/selection/time rules remain draft in the owning protocol.

## 2. Deliverables index (B§12.8)

All prose owners below now have drafts; **machine-readable artifacts and execution evidence
remain pending**. Paths under `spec/` are the approved planned layout (D-059), not assertions
that those files/directories have been created.

| # | Deliverable | Owning document / planned artifact (repository-relative) | Evidence status |
|---|---|---|---|
| M1 | Versioned API specification | [API_SPECIFICATION.md](API_SPECIFICATION.md); `spec/openapi/v1.yaml` | Prose draft; generated OpenAPI/endpoints pending (D-059) |
| M2 | Native-client authentication | [SECURITY.md](SECURITY.md); API authorization/token contracts | D-034/D-036 baseline and prose draft; exact profile and acceptance evidence pending |
| M3 | Synchronization protocol | [OFFLINE_SYNC_PROTOCOL.md](OFFLINE_SYNC_PROTOCOL.md); `spec/schemas/sync/` | D-032/D-033 baseline and prose draft; wire format, cursor/selection/time details and vectors pending |
| M4 | Structured article format | [KNOWLEDGE_MANAGEMENT.md](KNOWLEDGE_MANAGEMENT.md), [ADR-0001](adr/0001-article-content-format.md); `spec/markdown/`, `spec/schemas/content/` | D-012/D-013 baseline; exact dialect/AST schemas and fixtures pending |
| M5 | Exercise definition formats | [EXERCISE_ENGINE.md](EXERCISE_ENGINE.md); `spec/schemas/exercises/` | All eleven schemas due at first exercise-engine milestone (D-028); property-level schemas/scoring details pending |
| M6 | Scheduling, parameters, mastery, relearning, sessions | [LEARNING_ENGINE.md](LEARNING_ENGINE.md); `spec/vectors/fsrs/`, `spec/vectors/scheduling/` | D-020…D-031 baseline; numeric/deterministic policy details and executable vectors pending |
| M7 | Learning event schemas | [LEARNING_ENGINE.md](LEARNING_ENGINE.md), [OFFLINE_SYNC_PROTOCOL.md](OFFLINE_SYNC_PROTOCOL.md); `spec/schemas/events/` | Prose draft; versioned event envelope/wire schemas pending |
| M8 | Language-independent test vectors | [TESTING_STRATEGY.md](TESTING_STRATEGY.md); `spec/vectors/{fsrs,grading,scheduling,sync}/` | Coverage specified; vector payloads and server conformance runs pending |
| M9 | Example requests/responses | OpenAPI examples and sync fixtures in the planned `spec/` artifacts | Examples are not generated/delivered by this Markdown pass |
| M10 | Error/conflict semantics | [API_SPECIFICATION.md](API_SPECIFICATION.md), [OFFLINE_SYNC_PROTOCOL.md](OFFLINE_SYNC_PROTOCOL.md) | D-033/D-054 baseline; exact HTTP/wire codes and examples remain draft |
| M11 | Compatibility/versioning policy | [API_SPECIFICATION.md](API_SPECIFICATION.md), [RELEASE_MANAGEMENT.md](RELEASE_MANAGEMENT.md) | D-057/D-059 baseline; support/deprecation durations remain open |
| M12 | Algorithm/schema version registry | [LEARNING_ENGINE.md](LEARNING_ENGINE.md), [EXERCISE_ENGINE.md](EXERCISE_ENGINE.md), [spec/README.md](../spec/README.md) | Versioning obligations specified; registry and stable schema URI base pending |

## 3. Consumption model [Approved, D-059]

The mobile project pins a **released** Noetelia spec version and runs the same hand-maintained
reference vectors against its own implementation. Noetelia CI validates the server against
them (FR-MOB-015). OpenAPI/JSON Schemas are generated from TypeBox definitions, committed and
CI drift-checked; breaking changes are checked against the last release. Exercise/event types
are versioned individually; old majors are retained while API v1 is supported. Contract
artifacts are Apache-2.0, unlike application/docs AGPL-3.0-or-later (D-011).

**[Approved, D-065]** v0.4.0 supplies the first exercise/learning milestone and all eleven
exercise schemas; v0.5.0 freezes v1 contracts so the separate mobile project can start. Later
runtime features still need sufficient wire semantics before that freeze. Open conflicts
between the freeze and later mastery, wave-2/3 and material-change delivery remain recorded in
`IMPLEMENTATION_ROADMAP.md`; they are not resolved by an empty schema or unsupported stub.

## 4. Remaining integration gaps

The owner-approved architecture is not reopened. The following details still need review in
their owning drafts before the relevant contract is frozen:

- Engine constants, rounding/day/timezone rules, seeded PRNG/hash/ordering, numeric tolerances,
  representation defaults and partial scoring; T-006 and wave-3 T-010 evidence attribution.
- Sync selection/dependency closure, cursor/snapshot binding/expiry, page/batch limits,
  clock correction/equal-time ordering, rejected-event retry and merge/unmerge replay routing.
- Exact API/tool/event/schema fields, schema `$id` URI base, auth library/profile/revocation
  details, and support/deprecation periods.
- No conformance vectors, generated contracts or Swift results are claimed complete here.
  Planned verification/release mapping: `REQUIREMENTS_TRACEABILITY.md` §2.

## Forward compatibility and spec-v1 freeze **[Approved, D-068]**

- From v0.5.0, `spec/` v1 receives no breaking changes (authorization flow, sync protocol, event
  types, content AST, exercise schemas of all eleven types). Later features are additive minor
  spec versions.
- Clients **must ignore unknown fields and unknown entity, event and exercise types** they do not
  support, and must not fail synchronization because of them. This is a binding contract rule
  and is covered by conformance vectors (`spec/vectors/sync`).

> **[Approved, D-072]** Device refresh-token families: absolute lifetime 365 days (configurable 30–730) plus 180-day idle expiry; client notice 14 days before expiry; expiry never discards queued offline events.
