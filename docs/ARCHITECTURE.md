# Architecture

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** System structure (modular monolith is a preference, not a decision), module boundaries, shared application-service layer for web/REST/MCP (CON-009), runtime and deployment views.

**Requirements in scope:** CON-*, NFR-MAINT-*, NFR-INT-001

**Blocking questions:** Q-050…Q-058, Q-040 (see `OPEN_QUESTIONS.md`)

## Planned outline

1. Context diagram
2. Containers
3. Modules and dependency rules
4. Cross-cutting concerns (auth, audit, validation, errors)
5. Runtime scenarios
