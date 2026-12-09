# Hosted performance

How the backend and the web client avoid repeating work for the hosted public Sample (and any other portfolio)
without changing a figure. No Redis, queue or other paid service is involved; everything below is in process.

## Reuse keyed by the database snapshot

`src/http/read-cache.ts` keys reusable work by the PostgreSQL MVCC snapshot (`pg_current_snapshot()`). Two
statements that observe the same snapshot see exactly the same committed rows, and any committed write produces a
different snapshot. A result computed from database state and explicit request parameters is therefore valid for
every later request with the same parameters and the same snapshot, and can never be served after a write commits.

- **Responses.** GET analytics whose result is fixed by an explicit cutoff are reused per owner, portfolio, route
  parameters, normalized query (cutoff, accounts, venue, asset, currency, dimension, basis, sampling, period, paging)
  and snapshot. Always reusable: `analytics/{performance, reporting-performance, allocation-history, exposure,
  denominations, settlement, resolved-positions, trade-research}`. Reusable only for that response:
  `tracking/valuation` (only when valued at the Sample's authorized capture), `accounting` and
  `accounting/{position-detail, instrument-catalog}` (only with an explicit past `asOf`). Request-time valuation of
  Actual and Paper portfolios is never stored.
- **Prepared evidence.** `loadEvidence` shares the prepared evidence of one portfolio, cutoff, account scope, tracking
  window and evidence mode between requests on the same snapshot. Changing a grouping, currency or sampling never
  reloads it. A transaction that has written anything (`pg_current_xact_id_if_assigned()`), an import preview or a
  non-snapshot isolation level reads its own evidence. Shared evidence is never mutated: the backend suite runs with
  `SCEVIA_FREEZE_SHARED=1` deep-freezing it.
- **Single flight.** Concurrent identical requests share one computation; a failed computation is never stored and its
  followers compute their own result.
- **Bounds.** Responses: 400 entries, 96 MB of JSON, 15 minutes. Evidence: 16 entries, 10 minutes. At most four
  reusable computations run at once; further callers wait without holding a database connection (the pool has ten).
- **Compression.** JSON and static text over 1 KB are compressed with Brotli (quality 5) or gzip off the main thread,
  per `Accept-Encoding`. A reused response keeps its encoded bytes.

`SCEVIA_READ_CACHE=off` disables response reuse (for comparisons). `SCEVIA_PROFILE=1` adds a `Server-Timing` header
per request (evidence, database query and pool wait, projection, FX, performance, classification, serialization,
compression, cache clock and hits) and logs event-loop delay and pool state every five seconds.

## Calculation reuse that keeps every figure

`analyzePerformance` skips venue/account scopes with no row in the selected asset (as asset or fee asset): their
projection is empty for that asset, so replaying them only repeated work (the consolidated reporting performance
replayed every account once per asset). Prepared carry-forward projections (`prepareHistoricalProjection`) were
evaluated as a faster path for performance and reporting and rejected: their attribution and the last decimal places
differ from the per-cutoff replay.

## Batch reads

- `GET /v1/market-events/names?ids=` (≤ 100): event names and market counts for list labels, with the same owner
  checks as the event detail.
- `GET /v1/portfolios/:id/accounting/instrument-catalog?instruments=&asOf=` (≤ 50): the catalog market of held or
  traded instruments, verified like the position detail's `catalog`.

## Web client

`web/src/data/liveWorkspace.ts` `backendRequest`:

- In-flight reads are shared by normalized query. A result pinned to an explicit cutoff (`asOf=`) is reused for ten
  minutes; any other read for 1.5 s after it completes.
- Every mutation advances a generation when it starts and when it settles. A read is only reused, or stored, within
  the generation it started in, and reads issued while a mutation is pending are never shared.
- At most six reads are outstanding per transport (the rest queue), and kept results are bounded to 300 entries and
  24 MB. `resetBackendReads()` forgets every result on an identity change.

The workspace load reads scope discovery together with the valuation, publishes the workspace as soon as both are
there, and lets denominations and exposure follow. Platform history is read only when that platform is selected.

## Measurements (2026-12-09)

Same approved 47-market / 100-trade Sample (staging copy, local PostgreSQL 17 over TLS), production runtime in
`public_demo`, system Chrome headless at 1440×900 on loopback, one fresh server per run (cold caches). Each session:
cold Overview → Analytics → Risk by navigation, then the same three again (warm). Concurrent sessions start
together. `A` is production `0aa9f19`; `B` is this branch at the same request-time cutoff as `A` (identical
conditions); `C` is this branch as configured for the hosted Sample (authorized capture cutoff). Times in ms
(p50 / p95 across sessions); bytes are transferred bytes.

| Run | Requests | HTTP errors | Cancelled | API p50 | API p95 | MB | Overview first content | Overview settled | Analytics settled | Risk settled | Warm settled (O / A / R) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | 104 | 0 | 0 | 65 | 12469 | 9.77 | 4639 | 21785 / 21785 | 4950 / 4950 | 309 / 309 | 85 / 65 / 82 |
| B1 | 82 | 0 | 0 | 24 | 2458 | 0.54 | 381 | 4193 / 4193 | 1605 / 1605 | 131 / 131 | 25 / 19 / 19 |
| C1 | 81 | 0 | 0 | 23 | 3055 | 0.50 | 461 | 5054 / 5054 | 160 / 160 | 133 / 133 | 27 / 26 / 9 |
| A4 | 475 | 65 | 27 | 73 | 8870 | 37.62 | 7285 | 33488 / 33494 | 15470 / 15473 | 255 / 4710 | 7589 / 56 / 200 |
| B4 | 328 | 0 | 0 | 33 | 5243 | 2.18 | 665 | 8503 / 8506 | 1488 / 1503 | 189 / 199 | 17 / 28 / 21 |
| C4 | 324 | 0 | 0 | 44 | 2559 | 1.99 | 539 | 4497 / 4501 | 195 / 255 | 295 / 319 | 18 / 24 / 25 |
| A8 | 1022 | 271 | 78 | 362 | 11317 | 46.43 | 11480 | 53537 / 53636 | 9729 / 18839 | 4389 / 8240 | 20033 / 7431 / 19979 |
| B8 | 663 | 0 | 0 | 51 | 4883 | 4.36 | 899 | 11730 / 11837 | 1523 / 2728 | 305 / 1348 | 23 / 16 / 18 |
| C8 | 648 | 0 | 0 | 81 | 2656 | 3.98 | 861 | 5008 / 5015 | 338 / 343 | 524 / 529 | 34 / 17 / 25 |

- `A` and `B` value the Sample at request time, where its last captured marks are stale, so the Overview hero reads
  "Unavailable"; `C` shows the captured valuation ($4,045.68 USD). "First content" is the page heading with its first
  figure area.
- `A`'s errors: 500s from pool exhaustion (`connectionTimeoutMillis` 5 s) on analytics, records, market and position
  reads, aborted reads, and 429s. `B`/`C` have none at 4 and 8 sessions. Per-route limits of reusable analytics are
  counted after the read cache, so a reused response doesn't use the computation budget (the global limit is
  unchanged). The bench shares one client IP, as reviewers behind the hosting proxy do while `trustProxy` is off.
- Profiled `C` at 4 sessions: 81 of 108 analytical responses were reused (stored or shared in flight); event-loop
  delay p99 peaked at 1.1 s during the first cold computations (reporting FX consolidation ~1.1 s, asset performance
  ~0.3–0.7 s); pool waiting ≤ 2; heap ≤ 167 MB.
- Payload: `reporting-performance` (6-month history, 192 points) is 1,325 KB of JSON, 106 KB gzip, 92 KB Brotli. 97%
  is the history, where each point carries its FX legs and tracked-holding references with provenance. Compression
  removes that repetition without changing the contract, precision or provenance, so the shape is unchanged.

Parity: 111 responses (every GET of a cold journey plus performance, reporting, allocation-history and settlement
variants across assets, currencies, dimensions, bases and comparison periods) compared between `A` and this branch
at the captured cutoff are identical, except the diagnostic `work.replays` / `work.inputRowsReplayed` counters
(fewer replays) and wall-clock `asOf` of request-time reads.

Remaining per-item reads: Risk reads each held event's detail (24 for the Sample; relationships and canonical
identity) and Overview each closed market's detail (18); both run in parallel and are cached per tab.
