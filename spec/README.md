# Noetelia contract artifacts

This directory will hold the machine-readable contracts that independent clients (in particular
the separate native mobile companion) implement against: OpenAPI documents, JSON Schemas for
content, exercises, learning events and session configurations, and language-independent test
vectors. Layout: to be decided (Q-076). Specifications in prose live in `../docs/`.

## Licence

Everything in this directory is licensed under the **Apache License 2.0** (see `LICENSE`,
SPDX: `Apache-2.0`), unlike the rest of the repository (AGPL-3.0-or-later). This allows any
client, including proprietary or app-store-distributed applications, to embed these artifacts.
Do not add third-party material here that cannot be distributed under Apache-2.0 (D-007, D-011).
