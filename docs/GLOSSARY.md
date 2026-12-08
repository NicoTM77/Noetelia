# Glossary

> **Status:** Draft. Definitions marked **[Proposed]** encode a design choice not yet approved.
> Use these terms consistently in documents, code, API and MCP schemas.

| Term | Definition |
|---|---|
| **Activation** | Transition of a learning objective from *dormant* (never scheduled automatically) to *active* (eligible for automatic scheduling). Triggered by reading progress or explicit user selection (FR-LIFE-004). Rules: D-024. |
| **Agent** | External software acting through MCP with its own credential (e.g. Axiom). Not part of Noetelia. |
| **Article** | First-class knowledge entity: a synthesized, structured explanation of a topic with TL;DR, sections, citations and attached objectives. |
| **Axiom** | Nico's Hermes Agent persona; principal MCP client. |
| **Citation** | A link from content (article span, section, claim, exercise, objective) to a *source*, with a locator (page, section, passage, timestamp) and a *citation kind*. |
| **Citation kind** | Whether the cited content is a *direct quotation*, a *paraphrase* or a *synthesis* (FR-SRC-004). |
| **Claim** | Optional, explicitly marked factual statement within a section body, with a stable ID; can be cited, verified, given volatility, disputed and linked to objectives (D-014). |
| **Client** | Any application using the API/MCP: web frontend, mobile companion, agent. Each authenticates with its own credential. |
| **Conceptual complexity** | Inherent difficulty of the material, set by author/agent/user. Distinct from personal difficulty and importance. |
| **Content version** | [Proposed] Monotonic version of a content entity; recorded in learning events to identify what was actually studied. |
| **Evidence dimension** | *Recognition*, *recall* or *application*, declared per representation (D-021). Understanding indicators use application evidence only (D-027; FR-ENG-004). |
| **Due** | An active objective whose scheduled review time has been reached. *Overdue*: due and past its scheduled time by a defined margin. |
| **Exercise** | Synonym: *exercise representation*. A concrete, typed way of testing a learning objective (flashcard, single-choice, slider, …). Defined by a versioned schema. |
| **Exercise type** | The interaction format of an exercise (FR-EX-010…020). |
| **Folder** | Node in the hierarchical organization tree (discipline/topic/subtopic). Each article has one *home folder* and optional *cross-listings* (D-017). |
| **Importance** | Pedagogical importance of an objective: *must remember*, *should remember*, *nice to know*. Not difficulty. |
| **Learning event** | Immutable, uniquely identified record of a learning interaction (e.g. a review with outcome), created by an authorized user client, possibly offline. MCP does not expose review submission (D-054). |
| **Learning objective** | The fundamental unit of learning: a piece of knowledge, concept, relationship or understanding the user should retain. Owns scheduling state. |
| **Learning path** | Ordered collection of articles, sections and objectives, either curated or derived from prerequisites. |
| **Learning phase / relearning phase** | Short-interval stages for new objectives and after lapses, before long-term scheduling. |
| **Mastery (estimated)** | Evidence-based per-objective recall probability, durability, dimension evidence and deterministic levels (D-027). Aggregates show activation coverage, mean retention, level distribution and importance separately, not one blended score. Never a claim about cognitive ability. |
| **Material change** | An explicitly classified `refined` or `superseded` revision with reason (D-030/D-051): refined makes affected active objectives due immediately; superseded resets their projected memory state to new, preserving history. Dormant/suspended state is unchanged with an unseen-change marker. Editorial changes have no learning-state effect. |
| **MCP** | Model Context Protocol — interface for external agents. |
| **Personal difficulty** | Difficulty for this user, derived from review performance. |
| **Practice (session)** | Studying outside the schedule (e.g. specific article). Reviews count by default; a practice-only session explicitly records events without scheduling effect (D-025). |
| **Reading state** | Per-section `not_started`, `in_progress` (automatic on opening), `completed` (explicit action); article state is derived. Separate from mastery and objective lifecycle (`dormant`, `active`, `suspended`, `retired`) (D-024). |
| **Recognition / Recall / Understanding** | Identifying correct information among alternatives / retrieving it unaided / applying or demonstrating comprehension in new contexts. |
| **Relationship** | Typed directed (or symmetric) link between entities: prerequisite, follow-up, related, references, … |
| **Remediation** | Support shown after an unsuccessful exercise: answer, explanation, sections, sources, prerequisites. |
| **Retention (estimated)** / **Retrievability** | Estimated probability of successful recall at a given time, according to the scheduler model. |
| **Revision** | Immutable historical snapshot of an entity's content and citations with author/client, timestamp and reason. |
| **Review** | A learning event that exercises an objective and records an outcome. Scheduling effect is explicit; practice-only and accepted-not-applied events retain history without changing the applicable projection (D-025/D-030/D-033). |
| **Section** | Hierarchical part of an article with title, optional summary and body; first-class entity with stable UUID and own version (D-013). |
| **Session** | A run of exercises generated from a *session configuration*: scope, eligibility, prioritization, limits. |
| **Source** | Original material (paper, book, video, website, documentation) from which knowledge is derived. |
| **Sync** | The protocol by which an offline client downloads content changes and uploads learning events/state. |
| **Tag** | Flat, cross-cutting label attachable to multiple entities. |
| **Target retention** | Desired probability of recall at review time; scheduler parameter differentiated by importance, defaults 0.93/0.90/0.85, configurable by class with no per-objective override (D-023). |
| **Test vector** | Language-independent input/expected-output case for evaluation, scheduling, session generation or sync semantics. |
| **Tombstone** | Record that an entity was deleted, retained so offline clients can apply the deletion. |
| **Verification** | Act of checking a piece of knowledge against sources for continued validity; independent of retention. |
| **Volatility** | Expected rate of factual change: *stable*, *slow-changing*, *evolving*, *time-sensitive*; drives verification intervals. |
