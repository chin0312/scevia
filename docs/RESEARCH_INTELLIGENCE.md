# Composition, overlap and research intelligence: inventory, status and backend handoff

The frontend is reviewed against backend PR #11 at `b7cf0ea`. Nothing here was run against a running backend. Backend contracts were checked by reading PR #11's source and docs, and by route-intercepted Playwright tests (`web/e2e/live.spec.ts`, project `live-contracts`). Those tests verify presentation, not backend behaviour.

## 1. Inventory (§3)

### Authoritative backend fields now read

| Endpoint | Fields | Parser |
| --- | --- | --- |
| `GET /analytics/exposure` | `allocation.byEvent/byMarket/byCategory/byVenue/byAccount/byInstrument` (rows, weights, coverage, concentration); `allocationBases.cashInclusive` and `.acquisitionBasis`; `settlement.grossPayoff` and `.feeInclusivePayoff`; `exposure.instruments[].trackedPerformance` | `readExposure` → `allocations`, `bases`, `settlementAfterBasis`, `instruments[].tracked` |
| `GET /analytics/performance` | `ending.trackedHoldings` (known subtotals with eligible and unavailable counts); `trackedAttribution.instruments[]` (opening, ending, changes) | `readPerformance` → `trackedHoldings`, `trackedAttribution` |
| `GET /analytics/trade-research` | `groupBy` plus `secondaryGroupBy` (including `exitQuantityBand` and `preExitPositionSizeBand`); items `grossRealized`, `grossCostBasis`, `averageEntryExecutionPrice`, `positionSizeBeforeExit`, bands; groups `secondaryId` | `readTradeResearch` |
| `POST /accounting/manual-records/preview` and `/confirm` | `revision`, before and after canonical cash and holdings (with `trackedPerformance`), discrepancies; 409 `manual_preview_stale_or_conflicted` | `previewManualRecord`, `confirmManualRecord` |
| Opening positions | `openingAcquisitionNotional`, `openingAcquisitionFees` (independent; `amount` remains the optional fee-inclusive total) | `ManualEvent` |

Two routes were added to the development proxy (`web/vite.config.ts`), both POST: `portfolios/:id/accounting/manual-records/preview` and `…/confirm`.

### Backend fields still discarded by parsers

These are known, with the reason each is not read yet:
- `performance.periodicReturns` (daily, weekly, monthly). The fixture returns empty arrays, and no shape has been confirmed with non-empty data.
- `exposure.pendingEntitlements[].entitlements` (detail) and `exposure.timeline` (per-instrument list): only counts are read.
- `trade-research.methodology`, `cohortBoundaries`, `evidenceRevision`: not shown.
- Reporting `trackedHoldings.*.reportingKnownSubtotal` in valuation and reporting performance.

### Frontend-only calculations (Sample portfolio and fixtures only)

All of these live in `web/src/lib/finance.ts` and `web/src/lib/analytics.ts`, with tests and methodology in `docs/METHODOLOGY.md`:
- `compositionOf` / `composition`
- `overlapOf` / `weightOverlap`
- `calibration`
- `trailingReturns`, `rollingReturns`
- seven-band entry-price `cohorts`

None of these is applied to backend data. Backend pages only select, label and lay out backend values. In `liveOverlap`, the exact-instrument and event groupings group the backend's instrument rows by identity and sum nothing.

### Reusable components

- `CompositionExplorer` (Sample and backend);
- `OverlapCard` (Sample and backend);
- `TrackedAttributionCard`;
- the Calibration view;
- `TradeResearchCard` (with matrix grouping);
- `BackendPreview` in `AddTransaction`.

Their entries are in `design-system/components.md`.

## 2. Classification (§42)

Classes:
- **A**: implemented on authoritative backend data.
- **B**: implemented for Sample with deterministic fixtures; backend counterpart pending.
- **C**: implemented on both, with a stated scope limit.
- **D**: needs a backend contract that does not exist yet; shown as unavailable with what it needs.
- **E**: deferred P3.

