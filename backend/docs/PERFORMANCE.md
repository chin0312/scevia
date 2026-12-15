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

Under continuous tracking the snapshot changes every few seconds (6 distinct snapshots in 10 s on the tracked Sample
copy, from market, instrument, event, tracking and observation writes), so snapshot-keyed responses and evidence are
rarely reused there. They remain the exact, conservative layer; the content-keyed calculation reuse below is what a
tracked portfolio reuses across requests.

## Calculation reuse that keeps every figure

`analyzePerformance` skips venue/account scopes with no row in the selected asset (as asset or fee asset): their
projection is empty for that asset, so replaying them only repeated work (the consolidated reporting performance
replayed every account once per asset). Prepared carry-forward projections (`prepareHistoricalProjection`) were
evaluated as a faster path for performance and reporting and rejected: their attribution and the last decimal places
differ from the per-cutoff replay.

### Replay reuse (content-keyed, `src/analytics/replay-memo.ts`)

The per-cutoff replay is kept, and its results are reused only where the replay would compute them identically.
Measured before: the consolidated reporting performance spent about 1.2 s of CPU per request (32% of a cold Overview's
backend CPU) replaying each venue/account scope's evidence prefix from inception at every daily cutoff, and the
per-asset performance reads and the lifetime report repeated the same replays.

- **Projections.** A scope's projection at a cutoff is a pure function of its ordered evidence prefix (every row at or
  before the cutoff, full content), the replay options, the asset and the breakpoint interval the cutoff falls in
  (within one interval the replay already reuses one projection). The key is exactly that: a chained SHA-256 over the
  prefix rows, the options, the asset, the interval bounds and the portfolio. A new or corrected row (a trade, a newer
  or backfilled observation, a settlement or lifecycle row, a decision) changes the hash of every prefix containing it
  and of no earlier one, so earlier history stays reusable while the newest intervals are replayed.
- **Declared history coverage.** A tracked Sample declares its history complete through the request cutoff, so that
  row differs on every request. The replay reads its value only as presence, as `asOf > coveredThrough` and as
  `historyThrough` (which a valuation never reads); its millisecond after is a breakpoint. The hash masks the value and
  the key adds what the replay can observe: the comparison with the cutoff, the exact value once the cutoff is past it,
  and which rows share a value.
- **Daily Net P&L states.** The trading summary's daily series reads five holding fields from the historical
  projection at each daily close. Those fields are reused by the rows at or before the close (in evidence order), the
  exact close time and the same coverage signature. Whether a close takes the prepared or the canonical path depends
  only on rows at or before it, so a later row can't change an earlier close.
- **Money-weighted return.** The annualized solver (64 bisection steps at 70 significant digits) reuses its last 256
  results by exact input flows.
- **Never across portfolios.** Every key includes the portfolio; nothing is shared between owners.
- **Same work limits.** A reused projection counts toward `analytics_replay_limit` exactly like a replay, so reuse
  never changes which requests are refused.
- **Bounds.** 6,000 projections and 6,000 daily states, least recently used first; the money-weighted results 256.
  `SCEVIA_PROFILE=1` logs `replayMemo` (entries, hits, misses, evictions) with the runtime profile.
- **Tests.** `test/replay-memo.test.ts` compares shared and unshared results for later requests, backfilled and
  corrected marks, corrected trades, settlements, a newer observation, cutoffs inside and after the declared history,
  UTC midnight boundaries, gaps in observations (validity intervals without a new row), canonical-path triggers after
  some closes, owner isolation and the bound. Removing any key component (interval, coverage signature or a row's
  content) makes a test fail.

## Batch reads

- **Tracking evidence.** A Sample's legs are resolved to their native instruments in one query (each leg matches at
  most one: markets are unique by provider and external id, instruments by market and external id), instead of one
  query per leg: 77 to 33 queries per evidence load. The latest eligible observation of every (instrument, asset)
  pair is found by an index skip scan and a backward scan of `shared_market_observations_lookup_idx`, instead of
  sorting every observation of the instruments: 25 ms to 0.7 ms (`EXPLAIN ANALYZE`, 66,068 observations, 90
  instruments), identical rows in identical order. No index or migration was added.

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

