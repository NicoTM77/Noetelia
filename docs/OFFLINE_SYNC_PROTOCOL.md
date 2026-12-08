# Offline synchronization protocol

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** Pull (content deltas, tombstones, cursors), push (learning events, states), acknowledgement, idempotency, retries, conflicts, reconciliation, versions, clocks.

**Requirements in scope:** FR-MOB-001…013, NFR-SYNC-001

**Blocking questions:** Q-040…Q-044 (see `OPEN_QUESTIONS.md`)

## Approved inputs

- Sync architecture: ADR-0003 (D-032). Relearning/offline outdated versions: D-030. Reading-state events: D-024. Client-writable data and conflict rules: D-033.

## Planned outline

1. Model and guarantees
2. Selection and dependency resolution
3. Pull protocol
4. Push protocol
5. Conflicts and reconciliation
6. Failure handling
7. Examples
