# Noetelia learning engine: sourced findings

> **Status:** Research notes (input to decisions, not decisions). Produced by a research subagent on 2026-12-08; self-reported claims.
> Spot-checked by planning agent 2026-12-08: FSRS-7 exists in the official algorithm wiki; fsrs-rs v7.0.0 (2026-11-10) is the first release with FSRS-7; ts-fsrs latest is v6.0.1 (2026-11-22).
> Licences and versions must be re-verified at the pinned release before adoption.

**Research date: December 8, 2026.** This report distinguishes documented facts from product-design inferences. “Current” refers to sources available on that date; implementation release states can change.

## 1. FSRS and implementations

**Verified.** The latest numbered FSRS model found is **FSRS-7**, not FSRS-6. The Open Spaced Repetition algorithm wiki (edited November 16, 2026) describes FSRS-7 as a 34-parameter model combining short- and long-term stability / forgetting curves; its exact full formula and preset are documented in the spec. FSRS-6 remains important for compatibility: it has 21 weights, with a single forgetting curve

`R(t,S) = (1 + f·t/S)^(-w20)`, where `f = 0.9^(-1/w20) - 1`; consequently `R(S,S)=0.9`. Its published default weight vector is `[0.212,1.2931,2.3065,8.2956,6.4133,0.8334,3.0194,0.001,1.8722,0.1666,0.796,1.4835,0.0614,0.2629,1.6483,0.6014,1.8729,0.5425,0.0912,0.0658,0.1542]`. These are defaults, not necessarily suitable personalized weights. Desired retention is the target recall probability used to choose the next interval—not a guarantee that every item/user will realize that retention. Same-day reviews affect short-term memory/stability; learning and relearning steps are scheduler policy layered around the model, not an inherent fixed requirement. Fuzz/randomized interval adjustment is likewise policy and can change exact due dates. Consult the algorithm spec for FSRS-7 equations and defaults rather than applying FSRS-6’s curve to FSRS-7. [1]

The official implementation directory includes `fsrs-rs`, `ts-fsrs`, `py-fsrs`, `go-fsrs` and other ports, but supported model versions vary. The `fsrs-rs` v7.0.0 release added FSRS-7; Anki’s 25.09 release notes document FSRS-6 support (not evidence of FSRS-7 support). “FSRS-compatible” therefore does not identify a model version. The reviewed sources document no official cross-language certification/shared normative conformance suite. Treat that as **not found**, not proof none exists. License and maturity should be checked per pinned release before adoption; the project list alone is not a license guarantee. [2][3][4]

**Inference / recommendation.** For the future Swift client, pin a model version, weights, elapsed-time convention, scheduler policy, step configuration, rounding, and fuzz setting. Build Noetelia’s own language-neutral golden vectors and run them against server and Swift ports. Keep model-state parity separate from due-date policy parity.

## 2. Optimizer

**Verified.** FSRS optimizer (`fsrs-rs` / FSRS optimizer tooling) fits scheduler parameters to review histories; it needs timestamped review outcomes/ratings and sufficient representative observations. Sources describe training and held-out evaluation but do not support a universal minimum-review threshold: usable quantity depends on parameter count and log diversity. It can run server-side as ordinary computation; reproducibility requires pinning optimizer version, data, settings, and execution environment. Its method is gradient-based parameter fitting, not runtime generative AI or an AI service. Under Noetelia’s stated “no AI/ML at runtime,” periodically fitting parameters from the user’s own log is a product-owner policy question: neutral description is **offline statistical optimization / gradient-descent fitting**, not inference at review time. Verify current crate/package license at the chosen release before deployment. [5]

## 3. Alternatives

| Method | Character / fit |
|---|---|
| SM-2 | Public, compact ease-factor and interval rules; transparent baseline, but not a calibrated probabilistic recall model. [6] |
| SM-17/18 | Later SuperMemo algorithms use richer memory models, including difficulty/stability/retrievability. More complex; closed/proprietary compared with open FSRS, so unsuitable if independent Swift reimplementation/licensing is required without permission. [7] |
| Leitner | Simple box/level system driven by correct/incorrect review; easy to explain, little personalization and coarse intervals. A baseline, not a strong lifelong retention model. |
| HLR | Duolingo’s half-life regression predicts recall with `p=2^(-Δ/h)` and learns half-life from review/user/item features. Evidence is from large-scale language learning; gains may not transfer to one self-hosted user with sparse logs. [8] |
| Ebisu | Open Bayesian per-item forgetting/recall model; updates from quiz outcomes and predicts recall probability at future times. Useful with small/irregular histories, but a separate scheduling policy and prior choices are needed. [9] |

**Inference.** FSRS is the most practical default among these for a modern, locally reproducible flashcard scheduler with accumulated logs. For cold-start, compare it against transparent SM-2 or an Ebisu-style state. None directly solves the semantics of multi-format learning objectives.

## 4. Objectives, formats, and evidence

**Verified.** Retrieval-practice research finds benefits across short-answer, multiple-choice, and hybrid formats, but transfer depends on format, cues, feedback, and tested direction; success on a term→definition prompt does not guarantee definition→term recall. It does not justify a universal numerical conversion from MCQ success to free recall. Anki/FSRS schedule cards; sibling-card burying is an app policy to avoid immediately seeing related cards, not shared objective-level mastery. [10][11][12]

