# Portfolio benchmarks (CoinGecko)

The Performance report in Analytics can compare the portfolio's time-weighted return with the price return of up to
four CoinGecko-listed assets, including tokenized stocks and other tokenized assets. This document covers the data
flow, provider usage, calculation, limits, authorization and acceptance evidence. The calculation rules are also in
[METHODOLOGY.md](../../docs/METHODOLOGY.md#benchmark-comparison).

Introduced in the `feat/coingecko-benchmarking` PR (December 2026). Everything else in Scevia predates it:
cross-platform ledger replay, consolidated TWR, drawdown, Scenario Lab, Historical Replay, and Solana
(Jupiter prediction markets and JUPUSD) support. CoinGecko is not a source of ledger data or settlement evidence.
Before this feature, it was used only for stablecoin FX references and underlying context.

## Data flow

```
Browser ──GET /v1/benchmarks/search?q=──────────────► BenchmarkData.search ──► CoinGecko /search (cached 10 min)
        ──GET /v1/portfolios/:id/analytics/benchmark-comparison?from&asOf&currency&ids
              │ owner check, validation
              ├─ evaluateReporting()  ◄── the same consolidated TWR computation as /analytics/reporting-performance
              │                          (memoized per portfolio, period, currency and database snapshot)
              ├─ BenchmarkData.asset(id)    ──► CoinGecko /coins/{id} (identity, categories; cached 24 h)
              ├─ BenchmarkData.history(id)  ──► CoinGecko /coins/{id}/market_chart/range in 90-day windows
              └─ compareBenchmarks()  (pure, benchmarks/compare.ts)
```

The API key stays on the server. It is sent only in the `x-cg-pro-api-key` (or Demo) header to fixed CoinGecko paths,
and never appears in a URL, a log line, a response or the bundle. The client never supplies an upstream URL.

## CoinGecko endpoints, verified 10 Dec 2026

Probes used the configured Pro credential. `/key` reported 500 requests per minute and 500,000 monthly credits.

| Endpoint | Use | Verified behaviour |
| --- | --- | --- |
| `GET /search?query=` | Asset search | Returns `coins` (with `id`, `name`, `symbol` and `market_cap_rank`) plus `rwas`, `exchanges`, `categories` and `nfts`. Only `coins` are used. `rwas` entries such as "Gold" (XAU) or "SPDR Gold Shares" (GLD) are reference listings of the traditional asset, not tradable tokens, and have no market chart. |
| `GET /coins/markets?order=market_cap_desc&per_page=8` | Suggestions when the query is empty | Dynamic, so no list is hard-coded. |
| `GET /coins/{id}` (no tickers, market, community or developer data) | Identity and categories | For example, `nvidia-xstock` reports categories "Tokenized Assets" and "Tokenized Stocks". An unknown id returns 404 `coin not found`. |
| `GET /coins/{id}/market_chart/range?vs_currency=&from=&to=` | Price history | A window of 90 days or less returns hourly points (3,600 s apart), including past windows such as Dec 2025 to Mar 2026. Without `interval`, longer windows return daily points at 00:00 UTC. `usd`, `eur` and `gbp` are supported. A listing's history starts at its first trade, for example `sp500-xstock` on 2025-07-01 and `spacex-xstocks` on 2026-06-12 at 17:00. |

Each call counted as one credit: 10 probe calls moved the account counter by 8, and 5 reconciliation calls by 5.

**Data-use terms.** The paid plans require visible attribution: "Data provided by CoinGecko", linked to
https://www.coingecko.com/en/api ([API terms](https://www.coingecko.com/en/api_terms)). The table and the search dialog
show it. The terms forbid redistributing or syndicating raw API data. Scevia shows derived returns, and the observed
price per comparison date (used for reconciliation) appears only inside the comparison, with no export.

## Asset identity

- Identity is the CoinGecko `id`, never the ticker. Search results show the id, so assets that share a symbol stay distinct (`BTC` matches `bitcoin`, `bitget-wrapped-btc`, `ebtc-2`…). Ids must match `^[a-z0-9][a-z0-9._-]{0,99}$`.
- A tokenized instrument keeps its listed name ("NVIDIA xStock", "SP500 xStock"). It is labelled *Tokenized stock* or *Tokenized asset* only when CoinGecko lists it in a `Tokenized …` category. It is never renamed to its underlying security.
- The comparison is a price return. Dividends, distributions, yield and redemption are not modelled, and the token's tracking of its underlying is not assumed.

## Historical acquisition and caching

- **History windows.** History is read in fixed 90-day windows aligned to the Unix epoch, so every window is hourly.
  - A window that ended more than two hours ago is immutable and is cached for 24 hours.
  - The current window is cached for 10 minutes.
  - A 366-day comparison (plus the two-hour tolerance) touches at most `MAX_WINDOWS_PER_ASSET` = 6 windows per asset, when it starts just before a window boundary.
- **Shared caches.** Searches (200 entries), asset identities (1,000) and history windows (400 entries and 8 MB, measured as packed `Float64Array` bytes, 16 bytes a point) are bounded LRUs. Expired entries are dropped on read; when the window in progress expires under concurrent readers, the coalescing map lets exactly one refresh reach CoinGecko (tested). They hold public market data shared by every viewer, and no owner or portfolio state enters their keys.
- **Owner-specific data.** The portfolio series is owner data. It is memoized per portfolio, period, currency, evidence mode and PostgreSQL snapshot of the reading transaction, with at most 8 entries. The Performance report and the benchmark comparison share one computation. Any commit changes the snapshot, so a result never outlives the data it was computed from. The comparison response is not stored in the HTTP read cache, because a window that is still in progress can change without a database commit.
- **Coalescing and concurrency.** Identical upstream reads in flight are coalesced, so concurrent viewers share one call. At most 4 upstream calls run at once (`MAX_CONCURRENT`), and at most 64 distinct reads may be outstanding (`MAX_OUTSTANDING`); beyond that a request fails fast with `benchmark_busy` (retryable) instead of queueing without bound.
- **Retries.**
  - A 5xx, a timeout (8 s) or a network failure is retried twice with backoff (0.5 s, then 1.5 s).
  - A 429 is retried only after its `Retry-After` (default 2 s). If CoinGecko asks for more than 5 s, the request isn't held open: it returns `503 benchmark_rate_limited` with that `Retry-After` (capped at 3,600 s), and the UI offers *Try again*.
  - 400, 401, 403 and 422 are permanent (`benchmark_upstream_rejected`, 502) and never retried. 404 means the asset isn't listed.
  - A malformed, non-JSON or oversized body is `benchmark_upstream_invalid` (502), never a crash or a silent empty series.
  - Failures are never cached.
- **Per-asset failure.** Each asset is read independently. If one fails, the others are still compared; the failed one is returned as `{ id, listed: null, error, retryable }` with a top-level `retryAfterSeconds`. Only when every asset fails does the route answer 503 (retryable) or 502. The web client doesn't reuse such a partial response, so *Try again* refetches even for the pinned hosted Sample.
- **Call limits.** An in-process limit of 60 calls per minute and 3,000 per UTC day applies in every mode. Outside the public demo, each call also reserves a separate durable budget (`coingecko_benchmarks`: 60 per minute, 3,000 per day, 60,000 per month), so benchmarks can't exhaust the shared `coingecko` budget used for FX and underlying references. With `AUTH_MODE=public_demo` (the hosted read-only demo) no durable budget is reserved at all (`http/app.ts`): only the in-process limits apply, per process, and they reset on restart. Benchmark calls in the demo therefore never touch the FX or underlying budgets, but they aren't counted towards any monthly total either.
- **What isn't durable.** The in-process limit and caches live in one Node process. They reset on restart and are not shared across replicas; the deployment is a single replica, and no Redis or paid service is used. Scaling out would multiply the in-process limit by the replica count, so it must be revisited before that.
- **Worst case.** A cold comparison of 4 assets over 366 days: 4 × (1 identity + 6 windows) = 28 first attempts, and at most 3 attempts each, so 84 calls. Searches add at most 3 calls each. Against the plan's 500 per minute, the 60-per-minute limit caps a burst well below it.

## Validation and limits

- Search query: 1–50 characters, trimmed.
- Comparison:
  - 1–4 unique ids;
  - `from` before `asOf`, at most 366 days apart;
  - `asOf` not in the future;
  - currency `USD`, `EUR` or `GBP`.
- Rate limits: 60 searches and 30 comparisons per minute per client.
- Four assets: five lines (the portfolio plus four) stay distinguishable with the categorical data colors. Each asset keeps its color slot while selected. A cold year-long comparison costs at most 28 calls (84 with every retry).

## Calculation

See [METHODOLOGY.md](../../docs/METHODOLOGY.md#benchmark-comparison). In summary:

- **Schedule.** The report's own points: the period opening, each UTC day end and the cutoff.
- **Benchmark price.** The latest hourly observation at or before each point, no more than two hours old, with no later observation and no interpolation.
- **Portfolio.** Its time-weighted index, rebased to the comparison start.
- **Statistics.** Return, excess return in percentage points, and maximum drawdown from the prior peak. Annualized volatility is shown only with at least 30 consecutive UTC-day intervals.
- **Coverage.** `compared`, `missing_opening` (with `suggestedFrom` only when a later start is priced through the end), `missing_ending` (with `suggestedThrough`), `no_observations` and `not_compared` (portfolio return unavailable). First and last observations are those inside the interval. Gaps stay gaps.
- **Edge cases.** A zero *portfolio* index is a valid level (a complete loss, −100%, distinct from unavailable); a non-positive opening portfolio index makes the comparison unavailable. A zero, negative or non-finite *CoinGecko price* is not a qualified observation (`cleanPrices()` drops it), so that date is a gap rather than a −100% benchmark return. No NaN or Infinity is ever emitted.

## Authorization and deployment

| Variable | Effect |
| --- | --- |
| `COINGECKO_BENCHMARK_AUTHORIZED=YES` | Local development: enables benchmarks with the configured CoinGecko key (Pro if set, else Demo). |
| `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=YES` | Hosted (including the public read-only demo): enables benchmarks. |

When neither is set, `product-capabilities.benchmarks.enabled` is false and the routes return 404 `benchmarks_disabled`.
The UI then shows no benchmark control at all, so there is never a broken button.

**Deployment prerequisite.** Before setting `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=YES` on the production service, the
maintainer must confirm two things:

- that the plan covering the configured key permits display in the hosted product (commercial plans do, with attribution);
- that the expected volume fits the plan.

Production configuration is unchanged by this PR.

**Public demo.** Benchmarks are analytical and persist nothing, so they are GET routes allowed in the read-only demo. The captured Sample's `asOf` is the comparison end, so no benchmark price after the captured cutoff is used.

## Acceptance evidence (10 Dec 2026, local hosted-demo configuration, staging copy of the production database)

These are local loopback measurements, not Railway performance.

**Sample, 1M** (2026-11-08 18:52:12.112Z → 2026-12-08 18:52:12.112Z, USD)

- Portfolio comparison return: −0.11454%. It is identical to `/analytics/reporting-performance` `twr`.
- Portfolio maximum drawdown: −0.86437%. It is identical to the report's.
- Benchmark returns:
  - Bitcoin −38.047%;
  - Ethereum −36.009%;
  - NVIDIA xStock −29.799% (Tokenized Stocks).
- The last prices were observed at 18:00 UTC, before the 18:52 cutoff.
- 32 schedule points. Volatility was withheld (fewer than 30 full days).

**Sample, from 2026-06-09**

- Portfolio +0.97477% and drawdown −0.966%. Both are identical to the report.
- Benchmark returns:
  - Bitcoin −25.656%;
  - Solana −10.081%;
  - SP500 xStock −2.419%.
- `spacex-xstocks` was reported as missing its opening price (then `insufficient_history`, now `missing_opening`), first observation 2026-06-12 17:00. The UI's suggested period (*Try Jun 13 – Dec 8*, re-checked by the backend) produced a comparison of all selected assets over Jun 13 – Dec 8.

**Reconciliation**

- For Bitcoin and SP500 xStock, the prices used at the opening, at Sep 6 23:59:59.999 and at the cutoff equal CoinGecko's raw `market_chart/range` values exactly.
- Each was the latest observation at or before its point.
- A recomputation of Bitcoin's return matched the backend to 16 significant digits.

**Requests and caching**

- A cold comparison of four assets from Jun 9 took 2.75 s, including the portfolio computation. Repeated, it took 0.02 s, served from the shared windows and the snapshot memo.
- Response size: 132 KB for 4 assets over 184 points, and 21 KB for 3 assets over 32 points.
- With no benchmark selected, the page makes no benchmark request (only `product-capabilities`, once).

**Browser checks**

- Search, adding one and then three assets, Return view, hover readout, removal, 1M and 3M presets, custom range from the recovery action.
- An upstream failure followed by *Try again*.
- A 390 px mobile layout without page overflow.

## Production acceptance (10 Dec 2026, https://scevia-production.up.railway.app/)

Deployed commit `a98083b` (PR #25), benchmarks enabled (`product-capabilities.benchmarks.enabled = true`, 4 assets). Release record: `DEPLOYMENT_READINESS.md`.

**Baseline unchanged.** The active Sample (`4314020a…`, captured 2026-12-08 18:52:12.112Z, valuation revision `a68148a1…`) has the same `tracking/valuation` and 6M `reporting-performance` responses, byte for byte, before and after the deploy: $4,043.87, 32 open positions (Polymarket 5, Kalshi 11, Jupiter 9, Hyperliquid 7).

**Financial reconciliation (production API, real CoinGecko).**

| Period, currency | Portfolio vs Performance report | Benchmarks (return, excess) |
| --- | --- | --- |
| 6M (Jun 9 18:52 → Dec 8 18:52), USD | +0.97499%, equal to report TWR; max drawdown −0.96633% equal; 184/184 points equal to the rebased report index (max difference 1.1e-16) | BTC −23.955% (+24.93 pp), ETH −13.124%, SOL −7.266%, SP500 xStock −1.664% (Tokenized ETF categories); volatility BTC 48.1%, ETH 59.3%, SOL 64.8%, SPYX 16.2%, portfolio 2.0% |
| 1M, USD | −0.15919%, equal; 32/32 points (max difference 5.5e-17) | BTC −38.047%, SOL −32.559%, NVIDIA xStock −29.799% (Tokenized Stocks); volatility withheld (`insufficient_duration`) |
| 6M with SpaceX xStock, USD | as above | SpaceX xStock `missing_opening`, first in-period price 2026-06-12 17:00, `suggestedFrom` 2026-06-13; in the UI *Try Jun 13 – Dec 8* was re-checked and compared all four assets (SpaceX xStock −20.05%, Tokenized stock) |
| 1M, EUR | unavailable (`opening_not_eligible`); the report itself is unavailable (`fx_reference_missing`) | `not_compared`; no EUR figure is produced |

- Raw prices: for BTC and ETH (6M) and BTC and SOL (1M), the prices at the opening, the middle date and the cutoff equal CoinGecko's raw `market_chart/range` values exactly (12 of 12). Each is the latest observation at or before its date (the last at 18:00, before the 18:52 cutoff). Recomputed returns match the backend to 15+ significant digits.
- Hover readout on Nov 24 23:59 UTC (portfolio +0.63%, BTC −2.85%, ETH +2.53%, SOL +7.92%, SPYX −2.36%) equals the API's points.

**Browser acceptance (production, HTTPS).**

- Analytics opens with no benchmark selected and no benchmark request.
- Search is dynamic; "btc" lists Bitcoin, Bitget Wrapped BTC, eBTC… each with its CoinGecko ID.
- BTC, ETH, SOL and SP500 xStock were added; the chart, hover and table agree with the API; the tokenized label is shown.
- The selection survived 6M → 1M, Overview → Analytics and a reload. Colours stayed in their slots when ETH was removed and SpaceX xStock added.
- EUR: the comparison states the portfolio return isn't available; no benchmark figure is shown. Back to USD restored the comparison.
- Desktop and 375 px mobile (no page overflow; the table scrolls in its container). Attribution "Data provided by CoinGecko" is visible under the table and in search.
- Regression: Overview, all four venue filters, Analytics, Risk, portfolio-based Scenario Lab (Build, Analyze), the Cross-venue research example (Build, Analyze, Compare with its three variants), Historical Replay, and read-only enforcement (`POST /v1/portfolios` → 403 `read_only_demo`). Owner isolation: another portfolio → 404; invalid ids → 422.

**Performance and reliability (production, modest workload).**

- Comparison: cold 0.66–1.22 s from the client (server 0.35–3.4 s, the slowest including a cold year-scale window fill); repeated 0.2–0.26 s from the client (server 3–62 ms).
- Search: 0.47–0.64 s cold, 0.26–0.33 s repeated (server 1–5 ms when cached).
- Requests since the deploy (17:36–17:43 UTC log window): 268, of which 21 comparisons and 13 searches; no 5xx, no 429, no upstream errors, no warning or error log lines. The only non-2xx were the intended 403, 404 and 422.
- CoinGecko credits: 802 → 865 for the whole acceptance, including 12 direct raw-price checks, so about 50 upstream calls by the production app for 4 comparison scenarios, the browser journey and searches. Durable budget: not reserved in the public demo; the in-process limits (60 per minute, 3,000 per day) apply.
- Resources: CPU average 0.055 vCPU, peak 0.25 vCPU; memory average 425 MB, peak 455 MB of 8 GB (before the deploy, mostly idle: 257 MB average, 365 MB peak). Overall service p95 370 ms over the hour. Memory is within limits; continue observing it under Issue #20.

**Screenshots (production, actual results):** `docs/screenshots/benchmarks/`
1. `1-search.jpg`: asset search with identifiable listings.
2. `2-comparison.jpg`: portfolio return against BTC, ETH, SOL and SP500 xStock.
3. `3-hover-and-statistics.jpg`: chart, hover readout and comparative statistics.
4. `4-incomplete-history-recovery.jpg`: SpaceX xStock without an opening price and the *Try Jun 13 – Dec 8* candidate period.

**Remaining limitations.**
- Whole portfolio only; price return only (no dividends or yield; a tokenized stock is the token, not the share).
- EUR and GBP comparisons need the report's FX reference at the opening, which the current Sample lacks.
- In-process limits and caches are per process and reset on restart; no durable budget is recorded in the public demo.
- The attribution links to the CoinGecko API page; the attribution guide pairs "Data provided by CoinGecko" with `https://www.coingecko.com`. Align in a later change if required.
- If the key is the hackathon key, access ends 31 Dec 2026: turn the hosted flag off before then unless a paid plan replaces it.
- Scenario Lab briefly shows "This portfolio has no open positions right now" while its data loads (pre-existing, not changed by PR #25).

## Long Tail hackathon readiness (Trading & Financial Markets)

These rules were checked on the [official listing](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/) on 10 Dec 2026.

**What the listing requires**

- An existing project qualifies only with "a new, clearly separate feature built from 1 Dec", and the README must describe it.
- CoinGecko API data must be a core part of the product, and the project must use Solana meaningfully.
- CoinGecko data must be attributed wherever it is shown.
- The submission needs:
  - a public repository;
  - a live app or demo link;
  - a demo video of up to 3 minutes;
  - README sections "How CoinGecko API is used" and "How Solana is used", with screenshots;
  - an `.env.example` without real keys.
- Leaked keys or fabricated results disqualify an entry.
- The track's lens: "are the numbers right, and is the risk handled?"

**How this feature meets it**

- It is a separate feature, developed on 10–11 Dec 2026 (after the 1 Dec start) on its own branch `feat/coingecko-benchmarking` and PR #25; no earlier commit contains it.
- CoinGecko search, identity and hourly history drive the comparison.
- Its attribution is shown.
- Its numbers reconcile to the provider and to the portfolio engine (see Acceptance evidence above).
- Solana use predates the feature and is genuine: Jupiter prediction-market positions, with JUPUSD valued from CoinGecko's exact Solana token reference. Tokenized stocks such as xStocks can be benchmarks.

**Verified on the official listing (11 Dec 2026)**

- The page states no explicit submission deadline ("before the deadline"). Its dated items: key access form by 12 Dec 23:59 UTC, winners announced 22 Dec 2026, key access ends 31 Dec 2026. The listing metadata seen on 10 Dec said submissions close 15 Dec 2026 23:59 UTC; treat that as unconfirmed until the submission form shows it.
- Judging: usefulness, CoinGecko data at work, execution (runs from the README), Solana integration, design and demo ("a clear 3-minute story").
- The repository is public.

**Unresolved (not claimed)**

- Regional eligibility under CoinGecko's Excluded Countries List: for the entrant to confirm.
- Whether the maintainer's existing paid CoinGecko plan, rather than the free hackathon key, is acceptable: the listing doesn't say. Either way the key stays server-side.
- The demo video: to be recorded by the maintainer from the sequence in `docs/HACKATHONS.md`. Screenshots from production are in `docs/screenshots/benchmarks/` and shown there. Nothing has been submitted.
