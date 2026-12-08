# Project vision

> **Status:** Draft — content is [Established] from B§2 unless marked otherwise.
> **Owner:** Nico (product owner). **Source:** `source/ORIGINAL_BRIEF.md` §2–§4, §8.

## 1. Purpose

Noetelia is a personal, self-hosted platform for lifelong knowledge acquisition, organization,
understanding, retention and maintenance. Its purpose is not merely to store information but to
help its user understand it, connect it with existing knowledge, retain it over long periods and
retrieve it when needed (B§2).

The user acquires knowledge across many unrelated disciplines (e.g. medicine, computer science,
cybersecurity, physics, mathematics, history). Much of it is not used day-to-day; Noetelia must
prevent it from being forgotten while supporting acquisition of new knowledge. It must remain
suitable for continuous use over many years.

Noetelia combines aspects of: a personal knowledge base/wiki, a learning management system, an
adaptive spaced repetition system, an interactive knowledge graph and a personal intellectual
development dashboard.

## 2. Design philosophy [Established]

| # | Principle | Practical consequence (summary; detailed requirements are in `FUNCTIONAL_REQUIREMENTS.md`) |
|---|---|---|
| P1 | Knowledge-centric, not flashcard-centric | The *learning objective* is the unit of learning; exercises are interchangeable representations (B§6). |
| P2 | Understanding and independent recall over memorizing question patterns | Varied representations; recognition is not counted as recall (B§6.5, §7.2). |
| P3 | Source transparency and intellectual accuracy | Provenance is first-class; claims are traceable; conflicts are representable (B§5.2). |
| P4 | Flexible, self-directed learning | Configurable sessions; progressive activation; no forced curricula (B§7.3–7.4). |
| P5 | Progress-driven engagement, not gamification | No streaks, XP, achievements, leaderboards or punishment (B§8). |
| P6 | User ownership and self-hosting | Docker, private network, no mandatory cloud/telemetry (B§14). |
| P7 | Independence from AI services | No embedded AI; intelligence is supplied externally via MCP (B§4). |
| P8 | Long-term maintainability and extensibility | Conservative, mature technology; documented contracts; versioned schemas (B§16, §18). |

## 3. Interfaces

One knowledge base and one learning state, three interfaces (B§3):

1. **Web application** — primary, complete UI; all core functionality works without any agent.
2. **REST API** — documented, versioned, for independent clients; principal client is the
   separate offline-first SwiftUI mobile companion.
3. **MCP server** — first-class interface for external agents, particularly Axiom.

All three enforce the same business rules and integrity constraints.

## 4. Division of responsibility: Noetelia vs. external agents

| Noetelia (deterministic software) | External agent (e.g. Axiom via MCP) |
|---|---|
| Stores, validates, versions, retrieves, presents knowledge | Researches, prepares articles, exercises and paths |
| Schedules reviews, evaluates answers, computes estimates | Interprets statistics, suggests improvements |
| Maintains verification due dates and queues | Investigates sources and verifies/revises knowledge |
| Enforces authentication, authorization, integrity, audit | Applies its own autonomy/approval policy (agent configuration) |

Acquisition of new knowledge is initiated by the user; maintenance of existing knowledge may be
automated via externally configured Hermes workflows (B§10.1–10.2).

## 5. Success criteria [Proposed]

These qualitative scenarios remain **[Proposed]**, not additional owner-approved targets.
Sizing/performance and accessibility/recovery targets are already approved in D-066/D-067
and recorded in `NON_FUNCTIONAL_REQUIREMENTS.md`; Q-091 is no longer open.

- The user can study years-old material and see, per objective, when and how it was last
  evidenced, from which sources it derives, and whether it is due for verification.
- A complete mobile study cycle (download → offline sessions for weeks → sync) loses no review.
- The web application remains fully usable if Axiom/Hermes is unavailable.
- Restoring a documented backup reproduces knowledge, media and complete learning history.