- The Sample and the deployment's capabilities are read together with the portfolio list, and readiness together
  with the valuation (it doesn't depend on the cutoff), instead of one round trip after another.
- Reads that draw the first screen (valuation, readiness, scope, denominations and the reporting-currency performance)
  start before other queued reads.
- The opened page's code is requested with the workspace data rather than after it.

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

## Release measurements (2026-12-10 SGT)

The 47-market, 100-trade sanitized Sample ran on a local PostgreSQL 17 staging copy over TLS, using the production
`public_demo` runtime and headless Chrome at 1440 × 900 on loopback. Each row starts with a fresh server. Sessions
start together and navigate cold Overview → Analytics → Risk, then revisit the same pages in the same tab.
A is the original production revision (`0aa9f19`). B is the optimized implementation with request-time valuation
for comparison with A. C uses the authorized captured valuation and represents the release configuration.
Timings are milliseconds, settled times are p50 / p95, and warm values are p50 per page. Bytes are transferred bytes.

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

A and B show an unavailable request-time portfolio value. C shows $4,045.68 USD at the authorized cutoff. C had
zero HTTP errors or cancellations at every concurrency tested. At eight sessions C dropped API p95 from
15,926 ms to 2,937 ms and transfer from 42.09 MB to 3.75 MB. B8 returned 74 per-route 429s, comprising
64 allocation history, 6 trade research and 4 resolved positions. Request-time workloads have less reuse,
and reviewers behind the proxy share the route limits while `trustProxy` is off.

A fresh single-session confirmation on the frozen implementation recorded 40 API requests, zero HTTP errors
or cancellations, 491,224 transferred bytes and 2,547 ms API p95. Overview first content took 433 ms.
Cold Overview / Analytics / Risk settled in 4,254 / 234 / 150 ms. The revisits made zero API requests and
displayed usable content in 79 / 95 / 87 ms.

Earlier profiling isolated reporting FX consolidation at approximately 1.1 s during initial cold work.
An earlier six-month response measured 1,325 KB identity, 106 KB gzip and 92 KB Brotli.
At the captured cutoff, a repeat comparison reconciled 111/111 responses against `0aa9f19`. It covers the
cold journey and variants across assets, currencies, dimensions, bases and comparison periods. The
comparison excludes diagnostic replay counters, request IDs and wall-clock `asOf` on unpinned reads.

## Release acceptance

The executable implementation is frozen at `cdccd31`. The release documentation records the following checks.

- Backend `npm run check` with PostgreSQL 17 and `SCEVIA_FREEZE_SHARED=1`: 279/279. Lint, typecheck and build
  completed. Fixture migration, seed and built-server smoke passed on isolated PostgreSQL. The audit found
  zero vulnerabilities.
- Frontend `npm run check`: 407/407 unit tests, zero design-lint or contrast errors, typecheck and build passed.
- Frontend `npm run test:e2e`: 160/160. The local browser rerun used installed Chrome because the filesystem
  sandbox blocked browser startup on the first attempt.
- Supported Compare passed in the browser contract suite with two saved multi-asset scenarios and against
  PostgreSQL with evaluated, saved and duplicated bundles. The public Sample has no saved scenarios and
  displays the empty state. Its write policy prevents creating items for Compare.
- Real-socket cancellation tests verified disconnects while queued, waiting for a shared result, running, and
  sending a body. Followers and subsequent callers recovered. The overload test verified recovery after the
  queue drained, and PostgreSQL checks covered cache invalidation during a commit.
- The public Sample kept the frozen $4,045.68 USD Scenario Lab baseline. Halving the largest eligible position
  showed $4,044.88 USD in Analyze, matching the backend. The scenario save control was disabled and a direct
  save request returned `403 read_only_demo`.
- Historical Replay evaluated a Hyperliquid Sample market with 500 USDC of virtual funding, a 100 USDC
  entry at an assumed 0.30 and a zero-fee assumption. The UI matched the backend's funded result of
  408.67 USD. The replay save API returned `403 read_only_demo`.
- GitHub Actions on the frozen implementation passed
  [Backend](https://github.com/chin0312/scevia/actions/runs/48346169578) and
  [CI](https://github.com/chin0312/scevia/actions/runs/48346169620). See the PR checks for the documentation HEAD.

## Accepted limitations and follow-ups

- With no EUR FX reference, Overview shows the portfolio value as unavailable while all-time P&L and the
  summary show €0.00. This predates the optimization. [Issue #18](https://github.com/chin0312/scevia/issues/18)
- Hyperliquid Overview shows 994.56 using performance carry-forward `ending.value`. The tracking valuation
  at capture is 994.52. This predates the optimization. [Issue #19](https://github.com/chin0312/scevia/issues/19)
- Cold calculations still compete for one event loop, and the shared proxy IP can hit request-time per-route
  limits under load. [Issue #20](https://github.com/chin0312/scevia/issues/20)
- Public Replay still renders the save form. The server refuses the write. A gated stress section link
  also remains visible in Scenario Lab. [Issue #21](https://github.com/chin0312/scevia/issues/21)

Merge and deployment require maintainer approval. Preserve the production database, Railway services, public-demo
configuration and sanitized Sample. After deployment, run the browser navigation and read-only journeys against the
public URL and compare responsiveness and Railway HTTP logs to the original production baseline. The tables above
measure loopback staging, so use matching live browser and log intervals for the production comparison.

## Production rollout and verification (2026-12-10 SGT)

[PR #15](https://github.com/chin0312/scevia/pull/15) was squash-merged to main as
`c02acbdff3921ef97bff9139a43deee4827899be`. The merged tree matches approved HEAD `b41c8f0`.
Railway deployed that commit on the existing [public application](https://scevia-production.up.railway.app/).
The existing PostgreSQL service, TLS settings, public-demo settings and sanitized Sample were retained.
Railway's existing migration step completed. No Sample reimport was run.

- `/healthz` returned `ok`, `/readyz` returned `ready`, and product capabilities reported `hosted_demo`
  and `readOnlyDemo: true`.
- The valuation API reported `authorized_capture` at `2026-12-08T18:52:12.112Z` with exact value
  4,045.6756292143 USD. Overview displayed $4,045.68 and the portfolio had 33 open holdings.
- Overview, Analytics and Risk rendered in the production browser. Scenario Analyze showed $4,044.88 USD
  after halving the largest eligible position. Public Compare retained its empty saved-scenarios state.
- Historical Replay evaluated the same funded Hyperliquid example with 500 USDC of virtual capital and
  displayed 408.67 USD. Scenario Save was disabled. Scenario and replay write probes with invalid save
  credentials both returned `403 read_only_demo`. The public replay form is still visible (issue #21).

### Equivalent live browser and Railway proxy benchmark

One fresh headless Chrome session at 1440 × 900 per revision, on the same public URL and browser host.
Each run navigated Overview → Analytics → Risk and revisited the same three pages in the same tab.
Railway entries are from the matching deployment and time window, filtered to `/v1/` and the browser
agent marker `SceviaReleaseAcceptance/15`. Browser bytes count API response bodies. Browser and proxy
latency include different parts of the request path. Each column is a single-session observation.

| Signal | Original production `0aa9f19` | Deployed `c02acbd` |
|---|---:|---:|
| Dec 10 SGT measurement window | 00:21:38–00:22:42 | 00:43:10–00:43:37 |
| Browser API requests | 106 | 40 |
| Browser API response bytes | 912,027 | 493,052 |
| Browser API latency p50 / p95 | 360 / 12,843 ms | 472 / 5,098 ms |
| Browser HTTP errors / cancellations | 0 / 2 | 0 / 0 |
| Overview first figure area | 6,938 ms (Unavailable) | 2,337 ms ($4,045.68) |
| Cold Overview / Analytics / Risk settled | 37,491 / 6,788 / 989 ms | 14,528 / 1,349 / 992 ms |
| Warm Overview / Analytics / Risk settled | 7,362 / 625 / 439 ms | 25 / 19 / 24 ms |
| Warm Overview / Analytics / Risk API requests | 3 / 3 / 1 | 0 / 0 / 0 |
| Railway proxy API request statuses | 104 HTTP 200, 2 HTTP 499 | 40 HTTP 200 |
| Railway proxy API latency p50 / p95 | 178 / 15,595 ms | 266 / 4,641 ms |

API request count fell 62.3% and browser API response bytes fell 45.9%. Browser API p95 fell 60.3% and
Railway proxy API p95 fell 70.2%. The browser and proxy p50s increased. Cold Risk settled in about one
second in both runs. Neither run had a 5xx. The proxy non-2xx rate went from 1.9%, entirely client
disconnects (499), to 0%. The earlier 4- and 8-session results are staging measurements.

Cold Overview still took 14.5 s to settle despite showing the captured value after 2.3 s. The FX display,
platform valuation methodology, shared rate-limit and read-only UI limitations above remain open.

## PR #16 integration

Baseline sources and deployed results above remain unchanged. The main integration keeps several earlier changes:
- the snapshot/envelope cache;
- frontend coalescing and cancellation semantics;
- market metadata batches;
- compression and the capture cutoff.

### Pre-merge acceptance: equivalent PR #15 vs PR #16 workload (2026-12-10 SGT, local)

Both revisions ran against the same setup:
- **Revisions:** deployed PR #15 (`c02acbd`) and integrated PR #16 (`ce65221`), each built in its own worktree. The two have the same migrations and dependencies.
- **Database:** one sanitized 47-market Sample snapshot on local TLS PostgreSQL, with the public owner.
- **Server and machine:** the same server configuration (`NODE_ENV=production`, `public_demo`, `hosted_demo`, `REQUESTS_PER_MINUTE=6000`) on one Apple M4 with 24 GB, Node 24.18.
- **Browser:** Chrome 159, headless, through Playwright.

Each run started a fresh server, so the first pass was cold. Every reviewer then opened Overview, Analytics and Risk cold, and again warm. Each cell shows repetitions 1 / 2. Times are in milliseconds. "First content" is when the Overview figures became usable. "Warm" is the slowest warm page to settle.

| Revision | Reviewers | Requests | HTTP errors | Cancelled | API KB | API p50 | API p95 | First content | Cold Overview settle | Cold Analytics | Cold Risk | Warm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PR #15 | 1 | 40 / 40 | 0 / 0 | 0 / 0 | 480 / 480 | 100 / 100 | 2,538 / 2,531 | 427 / 418 | 4,202 / 4,196 | 185 / 183 | 145 / 205 | 31 / 42 |
| PR #16 | 1 | 40 / 40 | 0 / 0 | 0 / 0 | 480 / 480 | 96 / 101 | 2,510 / 2,548 | 414 / 419 | 4,132 / 4,187 | 181 / 173 | 199 / 176 | 38 / 38 |
| PR #15 | 4 | 160 / 160 | 0 / 0 | 0 / 0 | 1,919 / 1,919 | 111 / 113 | 2,654 / 2,639 | 605 / 572 | 4,675 / 4,605 | 284 / 268 | 296 / 275 | 31 / 39 |
| PR #16 | 4 | 160 / 160 | 0 / 0 | 0 / 0 | 1,919 / 1,919 | 120 / 152 | 2,643 / 2,671 | 567 / 569 | 4,600 / 4,665 | 284 / 284 | 298 / 299 | 39 / 64 |
| PR #15 | 8 | 320 / 320 | 0 / 0 | 0 / 0 | 3,838 / 3,838 | 181 / 128 | 2,897 / 2,812 | 900 / 923 | 5,416 / 5,334 | 359 / 293 | 277 / 249 | 30 / 29 |
| PR #16 | 8 | 320 / 320 | 0 / 0 | 0 / 0 | 3,838 / 3,838 | 188 / 141 | 2,910 / 2,812 | 907 / 913 | 5,322 / 5,264 | 239 / 289 | 501 / 302 | 155 / 31 |

Results:
- **Requests and payload:** request counts and bytes are identical, and every reviewer showed the same USD 4,045.68.
- **Errors:** there were no 429, 5xx or cancelled requests.
- **Latency:** API p95 and cold Overview settle times are within run-to-run variation. The cold Overview settle is about 4.1–5.4 s, dominated by the first uncached valuation.
- **Outliers:** PR #16's single high values (cold Risk 501 ms and warm 155 ms at eight reviewers) did not repeat in the second run.

**Production request budget.** The same eight-reviewer workload ran from one client address at the production default `REQUESTS_PER_MINUTE=100`. Both revisions behaved identically:
- 240 requests: 116 × 200 and 124 × 429, with no 5xx;
- the journey could not complete within its 30 s step limit.

**Backend resources.** At eight reviewers, process RSS peaked at about 312 MB (PR #15) and 319 MB (PR #16). Sampled CPU peaked at about 11%.

**Research example and variants** (public acceptance below):
- each variant's evaluation took 8–19 ms;
- the in-browser journey (example → Analyze → Compare with three variants and one retried failure) completed at 1440 and 390 px.

Back-to-back automated acceptance runs from one address also reached 429 at 100 requests per minute, so the isolated acceptance used a budget of 1,000. Issue #20 stays open for this request budget and for production observation.

### Isolated public-demo acceptance (pre-merge, local)

Ran on a disposable copy of the isolated acceptance database, served by this branch in `public_demo` mode. The public owner's Sample was revised to the 46-market capture:
- 97 trades;
- 32 of 32 open holdings priced;
- complete value USD 4,043.87.

The configuration matches hosted_demo with:
- `HOSTED_SAMPLE_DATA_AUTHORIZED=YES`;
- the approved `DEMO_DATASET_PATH`, which supplies the research example's categories.

`web/scripts/accept-public-demo.mjs` passed in both configurations:
- **A, owner with the Sample and a collection:** 19 checks.
- **B, owner with only a collection:** 13 checks.

The checks covered:
- **Research example:** complete, with nine markets on four venues frozen at 2026-12-09T16:00:00Z; all nine are priced and three assets have FX.
- **Evaluation:** the three variants and a Historical Replay evaluate.
- **Persistence:** every save, Sample, refresh, collection and rename request with a valid body returns `403 read_only_demo`.
- **Isolation:** another owner's portfolio and collection return 404.
- **Browser:** Overview, Analytics, Risk, the portfolio Lab, the research journey, the variant retry and Replay at 1440 and 390 px, with no placeholder states, persistence controls or page errors.

Row counts and content checksums of all 49 application tables were unchanged after both runs.

### Production request budget decision (pre-deploy, isolated)

`trustProxy` is off, so the rate-limit key is the connecting proxy address, and production visitors share one budget. The forwarded-header chain was not changed. A mixed workload ran on the prepared release database at 400 and 600 requests per minute: N portfolio reviewers (Overview, Analytics and Risk, cold then warm) plus N Lab reviewers (research example, Analyze, Compare with three variants, Replay). One Lab reviewer makes about 39 API requests.

| Budget | Reviewers (N + N) | API requests | 429 | 5xx | Portfolio journeys | Lab journeys |
| --- | --- | --- | --- | --- | --- | --- |
| 400 | 4 | 475 | 24 | 0 | failed (step timeout) | 4/4 |
| 400 | 8 | 529 | 103 | 0 | failed | 0/8 |
| 600 | 4 | 509 | 2 | 0 | 4/4 | 4/4 |
| 600 | 8 | 789 | 129 | 0 | failed | 0/8 |

Process RSS peaked at about 330–505 MB. CPU peaked at about 1.1–1.5 cores locally.

Production keeps `REQUESTS_PER_MINUTE=600`:
- 400 can't serve four simultaneous mixed reviewers;
- 600 serves them;
- a higher shared value would mainly raise the abuse ceiling while every visitor shares one key.

Eight simultaneous full reviewers exceed the shared budget. Serving them needs per-client keying from an established proxy chain (Issue #20).

### Post-deploy production observation (2026-12-10, `0dc72c2`)

This was a bounded smoke test: one reviewer per run, never concurrent, on the public URL after acceptance. Process caches were already warm from acceptance, so cold figures are first-visit browser figures, not first-process figures. The PR #15 production column (single session after a fresh deployment) is shown for reference.

| Signal | PR #15 `c02acbd` | PR #16 `0dc72c2`, run 1 / 2 |
| --- | ---: | ---: |
| API requests (portfolio journey) | 40 | 40 / 40 |
| API response bytes | 493,052 | about 490,000 / 490,000 |
| HTTP errors / cancellations | 0 / 0 | 0 / 0 |
| Browser API p50 / p95 | 472 / 5,098 ms | 187 / 339 ms, 188 / 314 ms |
| Overview first figure | 2,337 ms | 1,975 / 1,731 ms ($4,043.87) |
| Overview / Analytics / Risk settled (first visit) | 14,528 / 1,349 / 992 ms | 3,231 / 581 / 612 ms, 2,839 / 571 / 673 ms |
| Warm navigation (slowest page) | 25 ms | 26 / 39 ms |
| Research example opened / Compare ready (Lab journey) | n/a | 5,303 / 6,816 ms, then 1,658 / 2,652 ms |
| Variant evaluation (API) | n/a | 227–254 ms each |

Railway, during the release hour:
- 946 HTTP requests: 94.2% 2xx, 0 5xx, 0 429;
- 4xx were the 7 deliberate refused writes and 4 deliberate not-found checks; 4 were 499 browser cancellations;
- service p95 124 ms, p99 662 ms;
- CPU peaked at 0.45 vCPU and memory at 469 MB (limit 8 vCPU / 8 GB).

No concurrent production load test was run. Issue #20 stays open for per-client rate limiting behind the shared proxy and continued observation.

## PR #31 performance release (2026-12-15 UTC)

Three kinds of figures appear below; they are not interchangeable.

- **Production-measured**: the deployed `7f53554` on the public URL, one browser session at a time, before any change.
- **Candidate-measured**: the same browser harness against local runtimes that copy the production Sample with the
  live tracker running. "Emulated" runs pin the server to efficiency cores (`taskpolicy -b`) and add 200 ms of round
  trip through a delay proxy. Uncached reporting then takes 5.7 to 5.9 s, against 6.3 s in production, so emulated
  baseline page times are slower than production.
- **Expected**: the production effect implied by the emulated ratio. It is not a measurement. Production acceptance
  requires the post-deploy run below.

### Bottlenecks found

1. Reporting replayed every venue and account partition from inception at each daily cutoff. This took about
   1.2 s per request locally and 6.3 s in production. The snapshot-keyed caches rarely hit, because the tracker
   writes several snapshots every 10 s.
2. Position-episode Net P&L series projected every daily close on every request.
3. Tracking evidence issued one native lookup per demo leg (77 queries per load). The latest-observation query
   sorted the whole table (`DISTINCT ON`, about 25 ms).
4. The client loaded portfolios, the Sample and capabilities one after another. It fetched the opened page's code
   only after boot, and queued the first-screen reads behind secondary reads.

### Fixes

- A content-keyed replay memo (see "Replay reuse"). Its key covers the exact ordered evidence prefix and the
  declared-history comparison. A daily-state memo works the same way, and an exact-input money-weighted return
  memo was added. All three are bounded LRUs and scoped per portfolio.
- One batched demo-leg query (77 to 33 queries per evidence load). The latest observation now uses an index skip
  scan, with byte-identical output (25 ms to 0.7 ms). No index or migration was added.
- Parallel client boot, a first-screen priority queue and a preload of the opened route's code.

### Emulated A/B (candidate-measured, p50 of 3 runs, ms)

| Operation | Production `7f53554` | Emulated baseline | Emulated candidate | Target |
|---|---:|---:|---:|---:|
| Overview, cold full | 6,142 | 9,501 | 3,740 | 2,500 |
| Overview, first figure | 2,345 | 2,808 | 1,944 | |
| Analytics, cold full | 8,847 | 23,834 | 3,594 | 3,000 |
| Risk, cold full | 3,018 | 3,623 | 2,545 | 1,500 |
| Scenario Lab, settled | 2,199 | 2,479 | 1,798 | 1,500 |
| All to Kalshi | 8,002 | 10,082 | 1,152 | |
| All to Kalshi, page settled | 2,305 | 3,143 | 757 | 1,000 |
| All to Kalshi, immediately after load | 4,965 | 6,742 | 1,832 | 2,000 |
| USD to EUR | 3,151 | 4,480 | 1,269 | |
| Analytics 6M to 1Y | 6,608 | 16,446 | 1,872 | |
| Benchmark Bitcoin | 3,362 | 6,895 (one of three timed out) | 1,356 | |
| Risk All to Polymarket | 530 | 523 | 537 | |

Warm (revisit) full times under emulation were Overview 3,032, Analytics 3,041 and Risk 1,702. Request counts
were the same on both sides (Overview 25, Analytics 17, Risk 23, Lab 14), with zero duplicate reads.

At full local speed with no added latency, these were the times:

| Measurement | Baseline | Candidate |
|---|---:|---:|
| Settled platform switch | 970 / 876 / 962 ms | 144 / 137 / 139 ms |
| Switch immediately after load | 1,861 / 1,740 / 1,803 ms | 416 / 404 / 361 ms |
| Overview load to settle | about 1.9 s | about 0.64 s |

On the E-core runtimes, peak heap fell from 1,412 MB to 594 MB. The memo held 844 projections and 380 daily
states, with zero evictions, 43,575 hits and 1,224 misses. The pool never waited (6 connections).

**Expected production effect.** Scaling by the ratio of production to emulated baseline suggests:

| Operation | Expected |
|---|---:|
| Overview | about 2.4 s |
| Analytics | about 1.3 s |
| Risk | about 2.1 s |
| Scenario Lab | about 1.6 s |

Risk and Scenario Lab are therefore expected to stay above their targets. Most of their time is boot and the
first-screen reads that every page shares, plus the round trips.

### Reconciliation

Fixed-mode capture against the candidate on the same database (cutoff 2026-12-08T18:52:12.112Z):

- 96 of 96 URLs returned 200 on both sides;
- 92 responses were byte-identical, and 4 differ only in request-time clock fields;
- there were no financial differences.

The candidate and baseline position-episode responses are byte-identical:

| Period | Net | Realized | Known postings | Missing |
|---|---:|---:|---:|---:|
| 3M | +7.9311 | +7.3166 | 25 | 0 |
| 6M | +37.3210 | +35.7827 | 47 | 0 |

### Remaining limits

- A cold inception replay still blocks the event loop for several seconds on slow CPUs (6.5 s maximum observed
  under emulation). Later requests reuse it.
- The memo is process-local. A restart or deploy starts it empty, so the first reviewer after a deploy pays the
  cold cost.
- No production measurement exists for the candidate yet. After an approved deploy, rerun the same harness
  against the public URL, one session at a time, and compare with the production column above.
