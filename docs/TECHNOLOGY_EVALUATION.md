# Technology evaluation

> **Status:** Draft for baseline review (2026-12-08).
>
> **Owns:** Selected technology inventory, alternatives, licensing and implementation-time open choices.
>
> **Requirements in scope:** NFR-MAINT-001, NFR-SEC-007, NFR-DEP-001, PRC-CI-010, B§16.

## 1. Evaluation criteria

Selections must support the approved modular monolith, shared web/REST/MCP use cases, the Noetelia Markdown parser shared between browser and server, independent mobile-client contracts, deployment on `linux/amd64` and `linux/arm64`, operation without mandatory runtime cloud services, maintainability, and D-007 licensing. Version-sensitive dependencies must be pinned in the lockfile and checked against the exact shipped dependency tree and architectures. **[Approved, D-007, D-010, D-040; NFR-MAINT-001, NFR-DEP-004…006]**

## 2. Selected stack

| Area | Selection | Version / status | Licence / trace |
|---|---|---|---|
| Runtime and language | Node.js + TypeScript strict, ESM | Node.js 26 LTS; dependency versions pinned during implementation | Node.js MIT; D-040 / ADR-0004 |
| HTTP server / schemas | Fastify + TypeBox | Fastify v5.12.8 recorded; TypeBox pinned at implementation | MIT; D-040 / ADR-0004 |
| Workspace | pnpm monorepo | pnpm version pinned in repository tooling at implementation | Tooling only; D-040 |
| Web UI | React SPA, Vite, TanStack Router/Query, React Aria Components, Tailwind CSS, CodeMirror 6, KaTeX | React 19; exact package versions pinned at implementation | Mostly MIT/permissive; individually audited by CI; D-041 |
| Database / access | PostgreSQL 18, Kysely, node-postgres (`pg`) | PostgreSQL 18.x (integration-tested on 18.7); Kysely 0.29.9 and `pg` 8.23.1 pinned in `apps/server/package.json` | PostgreSQL License (permissive); Kysely MIT; node-postgres MIT; D-042 |
| Search | PostgreSQL full-text search, German and English configurations plus simple vectors; `pg_trgm` | Bundled PostgreSQL capabilities | PostgreSQL License; D-043 |
| Scheduling | FSRS-6 policy in `packages/learning`; `ts-fsrs` v6 is an evaluated candidate | Model pinned to FSRS-6; library adoption/package version must be pinned and validated | MIT; D-020, D-040; library v6 supports FSRS-6/-7 per recorded research |
| Citation formatting | `citeproc-js` (`citeproc`) | v2.5.0 recorded; exact package release pinned at implementation | AGPL-3.0-or-later option; approved by ADR-0005 / D-045. CSL style/locale attribution retained; not in `spec/`. |
| MCP | Official MCP TypeScript SDK v2 | v2.4.0 recorded; protocol 2026-07-28; in-process `/mcp`, Streamable HTTP, stateless core | Apache-2.0/MIT transition noted in ADR-0004; verify exact distributed package licence at pin; D-047 |
| Export | Markdown from stored Noetelia Markdown; Playwright + headless Chromium for PDF | Version pinned at implementation; both architectures required | Playwright Apache-2.0; Chromium components/licenses audited in shipped image; D-044 |
| Knowledge graph | Cytoscape.js + `cytoscape-dagre` / `@dagrejs/dagre` | Versions pinned at implementation | MIT; D-046 |
| Logging | Pino | Pino 10.4.0 pinned in `apps/server/package.json` (inside Fastify 5.12.8's accepted range, so one copy is installed) | MIT; D-048 |
| Media | Filesystem persistent volume behind storage interface; SHA-256 content addressing | No external object-store dependency in initial design | No additional service; D-016, D-049 |
| Background jobs | PostgreSQL-backed worker queue | **pg-boss 12.41.0** (selected at v0.1.0; evidence in §7) | MIT; D-042, D-076 |
| Authentication | Local password/session initially; mature OAuth/OIDC server library for initial-release device authorization; upstream OIDC/Authentik login after initial release; Argon2id | Argon2 library and OAuth/OIDC server library not selected yet | Must pass D-007 and security/architecture review; D-034…D-036, D-065, ADR-0004 |
| Image security | Content sniffing, SVG sanitization, image metadata stripping and renditions | Image-processing/sanitization libraries not selected; upload malware scanning is only a proposal | Must pass D-007 for shipped components; D-016 |
| Licensing / supply chain | CI licence check, vulnerability scanning, lockfile, pinned actions, attestations/SBOM | CI tools pinned at implementation | D-007, D-058 |

“Version pinned at implementation” is intentional: the decisions fix the stack and some evaluated versions, but do not approve exact versions for every dependency. Do not silently treat an unpinned package version as an approved commitment. **[Approved, D-040…D-049, D-058]**

## 3. Alternatives considered and rationale

| Area | Selected | Recorded alternatives / proposed comparisons | Rationale and trace |
|---|---|---|---|
| Backend | TypeScript, Node.js 26, Fastify + TypeBox | Python/FastAPI/Pydantic; Go/chi or Huma; NestJS | Python and Go have credible ecosystems but lack the same shared parser/types with React; NestJS adds a heavier DI framework than needed. TypeScript supports the common parser and shared types. **[Approved, D-040, ADR-0004]** |
| Database | PostgreSQL 18 separate container | PostgreSQL 19; SQLite server database **[Proposed comparison]** | Owner selected PostgreSQL 18 over 19; support end 2030-11-14 is recorded in D-042. Relational constraints, transactions, JSONB, FTS and the job queue fit the approved architecture. This does not select the separate mobile project's storage technology. **[Approved selection, D-042]** |
| Search | PostgreSQL FTS + `pg_trgm` | Dedicated search engine | Avoid index synchronization and another service at expected scale; revisit only after measured ranking/latency need and ADR. **[Approved, D-043]** |
| Sync | Custom cursor pull + idempotent event push | General-purpose sync engines | Content is server-owned/read-only on mobile and learning writes are event-oriented; semantic reconciliation remains application-specific. **[Approved, D-032, ADR-0003]** |
| Web | React/Vite SPA | Next.js SSR; SvelteKit **[Proposed comparisons, not recorded owner rejections]** | React/Vite and same-origin static serving are selected; SSR is not in v1. **[Approved, D-041]** |
| Editor | CodeMirror 6 source editor with live AST preview | Initial WYSIWYG editor | Source editing preserves Noetelia Markdown; WYSIWYG excluded from initial release unless later ADR guarantees lossless round-trip. **[Approved, D-019]** |
| Graph | Cytoscape.js + Dagre layout | elkjs; React Flow **[Proposed comparison]** | Cytoscape and layout dependencies are MIT; elkjs requires EPL/GPL licensing and an ADR. **[Approved selection, D-046]** |
| Citations | citeproc-js under AGPL-3.0-or-later | Built-in formatter; `@citation-js/plugin-csl` | Established CSL processor; same underlying citeproc-js licence. Built-in formatter remains fallback if processor becomes unusable. Allowed under D-007 by ADR-0005. **[Approved, D-045]** |
| PDF | Headless Chromium with Playwright, from server-rendered AST HTML | Typst; WeasyPrint | Chromium/Playwright chosen for HTML renderer fidelity and math; Typst conversion from TeX math incomplete, WeasyPrint adds Python runtime/pre-rendering. **[Approved, D-044]** |
| Media | Content-addressed persistent volume | S3-compatible service | S3-compatible backend is possible only by future ADR; no built-in downloader. **[Approved, D-016, D-049]** |
| Scheduler | FSRS-6 with Noetelia policy and vectors | Custom scheduler; automatic FSRS model upgrade | Established scheduler and reproducible policy; model changes require ADR and replay. Optimizer is post-initial-release and user-triggered. **[Approved, D-020, D-026]** |
| Authentication | Local passwords first; device tokens; OIDC after initial release | OIDC-only initial; TOTP/passkeys | Owner approved local login first. OIDC/Authentik and MCP OAuth are later milestones; TOTP/passkeys not planned now. **[Approved, D-034…D-036, D-065]** |
| Database-backed jobs | PostgreSQL queue (pg-boss) | Redis queue; Graphile Worker | No Redis. pg-boss was chosen over Graphile Worker against the D-076 criteria; see §7. **[Approved, D-042, D-076]** |

## 4. Licence policy compliance (D-007)

| Shipped component class / selection | Policy result | Required control |
|---|---|---|
| MIT, BSD-2/3-Clause, Apache-2.0, ISC, 0BSD, Zlib | Allowed | Preserve required notices; CI inventory and allow-list. |
| MPL-2.0 | Allowed | Preserve licence and file-level obligations. |
| `citeproc-js` AGPL-3.0-or-later | Allowed by explicit ADR-0005 | Record licence choice and notices; do not copy bundled CSL styles/locales into Apache-2.0 `spec/`. **[Approved, D-045]** |
| LGPL, GPL, AGPL (other than explicit citeproc approval), EPL, SSPL, BUSL/BSL, Elastic, Commons-Clause, other source-available | Not allowed without approved ADR | Block in CI unless a specific owner-approved ADR authorizes it. |
| Chromium and transitive runtime/image dependencies | Not blanket-approved by name | Inventory exact distribution and notices; verify no prohibited licence in shipped image, including both architectures. |
| Development-only tooling not distributed | Unrestricted under D-007 | Still lock and scan as required by supply-chain policy. |
| `spec/` contracts, schemas, test vectors | Apache-2.0; must contain no third-party material preventing permissive licensing | Keep project code/dependencies and CSL assets out of `spec/`; generated client code derived from spec follows Apache-2.0. **[Approved, D-007, D-011, D-059]** |

## 5. Implementation-time selections

These are explicitly not settled by the current decisions:

1. ~~pg-boss versus Graphile Worker~~ — **resolved at v0.1.0: pg-boss**, see §7. **[Approved, D-042, D-076]**
2. Argon2id Node library and OAuth/OIDC authorization-server library. Select mature, maintained, standards-conformant implementations; verify Argon2id parameters and RFC 8252 flow, token rotation/revocation, licensing, native amd64/arm64 support, and avoid hand-rolled token cryptography. **[Approved constraints, D-034…D-036, ADR-0004]**
3. Image processing and malware/image scanner. Choose an allow-list-compatible implementation; assess SVG sanitization, EXIF removal, responsive renditions, security updates, licensing, and native multi-architecture availability. D-016 does not itself require an antivirus scanner; whether to include one is an implementation proposal.
4. Exact package versions for unversioned selections, including React 19 ecosystem packages, Vite, TypeBox, Playwright/Chromium, Cytoscape, and KaTeX. Pin and record exact resolved versions and licences at implementation. (Kysely, node-postgres, Pino and pg-boss are pinned; see §2.)
5. Exact CI image-scanner tool/version; D-058 requires SHA-pinned scanner action/tool and blocks fixable critical findings, but does not choose product.

## 6. Open points for owner review

- **[Proposed]** Include an upload malware-scanning step only if a maintained scanner is compatible with D-007, both architectures, and the offline runtime constraint; no approved decision currently mandates it.
- The version table distinguishes recorded versions from implementation-time pins; no additional package version is approved by this document.

## 7. Job-queue selection (D-076)

**[Approved criteria, D-076; selection made at v0.1.0]** Criteria: amd64/arm64 support, maintenance
activity, transactional enqueue, retry/backoff, scheduled jobs. Both candidates are MIT. Evidence
(registry facts and a runtime spike on PostgreSQL 18.7 / Node 26) is in
[`research/2026-12-08-job-queue-spike.md`](research/2026-12-08-job-queue-spike.md); the table
summarises it.

| Criterion | pg-boss 12.41.0 | Graphile Worker 0.18.1 |
|---|---|---|
| amd64 / arm64 | Pure JavaScript, no native files; run on amd64, arm64 inherits the same code | Same (pure JavaScript); run on amd64 |
| Maintenance | 69 releases in 2026, latest 2026-12-04; stable 12.x line | 6 releases in 2026, latest 2026-12-02; still 0.x, `graphile-config` is `0.0.1-beta` |
| Transactional enqueue | `send(…, { db })` accepts any `executeSql` adapter; a job sent inside a Kysely transaction exists only after commit (spike and `queue.integration.test.ts`) | `graphile_worker.add_job()` SQL function inside the caller's transaction; commit/rollback verified in the spike |
| Retry / backoff | Per-queue `retryLimit`, `retryDelay`, `retryBackoff`; attempts at 0.2 s, 1.7 s, 4.2 s observed | Built-in exponential backoff, 25 attempts by default; attempts at 0.2 s, 3.2 s, 10.7 s observed |
| Scheduled jobs | `startAfter` (ran after 2.0 s) and `schedule()` cron stored in the database; cron fired within 70 s only after lowering `cronMonitorIntervalSeconds` (default 30 s: 0 runs in the 70 s window) | `run_at` (ran after 2.0 s) and cron items (fired once in 70 s) |
| Dependencies and D-007 | 24 packages, all on the allow-list (MIT, ISC, Apache-2.0, MIT OR CC0) | 60 packages including `argparse` (**Python-2.0**, not on the allow-list) |

**Decision: pg-boss 12.41.0.** It meets every criterion, runs on the application's existing
node-postgres pool through one small adapter, joins Kysely transactions for transactional
enqueue, is in a stable major line with frequent releases, and has a smaller dependency tree whose
licences are all D-007-compliant. Graphile Worker also meets the runtime criteria; the 0.x
version line and the `Python-2.0` licence in its tree (which would need an owner decision) made
it the second choice.

**Integration (`apps/server/src/jobs/queue.ts`).** A small `JobQueue` interface wraps pg-boss
(`createQueue`, `enqueue`, `work`, `schedule`, `start`, `stop`) so that domain code never imports
the library. Queues default to five retries with exponential backoff from five seconds
(`docs/ARCHITECTURE.md` §6 leaves exact values as implementation proposals). The queue starts
after the database migrations and before the HTTP listener, and stops with the application.

**Consequences and limits.**

- pg-boss keeps its state in its own `pgboss` schema and migrates that schema itself in `start()`
  (advisory-locked, so concurrent starters are safe). Those migrations are therefore not part of
  the application's migration list; a failure still stops start-up because `start()` completes
  before the listener opens. The database role needs `CREATE` on its database (the Compose role
  owns it).
- Upgrading pg-boss can change its schema; treat a pg-boss version bump like a migration (test
  against the previous release's data) and pin it exactly, as now.
- Switching to Graphile Worker later is a contained change behind `JobQueue`, plus a data
  migration of any pending jobs.
- arm64 execution of the queue is not covered by this card's evidence; the multi-architecture
  smoke tests of the image pipeline (D-010) cover it.

> **[Approved, D-076]** Trash auto-emptying is an owner-configured admin policy (default off), executed by a system job with per-run audit; agents cannot change or trigger it. The audit log stores IDs/metadata only, never content; entries survive purges with references marked `purged`; each purge is audited (principal, timestamp, counts, reason). Job-queue library is selected at v0.1.0 against fixed criteria.

> **[Approved, D-077]** File controls: raster re-encoding; SVG sanitization; PDFs download-only; video/audio played via media elements with validated type; `nosniff` and sandboxing CSP on all media; authenticated uploads. Optional ClamAV sidecar (Compose profile, default off; quarantine-until-scanned when enabled). Without scanner: documented ASVS exception with these compensating controls. Revert remains per change (no bulk revert).
