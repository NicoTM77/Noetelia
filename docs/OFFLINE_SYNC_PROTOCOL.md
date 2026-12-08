# Offline synchronization protocol

> **Status:** Draft for baseline review (2026-12-08). The protocol baseline below records
> accepted decisions; items marked **[Proposed]** are recommendations for owner review, not
> decisions. No implementation is authorized (CON-012).
> **Last updated:** 2026-12-08

**Owns:** Offline synchronization streams, selection and dependency closure, cursors/pages,
client event submission and acknowledgements, reconciliation, recovery, protocol-level errors,
and sync conformance scenarios.

**Requirements:** FR-MOB-001…017; FR-API-002/005; NFR-SYNC-001, NFR-CONS-001,
NFR-REL-001/002. See `FUNCTIONAL_REQUIREMENTS.md` and `NON_FUNCTIONAL_REQUIREMENTS.md`.

**Authority:** Accepted baseline is D-032 / ADR-0003 and D-033, with related rules D-020…025,
D-030, D-034, D-037…039, D-051…053, D-057 and D-059. This document elaborates the accepted
architecture, but does not silently settle open details. The external mobile project consumes
contracts only; this repository contains no mobile implementation or Swift tests (CON-003).

## 1. Scope and invariants

- **[Approved]** Sync uses a custom protocol over the versioned REST API: content pull, event
  push, and projection pull. Sync order is push before pull (D-032 / ADR-0003).
- **[Approved]** The server is the authoritative persistent system and recomputes learning
  projections by replaying accepted events. A conforming client can calculate equivalent results
  offline and adopts server state after synchronization (D-032, NFR-CONS-001).
- **[Approved]** Content and exercises are server-owned and read-only on mobile in API v1.
  Client writes are limited to the D-033 set: learning events, per-section reading state,
  objective activation/suspension/resumption, saved session configurations, and device-local sync
  selection. Feedback flags are append-only events. Content authoring, content/settings changes,
  relationship/tag/path changes, and exercise writes remain web/MCP-only (D-033, FR-MOB-017).
- **[Approved]** Studying has no maximum offline period. Expired authentication prevents sync,
  not offline study; queued events must be retained for later synchronization (D-032, D-034,
  FR-MOB-004/011).
- **[Approved]** All sync input is untrusted and must pass the same application-layer validation,
  authorization and integrity rules as other interfaces (CON-009/011, D-038). Device credentials
  use their assigned scopes; sync does not grant broader rights (D-034, D-038).
- **[Approved]** Event IDs are client-generated UUIDv7, unique, and stored exactly once. An event
  is acknowledged only after durable commit; clients retain it until acknowledged (D-032,
  FR-MOB-009, NFR-INT-002).
- **[Approved]** Content changes are ordered in the pull log by server commit order, not by
  allocation time. Pages may repeat safely; invalid/expired cursors require resynchronization
  (D-032 / ADR-0003).

## 2. Streams and sync cycle

A sync cycle has three logical streams:

1. **Content pull:** selected server-owned entities and tombstones, in commit order.
2. **Event push:** client-originated append-only learning events and other D-033 writable
   changes, idempotently submitted.
3. **Projection pull:** server-recomputed scheduling state and events originating on other
   clients, delivered through the change-log mechanism.

**[Approved]** Clients push pending writes before pulling updates. A client must persist the
returned acknowledgements and pull checkpoint atomically with the corresponding local changes, or
use a recovery strategy that safely replays the operation. Request retry, page replay, and process
restart must not lose writes or apply them twice (ADR-0003, NFR-SYNC-001).

**[Proposed]** Treat a sync cycle as independently resumable push and pull phases rather than one
server-side transaction. Each response should identify its phase and continuation state so a
client can recover without assuming a multi-request transaction. Exact wire shapes belong in the
OpenAPI contract.

## 3. Content selection, dependencies, and media

**[Approved]** Clients can synchronize a selected subset or the whole knowledge base where
practical (FR-MOB-001). Selection state is device-local and synchronized/stored per device
(D-033). Selection changes do not themselves grant access; normal authorization applies.

The synced content may include articles, sections, folders, tags, paths, objectives, exercise
representations, citations, media metadata, and the learning data required by that selection.
External resources may be unavailable offline. Media download is separately controllable
(FR-MOB-002/003).

**[Proposed]** Resolve selection dependencies deterministically: include the entities required to
render and study selected items (including referenced sections, objective/exercise definitions,
citations and required metadata); represent optional or unselected related entities as stable
references with an explicit unavailable/not-selected state. A response should explain additions
made by dependency closure. Keep media bytes independently fetchable so media policy does not
block content sync. The exact closure rules and treatment of shared dependencies need owner review.

