# REST API specification

> **Status:** Draft for baseline review (2026-12-08). Planning only; no implementation is authorized (CON-012). Proposed API conventions below are recommendations, not owner decisions.
> **Owns:** REST API conventions, independent API versioning and compatibility, pagination, filtering, errors, concurrency, idempotency, OpenAPI location and contract testing. Resource schemas are owned by their domain specifications and `spec/` artifacts; synchronization semantics are owned by `OFFLINE_SYNC_PROTOCOL.md`.
> **Requirements:** FR-API-001…006, FR-SRCH-003/005, FR-MOB-001…017, NFR-INT-002/003, NFR-SYNC-001, NFR-CONS-001, PRC-REL-004.

## 1. Purpose and boundaries

[Established] The REST API is a documented, versioned interface for independent clients, including the separately developed mobile companion. It is not an undocumented web-frontend-only interface. Clients must not need backend implementation details (FR-API-001/003/006).

[Approved: D-040, D-041, D-047] REST handlers use the shared application/use-case layer and centralized authorization as the web and MCP interfaces; they must not implement or bypass business rules. The web application is served on the same origin as the API; no CORS requirement is introduced.

[Established: CON-003, CON-009, CON-010] This document specifies contracts only, not mobile code. The product is initially single-user, self-hosted, and must not require AI services. Agent behavior or approval policy is not implemented as an API-specific workflow; technical permissions are enforced by the application.

[Open] API endpoint inventory and resource payloads depend on the domain, data, knowledge, learning, exercise, maintenance, security, and synchronization specifications. This document does not invent their schemas.

## 2. Conventions

[Proposed] Use HTTPS in deployments where TLS is provided by the configured reverse proxy; the application must honor forwarded headers only from configured trusted proxies (NFR-SEC-010). Use JSON request and response bodies for structured resources, UTF-8, and standard HTTP methods/status codes. Exact media types, date/time representation, UUID encoding, nullability, and envelope policy remain subject to the OpenAPI contract and relevant schemas.

[Approved: D-042] Entity identifiers are UUIDv7. Stable identifiers must survive edits and moves where specified (FR-KB-009, D-013). Resource representations and schemas must not expose internal database structure.

[Proposed] Responses should be deterministic for the same persisted state and request parameters, except explicitly time-varying derived values and paginated snapshots. Unknown fields and enum evolution behavior must be specified per schema before clients rely on it.

## 3. Base path and API versioning

[Approved: D-057] REST major versions are independent of application versioning. The initial route prefix is `/api/v1`; the first application version is separately governed by the release policy. Sync protocol versioning is also independent and must be documented with its contract.

[Approved: D-059] The machine-readable OpenAPI contract belongs at `spec/openapi/v1.yaml`; JSON Schemas belong under `spec/schemas/`. OpenAPI and schemas are generated from TypeBox definitions and committed; CI must detect drift. Contract artifacts are Apache-2.0 licensed. The exact OpenAPI dialect/version is **[Open: Q-076 follow-up]** if not settled in the generated artifact specification.

### Compatibility policy

[Approved: D-057, D-059] Breaking changes require a new API major version. While `/api/v1` is supported, its schemas and contract remain available; breaking schema changes require a new major, and old schema versions are retained while API v1 is supported. Contract changes are recorded in `spec/CHANGELOG.md`; CI performs breaking-change detection against the last release.

[Proposed] Compatible additions may be made within a major version only when they do not invalidate conforming clients under the chosen schema evolution rules. Deprecation periods, support lifetime, and exact compatibility guarantees remain for owner review; do not infer them from application SemVer.

## 4. Authentication and authorization

[Approved: D-034, D-035, D-036] Native mobile clients use the system-browser Authorization Code + PKCE flow against Noetelia's authorization endpoint, then Noetelia-issued short-lived access tokens and rotating per-device refresh tokens. Initial interactive login is local password; OIDC/Authentik follows after the initial release. Offline study does not require a valid token; a client re-authenticates before syncing after expiry. Agent bearer tokens are individually revocable and may also authorize REST calls with the same scopes as MCP.

[Approved: D-037, D-038] v1 has one user and explicit client principals. Every REST operation declares and enforces its required scope in the shared application layer:

| Scope | Intended capability |
|---|---|
| `knowledge:read` | Read knowledge and related resources |
| `knowledge:write` | Create/update knowledge, classifications and verification results |
| `knowledge:delete` | Reversible soft delete, merge and retire operations |
| `learning:read` | Read learning state, statistics and history |
| `learning:write` | Submit learning events, update reading state and activation/suspension |
| `admin` | Settings, credentials/devices, recovery and permanent purge; interactive owner sessions only |

