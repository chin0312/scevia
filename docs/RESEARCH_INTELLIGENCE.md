# Composition, overlap and research intelligence: inventory, status and backend handoff

The frontend is reviewed against backend PR #11 at `419d3dc`. Nothing here was run against a running backend. Backend contracts were checked by reading PR #11's source and docs, and by route-intercepted Playwright tests (`web/e2e/live.spec.ts`, project `live-contracts`). Those tests verify presentation, not backend behaviour.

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
| Maker/Taker | D | Needs each fill's liquidity role. |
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

## 3. Backend handoff (§44)

Requests to the backend, each stated as the smallest contract that would unblock the frontend:
1. **Historical allocation:** `allocation.byEvent` (and the other dimensions) at each `performance.history` point, or a `GET /analytics/allocation-history?dimension=&from=&asOf=` with the same row shape as `allocation.by*`.
2. **Grouped tracked attribution:** `trackedAttribution` aggregated by `event`, `category`, `venue` and `account` with eligible and unavailable counts, so the frontend never sums.
3. **Resolved-outcome research:** positions held to settlement, kept separate from exit fills. Each needs entry basis per contract, settled outcome and a payout, grouped by an entry band with configurable boundaries (the frontend uses 0.10/0.20/0.40/0.60/0.80/0.90). This is the input for calibration and matched YES/NO bins.
4. **Liquidity role:** a `maker`/`taker`/`unknown` field on fills where the provider reports it.
5. **Drawdown episodes:** peak, trough and recovery instants on the backend's own index.
6. **Aligned mark histories:** for correlation and directional relationships, per-instrument references at common timestamps with no carry-forward, plus their coverage.
7. **Portfolio comparison:** event weights per account (or per portfolio) on the same basis and cutoff, so O(A,B) can be computed by the backend or from complete backend weights.
8. **Periodic returns:** a non-empty example of `periodicReturns` in a fixture or doc, so its shape can be parsed and tested.

## 4. Remaining P0 work in the frontend (§49)

These routes exist in PR #11 but are not bound in this round:
- independent scenarios under `/simulations/:collectionId/scenarios`, with `POST /simulations` to create the collection;
- `POST /scenarios/evaluate-denominations` and `/denomination-scenarios`;
- scenario rebase preview and confirm;
- `POST /scenarios/baseline/instruments`;
- `/analytics/underlying-stress`;
- Historical Replay under `/simulations/:collectionId/replays` (build, analyze, compare, preview token, save, readback).

Each needs its proxy routes reviewed, parsers, UI and route-intercepted tests. None of them was verified against a running backend.

## 5. Running-backend acceptance (§53)

Not performed. It needs an isolated Postgres and PR #11 checked out in a separate worktree, with its migrations and seed. That could not be done within this round. No result here is described as running-backend verified.
