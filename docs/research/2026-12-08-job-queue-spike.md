# Job-queue spike: pg-boss vs. Graphile Worker (D-076)

> **Status:** Research note feeding the selection recorded in
> [`../TECHNOLOGY_EVALUATION.md`](../TECHNOLOGY_EVALUATION.md) §7. Not a decision itself.
>
> **Date:** 2026-12-08 · **Card:** v0.1-7 (issue #9) · **Script:** [`2026-12-08-job-queue-spike.mjs`](2026-12-08-job-queue-spike.mjs)

## Method

The script runs both libraries against the same disposable PostgreSQL 18.7 database
(`postgres:18-alpine`, linux/amd64) from `node:26-slim` (Node v26.14.0) and measures the D-076
criteria that can be exercised at runtime:

1. **Transactional enqueue** — enqueue one job inside a transaction that commits and one inside a
   transaction that rolls back; only the committed job may exist afterwards.
2. **Retry/backoff** — a handler that throws on its first two attempts and succeeds on the third.
3. **Scheduled jobs** — a one-off job delayed by 2 s and a cron job (`* * * * *`) observed for 70 s.

Package metadata (release dates, licences, dependency trees, native files) was read from the npm
registry and from `npm install --ignore-scripts` trees of each library alone on 2026-12-08.

## Results (script output, condensed: log noise and stack traces of the intentional failures removed; text in parentheses and after `<-` added by the author)

```
server PostgreSQL 18.7 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit
--- pg-boss 12.41.0
start (incl. own schema migration) ms 144
tx enqueue: committed id present: true | rolled-back id present: false
attempts [{"at":178,"retryCount":0},{"at":1675,"retryCount":1},{"at":4173,"retryCount":2}]   (retryLimit 3, retryDelay 1 s, retryBackoff)
final state [{"state":"completed","retry_count":2}]
schedules [{"name":"cron","cron":"* * * * *"}]
cron runs in 70s 0                          <- default cronMonitorIntervalSeconds (30)
delayed job ran after ms 2013               <- startAfter: 2 s
tables 13                                   <- schema `pgboss`
--- graphile-worker 0.18.1
migrate ms 148
jobs present after tx commit/rollback [{"n":"commit"},{}]   (the second row is the unrelated delayed job; no "rollback" job)
attempts [{"at":181,"attempt":1},{"at":3200,"attempt":2},{"at":10725,"attempt":3}]   (default exponential backoff, max_attempts 25)
cron runs in 70s 1                          <- parseCronItems
delayed job ran after ms 2031               <- run_at: now() + 2 s
```

A second pg-boss-only run with `SPIKE_CRON_MONITOR=5` (`SPIKE_ONLY=pgboss`) observed
`cron runs in 70s 1`. With the default monitor interval the cron job did not fire within one 70 s
window; the cause was not investigated further (the interval is configurable, nightly jobs are not
time-critical, and the integration tests only assert schedule registration).

## Package facts (registry, 2026-12-08)

| Fact | pg-boss 12.41.0 | graphile-worker 0.18.1 |
|---|---|---|
| Licence | MIT | MIT |
| Native (`*.node`) files in the installed tree | none | none |
| Installed packages / size (`npm install --ignore-scripts`, library alone) | 24 packages, 1.1 MB | 60 packages, 1.3 MB |
| Versions published in 2026 (`npm view <pkg> time`) | 69 (latest 2026-12-04) | 6 (latest 2026-12-02) |
| Version line | 12.x | 0.x (`graphile-config` dependency is `0.0.1-beta.*`) |
| `engines.node` | `>=22.12.0` | `>=22.18.0` |
| Licences in the dependency tree | MIT, ISC, Apache-2.0 (`temporal-spec`, optional peer `@opentelemetry/api`), MIT OR CC0-1.0 (`type-fest`) | MIT, ISC, 0BSD, **Python-2.0 (`argparse`, via `cosmiconfig` → `js-yaml`)** |

`Python-2.0` is not in the D-007 allow-list (MIT, BSD-2/3, Apache-2.0, ISC, 0BSD, Zlib, MPL-2.0); it
would need an explicit owner decision before Graphile Worker could ship. All licences of the
pg-boss tree are on the allow-list.

## Limits of this evidence

- Executed on linux/amd64 only. Both libraries contain no native code, so the arm64 image uses the
  same JavaScript; arm64 execution is covered by the multi-architecture smoke tests of the image
  pipeline (D-010), not by this spike.
- One run per scenario; timings illustrate behaviour and are not benchmarks.