| Capability | Class | Notes |
| --- | --- | --- |
| Shared page titles: Portfolio overview, performance, risk | A | Sample and backend portfolios. |
| Composition: six dimensions on marked value | A / B | Backend `allocation.by*`; Sample `compositionOf`. |
| Composition: cash-inclusive basis | C | Backend computes it by event only. Other dimensions are unavailable with that reason. |
| Composition: cost basis | C | Backend weights are per position only. Sample groups cost by any dimension. |
| Composition drill-down | A / B | Backend: *Positions in this group* table. Sample: group detail panel. |
| Historical allocation | D | Needs allocation per history point (`history[].allocation`). |
| Tracked attribution per position | A | `trackedAttribution`. Grouped by category, venue or event is D. |
| Return decomposition (realized, unrealized, fees) | A / B | Backend tracked totals. Sample `attributionBridge`. |
| Trailing and rolling returns | B | Backend `periodicReturns` is not yet parsed (see §1). |
| Periodic returns (monthly) | B | Sample is approximate. Backend pending as above. |
| Drawdown episodes | B | Backend returns only the maximum drawdown and the drawdown series. Episodes need peak, trough and recovery from the backend (D). |
| Trade results: exit fills, grouping, matrix, gross vs net | A | Exit-fill population only. |
| Resolved-outcome population | B / D | Sample keeps it separate. Backend needs a resolved-position research route. |
| Entry-price bands (seven) | B | Backend `entryBasisBand` keeps four bands; they are not merged. Seven backend bands are D. |
| Calibration, matched YES/NO bins | B / D | Backend needs resolved outcomes per entry band. |
| Maker/Taker | D | Needs each fill's liquidity role. Not shown for backend portfolios (removed from the preset list, no placeholder). |
| Category and time research | B | Cohorts by category, holding period, month. |
| Overlap: exact instrument, event, thematic | A / B | Backend groups by identity, with nothing summed. |
| Overlap: verified relationships | A / B | Backend: only as covered by reviewed settlement rules. |
| Portfolio and venue comparison O(A,B) | B / D | Sample compares venues. Backend needs per-account event weights, or a comparison route. |
| Directional relationships, correlation heatmap | D | Needs aligned mark histories at common timestamps (no fill). |
| Settlement range and payoff after basis | A | `grossPayoff`, `feeInclusivePayoff`. |
| Settlement decomposition and conditional | C / D | Sample has path contributions. Backend `/analytics/conditional-settlement` exists in PR #11 but is not bound yet. |
| Liquidity (top of book) | A | Existing. |
| Manual record preview and confirm, acquisition notional and fees | A | Existing accounts. A new manual account is created on save, so it has no preview; this is stated in the dialog. |
| Scenario Lab, portfolio scenarios | A | Existing (baseline, evaluate, save, compare). |
| Independent scenarios (`/simulations/:id/scenarios`), multi-denomination, rebase, baseline extension, underlying stress | D (frontend pending) | Routes exist in PR #11 and are not bound in this round. The proxy allowlist does not include them. |
| Historical Replay binding | D (frontend pending) | Replay stays on Sample. `/simulations/:id/replays` is not bound. |
| Global market discovery and search | C | Existing per-venue catalog search and continuation. Unified discovery filters are on PR #11's remaining list. |
| Paper portfolio | B | Fixture conversion. Creation is disabled. |
| P3 items (§41) | E | Not started. |

## 3. Final consolidation: information architecture

- **Composition**: *Breakdown* and *Allocation history* only. Primary dimensions Category, Underlying, Region, Platform, Outcome; Country is reached from a Region (its group detail lists countries), the treemap, details and comparison; *More*: Subcategory, Resolution horizon, Settlement asset, Contract type, Account. Breakdown bases: market value and cost basis. Allocation history on a backend portfolio adds gross cost, cost with fees, position count and a separate value-with-cash view, in the native asset or the reporting currency. Shares are never rescaled to 100%.
- **Position DeepDive**: one six-tab layout for the Sample and backend portfolios, in a research-width drawer (650–860px, wider on large screens, full width on phones), with the official market or event link in the header.
- **Overlap**: five views. The exposure matrix defaults to per-column denominators with *Of portfolio* as an explicit option. Relationships are matrix-first at every size (Matrix / List), each cell a button that opens its evidence. Donuts have featured, compact, comparison and summary variants and stable colours across linked charts.
- **Trading research**: Cohorts, Scatter, Matrix, Calibration, Trade results; backend calibration uses the backend's seven bands.

## 4. Endpoint inventory (PR #11 at a48f296)

Status per route, as the integrated frontend uses it. "Bound" means a typed client with contract tests and a page that uses it; the running-backend column records what section 6 actually exercised.

