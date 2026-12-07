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

## 3. Final consolidation: information architecture

- **Composition**: *Breakdown* and *Allocation history* only (no *All positions*, no *Table* chart mode). Primary dimensions Category, Underlying, Region, Country, Platform, Outcome; *More*: Subcategory, Resolution horizon, Settlement asset, Contract type, Account. Bases: market value and cost basis (cash-inclusive removed). Concentration statistics moved to Risk. Historical allocation uses the holdings of each date (Sample) or the backend's `allocation-history` (backend portfolio); gaps stay gaps.
- **Position DeepDive**: one six-tab layout (`PositionDeepDive`) for the Sample and backend portfolios, from Overview, Composition, Treemap, Overlap, Risk and scenario results.
- **Overlap**: five views. Within portfolio is visual first (level selector, four metrics, repeated-versus-single donut, ranked groups, the exposure matrix, levels as collapsible evidence). Compare events and markets is one picker and matrix; unknown values are never shared. Compare portfolios shows genuine weighted-overlap donuts (each side on its own denominator) with Overlap / Composition / Exposure difference. Relationships adapt (rows when few, a triangular or directional matrix when many). Correlation lists coverage and the strongest pairs.
- **Relationships engine**: `complementary` (exactly one YES) and directional `implies` (A YES ⇒ B YES) join equivalent, mutually exclusive, related and unknown. Only verified facts constrain; annotations never do.
- **Trading research**: Cohorts, Scatter, Matrix, Calibration, Trade results. Entry price, YES/NO (matched bands) and Maker/Taker are Cohorts presets; each cohort shows a chart or a table. The separate Trade results card is merged into the research tab.

## 4. Backend bindings

Bound and covered by route-intercepted tests (not running-backend verified):
- `GET /portfolios/:id/analytics/allocation-history` (Composition snapshot groupings and history);
- `POST /portfolios/:id/analytics/overlap` (Overlap › Compare portfolios);
- `GET /portfolios/:id/analytics/resolved-positions` (Trading research › Calibration: settled win rate overall and per side);
- `/simulations` collection and `/simulations/:id/replays/evaluate` and save (Scenario Lab › Historical replay);
- earlier this PR: periodic returns, drawdown episode, grouped tracked attribution, nullable exposure blocks, notifications inbox.

Still needed from the backend, each the smallest contract that would unblock the frontend:
1. **Classification:** subcategory, underlying (list), geography (`global`, `non_geographic` or regions and countries) and contract type per market, with provenance. Region, Country, Subcategory and Contract type stay unavailable for backend portfolios until then; nothing is inferred from titles.
2. **Banded calibration:** resolved positions grouped by entry-price band (configurable boundaries), so the reliability plot needs no frontend banding.
3. **Liquidity role:** `maker` / `taker` / `unknown` on fills.
4. **Relationships list:** verified relationships between held events (class, direction, provenance) on the exposure result.
5. **Overlap by underlying:** `byUnderlying` on `POST /analytics/overlap`.
6. **Per-account composition on exposure:** so the backend exposure matrix can use per-column denominators.

## 5. Remaining P0 work in the frontend

These PR #11 routes are not bound in this round:
- independent simulation scenarios under `/simulations/:collectionId/scenarios` (the client exists; the Lab UI still uses portfolio scenarios);
- `POST /scenarios/evaluate-denominations` and `/denomination-scenarios`;
- scenario rebase preview and confirm, and `POST /scenarios/baseline/instruments`;
- `/analytics/underlying-stress`;
- `POST /market-references/aligned` (backend correlation) and `POST /market-references/calibration`;
- replay compare and readback lists; Paper portfolio creation from a scenario;
- `compareFrom` / `compareThrough` and backend trailing and rolling windows.

## 6. Running-backend acceptance

Not performed. It needs an isolated Postgres and PR #11 checked out in a separate worktree, with its migrations and seed. No result here is described as running-backend verified; the `live-contracts` Playwright project intercepts requests and verifies presentation only.
