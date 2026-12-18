# Contributing to Noetelia

> **Status:** Draft for baseline review (2026-12-08).

Thank you for your interest in contributing. Noetelia is currently in the planning phase; **implementation work and implementation-task creation are not authorized until the owner explicitly authorizes them** (CON-012). Documentation contributions may follow the repository workflow below.

## Before opening a contribution

- For implementation work, first check that the owner has authorized the implementation phase. The owner decides whether an outside issue becomes a task; opening an issue does not itself authorize work (D-063).
- Keep changes scoped, and link the relevant task/card and requirement IDs in the pull request. The project documentation in [`docs/README.md`](docs/README.md) is the authoritative map for requirements and decisions.
- Treat externally supplied content as untrusted input (CON-011). For security issues, follow [`docs/SECURITY.md` §7.1](docs/SECURITY.md#71-reporting-a-vulnerability-privately); do not put vulnerability details in a public issue or pull request. A working private-reporting channel is not yet asserted: use a confirmed private owner contact if already known, or request a private channel without disclosing details. SEC-P7 remains an owner setup proposal.

## Workflow

1. Branch from the latest `develop` and open a pull request targeting `develop`; do not target `main` for ordinary work. `main` is for releases, while `develop` is the integration branch (D-057; [`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md)).
2. Follow the proposed branch and commit conventions in [`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md): branch names use `<type>/<card-id>-<short-slug>` (types include `feat`, `fix`, `docs`, `test`, `ci`, `chore`, `refactor`); commits use Conventional Commits. The workflow document marks these conventions as proposed, pending approval.
3. Keep the pull request small and focused. Describe the change, reference its task/card and requirement IDs, and include tests and documentation updates required by the change.
4. Sign off every commit with a DCO `Signed-off-by` line (for example, `git commit -s`). CI checks this sign-off. There is no CLA. By contributing, you agree that the contribution is submitted under the repository's applicable inbound = outbound licence terms (D-063).
5. Do not merge until all required checks have passed on the exact current, up-to-date PR head and the required reviewer-agent review is complete. Owner code-owner approval applies to the sensitive paths in D-061 as amended by D-087 (workflows, `CODEOWNERS`, licences, `AGENTS.md`, `spec/openapi/scope-matrix.json`, authentication/authorization modules; the blanket `spec/**` entry is suspended until the v1 contract freeze, but security-sensitive, data-exposure and breaking spec changes still need the owner's approval, see [`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md) §5); release PRs are merged by the owner. Code-owner review with zero general approvals is verified on `develop` (2026-12-08, issue #5) and still to be verified on `main` at the v0.1.0 release; the CI checks now report on every PR, and until the owner has added them to the rulesets the check rule remains procedural ([`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md), §5).

External pull-request CI runs without secrets. Do not include secrets in commits, logs, or pull-request content (D-058; [`AGENTS.md`](AGENTS.md)).

## Licensing

Inbound contributions are licensed under the same terms as the files they modify (D-063; D-011):

- Repository content outside `spec/`: **GNU AGPL v3.0 or later** (`AGPL-3.0-or-later`), see [`LICENSE`](LICENSE).
- Contract artifacts in `spec/`: **Apache License 2.0** (`Apache-2.0`), see [`spec/LICENSE`](spec/LICENSE).

Do not create files that combine content governed by both licences. Generated client code derived from `spec/` follows the `spec/` licence. Contributions must not introduce copied third-party code or text without compatible licensing and attribution, and dependencies shipped in the application must comply with the policy in D-007 ([`docs/DECISION_LOG.md`](docs/DECISION_LOG.md)).

## Development setup and commands

The repository is a pnpm workspace (D-040): `apps/server` (Fastify), `apps/web` (React 19 + Vite), the framework-independent `packages/content`, `packages/learning` and `packages/domain`, the test-only `packages/contract-tests` (validates the `spec/` schemas, constants and conformance vectors; run it with `pnpm --filter @noetelia/contract-tests test`), and the Apache-2.0 contract tree `spec/` (layout per [`spec/README.md`](spec/README.md)). Module boundaries are defined in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §3–4; ESLint rejects framework imports in `packages/*`.

**Prerequisites:** Node.js 26 LTS (version in [`.node-version`](.node-version); enforced by `engines` and `engineStrict: true` in `pnpm-workspace.yaml`) and pnpm 12.26.0 (pinned by `packageManager` in the root `package.json`). Node 26 does not bundle Corepack, so install pnpm yourself, for example `npm install -g pnpm@12.26.0`.

Commands, run from the repository root (verified on a clean clone with Node 26.15.0 and pnpm 12.26.0):

| Command                               | Purpose                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`      | Install exactly the committed lockfile (use plain `pnpm install` when changing deps)       |
| `pnpm lint`                           | ESLint (typescript-eslint strict, type-checked) over the workspace                         |
| `pnpm format:check` / `pnpm format`   | Prettier check / rewrite (`docs/`, `spec/` and Markdown are excluded)                      |
| `pnpm typecheck`                      | `tsc` in every package (strict TypeScript, `tsconfig.base.json`)                           |
| `pnpm test`                           | Vitest unit tests in every package (no external services)                                  |
| `pnpm test:integration`               | Database/queue/health integration tests against a real PostgreSQL 18 (see below)           |
| `scripts/compose-smoke.sh`            | Compose smoke test: clean `docker compose up`, readiness, restart persistence (needs Docker) |
| `pnpm test:scripts`                   | Tests of the CI scripts (licence check, DCO check; no external services)                   |
| `pnpm licenses:check`                 | Production dependency licences against the D-007 allow-list (needs `pnpm install` first)   |
| `pnpm build`                          | Compile every package (`tsc` to `dist/`; `vite build` for `apps/web`)                      |
| `pnpm --filter @noetelia/server dev`  | Run the server from source (`PORT`, default 3000; `HOST`, default 127.0.0.1)               |
| `pnpm --filter @noetelia/server start`| Run the built server (`node dist/main.js`); `GET /health/live` answers `{"status":"ok"}`   |
| `pnpm --filter @noetelia/web dev`     | Vite dev server for the web placeholder                                                    |

**Integration tests (PostgreSQL 18).** `pnpm test:integration` needs a PostgreSQL 18 server and the environment variable `TEST_DATABASE_URL`, a connection string of a role that may `CREATE DATABASE` (the tests create and drop uniquely named databases and refuse to run against any other major version; without the variable they fail rather than skip). For example:

```sh
docker run -d --name noetelia-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:18-alpine
export TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres
pnpm test:integration
docker rm -fv noetelia-test-pg
```

**Running the stack.** `docker compose up -d` builds and starts the application and PostgreSQL 18; see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) §3–§6 for configuration, health endpoints and persistence. CI runs the integration tests and the Compose smoke test on every pull request (checks `Integration tests` and `Compose smoke test`, [`docs/CI_CD.md`](docs/CI_CD.md) §2.1); run them locally as above to reproduce a failure.

New dependencies need a licence check against D-007 and an exact pinned version (no ranges); list new runtime dependencies and their licences in the pull request. The image publication and release workflows are delivered by a later card; pull-request validation workflows exist (see below).

## Tests and CI

Include tests that verify the change's acceptance criteria. The planned quality gates for pull requests include automated tests, linting, formatting, static analysis, type checking, application build, dependency vulnerability checks, and container build (PRC-CI-001/002). A failed validation prevents publication; PRs validate but do not publish (PRC-CI-005/006). [`docs/TESTING_STRATEGY.md`](docs/TESTING_STRATEGY.md) and [`docs/CI_CD.md`](docs/CI_CD.md) are baseline-review drafts specifying test categories and gates, with detailed allocation/tool choices explicitly proposed. Pull-request validation is implemented in `.github/workflows/` (`ci.yml`, `policy.yml`); the required check names are listed in [`docs/CI_CD.md`](docs/CI_CD.md) §2.1, and the commands above reproduce each gate locally. Do not claim a check passed unless it actually ran successfully.

## Further references

- [Git workflow](docs/GIT_WORKFLOW.md)
- [Decision log: D-057 and D-063](docs/DECISION_LOG.md)
- [Security](docs/SECURITY.md)

**Security issues:** never report them publicly — follow [`.github/SECURITY.md`](.github/SECURITY.md) (GitHub private vulnerability reporting).