Device preset: `knowledge:read`, `learning:read`, `learning:write`. Agent preset: `knowledge:read`, `knowledge:write`, `learning:read`, with `knowledge:delete` optional and off by default. `admin` is never grantable to devices or agent tokens; agents cannot mint credentials, escalate scopes, or permanently purge data. Authentication flows, token lifecycle details, and security controls are owned by `SECURITY.md`.

[Approved: D-033] API v1 mobile writes are limited to learning events, reading/learning state, and personal configuration as detailed in the sync contract; content, exercises, importance/volatility, learning settings, relationships, tags, and paths are read-only to mobile. REST/MCP clients do not submit review events on behalf of an agent; learning data originates from user clients.

## 5. Resource surface

[Established] The API supports the complete mobile learning experience: retrieve structured content and citations, local-search source data, exercise definitions, learning state/statistics, and synchronization/reconciliation without requiring server-side real-time session generation or answer evaluation (FR-API-002, FR-MOB-006/007).

[Proposed] The following resource groups describe capability areas, not finalized route names or schemas:

- Knowledge: articles, sections, claims, sources/citations, folders, tags, relationships, paths, attachments and revisions.
- Learning: objectives, exercise representations, reading states, learning events, derived schedules/statistics and session configurations.
- Search and graph: conventional search and bounded graph neighbourhoods.
- Maintenance: verification state and feedback flags where authorized.
- Identity/client administration: authorization, device/token operations as specified in `SECURITY.md`.
- Sync: incremental pull, event push, acknowledgements and server projections, as specified in `OFFLINE_SYNC_PROTOCOL.md`.

Do not treat this list as approval of CRUD operations for each resource. The owning domain and access-control contracts determine supported operations, lifecycle, validation and response fields. The API must expose complete provenance where applicable (FR-SRC-008) and preserve revision/version references needed by synchronization.

## 6. Search and bounded graph retrieval

[Approved: D-043] Conventional PostgreSQL full-text search is exposed through a shared application search service; no embedding model or AI service is required. Search covers articles, sections, claims, objectives, exercises, tags, sources and paths, with applicable filters for folders/descendants, tags, reading state, mastery, importance, volatility, verification status and relationship neighbourhood. The service uses cursor pagination. Mobile sync data includes extracted search text and language; tokenization rules are documented in the relevant knowledge/sync contracts. Mobile ranking may differ from server ranking.

[Established: FR-SRCH-001…005] REST search is available alongside web and MCP and returns structured content suitable for local mobile search.

[Approved: D-046] Graph retrieval is bounded: start entity, depth (default 1–2), filters, and node limit (default 150), with incremental expansion. The API must not require or return an unbounded whole-graph view.

## 7. Pagination, filtering and ordering

[Approved: D-043, D-054] Use cursor pagination for search and potentially large collections. The cursor is opaque to clients; stable ordering and cursor behavior across concurrent changes must be specified in OpenAPI. MCP uses cursor pagination and size limits (D-054); corresponding REST limits remain **[Proposed]** pending review.

[Proposed] Collection endpoints should document supported filters, default ordering, maximum page size, empty-result behavior, and whether cursors bind filter/sort parameters. Avoid offset pagination for changing large collections where it can skip or duplicate records. Exact query parameter names and limits are not yet approved.

## 8. Errors, validation and conflicts

[Approved: D-054 for MCP; Proposed for REST] Reuse MCP’s structured, path-addressed validation errors and stable categories `validation`, `not_found`, `conflict`, `forbidden`, and `transient` for REST. MCP must report all validation errors at once; the REST adoption, HTTP status mapping and exact body schema require review in OpenAPI. Do not expose secrets or sensitive internal details.

[Approved: NFR-INT-003] Mutable content updates require optimistic concurrency; concurrent writers must not silently overwrite each other. [Proposed] Use an entity revision in an `ETag` and require `If-Match` on updates. A missing precondition and a stale precondition should produce distinct documented client errors; exact status codes and whether every mutable endpoint uses this mechanism require owner review. On conflict, return a stable error code and current revision/reference where authorization permits.

[Approved: D-033] Event-push results distinguish `accepted`, `duplicate`, `accepted_not_applied` (with reason), and `rejected` (with validation error). Events are never silently dropped; rejected events must remain recoverable by the client. Detailed reconciliation and acknowledgement rules are owned by `OFFLINE_SYNC_PROTOCOL.md`.

## 9. Idempotency and retries

[Approved: D-032, D-033] Learning events carry unique UUIDv7 event identifiers and are idempotently accepted/deduplicated. Acknowledgement occurs only after durable commit. Retry and interrupted-sync recovery are repeat-safe under the sync protocol.

