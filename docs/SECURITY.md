# Security

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** Threat model, authentication (web, mobile, MCP), authorization scopes, session/token lifecycle, content sanitization, uploads, audit, secrets, proxy trust, supply chain.

**Requirements in scope:** FR-AUTH-*, NFR-SEC-*

**Blocking questions:** Q-043…Q-049 (see `OPEN_QUESTIONS.md`)

## Approved inputs

- Authentication: D-034 (device tokens), D-035 (agent tokens), D-036 (local password baseline; OIDC after initial release).
- Principals and scopes: D-037, D-038. Baseline: ASVS 5.0.0 L2 (D-039). Media handling: D-016.

## Planned outline

1. Threat model
2. Authentication
3. Authorization
4. Content safety
5. Audit
6. Secrets
7. Supply chain