| Route | Status | Where |
|---|---|---|
| `GET/POST /sample` (`/demo` alias), `POST /demo/refresh` | Bound | Workspace (authoritative Sample; no fixture fallback) |
| `GET /portfolios`, `POST /portfolios`, `PATCH /portfolios/:id` | Bound | Portfolio selector, rename |
| `POST /portfolios/paper` | Bound | *Create paper portfolio* |
| `POST /portfolios/:id/archive`, `/restore` | Bound | Selector (confirmation; Actual and Paper only) |
| `PATCH /portfolios/:id/tracking/accounts/:id` `{paused}` / `{action: disconnect, reconnect}` | Bound | Portfolio › Accounts (confirmation) |
| `GET …/tracking/valuation`, `…/analytics/scope`, `…/denominations`, `…/exposure`, `…/performance` | Bound | Overview, Analytics, Risk |
| `…/analytics/performance?compareFrom&compareThrough`, `trailingReturns` | Bound | Analytics › Return windows |
| `GET …/analytics/reporting-performance` | Bound | Analytics › All assets |
| `GET …/analytics/allocation-history` (all bases, `currency`) | Bound | Composition |
| `GET …/analytics/resolved-positions` (+ `calibration`) | Bound | Trading research › Calibration |
| `GET …/analytics/trade-research` | Bound | Trading research |
| `POST …/analytics/overlap` | Bound | Overlap › Compare portfolios (portfolios, platforms, accounts; asset or reporting currency) |
| `GET /markets/:id`, `GET /market-events/:id` | Bound | Position detail (identity, window, resolution, rules, official link); Overlap › Relationships |
| `POST /market-references/history` | Bound | Position detail › Market history |
| `POST /market-references/aligned` | Bound | Overlap › Correlation |
| `…/accounting/records`, `manual-records[/preview|/confirm]`, `adjustments/*`, `imports/*`, `accounting/accounts`, `sources` | Bound | Portfolio records (paper: trades only) |
| `POST …/accounting/paper-settlements` | Bound | Portfolio › Accounts on a paper portfolio |
| `…/scenarios` baseline, evaluate, save, list, get, compare | Bound | Scenario Lab (portfolio scenarios) |
| `POST …/scenarios/:id/paper/preview|confirm` | Bound | Scenario Lab › *Create paper portfolio…* |
| `/simulations`, `…/replays` evaluate, save, list, get, duplicate, compare | Bound | Scenario Lab › Historical replay |
| `GET /notifications`, `POST /notifications/:id/read` | Bound | Notifications |
| `/simulations/:id/scenarios/*` (independent scenarios) | Incomplete frontend interaction | Client exists; the Lab still builds from a portfolio baseline |
| `…/scenarios/denomination-scenarios/*`, `evaluate-denominations` (bundles) and bundle-to-Paper | Incomplete frontend interaction | Not in the Lab UI |
| `…/scenarios/:id/rebase`, `/refresh-references`, `/instruments`, `baseline/instruments` | Incomplete frontend interaction | Not in the Lab UI |
| `POST …/analytics/conditional-settlement` | Incomplete frontend interaction | Not in the Lab UI |
| `POST /market-references/calibration` | Incomplete frontend interaction | Market comparison doesn't call it yet |
| `PATCH/DELETE …/replays/:id` | Incomplete frontend interaction | Rename and delete of saved replays aren't offered |
| Underlying stress | Missing backend capability | No route at a48f296 (OpenAPI lists none) |
| Region, country, subcategory, contract type for backend markets | Missing backend capability | Backend classification has none; shown as *Not classified by the backend* |
| Liquidity role (maker / taker) on fills | Missing backend capability | Maker/Taker preset removed for backend portfolios |
| Rolling return statistics | Missing backend capability | Not in the performance contract |
| Direct official market or event URLs | Insufficient evidence | `navigation` is venue-level unless a Sample capture carries `publicLink`; this capture has none |
| Live marks for the Sample and live `/market-references` | Authorization or release limits | Provider refresh needs authorization flags that are off in acceptance |
| Source connection routes (`sources/polymarket|jupiter|hyperliquid|dflow`) | Authorization or release limits | Not offered from the frontend in this release |

## 5. Remaining work