A client can continue using its downloaded content indefinitely without contacting the server
(FR-MOB-004). Sync payloads must distinguish local/attached media from external resources and not
imply that an external resource is available offline (D-016, FR-MOB-003).

## 4. Change log, cursors, snapshots, and tombstones

**[Approved]** The server maintains a commit-ordered change log. A pull request supplies an opaque
cursor and selection; response pages contain repeat-safe upserts and tombstones with stable ID,
entity type, version, and payload where applicable (ADR-0003). A cursor represents progress in
server commit order, not client time or event occurrence time.

**[Approved]** If a cursor is invalid or no longer serviceable, the server returns a resync-required
condition; the client reloads its selected dataset as a snapshot and then resumes incremental
pull. Soft deletes produce tombstones; purge leaves an ID-only tombstone for sync (D-053).

**[Proposed]** A page's continuation cursor must advance only over changes represented by that
page and must be safe to persist after applying the page. Clients should apply each page and persist
its cursor as one local transaction. Snapshot installation should replace only the selected
synchronization scope, preserving unrelated local state and unsent events. Snapshot/cursor binding,
page-size limits, cursor expiry/retention, and exact snapshot completion markers remain owner/API
contract review items.

**[Open]** Change-log retention/compaction and selection semantics are explicitly follow-up
contract decisions in ADR-0003. Until resolved in a reviewed contract, do not assume a cursor has
an indefinite lifetime or that changing a selection has specified snapshot semantics.

## 5. Push, idempotency, and acknowledgements

Each event has a stable client-generated UUIDv7 identifier and the event/schema versions required
by its owning contract (D-032, D-059). Retries reuse the same event ID and identical event content;
clients must not mint a new ID merely because a response was lost. The server enforces uniqueness
and applies each event at most once.

**[Approved]** Acknowledgement is per event and occurs only after durable commit. D-033 defines
these results:

| Result | Meaning and client action |
|---|---|
| `accepted` | Persisted and applied; client may remove it from the pending queue. |
| `duplicate` | This event ID was already durably accepted; client may remove it from the pending queue. |
| `accepted_not_applied` | Persisted but has no projection effect (for example, target deleted, objective retired, or content version superseded); retain the result for display/audit, not for endless retry. |
| `rejected` | Validation or authorization failed; surface the error and retain the event for correction or explicit user handling. Never silently discard it. |

**[Proposed]** For a repeated ID with a different payload, reject as an idempotency conflict and
return a stable error; never reinterpret an existing acknowledgement. Exact status codes and
error envelope are owned by `API_SPECIFICATION.md` / OpenAPI.

Push batches may have mixed per-event outcomes. A failed or interrupted batch must not cause the
client to discard events without their individual durable acknowledgements (FR-MOB-009,
NFR-INT-002).

## 6. Event time, ordering, and scheduling replay

**[Approved]** Server replay is authoritative. Events are ordered by occurrence time per objective;
late or out-of-order events require recomputation from the earliest affected point (D-032,
ADR-0003). Each event preserves the content, objective and exercise revisions actually studied
(D-030, D-052, FR-MOB-010). Event UUID deduplication is independent of occurrence ordering.

The client supplies occurrence time with a time-zone offset. The server includes server time in
sync responses to help detect clock drift. Plausibility checks correct and flag future timestamps
and timestamps preceding entity existence (D-032). Exact tolerances, correction representation,
and ordering tie-break rules are **[Open]** and must be specified before implementation; do not
invent a clock-skew window.

**[Approved]** Scheduling policy and parameters are versioned and synchronized so offline
calculation can match server replay (D-020…023). Server projections supersede client-calculated
state after sync. Practice-only events do not affect scheduling; scheduling-relevant reviews are
limited per objective/session as specified by D-025.

## 7. Conflict and stale-content behavior

Client-writable data follows D-033:

- Append-only events have no overwrite conflict; deduplicate by UUID.
- Reading state per section and objective activation/suspension/resumption are registers where
  latest occurrence time wins. Server-terminal objective states, such as `retired`, cannot be
  overridden; preserve the event but do not apply it.
- Saved session configurations are mutable records with latest change winning per record;
  deletion beats older edits.
- Sync selection is device-local.
- Content, exercises, importance, volatility, learning settings, relationships, tags and paths are
  read-only to clients in API v1.

For review events referencing older content, the server uses the exact referenced revisions and
applies the approved D-030 rules: reviews against `refined` content count normally; reviews against
`superseded` content are stored and visible but do not affect the post-change projection. Events
against deleted/retired entities may be durably accepted without application as permitted by the
per-event outcome contract (D-030, D-033, D-053).

**[Approved: D-033]** Include a reason with `accepted_not_applied`. **[Proposed]** Use stable machine-readable reason codes so clients can
distinguish deletion, retirement, superseded revision, and other non-application causes without
parsing prose. Enumerate the complete reason set in the machine-readable contract.

