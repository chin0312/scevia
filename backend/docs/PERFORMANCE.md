# Hosted performance

How the backend and the web client avoid repeating work for the hosted public Sample (and any other portfolio)
without changing a figure. No Redis, queue or other paid service is involved; everything below is in process.

## Reuse keyed by the database snapshot

`src/http/read-cache.ts` keys reusable work by the PostgreSQL MVCC snapshot (`pg_current_snapshot()`). Two
statements that observe the same snapshot see exactly the same committed rows. A snapshot also changes when any
transaction is assigned an id or commits, so equal snapshot text at two moments means nothing committed in between.

- **Responses.** GET analytics whose result is fixed by an explicit cutoff are reused per owner, portfolio, route
  parameters, normalized query (cutoff, accounts, venue, asset, currency, dimension, basis, sampling, period, paging)
  and snapshot. Always reusable: `analytics/{performance, reporting-performance, allocation-history, exposure,
  denominations, settlement, resolved-positions, trade-research}`. Reusable only for that response:
  `tracking/valuation` (only when valued at the Sample's authorized capture), `accounting` and
  `accounting/{position-detail, instrument-catalog}` (only with an explicit past `asOf`). Request-time valuation of
  Actual and Paper portfolios is never stored.
- **The key is the snapshot the response was computed under.** The lookup reads the snapshot before the handler (an
  autocommit statement, not the handler's transaction). After the handler has responded, the snapshot is read again.
  The response is stored, and shared with waiting requests, only when both are equal. That way no commit happened
  between the key and the end of the computation, so every statement the handler ran, in whatever transaction,
  observed the keyed snapshot. Otherwise it is returned to its own caller only, and requests that waited for it look
  again under the new snapshot. This second read runs after the response is returned: a handler may send from inside
  its own transaction, and holding the response for another connection could deadlock an exhausted pool.
- **Prepared evidence.** `loadEvidence` shares the prepared evidence of one portfolio, cutoff, account scope, tracking
  window and evidence mode between requests whose own transactions observe the same snapshot (read with
  `snapshotClock(tx)` inside the route's repeatable-read transaction). Changing a grouping, currency or sampling never
  reloads it. A transaction that has written anything (`pg_current_xact_id_if_assigned()`), an import preview or a
  non-snapshot isolation level reads its own evidence. Shared evidence is never mutated: the backend suite runs with
  `SCEVIA_FREEZE_SHARED=1` deep-freezing it.
- **Single flight and failures.** Concurrent identical requests share one computation. A failed, refused or
  invalidated computation is never stored. Its followers don't each compute: the first to look again leads one new
  computation and the others wait for it. A request follows at most three computations of its key, so at most three run
  however many requests wait, and is then refused as busy. A validated client error (4xx other than 408/429) is shared
  with the requests waiting for it, under their own request id, and never stored. Evidence follows the same rule: one
  shared retry, then the retry's failure.
- **Bounds and overload.** At most four reusable computations run at once (the pool has ten connections). At most 64
  wait, holding no connection; beyond that a request is refused with `503 service_busy` and `Retry-After: 2`, which
  the web client shows as a transient limit ("Try again"), not as a calculation failure. Responses: 400 entries,
  96 MB of JSON, 15 minutes. Evidence: 16 entries, 10 minutes.
- **Disconnects.** A request whose client goes away while queued leaves the queue without running, and a request that
  waited for it takes its place. One that goes away while waiting for a shared result stops waiting at once. One
  whose handler is running keeps its slot until the handler ends, since the work still runs and freeing the slot early
  would let more computations run than the bound; its validated result is kept for the next reader. A body cut off
  while sending changes nothing. Every slot is released exactly once (a slot's release is idempotent). The lifecycle
  is tested over real sockets in `test/read-cache-lifecycle.test.ts`. A commit between the key and the computation,
  and one during the computation, are tested against PostgreSQL in `test/backend.test.ts`.
- **Compression.** JSON and static text over 1 KB are compressed with Brotli (quality 5) or gzip off the main thread,
  per `Accept-Encoding`. A reused response keeps its encoded bytes. `Vary` lists `Origin` and `Accept-Encoding` on
  compressed, identity, cached and uncached responses alike, and their decoded bodies are byte-identical.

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
- `GET /v1/market-events/details?ids=` and `GET /v1/markets/details?ids=[&asOf=]` (≤ 50): each item is exactly what the
  per-item route returns (the same function, in one repeatable-read transaction), or `not_found` where the per-item
  route answers 404. Risk's 24 held-event details and Overview's 18 closed-market details are one request each
  instead of 42. They were 52% of a cold journey's requests but only ~40 KB of ~500 KB, so the gain is fewer requests
  against the per-client limit and the browser's connections, not bytes.
- `GET /v1/portfolios/:id/accounting/instrument-catalog?instruments=&asOf=` (≤ 50): the catalog market of held or
  traded instruments, verified like the position detail's `catalog`.

## Web client

`web/src/data/liveWorkspace.ts` `backendRequest`:

- In-flight reads are shared by normalized query, and any completed read is reused for 1.5 s, which only coalesces a
  page's simultaneous requests. An explicit cutoff alone is not treated as immutable: Actual, Paper and a local
  Sample can gain evidence at a past cutoff (imports, corrections, tracking).
- Only a portfolio registered with `pinBackendReads` keeps its reads for ten minutes: the hosted read-only Sample
  once its valuation is at the authorized capture, under that capture's revision. Another revision forgets them, and
  an explicit refresh does too (`forgetBackendReads`).
- Every mutation advances a generation when it starts and when it settles. A read is only reused, or stored, within
  the generation it started in, and reads issued while a mutation is pending are never shared.
  `resetBackendReads()` forgets everything, registrations included. Sign-in and sign-out reload the page, which
  starts empty.
- At most six reads are outstanding per transport (the rest queue, and a duplicate read never queues twice). Kept
  results are bounded to 300 entries and 24 MB.
- Market and event details requested in the same task are read in batches of 50 (`data/live/marketDetail.ts`); a
  single one uses its own route.

The workspace load reads scope discovery together with the valuation, publishes the workspace as soon as both are
there, and lets denominations and exposure follow. Platform history is read only when that platform is selected.

## Warm-up (evaluated, not enabled)

Precomputing the hosted Sample's cold analytics after start would not delay readiness. But its results expire after
15 minutes (responses) and 10 minutes (evidence), so only the first visitor within that window after a restart
would benefit. Meanwhile the warm-up would compete with that visitor for the four computation slots and the pool.
It is not enabled.

## The captured Sample at both cutoffs

Request time and the authorized capture (`2026-12-08T18:52:12.112Z`) read the same ledger: the same financial revision,
46 account × instrument rows, 33 open at both (Kalshi 11, Jupiter 9, Hyperliquid 8, Polymarket 5) with identical
quantities and basis, and identical cash (Hyperliquid 920.76044 USDC, Jupiter 899.161698 JUPUSD, Kalshi 925.385 USD,
Polymarket 939.853 USDC). The "34" seen at the capture counts holdings whose valuation qualification is
`fresh_reference`: the 33 open ones and one closed Polymarket holding (quantity 0; its market had a mark at 18:50:41)
that contributes nothing. It is not an open-holding count. What differs is time:

- At the capture every open holding has a fresh mark, and the complete value is $4,045.6756292143. That is the sum of
  the four reporting components (994.325380143 + 997.9071364713 + 1,054.206 + 999.2371126), with USDC at 0.9998 and
  JUPUSD at 0.99935 observed before the capture.
- At request time 25 of the 33 marks are past their freshness window (`last_known_reference`), the cutoff lies outside
  the Sample's declared ledger interval (`outside_declared_interval`), and later FX references apply (a different
  `fxRevision`). So the complete value is unavailable, as it should be, rather than a stale figure.

In the hosted configuration every analytical read uses the captured cutoff: performance, reporting performance,
allocation history, exposure, denominations, settlement, resolved positions, trade research and the instrument
catalog. Portfolio-based scenarios freeze their baseline at the valuation's cutoff. Reads without a cutoff (scope,
records, sources, catalog names, market and event detail, market references) describe identity and never feed a
portfolio figure. Build from scratch (virtual funds) and Historical Replay (user-chosen dates) keep their own clocks.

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

## Release acceptance status (in progress)

Latest local loopback benchmark (not Railway performance):

| Run | Requests | HTTP errors | Cancelled | API p50 | API p95 | MB | Overview first content | Overview settled | Analytics settled | Risk settled | Warm settled (O / A / R) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | 104 | 0 | 0 | 31 | 5930 | 9.59 | 2148 | 9583 / 9583 | 3076 / 3076 | 202 / 202 | 31 / 77 / 86 |
| B1 | 47 | 0 | 0 | 59 | 2320 | 0.53 | 389 | 3868 / 3868 | 1380 / 1380 | 139 / 139 | 25 / 25 / 23 |
| C1 | 40 | 0 | 0 | 82 | 2467 | 0.47 | 372 | 4094 / 4094 | 166 / 166 | 180 / 180 | 44 / 32 / 41 |
| A4 | 521 | 66 | 27 | 119 | 9474 | 37.14 | 6559 | 39661 / 39663 | 12150 / 15342 | 1739 / 7505 | 7713 / 220 / 6030 |
| B4 | 189 | 0 | 0 | 136 | 5779 | 2.11 | 728 | 10095 / 11140 | 2693 / 2991 | 257 / 259 | 68 / 22 / 19 |
| C4 | 160 | 0 | 0 | 114 | 2621 | 1.87 | 550 | 4550 / 4603 | 237 / 253 | 203 / 269 | 32 / 19 / 12 |
| A8 | 1047 | 244 | 119 | 1959 | 15926 | 42.09 | 11553 | 53639 / 53652 | 10252 / 20061 | 8710 / 24873 | 19997 / 15354 / 8700 |
| B8 | 418 | 74 | 0 | 149 | 10086 | 4.10 | 953 | 20019 / 21441 | 1622 / 5285 | 638 / 2625 | 20 / 35 / 30 |
| C8 | 320 | 0 | 0 | 125 | 2937 | 3.75 | 881 | 5339 / 5347 | 323 / 435 | 279 / 357 | 36 / 26 / 23 |

B8's 74 errors are per-route per-IP 429s (allocation-history 64, trade-research 6, resolved-positions 4): request-time valuations cannot be shared, and `trustProxy` stays off, so reviewers share the proxy IP's budget. Accepted limitation.

Done:
- Validated in the browser: Overview, all four platform filters (5/11/9/8 open), the 1M period, USD to EUR switching (the value is unavailable, with no EUR reference), Allocation History in every dimension, Risk, and the Scenario Lab baseline frozen at the captured cutoff (Dec 8, 2026, 18:52 UTC) with the read-only notice.
- Parity at the captured cutoff: 111/111 identical with production.
- Fixed: platform pill counts were missing while platform scopes are deferred. They now come from the whole-portfolio exposure (`platformCounts`, with a unit test).
- Fixed: request-time valuation followers no longer get 503 when the leader's response isn't reusable (`'own'` outcome, with a regression test).

Not done:
- Browser checks of Scenario Analyze, supported Compare, Historical Replay, read-only save blocking, cancellation and recovery, and warm navigation.
- Run `npm run check` and `npm run test:e2e` in `web/` and the backend suite after the last two fixes, then confirm CI on PR #15.
- Replace the measurements table above in this document. Update the PR description (final HEAD, CI, reconciliation, results, limitations).
- Pre-existing and out of scope (also on production): in a non-USD currency with no FX reference, Overview shows "All time €0.00" and "Net P&L rose €0.00" instead of unavailable.
- Hyperliquid hero 994.56 is the performance `ending.value` (carry-forward estimate), not the valuation's 994.52. This methodology difference is pre-existing.
- Merge and Railway deployment wait for maintainer approval.
