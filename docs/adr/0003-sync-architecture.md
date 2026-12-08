# ADR-0003: Offline sync architecture — custom change-log pull and idempotent event push

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision log:** D-032
- **Requirements:** FR-MOB-*, B§12.3–12.6, NFR-REL-*, NFR-CONS-001
- **Related:** ADR-0002 (event-sourced review history), D-024, D-030

## Context

The separate SwiftUI client must work offline indefinitely, synchronize selected content,
and never lose completed offline reviews. Noetelia's data flow is asymmetric: knowledge content
is server-owned and read-only on mobile; client writes are append-only learning events plus
small user-state changes.

Sync engines evaluated (research note 2026-12-08): PowerSync (service FSL-1.1 source-available —
conflicts with D-007), Replicache (maintenance mode) / Zero (no Swift client), CouchDB/PouchDB
(document model; app-level conflict resolution still required), ElectricSQL (community Swift
client only).

## Decision

1. **Custom protocol** with three streams over the versioned REST API:
   - **Content pull:** a server change log ordered by **commit order** (serialized change-log
     writer or equivalent; plain sequences are insufficient because allocation order ≠ commit
     order). Clients send a selection and an opaque cursor and receive repeat-safe pages of
     upserts and tombstones (stable ID, entity type, version, payload). Expired or invalid cursors
     return *resync required*; the client then reloads its selection as a snapshot.
   - **Event push:** append-only events (reviews, reading state, activation, suspension, …) with
     client-generated **UUIDv7** IDs; stored exactly once (unique constraint); acknowledged only
     after durable commit; clients keep events until acknowledged.
   - **Projection pull:** server-recomputed scheduling state and events from other clients via
     the change-log mechanism.
2. **Ordering of a sync:** push before pull.
3. **Authority:** the server replays events and is authoritative for projections; clients
   compute identically offline per the specification and test vectors, and adopt server state
   after sync.
4. **Late and out-of-order events:** per objective, events are ordered by occurrence time
   (device timestamp with time-zone offset) and the projection is recomputed from the earliest
   affected point. Plausibility checks (future timestamps, timestamps before entity existence)
   correct and flag events; sync responses include server time for clock-drift detection.
5. **No maximum offline period** for studying; authentication expiry only blocks sync (D-034); retained events synchronize after re-authentication.

## Consequences

- Small, fully specified protocol owned by Noetelia; no third-party sync service or licence risk.
- Requires a precise protocol specification (`OFFLINE_SYNC_PROTOCOL.md`) with selection and
  dependency-closure rules, page/cursor semantics, error codes, and conformance tests.
- Change-log retention/compaction policy and selection semantics are follow-up decisions.
