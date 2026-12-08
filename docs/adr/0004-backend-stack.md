# ADR-0004: Backend language and framework — TypeScript, Node.js 26 LTS, Fastify, modular monolith

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision log:** D-040
- **Related:** ADR-0001 (content format), ADR-0002 (scheduling), ADR-0003 (sync), D-019, D-034, D-035

## Context

Approved decisions require: one Noetelia-Markdown parser used both for browser live preview
(D-019) and server validation (D-012); JSON Schemas in `spec/` plus OpenAPI; FSRS-6 with a later
optimizer (D-020, D-026); a standards-conformant OAuth authorization server (D-034/D-035); an MCP
server for spec revision 2026-07-28; a single business layer shared by web, REST and MCP (B§10.3).
The owner's stated preference is TypeScript + React.

Library state verified 2026-12-08: `oidc-provider` v9.16.1 (MIT, OpenID-certified, panva);
MCP TypeScript SDK v2.4.0 (implements 2026-07-28; Fastify middleware; Apache-2.0/MIT transition);
Fastify v5.12.8 (MIT); `ts-fsrs` v6 (MIT; FSRS-6 and -7); Node.js 26 is the active LTS line
(Node 24 in maintenance LTS).

## Decision

- **Language/runtime:** TypeScript (strict, ESM) on **Node.js 26 LTS**.
- **HTTP framework:** **Fastify** with **TypeBox** schemas (validation, types, OpenAPI and
  JSON Schema generation from one source).
- **Architecture:** **modular monolith** (single deployable) in a **pnpm workspace monorepo**:
  - `packages/content` — Noetelia Markdown parser, AST, validation (browser + server);
  - `packages/learning` — scheduling policy, grade mapping, evaluation, session rules (pure,
    test-vector-driven);
  - `packages/domain` — business rules and use cases, framework-independent;
  - `apps/server` — REST, MCP, authentication adapters, persistence;
  - `apps/web` — React 19/Vite web frontend (D-041);
  - `spec/` — contract artifacts (Apache-2.0, D-011).
- **Rule:** domain and learning packages never import Fastify or other adapter frameworks;
  REST, MCP and web use the same use-case layer.

## Alternatives considered

- **Python (FastAPI + Pydantic, Authlib, py-fsrs):** strong validation and PDF tooling, but a
  second parser implementation in the browser (drift risk) and no shared types with the frontend.
- **Go (chi/Huma + sqlc):** compiled and explicit, but no shared parser/types with the frontend
  and the weakest Markdown/AST ecosystem for the chosen dialect.
- **NestJS:** heavier DI framework than needed.

## Consequences

- Shared parser and schemas eliminate a class of browser/server divergence.
- Node native modules (e.g. Argon2, image processing, FSRS optimizer binding) must be available
  for amd64 and arm64 (D-010) and comply with D-007.
- Subsequent choices resolve database/access (D-042: PostgreSQL 18, Kysely/node-postgres)
  and frontend (D-041: React 19/Vite). Queue choice remains open between pg-boss and Graphile
  Worker at implementation (D-042); exact auth/parser/media libraries must still be checked
  against the approved security, architecture and licence contracts.
