# Architecture

> **Status:** Draft for baseline review (2026-12-08).
>
> **Owns:** System structure, module boundaries, shared application-service layer, runtime and deployment views.
>
> **Requirements in scope:** CON-001…CON-012, FR-API-001…006, FR-MCP-001…005, FR-MOB-001…017, NFR-MAINT-002, NFR-INT-001…003, NFR-REL-001…002.

## 1. Architectural decisions

Noetelia is a single-deployable modular monolith in a pnpm workspace. The backend is strict TypeScript/ESM on Node.js 26 LTS, Fastify + TypeBox, PostgreSQL 18 via Kysely/node-postgres. The native SwiftUI client is a separate project; this repository supplies contracts and backend behavior only. **[Approved, D-040, ADR-0004; CON-003]**

The web SPA, versioned REST API, and in-process MCP endpoint are adapters over the same application use cases. They must not implement independent business rules or bypass centralized authorization/integrity checks. **[Approved, D-038, D-047; CON-009, FR-MCP-004, NFR-INT-001]**

## 2. C4-style context

```mermaid
flowchart LR
  Owner[Owner / browser] -->|HTTPS via trusted reverse proxy| App[Noetelia]
  Mobile[Separate native SwiftUI client] -->|REST API; sync and device tokens| App
  Agent[External agent] -->|MCP Streamable HTTP / REST; scoped agent token| App
  App -->|SQL| DB[(PostgreSQL 18)]
  App -->|immutable content-addressed media| Media[(Persistent media volume)]
  Owner -. browser request only after user interaction .-> Providers[Allow-listed video providers]
  Operator[Operator / backup tooling] -->|CLI, backup pickup| App
```

Noetelia is single-user initially, with an explicit user record and separate web-session, device, and agent-token principals. Knowledge content is global; learning data is keyed by the user. No built-in agents, AI services, mandatory telemetry, or runtime cloud dependency are permitted. **[Approved, D-037, D-048; CON-001…005]** External content and agent-supplied data are untrusted. **[Approved, CON-011; D-039]**

## 3. C4-style containers

| Container | Responsibility | Interfaces / dependencies |
|---|---|---|
| `apps/web` | React 19 SPA; knowledge editing/reading, learning UI, administration. | Same-origin assets and HTTP calls to server; React Aria, TanStack Router/Query, Tailwind, CodeMirror 6, KaTeX. **[Approved, D-041]** |
| `apps/server` | Single application deployable: Fastify HTTP routes, REST v1, `/mcp`, web asset serving, authentication adapters, persistence, jobs, health endpoints; PDF rendering invokes a Chromium subprocess. | Shared packages; PostgreSQL 18; media volume. **[Approved, D-040, D-042, D-044, D-047, D-048]** |
| PostgreSQL 18 | Authoritative transactional data, revisions, event log, audit log, search indexes and job queue. | Kysely/node-postgres; PostgreSQL constraints; `pg_trgm`. **[Approved, D-042, D-043]** |
| `packages/content` | Noetelia Markdown parser, AST, validation and shared render/parse contracts. | Framework-independent; used by server and browser. **[Approved, D-012, D-040]** |
| `packages/learning` | FSRS-6 policy, grade mapping, event replay/projections, session rules and deterministic evaluation. | Pure/framework-independent; conformance vectors in `spec/`. **[Approved, D-020…D-029, D-040, D-059]** |
| `packages/domain` | Domain rules and use cases, including authorization policy and orchestration. | Framework-independent; ports/interfaces to persistence and external adapters. **[Approved, D-038, D-040]** |
| `spec/` | OpenAPI, JSON Schemas, markdown fixtures and test vectors. | Apache-2.0; generated schemas checked for drift. **[Approved, D-011, D-059]** |
| `packages/contract-tests` | Private, test-only workspace: validates every `spec/` artifact against its JSON Schema and runs the reference evaluators of the conformance vectors (REST conventions, BR-19; Noetelia Markdown fixtures and vectors, BR-24). | No runtime consumers; depends only on `spec/` files and the Ajv validator (MIT, dev-only). **[Specified: BR-19, BR-24]** |

## 4. Components and dependency rules