Frontend interactions not bound in this round (all rows marked *Incomplete frontend interaction* above): independent Scenario Lab collections (from scratch, external markets, virtual capital buckets, multi-denomination bundles, duplicate, compare, rebase, reference refresh, conditional settlement), bundle-to-Paper, market-reference calibration in event and market comparison, replay rename and delete, and a backend replay builder beyond held instruments (external markets, exits, knowledge mode; the backend replay here enters held instruments on one date, retrospective mode).

## 6. Running-backend acceptance

Performed against an isolated stack: PR #11 at `a48f296` in its own worktree, its migrations and seed on a separate Postgres, served on `127.0.0.1:3001` and reached through the dev proxy (`/scevia-local/v1`, allowlisted routes only). Nothing was intercepted. The spec is `web/acceptance/real-backend.spec.ts` (`npx playwright test -c playwright.acceptance.config.ts`); it is not part of `npm run check` or `test:e2e`, and it writes to whichever backend it is pointed at, so run it only against an isolated one.

**Result: 21 of 21 workflows pass** (two passed on rerun: the DeepDive workflow first timed out while the backend rate-limited, and Replay was first blocked by two frontend bugs, both fixed below). Each row records the backend calls and their status codes.

| # | Workflow | Result |
|---|---|---|
| 1 | Sample from `/sample` | pass |
| 2 | Overview with native values | pass |
| 3 | Asset and reporting currency | pass |
| 4 | Performance windows and comparison | pass |
| 5 | Allocation history (all bases, currency) | pass |
| 6 | Calibration | pass (empty: no settled positions) |
| 7 | Within-portfolio overlap and matrix | pass |
| 8 | Weighted overlap across portfolios | pass (value unavailable, see below) |
| 9 | Reviewed relationships | pass |
| 10 | Aligned correlation | pass |
| 11 | Position DeepDive and official link | pass (rerun) |
| 12 | Notifications | pass |
| 13 | Scenario Lab baseline and evaluate | pass |
| 14 | Replay evaluate, save, reopen | pass (rerun) |
| 15 | Paper portfolio records | pass |
| 16 | Paper trade preview | pass |
| 17 | Paper Overview and Analytics | pass |
| 18 | Create paper portfolio | pass |
| 19 | Archive and restore | pass |
| 20 | Sample is read-only | pass |
| 21 | No fixture fallback (Sample service down) | pass |

**Bugs the running backend found, fixed in this change:** Record transaction was disabled on paper portfolios; paper venue names were shown lowercase; Overview said "No USD reference for USD" and repeated assets; Replay sent an entry on its window start (`replay_operation_outside_range`) and alias instruments (`unverified_replay_instrument`); market history used the alias instrument (422); a 429 was shown as "couldn't calculate" and is now its own `rate_limited` state.

**Honest unavailable states observed (backend data, not frontend defects):** Sample marks are stale and no FX reference is authorised, so portfolio values are unavailable; trailing windows have no eligible daily valuation; weighted overlap reports that a side has no known amount; calibration has no settled positions; official links are venue-level only (the capture has no `publicLink`); replay summary values are unavailable (no reference history). These are shown as unavailable, never zero.

**Rate limit:** the backend allows about 100 requests a minute per client. A single page visit with research tabs can use a large share of it, so the spec paces workflows (`ACCEPTANCE_PACE_MS`, default 25 s). Product-wise, the frontend should batch or cache more reads before launch.

**Visual review:** `web/acceptance/widths.spec.ts` captured Overview, Analytics, Risk and Scenario Lab for the Sample and a Paper portfolio at 375, 768, 1024, 1280, 1440 and 1920 px (48 captures). None had horizontal page overflow or a control outside its card. One 375 px overflow (overlap matrix controls) was found earlier by the e2e suite and fixed. Captures taken while rate-limited show the `rate_limited` message, not data.

## 7. Live Sample on the acceptance backend

