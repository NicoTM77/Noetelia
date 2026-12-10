# Noetelia

Noetelia is a personal, self-hosted platform for lifelong knowledge acquisition, organization,
understanding, retention and maintenance — a knowledge base, learning system, adaptive spaced
repetition engine and knowledge graph in one, operated without any embedded AI.

**Status:** planning baseline approved; implementation authorized (D-080) and starting with
milestone v0.1.0. No application code yet. Approved decisions and designs are indexed in the documentation.
The repository is public (D-006).

- Project documentation: [`docs/README.md`](docs/README.md)
- Original product brief: [`docs/source/ORIGINAL_BRIEF.md`](docs/source/ORIGINAL_BRIEF.md)
- Instructions for development agents: [`AGENTS.md`](AGENTS.md)
- Owner decisions: [`docs/DECISION_LOG.md`](docs/DECISION_LOG.md)
- Release scope and proposed work packages: [`docs/IMPLEMENTATION_ROADMAP.md`](docs/IMPLEMENTATION_ROADMAP.md)
- Requirements and verification mapping: [`docs/REQUIREMENTS_TRACEABILITY.md`](docs/REQUIREMENTS_TRACEABILITY.md)
- PR #1 owner baseline checklist: [`docs/BASELINE_REVIEW.md`](docs/BASELINE_REVIEW.md)

Branches: `main` holds tagged stable releases; `develop` is the integration branch.

## Licence

- Application, documentation and everything else in this repository unless stated otherwise:
  **GNU Affero General Public License v3.0 or later** (`AGPL-3.0-or-later`, see [`LICENSE`](LICENSE)).
- Contract artifacts in [`spec/`](spec/) (API specifications, schemas, test vectors):
  **Apache License 2.0** (`Apache-2.0`, see [`spec/LICENSE`](spec/LICENSE)), so independent
  clients can embed them freely.