```mermaid
flowchart TB
  Web[apps/web] -->|HTTP| Server[apps/server adapters]
  Rest[REST v1 adapter] --> UseCases[packages/domain use cases]
  MCP[MCP adapter /mcp] --> UseCases
  Server --> UseCases
  UseCases --> Domain[domain rules]
  UseCases --> Learning[packages/learning]
  UseCases --> Content[packages/content]
  UseCases --> Ports[repository / queue / media ports]
  Adapters[Postgres, media, jobs, auth adapters] -. implements ports .-> Ports
  Web --> Content
  Server --> Content
  Learning --> Spec[spec test vectors/contracts]
```

Dependency rules:

1. `packages/domain` and `packages/learning` do not import Fastify, React, database drivers, or adapter frameworks. Domain use cases depend on abstractions (ports), not concrete persistence implementations. **[Approved, D-040; NFR-MAINT-002, NFR-INT-001]**
2. `packages/content` is the single Noetelia-Markdown implementation shared by server validation and browser preview; normalized AST and schemas are versioned contracts. **[Approved, D-012, D-040]**
3. `apps/server` is the composition root and owns HTTP/MCP/auth adapters, database implementations, migrations, background-worker lifecycle, and wiring. Adapters translate transport input into typed use-case commands and map stable errors to transport responses.
4. Web, REST, and MCP call the same use cases. Every operation declares required scope; authorization is checked centrally. MCP annotations are descriptive only, not enforcement. **[Approved, D-038, D-054]**
5. Persistence owns transactions and database constraints. Use cases express invariants; database constraints enforce foreign keys, uniqueness, event deduplication, and other practical integrity rules. **[Approved, D-042; NFR-INT-001…003]**
6. `spec/` contains no third-party material preventing Apache-2.0 licensing. Its OpenAPI and JSON Schemas are generated from TypeBox definitions, committed, and drift-checked. **[Approved, D-007, D-011, D-059]**

## 5. Shared application behavior

Use cases own validation beyond transport shape, authorization scope, transaction boundaries, optimistic concurrency, domain invariants, audit/revision creation, and stable error semantics. MCP uses `expected_revision` on modifications and idempotency keys on creating calls (D-054); sync deduplicates event UUIDs (D-032). The REST concurrency representation and resource-creation idempotency conventions remain proposals in `API_SPECIFICATION.md`, not independently settled here. All validation errors are returned together with path-addressed details where required by the interface contract. **[Approved, D-038, D-051…D-055; FR-API-005, NFR-INT-001…003]**

The system has one user. Interactive owner sessions may hold `admin`; mobile devices and agent credentials cannot. Agent scopes are individually assigned and revocable; token secrets are shown once and only hashes are stored. **[Approved, D-035…D-038]**

## 6. Request and job flows

### Web/MCP content edit and review submission

```mermaid
sequenceDiagram
  participant C as Web or MCP adapter
  participant U as Shared use case
  participant P as PostgreSQL
  participant M as Media store
  C->>U: command + principal + expected_revision
  U->>U: authenticate/authorize, validate and enforce invariants
  U->>P: transaction: revision, content, audit, change-log; optional content_changed events
  U->>M: media interface when upload is part of command
  P-->>U: committed result / conflict
  U-->>C: result or stable error
```

Content edits are revisioned snapshots and use optimistic concurrency. Each write declares `editorial`, `refined`, or `superseded`; the server applies D-051 safeguards. Superseded writes require dry-run and confirmation; affected-objective change events are created transactionally. Media is immutable/content-addressed; unreferenced media is garbage-collected only after a grace period and owner trigger. **[Approved, D-016, D-051…D-053]**

Review submission is available to clients, not MCP. The client submits a UUIDv7 event with the versions actually studied. A database uniqueness constraint deduplicates event UUIDs; durable commit precedes acknowledgement. The append-only review log is authoritative; projections are recomputable. **[Approved, D-020, D-032…D-033, D-054; FR-MOB-009…012, NFR-INT-002]**

### Sync push then pull

```mermaid
sequenceDiagram
  participant C as Mobile client
  participant R as REST sync adapter
  participant U as Sync use case
  participant DB as PostgreSQL
  C->>R: push retained events / state changes
  R->>U: authenticated device principal
  U->>DB: validate, deduplicate, durably append, replay projections
  DB-->>U: per-event accepted/duplicate/accepted_not_applied/rejected
  U-->>C: explicit acknowledgements
  C->>R: pull selected content using cursor
  R->>U: selection + cursor
  U->>DB: ordered changes, tombstones, projections
  U-->>C: repeat-safe page + next cursor or resync fallback
```