## 8. Authorization, identity, and recovery

Native clients authenticate via Noetelia's OAuth 2.0 Authorization Code + PKCE flow and receive
Noetelia-issued short-lived access tokens and rotating per-device refresh tokens (D-034). Tokens
authorize sync but are not required to continue studying already downloaded material. Device
revocation and token-family reuse rules are governed by D-034 and `SECURITY.md`.

Sync identifies the user and device principal from authenticated credentials, not from an
untrusted client-supplied user identifier (D-037/038). Authorization is enforced for each operation
in the shared application layer. When credentials expire, preserve queued events and local data;
after re-authentication, retry using the original event IDs.

**[Proposed]** Specify explicit client-visible states for authentication required, resync required,
retryable transient failure, and permanent per-event rejection; avoid treating these as equivalent
or clearing local queues on any of them. Detailed API error codes and retry guidance are owned by
`API_SPECIFICATION.md`.

## 9. Reliability and conformance scenarios

The protocol and its machine-readable schemas/test vectors should cover at least these scenarios
(FR-MOB-014/015, NFR-SYNC-001, NFR-CONS-001):

1. Repeat a content page and verify stable, identical application with no duplicate local entities.
2. Interrupt a pull between pages, restart the client, and resume from the last atomically applied
   cursor.
3. Submit an event, lose the response, retry with the same UUIDv7, and receive a duplicate-safe
   acknowledgement without double application.
4. Submit a batch with accepted, duplicate, accepted-not-applied, and rejected events; verify each
   individual result and retention behavior.
5. Expire a cursor, receive resync-required, install a selection snapshot, and retain unrelated
   local data and pending events.
6. Delete and purge selected entities; verify tombstone behavior, including the ID-only purge
   tombstone.
7. Deliver events out of order and with clock anomalies; verify deterministic plausibility
   handling, correction/flags, and authoritative replay against the specified vectors.
8. Submit reviews tied to exact old revisions; verify `refined` versus `superseded` behavior and
   deleted/retired objective outcomes.
9. Synchronize reading-state and activation register updates from two devices; verify the specified
   occurrence-time winner and terminal-state protection.
10. Revoke/expire credentials while offline events remain queued; verify study remains available
    and later re-authenticated sync preserves and submits the queue.
11. Verify identical input vectors yield equivalent client/server evaluation, session generation,
    and scheduling results within vector-defined tolerances; verify client adopts server projection.
12. Retry after process restart and transient network/server failures; verify no acknowledged event
    is lost and no unacknowledged event is silently removed.

These are required scenarios, not tests executed by this documentation task. Server conformance
belongs to Noetelia CI; Swift implementation tests belong to the separate mobile project
(FR-MOB-015, CON-003).

## 10. Owner review: proposals and open gaps

The following are **[Proposed]**, not approved protocol decisions:

1. Dependency-closure behavior and reporting of automatically included entities.
2. Transactional local application of each page with its continuation cursor; snapshot scope
   replacement preserving unrelated data and pending events.
3. Same UUID with different payload treated as a stable idempotency conflict.
4. Stable machine-readable codes and a complete vocabulary for the already-required `accepted_not_applied` reason (D-033).
5. Explicit client-facing distinction among auth-required, resync-required, transient, and
   permanent rejection states.

Open details to resolve in this document and/or its owning contract before implementation:

- Selection semantics, dependency closure, and what happens when selection changes.
- Cursor retention/expiry policy; snapshot pagination, completion, and cursor binding.
- Page and push-batch bounds, and exact wire representations.
- Clock-skew thresholds, correction semantics, and occurrence-time tie-breaks.
- Complete `accepted_not_applied` reasons and error codes/retry guidance.
- Local transaction boundary for applying server pages and persisting checkpoints.

The API wire format, authentication details, schema layout, and test-vector versioning remain owned
by `API_SPECIFICATION.md`, `SECURITY.md`, and D-059's `spec/` layout; this document defines the
sync contract semantics and cross-references those owners rather than duplicating their full
specifications.

## Forward compatibility and spec-v1 freeze **[Approved, D-068]**

- From v0.5.0, `spec/` v1 receives no breaking changes (authorization flow, sync protocol, event
  types, content AST, exercise schemas of all eleven types). Later features are additive minor
  spec versions.
- Clients **must ignore unknown fields and unknown entity, event and exercise types** they do not
  support, and must not fail synchronization because of them. This is a binding contract rule
  and is covered by conformance vectors (`spec/vectors/sync`).

> **[Approved, D-072]** Device refresh-token families: absolute lifetime 365 days (configurable 30–730) plus 180-day idle expiry; client notice 14 days before expiry; expiry never discards queued offline events.
