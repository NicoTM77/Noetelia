# Deployment

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** Container boundaries, Compose, configuration, volumes, health checks, migrations, upgrades, backup/restore, reverse proxy.

**Requirements in scope:** NFR-DEP-*, NFR-BAK-001, NFR-UPG-001

**Blocking questions:** Q-052, Q-058, Q-094 (see `OPEN_QUESTIONS.md`)

## Approved inputs

- **Registry access (D-003):** the image is private on GHCR. The host must `docker login ghcr.io`
  with a classic PAT whose **only** scope is `read:packages`. Verify an existing token's scopes
  before reuse; never use a token with `repo` or write scopes for pulling.

## Planned outline

1. Containers
2. Configuration
3. Storage
4. Health and migrations
5. Upgrade
6. Backup and restore
7. Reverse proxy
