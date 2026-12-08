# Mobile integration requirements

> **Status:** Draft. Backend obligations are the `FR-MOB-*` requirements in
> `FUNCTIONAL_REQUIREMENTS.md`; this document owns the **boundary** and the **deliverables index**
> that the separate SwiftUI project consumes (B§12).

## 1. Boundary

- The mobile companion is a separate repository with its own lifecycle (CON-003).
- Noetelia delivers **contracts**: specifications, machine-readable schemas, test vectors and
  example payloads. It delivers no Swift code and runs no mobile tests.
- The mobile client must be implementable *without reading Noetelia's source code* (FR-API-006).
- Anticipated mobile capabilities (B§12.2): reading/exploring articles; summaries, citations,
  local media; interactive exercises; scheduled and custom sessions; progress and statistics;
  relationships and paths; personal reading/learning progress; selective download and sync;
  offline operation. Content is read-only on mobile initially (FR-MOB-017).

## 2. Deliverables index (B§12.8)

| # | Deliverable | Owning document / artifact | Status |
|---|---|---|---|
| M1 | Versioned API specification | `API_SPECIFICATION.md` + OpenAPI document (Q-076) | Not started |
| M2 | Authentication documentation for native clients | `SECURITY.md` | Not started (Q-043) |
| M3 | Synchronization protocol specification | `OFFLINE_SYNC_PROTOCOL.md` | Not started (Q-040…Q-042) |
| M4 | Structured article content format | `KNOWLEDGE_MANAGEMENT.md` + JSON Schema | Not started (Q-010) |
| M5 | Exercise definition formats | `EXERCISE_ENGINE.md` + JSON Schemas | Not started |
| M6 | Learning engine specification (scheduling, parameters, mastery, relearning, session generation) | `LEARNING_ENGINE.md` | Not started (Q-020…Q-027) |
| M7 | Learning event schemas | `LEARNING_ENGINE.md` / `OFFLINE_SYNC_PROTOCOL.md` + JSON Schema | Not started |
| M8 | Language-independent test vectors | `spec/test-vectors/` (Q-076) | Not started |
| M9 | Example requests and responses | OpenAPI examples | Not started |
| M10 | Error and conflict-handling semantics | `API_SPECIFICATION.md`, `OFFLINE_SYNC_PROTOCOL.md` | Not started |
| M11 | API compatibility and versioning policy | `API_SPECIFICATION.md`, `RELEASE_MANAGEMENT.md` | Not started |
| M12 | Algorithm/schema version registry | `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md` | Not started |

## 3. Consumption model [Proposed]

The mobile project pins a Noetelia contract version (API version + schema/test-vector set
version) and runs the published test vectors against its Swift implementation. Noetelia CI runs
the same vectors against the server implementation (FR-MOB-015). Contract artifacts are released
with the application and remain available for every supported API version.
