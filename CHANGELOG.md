# Changelog

Release notes of the Noetelia application (D-057; `docs/RELEASE_MANAGEMENT.md` §6). Each release
section is finalized in its release-preparation PR; the GitHub Release is generated from it. Changes
to the contract artifacts under `spec/` are recorded separately in
[`spec/CHANGELOG.md`](spec/CHANGELOG.md) (D-059). Versioning follows Semantic Versioning; before
`1.0.0` a minor release may contain breaking changes, which are flagged explicitly.

## [0.1.0] - Foundation

First release of Noetelia (milestone `v0.1.0`, D-065). It delivers the project foundation: the
repository and CI/CD, the container image and its publication pipeline, the database and Docker
Compose deployment, local owner authentication with an audit log, and the Markdown parser and
contract specifications that later releases build on. It is not a usable knowledge base yet: there is
no knowledge-base, learning, MCP or sync functionality (planned for `0.2.0` and later,
`docs/IMPLEMENTATION_ROADMAP.md`).

### Compatibility and operator impact

- **Breaking changes:** none. This is the first release; there is no earlier release to be
  incompatible with.
- **Upgrade path:** none. There is no supported upgrade from an earlier version. Install it fresh.
  Upgrade and rollback rules for later releases are in
  `docs/DEPLOYMENT.md` §8 (migrations are forward-only; back up before every
  upgrade).
- **API and contracts:** REST lives under `/api/v1` and the API and sync protocol are versioned
  independently of the application (D-057, D-059). Version 1 of the contracts is not frozen before
  `0.5.0` (D-068); see `spec/CHANGELOG.md` for what this release adds.
- **Persisted data:** migrations `0001_baseline`, `0002_identity` and `0003_audit_log` are applied in
  one transaction at start-up (see Installation below).

### Installation

- Image: `ghcr.io/nicotm77/noetelia:0.1.0` (also `:latest`), a multi-architecture manifest for
  `linux/amd64` and `linux/arm64`, pulled anonymously. Pin the version tag in production; `:dev` is
  for development only (`docs/DEPLOYMENT.md` §2). This GitHub Release lists the image digests and the
  `gh attestation verify` command for checking the provenance and SBOM attestations.
- Deployment: Docker Compose with `app` and PostgreSQL 18 (`compose.yaml`). The database password is
  generated once into a volume and nothing else needs to be configured for a local evaluation
  (`docs/DEPLOYMENT.md` §3).
- **Select the 0.1.0 image.** Compose defaults to the `:dev` image (`NOETELIA_IMAGE` defaults to
  `ghcr.io/nicotm77/noetelia:dev`) and builds it from the checkout when it is absent, so a plain
  `docker compose up -d` does not run this release. To run 0.1.0, set
  `NOETELIA_IMAGE=ghcr.io/nicotm77/noetelia:0.1.0` (for example in `.env`; see `.env.example` and
  `docs/DEPLOYMENT.md` §3) and pull it before starting: `docker compose pull app` followed by
  `docker compose up -d`.
- Configuration: set `NOETELIA_PUBLIC_ORIGIN` to the `https://` origin users open (and
  `NOETELIA_TRUSTED_PROXIES` to your reverse proxy) before exposing the application. The variables are
  listed in `docs/DEPLOYMENT.md` §4 and `.env.example`.
- First sign-in: `docker compose exec app noetelia auth setup` prints a single-use link (valid for 15
  minutes) that sets the owner password; `noetelia auth recover` does the same after a forgotten
  password (`docs/DEPLOYMENT.md` §4).
- Migrations: forward-only, applied automatically at start-up before the HTTP listener opens;
  `/health/ready` is green only when the database is reachable and the migrations are current.
  Start-up exits with status 1 on any migration failure (`docs/DEPLOYMENT.md` §6).
- Reverse proxy and TLS: terminate TLS at your own proxy and keep the security headers the
  application sends (`docs/DEPLOYMENT.md` §4–§5).

### Added

- **Monorepo** (#3): pnpm/TypeScript workspace with `apps/server` (Fastify), `apps/web` (React/Vite
  placeholder), the framework-independent packages `content`, `learning` and `domain`, and the
  `spec/` layout; Node.js and pnpm versions are pinned and import-boundary rules are enforced by
  lint.
- **CI validation** (#4): pull-request and `develop`/`main` validation (lint, format, typecheck, unit,
  integration, build, licence policy, DCO sign-off, dependency review, workflow analysis); required
  check names are listed in `docs/CI_CD.md` §2.1.
- **Code owners** (#5): `CODEOWNERS` for the sensitive paths, with enforcement on `develop` verified;
  enforcement on `main` is part of the release checklist.
- **Container image and release pipeline** (#6): a multi-stage, non-root image built and smoke-tested
  natively for `linux/amd64` and `linux/arm64` with a vulnerability scan; the `:dev` publication from
  `develop` with provenance and SBOM attestations; the `Release` workflow (also run as a dry run on
  pull requests) that publishes `X.Y.Z`/`latest` and creates the Git tag and GitHub Release from this
  changelog after the owner merges the release PR (`docs/CI_CD.md` §4–§5).
- **Database, health and Compose** (#9): PostgreSQL 18 with forward-only Kysely migrations
  (`0001_baseline`), a pg-boss job queue (D-076), `/health/live` and `/health/ready`, structured JSON
  logs with secret redaction and request IDs, configuration through environment variables or secret
  files, and the Compose deployment with persistent volumes.
- **Local authentication and audit log** (#10): single owner, Argon2id passwords with an offline
  blocklist, server-side sessions (`__Host-` cookie, CSRF protection), progressive login throttling,
  `/api/v1/auth/*` and `/api/v1/sessions` endpoints, the `noetelia auth setup|recover` CLI, the
  server-served `/login` and `/auth/link` pages with their security headers, and an append-only audit
  log (migrations `0002_identity`, `0003_audit_log`). Local password login is single-factor: add a
  second factor or OIDC before exposing the application beyond a private network (D-036, R-017).
- **Contract specifications** (#7, #8; `spec/`): REST wire conventions, the operation/scope matrix and
  conformance vectors (new operation `auth.link.redeem` included), and the Noetelia Markdown dialect,
  normalized AST and provenance rules with fixtures and conformance tests (`packages/contract-tests`).
- **Markdown parser** (#11): `@noetelia/content` parses Noetelia Markdown into the normalized AST or
  located errors `NMD-E001…E038`, with bounded input size and nesting and no HTML or unsafe URLs.

### Known limitations

- No knowledge-base, learning, MCP, sync, media or backup functionality is part of this release; the
  web application is a placeholder apart from the sign-in pages.
- Built-in backup and restore are not implemented yet; back up the Compose volumes yourself
  (`docs/DEPLOYMENT.md` §7).
- Upgrade and PostgreSQL-major-upgrade procedures are documented but there is no earlier release to
  upgrade from (`docs/DEPLOYMENT.md` §8).
- Login is single-factor by owner-approved exception EX-001 (private-network deployment); deployment
  evidence for the final exposure model is still pending (`docs/SECURITY.md` §10).
