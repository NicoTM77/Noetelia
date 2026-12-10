# ADR-0002: Scheduling foundation — event-sourced review history, FSRS-6 pinned

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision log:** D-020
- **Requirements:** FR-ENG-001…006, FR-OBJ-004…007, FR-MOB-008…016, NFR-CONS-001, NFR-REL-001, NFR-INT-002, CON-001

## Context

Noetelia needs an adaptive spaced-repetition scheduler for lifelong retention, implementable
equivalently on the server and in an independent offline SwiftUI client, with offline reviews
merged after long disconnections. Library state verified 2026-12-08:

| Library | Licence | FSRS-7 | FSRS-6 | Optimizer |
|---|---|---|---|---|
| `fsrs-rs` v7.0.0 (reference, Rust) | BSD-3-Clause | yes (since 2026-11-10) | yes | yes |
| `ts-fsrs` v6.0.1 (TypeScript) | MIT | yes (default model) | yes (`FSRS6Model`) | via `@open-spaced-repetition/binding` (fsrs-rs) |
| `swift-fsrs` v6.0.0 | MIT | no | yes | no |
| `py-fsrs` 6.3.4 | MIT | no | yes | — |

FSRS-6/-7 are the strongest openly available models in the open `srs-benchmark`; SM-2 is
clearly inferior; half-life regression lacks maintained implementations. FSRS-7 computes
intervals iteratively (no closed form), which increases cross-implementation divergence risk.

## Decision

1. **Event sourcing for learning history.** Review events are the append-only, authoritative
   record (objective, exercise representation, outcome, timestamps, device/client, studied content
   version, scheduler model + parameter + policy version). Per-objective scheduling state
   (stability, difficulty, due) is a **derived, recomputable projection**: a pure function of the
   ordered event stream and the pinned parameters/policy. The server may cache projections.
2. **Model:** **FSRS-6** (21 weights), pinned with explicit default weights.
3. **Noetelia policy layer** (specified by Noetelia, not delegated to a library): learning and
   relearning steps, interval rounding, day boundary and time-zone rules, maximum interval, and a
   **deterministic** due-date spread (hash of stable IDs, specified bit-exactly) instead of
   library random fuzz.
4. **Conformance:** language-independent test vectors in `spec/` (event sequences → expected
   states/due dates); numeric tolerance for intermediate values, exact equality for due dates/
   rounded intervals; validated in CI against the server implementation.
5. **Upgrades:** a model change (e.g. FSRS-7, when available in Swift) requires an ADR and is
   performed by recomputing projections from the event log; algorithm versions are recorded in
   events and exposed in the API.

## Alternatives considered

- **FSRS-7 now:** better benchmark fit and fractional intervals, but no Swift implementation and
  only weeks of release history; the mobile project would need its own port of an iterative solver.
- **Mutable per-objective state as source of truth:** simpler at first, but makes offline merge
  conflict-prone and algorithm changes lossy.
- **SM-2 / custom algorithm:** inferior or unjustified (B§7.1).

## Consequences

- Algorithm choice becomes reversible; offline reviews merge by inserting events and recomputing.
- Parameter optimization is approved after the initial release under D-026/D-065; the event
  foundation supports it from the start.
- Requires storing all review events indefinitely (small: tens of bytes to ~1 KB per event).
- Grade mapping (D-021/D-022), importance → retention (D-023), optimization (D-026) and
  indefinite raw-event retention except purge (D-067/D-053) are approved decisions layered on
  this foundation. Exact policy parameters/test vectors still require the engine specification.
