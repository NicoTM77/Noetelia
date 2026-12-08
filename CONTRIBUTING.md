# Contributing to Noetelia

Thank you for your interest in contributing. Noetelia is currently in the planning phase; **implementation work and implementation-task creation are not authorized until the owner explicitly authorizes them** (CON-012). Documentation contributions may follow the repository workflow below.

## Before opening a contribution

- For implementation work, first check that the owner has authorized the implementation phase. The owner decides whether an outside issue becomes a task; opening an issue does not itself authorize work (D-063).
- Keep changes scoped, and link the relevant task/card and requirement IDs in the pull request. The project documentation in [`docs/README.md`](docs/README.md) is the authoritative map for requirements and decisions.
- Treat externally supplied content as untrusted input (CON-011). For security issues, follow the private reporting instructions in [`docs/SECURITY.md`](docs/SECURITY.md); do not put vulnerability details in a public issue or pull request. The security document is currently a planning placeholder, so if it does not provide a usable private channel, contact the repository owner privately rather than disclosing details publicly.

## Workflow

1. Branch from the latest `develop` and open a pull request targeting `develop`; do not target `main` for ordinary work. `main` is for releases, while `develop` is the integration branch (D-057; [`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md)).
2. Follow the proposed branch and commit conventions in [`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md): branch names use `<type>/<card-id>-<short-slug>` (types include `feat`, `fix`, `docs`, `test`, `ci`, `chore`, `refactor`); commits use Conventional Commits. The workflow document marks these conventions as proposed, pending approval.
3. Keep the pull request small and focused. Describe the change, reference its task/card and requirement IDs, and include tests and documentation updates required by the change.
4. Sign off every commit with a DCO `Signed-off-by` line (for example, `git commit -s`). CI checks this sign-off. There is no CLA. By contributing, you agree that the contribution is submitted under the repository's applicable inbound = outbound licence terms (D-063).
5. Do not merge until all required checks have passed on the exact current PR head. Rulesets enforce required checks when configured; while the CI skeleton is not yet in place, the merge rule is procedural for documentation PRs ([`docs/GIT_WORKFLOW.md`](docs/GIT_WORKFLOW.md), §5).

External pull-request CI runs without secrets. Do not include secrets in commits, logs, or pull-request content (D-058; [`AGENTS.md`](AGENTS.md)).

## Licensing

Inbound contributions are licensed under the same terms as the files they modify (D-063; D-011):

- Repository content outside `spec/`: **GNU AGPL v3.0 or later** (`AGPL-3.0-or-later`), see [`LICENSE`](LICENSE).
- Contract artifacts in `spec/`: **Apache License 2.0** (`Apache-2.0`), see [`spec/LICENSE`](spec/LICENSE).

Do not create files that combine content governed by both licences. Generated client code derived from `spec/` follows the `spec/` licence. Contributions must not introduce copied third-party code or text without compatible licensing and attribution, and dependencies shipped in the application must comply with the policy in D-007 ([`docs/DECISION_LOG.md`](docs/DECISION_LOG.md)).

## Tests and CI

Include tests that verify the change's acceptance criteria. The planned quality gates for pull requests include automated tests, linting, formatting, static analysis, type checking, application build, dependency vulnerability checks, and container build (PRC-CI-001/002). A failed validation prevents publication; PRs validate but do not publish (PRC-CI-005/006). The specific test matrix and required-check names are not yet defined: [`docs/TESTING_STRATEGY.md`](docs/TESTING_STRATEGY.md) and [`docs/CI_CD.md`](docs/CI_CD.md) are placeholders. Run the checks documented by the project when they become available, and do not claim a check passed unless it actually ran successfully.

## Further references

- [Git workflow](docs/GIT_WORKFLOW.md)
- [Decision log: D-057 and D-063](docs/DECISION_LOG.md)
- [Security](docs/SECURITY.md)