**Three deterministic options (product inference):**
1. **One FSRS state per objective; weighted rating mapping.** Map auto-grade + format + response time to Again/Hard/Good/Easy. Simple and low review burden; risks over-crediting recognition/guessing. Calibrate weights experimentally, not as established fact.
2. **Separate states by mastery dimension** (recognition, recall, understanding), optionally sharing objective-level content. Honest about distinct skills; greater review workload and more state.
3. **Objective state plus per-representation evidence/statistics.** Schedule a shared objective while tracking format-specific success, latency, confidence, and coverage; adjust deterministic grade mapping or require format rotation. Flexible, but custom policy and more validation.

Use explicit feedback; do not treat a lucky MCQ guess or fast recognition as equivalent to unaided recall. Consider latency only as a transparent, bounded modifier after evaluating accessibility, device, and question-length confounds.

## 5. Cramming, early reviews, overdue reviews

**Verified.** Anki filtered decks distinguish cram practice that does not reschedule from reviews that update scheduling; early review behavior can apply a sliding adjustment. FSRS uses actual elapsed time and recall outcome; a long delay should not be represented as invented missed reviews. A higher desired retention shortens intervals/increases workload. [13][14]

**Inference.** Record actual timestamps. Let users choose “practice only” (log for analytics, no scheduler state update) versus “counts as review.” For a counted early review, pass actual elapsed time and pin the policy. For very long gaps, update from actual elapsed interval and rating; test numerical extremes and guard interval/date overflow. Keep temporary exam cramming separate from the long-term retention target.

## 6. Floating point and portability

**Verified / limitation.** Matching equations and IEEE-754 doubles alone does not ensure bit-identical `exp`/`pow` results across language math libraries. Ports can also differ in elapsed-time precision, date handling, rounding, step behavior, fuzz, and interval caps. The reviewed documentation does not establish a universal cross-port bitwise guarantee. [15][16]

**Recommendation.** Define conformance as numeric tolerance for intermediate recall/stability plus exact equality for specified rounded scheduling outputs, unless a shared math implementation is adopted. Disable fuzz in golden vectors (or inject a seeded RNG); test new/review ratings, same-day/fractional time, early/overdue cases, interval boundaries, and each policy separately. Store vectors as JSON with model version, weights, timestamps, options, expected intermediate values, and final due time.

## Recommendation and owner decisions

Start with a pinned open FSRS version and deterministic server/Swift shared vectors; treat scheduler policy as a separate module. Model objectives and exercise representations explicitly, preferably objective state plus per-format statistics as a first iteration; preserve enough event data to later compare one-state versus dimension-specific states. Keep cram practice non-rescheduling by default. Allow an opt-in, offline per-user optimizer only if the product owner considers gradient-descent fitting compatible with “no AI/ML”; it is not runtime AI.

**Open questions:** (1) Is offline parameter fitting allowed? (2) Which objective dimensions must independently reach target retention? (3) What evidence mapping is acceptable for MCQ, slider, ordering, and self-rating? (4) Is determinism defined as bitwise state equality or toleranced state plus exact due dates? (5) Which FSRS version is stable enough to pin, and what minimum history will Noetelia require before personalization?

## Sources

[1] Open Spaced Repetition, “The Algorithm,” updated Nov. 16, 2026: https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm
[2] Implementations directory: https://github.com/open-spaced-repetition/awesome-fsrs
[3] fsrs-rs releases: https://github.com/open-spaced-repetition/fsrs-rs/releases
[4] Anki FSRS implementation/release notes: https://github.com/open-spaced-repetition/fsrs4anki/releases
[5] FSRS optimizer documentation: https://open-spaced-repetition.github.io/ts-fsrs/guide/optimizer/ ; source: https://github.com/open-spaced-repetition/fsrs-rs
[6] SM-2 description: https://super-memory.org/english/ol/sm2.htm
[7] SuperMemo algorithm history: https://super-memory.org/archive/help/smalg.htm
[8] Settles & Meeder, “A Trainable Spaced Repetition Model for Language Learning,” ACL 2016: https://aclanthology.org/P16-1174/
[9] Ebisu reference project: https://github.com/fasiha/ebisu
[10] Karpicke, “Retrieval-Based Learning: A Decade of Progress”: https://files.eric.ed.gov/fulltext/ED599273.pdf
[11] Rickard et al., “Retrieval Practice and Transfer Between Fact Terms and Definitions”: https://rickardlab.ucsd.edu/pdf/PR_JEPA_2017.pdf
[12] Smith & Karpicke, “Retrieval practice with short-answer, multiple-choice, and hybrid tests”: https://pubmed.ncbi.nlm.nih.gov/24059563/
[13] Anki Manual, “Filtered Decks & Cramming”: https://docs.ankiweb.net/manual/filtered-decks
[14] Anki FSRS FAQs: https://docs.ankiweb.net/faqs/frequently-asked-questions-about-fsrs
[15] ts-fsrs repository: https://github.com/open-spaced-repetition/ts-fsrs
[16] Rust `f64` documentation: https://doc.rust-lang.org/std/primitive.f64.html