Push is performed before pull. Pull uses a commit-ordered change log, stable cursor, repeat-safe pages, tombstones and resync fallback; push acknowledgements distinguish accepted, duplicate, accepted-not-applied, and rejected. The server replay is authoritative. **[Approved, D-032…D-033, ADR-0003]** Client writes are limited to learning events, reading state, activation/suspension and saved session configurations as defined in D-033; content/exercises remain read-only on mobile in API v1.

### MCP call

MCP is in-process at `/mcp` using official TypeScript SDK v2, Streamable HTTP, stateless core; no stdio or legacy SSE. Each call authenticates its own bearer agent token, checks scope in the shared use case, validates typed schemas, audits writes, and returns structured output/errors. Destructive/bulk actions default to dry-run and require a revision-bound, expiring confirmation token; blast radius is capped. MCP cannot submit reviews or purge. **[Approved, D-035, D-038, D-047, D-054…D-056]**

### Export job

Export requests enqueue a PostgreSQL-backed job. Markdown is generated from stored Noetelia Markdown; PDF uses server-side HTML from the shared AST renderer and headless Chromium via Playwright. PDF work is isolated by disabled JavaScript, blocked network access except export-local resources, time/memory limits, and exclusion of private source copies. PDF export runs on demand, one job at a time. **[Approved, D-042, D-044, D-066; FR-EXP-001…006]** Reading a consistent content snapshot and persisting/polling job status/results are **[Proposed]** implementation mechanics.

### Background jobs

The queue is PostgreSQL-backed and uses pg-boss, selected at v0.1.0 against the D-076 criteria (`TECHNOLOGY_EVALUATION.md` §7); it is wired in `apps/server/src/jobs/queue.ts`. No Redis is introduced. Uses include exports, nightly backup generation, and owner-triggered media garbage collection. **[Approved, D-016, D-042, D-067]** Retry/idempotent-effect mechanics, exact backoff, non-PDF concurrency and queue-record retention settings are **[Proposed]** and require implementation validation; PDF concurrency is already fixed at one job (D-066).

## 7. Cross-cutting components

- **Authentication:** initial local password login only; Argon2id at least 19 MiB, t=2, p=1; minimum password length 15; blocklist, throttling, secure session cookies and CSRF protection. Setup and recovery use owner-operated container CLI single-use links, valid 15 minutes. OIDC/Authentik follows initial release. Device authorization uses Authorization Code + PKCE, Noetelia short-lived access token and rotating per-device refresh token. **[Approved, D-034, D-036]**
- **Authorization:** centralized scope map (`knowledge:read`, `knowledge:write`, `knowledge:delete`, `learning:read`, `learning:write`, `admin`); `admin` only on interactive owner session. **[Approved, D-038]**
- **Media:** SHA-256 content-addressed immutable files on persistent volume; database metadata; allow-listed types, sniffing, configurable size bounds, image metadata stripping and renditions, SVG sanitization/non-executable serving. **[Approved, D-016, D-049]**
- **Search:** PostgreSQL full-text search; extracted normalized AST text, German/English plus simple vectors, field weights/highlights, `pg_trgm` fuzzy title/tag support, cursor pagination. One application service for web, REST and MCP. **[Approved, D-043]**
- **Observability:** Pino structured JSON to stdout, request IDs, redaction of tokens/passwords/cookies/content excerpts; append-only database audit log retained indefinitely. `/health/live` checks process; `/health/ready` checks database and migrations. Optional authenticated Prometheus endpoint disabled by default; no telemetry/outbound observability calls. **[Approved, D-048]**

## 8. Open points for owner review

- **[Proposed]** Job retry/backoff, non-PDF concurrency, queue-record retention, export snapshot consistency and job-result polling need implementation selection and tests; the library itself is settled (pg-boss, D-076). The default queue policy is five retries with exponential backoff from five seconds (adjustable per queue). D-066 already fixes PDF concurrency at one job.
- The Open Questions log records T-006 (seeded PRNG/session equivalence) and T-010 (per-step evidence attribution for wave-3 branching scenarios) as learning/exercise-specification work, not architecture decisions. Preserve them in those owning specifications; do not infer resolution here.
