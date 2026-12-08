# Requirements traceability

> **Status:** Draft. Columns *Tests* and *Release* are filled once `TESTING_STRATEGY.md` and
> `IMPLEMENTATION_ROADMAP.md` exist. Every brief section with product content must map to at least
> one requirement, constraint or owning document; gaps are flagged.

## 1. Brief → requirements → owning specification

| Brief | Topic | Requirements / constraints | Owning spec | Open |
|---|---|---|---|---|
| B§1.1 | Existing environment | CON-008 | PROJECT_MANAGEMENT | Q-001…Q-006 |
| B§1.2 | Project scope, mobile boundary | CON-003, §1–2 of PROJECT_SCOPE | PROJECT_SCOPE | — |
| B§1.3 | Working principles | CON-012, README §1 | docs/README | — |
| B§2 | Vision, philosophy | P1–P8 | PROJECT_VISION | — |
| B§3.1 | Web application | FR-WEB-001/002 | UX_REQUIREMENTS | — |
| B§3.2 | REST API | FR-API-001…003 | API_SPECIFICATION | — |
| B§3.3 | MCP server | FR-MCP-001 | MCP_SPECIFICATION | — |
| B§4 | Strict AI separation | CON-001, CON-002 | PROJECT_SCOPE | Q-026 |
| B§5.1 | Articles | FR-KB-001…010 | KNOWLEDGE_MANAGEMENT | Q-010, Q-011, Q-017 |
| B§5.2 | Sources, provenance | FR-SRC-001…009 | SOURCE_PROVENANCE | Q-012, Q-013 |
| B§5.3 | Folders, tags, relationships | FR-ORG-001…007 | KNOWLEDGE_MANAGEMENT | Q-015, Q-016 |
| B§5.4 | Knowledge graph | FR-GRAPH-001…007 | KNOWLEDGE_MANAGEMENT, UX_REQUIREMENTS | Q-055 |
| B§5.5 | Learning paths | FR-PATH-001…006 | KNOWLEDGE_MANAGEMENT, LEARNING_ENGINE | Q-031 |
| B§6.1–6.2 | Objectives, importance, difficulty | FR-OBJ-001…008 | LEARNING_ENGINE | Q-023 |
| B§6.3 | Exercise types | FR-EX-001, 010…022 | EXERCISE_ENGINE | Q-028 |
| B§6.4 | Answer interaction, evaluation | FR-EVAL-001…005 | EXERCISE_ENGINE | — |
| B§6.5 | Variable representations | FR-EX-040…043 | EXERCISE_ENGINE, LEARNING_ENGINE | Q-021, Q-029 |
| B§7.1–7.2 | SRS, mastery dimensions | FR-ENG-001…006 | LEARNING_ENGINE | Q-020…Q-022, Q-027 |
| B§7.3 | Lifecycle | FR-LIFE-001…006 | LEARNING_ENGINE | Q-024 |
| B§7.4 | Sessions | FR-SES-001…010 | LEARNING_ENGINE | Q-025 |
| B§7.5 | Remediation | FR-REM-001 | LEARNING_ENGINE, UX_REQUIREMENTS | — |
| B§8 | Dashboard, gamification | FR-DASH-001…004 | UX_REQUIREMENTS | — |
| B§9.1 | Volatility | FR-MAINT-001…006 | KNOWLEDGE_MAINTENANCE | Q-060 |
| B§9.2 | Revisions | FR-REV-001…006 | KNOWLEDGE_MAINTENANCE | Q-061…Q-063 |
| B§9.3 | External maintenance workflow | FR-MAINT-007…009, CON-010 | KNOWLEDGE_MAINTENANCE, MCP_SPECIFICATION | — |
| B§10 | Axiom integration, MCP design | FR-MCP-002…005, CON-010 | MCP_SPECIFICATION | Q-064…Q-066 |
| B§10.1 | Acquisition initiated by user | Agent-configuration matter (CON-010); FR-MCP-005 attribution | PROJECT_SCOPE | — |
| B§11 | Search | FR-SRCH-001…005 | KNOWLEDGE_MANAGEMENT, API_SPECIFICATION | Q-053, Q-093 |
| B§12 | Mobile companion | CON-003, FR-MOB-001…017 | MOBILE_INTEGRATION_REQUIREMENTS, OFFLINE_SYNC_PROTOCOL | Q-040…Q-044 |
| B§13 | Authentication, security | FR-AUTH-001…008, NFR-SEC-001…011, CON-005, CON-011 | SECURITY | Q-043…Q-049 |
| B§14 | Deployment | CON-004, NFR-DEP-001…006, NFR-BAK-001 | DEPLOYMENT | Q-052, Q-058, Q-094 |
| B§15 | Export | FR-EXP-001…006 | KNOWLEDGE_MANAGEMENT | Q-054 |
| B§16 | Technology selection | NFR-MAINT-001, -003 | TECHNOLOGY_EVALUATION | Q-050…Q-058 |
| B§17 | API and data architecture | FR-API-004…006, NFR-INT-* | DOMAIN_MODEL, DATA_MODEL, API_SPECIFICATION | — |
| B§18 | Quality / NFR | NFR-* | NON_FUNCTIONAL_REQUIREMENTS | Q-091, Q-092, Q-094 |
| B§18.1 | Testing | PRC-TEST-001/002 | TESTING_STRATEGY | — |
| B§18.2 | CI integration | PRC-CI-001…004 | CI_CD | Q-001 |
| B§19 | Git and branching | CON-007, PRC-GIT-001…005 | GIT_WORKFLOW | Q-079, Q-082 |
| B§20 | CI/CD and GHCR | CON-006, PRC-CI-005…010 | CI_CD | Q-003, Q-004, Q-072, Q-073, Q-078 |
| B§21 | Versioning, release | PRC-REL-001…004 | RELEASE_MANAGEMENT | Q-070…Q-075, Q-077 |
| B§22 | Kanban, GitHub Project | PRC-PM-001…004 | PROJECT_MANAGEMENT, IMPLEMENTATION_ROADMAP | Q-080…Q-083 |
| B§23 | Documentation | NFR-DOC-001…003 | docs/README | — |
| B§24–25 | Planning workflow | CON-012 | OPEN_QUESTIONS | — |

## 2. Requirement → test → release

_Populated during Phase 4–5._