The Sample served by `/v1/sample` on the merged backend (`00315d3`, PR #12, isolated integration database) is the curated, authorized capture the backend initializes on ordinary startup (it is never reset by startup). Capture revision `f8a67e72…`:

- 16 markets on four venues: Kalshi 6, Hyperliquid 4, Polymarket 3, Jupiter 3; 37 hypothetical executions at historical reference prices (`transactions: 'hypothetical'`). 7 open holdings (USD 2, USDC 4, JUPUSD 1) and 6 closed positions; complete value about 4,005 USD.
- The default scope is the whole portfolio in the reporting currency (backend conversion: `tracking/valuation?currency`, `analytics/reporting-performance`, `analytics/allocation-history?currency`, `analytics/trade-research?currency`). Natives are never added without the backend's conversion; sections that are native by nature (settlement payouts, liquidity, schedule, scenario baselines) are listed per settlement asset.
- Catalog categories: the Sample's own copy of each market now carries the capture's category (backend fix with a regression test), so allocation by category is mapped instead of unmapped.
- Archival correlation: in Risk → Correlation → Custom window, the held Hyperliquid "BTC 55000" YES outcome and the closed Polymarket "Bitcoin dip to $40,000" YES outcome over Dec 4 10:00 to Dec 6 16:00 UTC give −0.7627 over 39 paired hourly changes, computed by the backend (`market-references/aligned`); nothing is hard-coded. Closed positions of the asset are choosable, labelled.
- Official navigation comes only from the backend (`navigation` / `upstreamNavigation` on `GET /markets/:id`): verified direct market and event links where the backend has them, otherwise the venue labelled as a venue, never a URL built from a title or id. Jupiter shows its separately mapped upstream market.
- Refresh (`POST /demo/refresh`) updates a bounded batch per call; the frontend continues through every page (`offset` → `refreshCoverage.nextOffset`, carrying the revision, one retry on a moved revision) and reports "Refreshed all 16 Sample markets in N batches" with each market's tracking state, or exactly where it stopped. Holdings and identity are kept.
- The Sample's captured instruments have no public reference row, so record lists name them through the portfolio: instrument → market comes from the exposure and performance-attribution rows the workspace already read (position detail only as a fallback), and `GET /markets/:id` gives the title.
- Continuous tracking and FX references are enabled; a value stays unavailable where a reference or fee is unknown.

## 8. Phase 10 parity: expanded four-venue Sample and restored capabilities

The Sample is now the expanded capture (`curated-expanded.json`, built with the backend's capture tooling from authorized venue data; nothing fabricated). The previous capture (`curated-live-readiness.json`) is kept unchanged for rollback; exactly one Sample is offered.

- 36 markets: Kalshi 17, Polymarket 7, Jupiter 6, Hyperliquid 6, across eight categories (Crypto, Economics, Technology, Sports, Politics, Culture, Climate, World). 98 hypothetical executions at historical reference prices (the dataset schema allows at most 100), 18 open holdings, 44 exits. Capital opens 2026-06-01, giving about six months of continuous daily history (backfilled from each venue's history endpoint; Jupiter has no trade-feed history, so its marks are live book midpoints only).
- Calibration: 9 eligible resolved observations (Kalshi; closed Polymarket markets have no verified resolution in the backend).
- Honest gaps: on 2026-12-06 the original Jupiter position has no reference, so that history point shows JUPUSD unvalued; no exit has a venue-reported fill role, so Maker/Taker says so instead of splitting.

Restored from PR #13 in the Fixture's layouts: every backend composition dimension (category, subcategory, underlying, region, platform, outcome, contract type, resolution horizon, account) on four bases (market value, gross cost, cost with fees, count); allocation history; research groups including `liquidityRole`; Maker/Taker only with reported fill roles; Risk liquidity (observed books), horizon, relationships and correlation. Country is removed everywhere (the backend does not group by country); geography is Region → Event → Position.

Navigation is platform-first: All | Polymarket | Kalshi | Jupiter | Hyperliquid, with official marks and per-venue holding counts. A venue scope sends `venue=` to the reads that support it and never assumes two settlement assets are interchangeable.

Refresh pacing: `POST /demo/refresh` allows 8 calls a minute and refreshes 4 markets per call, so the 36-market Sample needs 9 calls. A page refused by that limit is retried once after the one-minute window and the sweep continues from the same offset; a second refusal ends the sweep as incomplete and says so.

### Historical qualifications and Composition subjects

Reporting Performance discloses carried and stale-carried references per point. Historical Allocation uses descriptive classification at the request cutoff and exposes mark quality alongside coverage. The one-cutoff Composition response supplies each group's exact position keys for drill-down, avoiding individual detail reads. Use `byUnderlyingSubject` for Composition's Underlying dimension. It keeps financial mappings and can group known subjects such as NBA, NFL and Premier League. Underlying Overlap can compare these same descriptive themes. The comparison qualifies subject coverage. Correlation, stress and settlement use their own observed or reviewed financial evidence.
