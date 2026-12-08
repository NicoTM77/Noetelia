# Deployment

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** Container boundaries, Compose, configuration, volumes, health checks, migrations, upgrades, backup/restore, reverse proxy.

**Requirements in scope:** NFR-DEP-*, NFR-BAK-001, NFR-UPG-001

**Blocking questions:** Q-052, Q-058, Q-094 (see `OPEN_QUESTIONS.md`)

## Approved inputs

- **Registry access (D-009):** the image is public on GHCR; hosts pull anonymously. No registry
  credential is required or should be configured for Noetelia.

## Planned outline

1. Containers
2. Configuration
3. Storage
4. Health and migrations
5. Upgrade
6. Backup and restore
7. Reverse proxy