[Approved: D-054 for MCP; Proposed for REST] Creating calls that may be retried should accept an idempotency key and return the original result for a duplicate key within a documented scope/retention interval. This REST behavior, key format, retention, payload-mismatch behavior and covered operations remain **[Proposed]** for owner review; no arbitrary retention interval is set here. Do not use idempotency keys as a substitute for event IDs or optimistic concurrency.

## 10. Synchronization contract boundary

[Approved: D-032, ADR-0003] The sync architecture is a custom commit-ordered change log with cursor-based repeat-safe pull of selected content, tombstones and resync fallback; idempotent event push with durable acknowledgements; server-recomputed projections; push before pull; server replay authoritative. There is no maximum offline period. Late events are ordered by occurrence time per objective with plausibility checks.

[Approved: D-033] Client-writable registers use latest occurrence time wins for section reading state and objective activation/suspension/resumption; server-terminal states cannot be overridden. Saved session configurations use latest change wins per record, with deletion beating older edits. Sync selection is device-local and also stored server-side per device. See `OFFLINE_SYNC_PROTOCOL.md` for exact wire-level endpoints, cursors, payloads, ordering, conflict/reconciliation rules and examples; those details are not defined by this draft.

## 11. Machine-readable contract and testing

[Approved: D-059] `spec/openapi/v1.yaml` is the published REST contract, with schemas in `spec/schemas/{content,exercises,events,sync}/`. Generated contract files must be drift-checked in CI; breaking changes checked against the last release. Hand-maintained fixtures and vectors remain the reference for client/server deterministic behavior.

[Established: FR-API-004, FR-MOB-015, PRC-TEST-002] Contract tests validate API examples and schemas; Noetelia CI validates the language-independent learning and sync test vectors against the server implementation. The separate mobile project may consume the released contracts and vectors; this repository does not implement or test the Swift client. Tests are specified requirements here, not executed product tests.

[Proposed] OpenAPI examples should cover representative successful, validation, authorization, stale-revision, duplicate-event, rejected-event and conflict responses once schemas are approved.

## 12. Owner review: proposals and open items

The document is a baseline review draft, not an implementation contract. Owner approval is needed before proposals become normative API decisions.

### Proposed for review

1. JSON request/response conventions and exact HTTP status/error mappings.
2. Conditional writes using `ETag`/`If-Match`, with distinct missing/stale precondition behavior.
3. REST idempotency-key behavior for retriable resource creation beyond the already-approved event-ID deduplication.
4. Cursor details, page-size limits, defaults and parameter binding.
5. Compatible-addition and deprecation/support policy within each API major.

### Gaps owned elsewhere or still unresolved

- Exact endpoint inventory, paths, verbs, parameters and request/response schemas: domain and API contract refinement; no endpoint map is approved here.
- Exact sync request/response schemas, cursor/selection/snapshot bounds, clock policy and complete examples: `OFFLINE_SYNC_PROTOCOL.md` §§3–10 records approved semantics and explicitly proposed refinements; those details are not yet a frozen wire contract.
- Native login/token endpoint details and remaining security profiles: `SECURITY.md` §2 and SEC-P1…P7 provide the substantive design and unresolved settings; D-034…D-039 remain the approved baseline.
- OpenAPI dialect/version and generation details: reconcile with D-059 and the generated `spec/` contract.
- Contract availability/support lifetime and deprecation periods: owner decision; do not infer from app release policy.

## 13. Source references

- `docs/README.md` — status labels and document ownership.
- `docs/PROJECT_SCOPE.md` — CON-001…012, especially CON-003, CON-009, CON-010 and CON-012.
- `docs/FUNCTIONAL_REQUIREMENTS.md` — FR-API-*, FR-SRCH-*, FR-MOB-*, FR-AUTH-*.
- `docs/NON_FUNCTIONAL_REQUIREMENTS.md` — NFR-INT-*, NFR-SYNC-001, NFR-CONS-001, PRC-REL-004 and PRC-TEST-002.
- `docs/DECISION_LOG.md` — D-032…039, D-042…043, D-046, D-054, D-057 and D-059.
- `docs/adr/0003-sync-architecture.md` — approved synchronization architecture.
- `docs/SECURITY.md`, `docs/OFFLINE_SYNC_PROTOCOL.md`, `docs/RELEASE_MANAGEMENT.md`, `docs/MOBILE_INTEGRATION_REQUIREMENTS.md` — owning detailed contracts and integration obligations.
- `spec/README.md` — approved machine-readable contract layout and licensing.

> **[Approved, D-072]** Device refresh-token families: absolute lifetime 365 days (configurable 30–730) plus 180-day idle expiry; client notice 14 days before expiry; expiry never discards queued offline events.
