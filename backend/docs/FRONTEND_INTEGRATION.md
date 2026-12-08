# Frontend API integration

The backend owns effective accounting, performance, risk and scenario results. Bind PR #1's view models to these APIs during coordinated integration. Keep sample mode separately selectable. Connected screens should display missing, partial and stale data at the original scope. Financial amounts, quantities, prices and weights are decimal strings.

## Portfolio and source lifecycle

| Workflow | API and behavior |
|---|---|
| Discover capabilities | `GET /v1/providers` lists technical adapter capabilities. Kalshi `liveAccess` describes public authorization for this process. `accountAccess: credential_verification_required` means a local account binding is configured and the private acquisition path still needs a successful scope check. Use account sync and coverage to show observed operational state. |
| Choose a portfolio | `GET /v1/portfolios` lists portfolios owned by the current development principal. `POST /v1/portfolios` creates one. Carry its ID in all account, import, analytics and scenario requests. |
| Connect Polymarket | `POST /v1/portfolios/{id}/sources/polymarket` tracks the explicitly selected wallet address. Its address proves neither ownership nor related wallet identity. Public and account reads depend on configured authorization. |
| Connect Kalshi | [Local administrative setup](KALSHI.md#authorized-local-setup-and-verification) registers an owned provider account and binds an owner-only key file. The UI uses the source ID and never handles key material. Keep demo-prefixed catalog identifiers intact for scenario selection. |
| Import | `POST /v1/portfolios/{id}/imports/preview` provides validation and reconciliation. Confirm the reviewed batch via `POST /v1/portfolios/{id}/imports/{batchId}/confirm`. Batch listing exposes superseded imports. [Import and adjustment contracts](ACCOUNTING.md) |
| Refresh | `POST /v1/provider-accounts/{id}/sync?scope=current` prioritizes positions and balances. Use `scope=history` for bounded work and let existing leases arbitrate conflicts. A 409 means review the current run before retrying. |
| Inspect refresh evidence | `GET /v1/portfolios/{id}/coverage?providerAccountId=...` gives per-entity status, source time, attempt and successful refresh times. `GET /v1/portfolios/{id}/sync-runs` gives stream status, cursor progression, diagnostics and snapshot publication. The synchronous refresh response has a status and a `streams` array whose entries include `streamName`, `status`, `recordsPersisted`, and `errorCode`. |

Credentials and production authentication, source disconnect, export and deletion require separate release work. Distinguish the user's Scevia identity from provider sources. Example Kalshi setup errors include `provider_live_disabled`, `kalshi_read_scope_unverified`, `kalshi_account_scope_unverified` and `kalshi_credential_unavailable`. Preserve errors and per-stream coverage even when other streams return data.

## Overview, transactions and analytics

- Use `GET /v1/portfolios/{id}/accounting?view=summary` for reconstructed state. Raw `/positions` and `/cash-balances` are provider observations. Position rows carry freshness and membership indicators. An unobserved row is uncertain and an explicit zero is a separate case. An old balance and a new position snapshot may have different as-of dates.
- Use `/accounting/records` for pagination, filtering and selection. The `/accounting/adjustments/preview` and `/accounting/adjustments/confirm` flow supports reviewed corrections, exclusions, restores and duplicate choices. Preserve effective and source values, and re-preview after a stale revision response. Raw `/fills`, `/cash-movements`, `/settlements` and `/activity-facts` are separate provenance views. A source fact awaiting reconciliation has no guaranteed ledger effect.
- Discover venue/account scopes and assets with `/analytics/scope`. Call `/analytics/performance` and `/analytics/exposure` with a common UTC `asOf`, asset and account scope. Preserve return gaps, unavailable reasons, ledger revision, catalog revision and settlement-rule revision. Respect the reported denominator and mapping coverage of allocation rows. A supported settlement subset can be mathematically exact with incomplete overall portfolio evidence. [Analytics contracts](ANALYTICS.md)
- Use `/analytics/denominations` for the native groups. Its optional `assumedUsdPerUsdc` is a reporting assumption with separate availability. Retain unsupported or unknown components and keep cash and contractual exposure scoped to account and denomination.

## Market selection and Scenario Lab

Use `GET /v1/market-data/search` or `POST /v1/market-data/resolve` for Polymarket. Kalshi has separate ticker lookup, listing, link resolution and archived history under `/v1/market-catalog/kalshi`. Preserve the venue and outcome ID, select one explicit outcome, keep independent cursors, and distinguish timestamped price observations from retrieved last-trade values. Missing prices and unsupported fee or payout models remain visible.

All scenario paths are under `/v1/portfolios/{id}/scenarios`. Preview an actual or scratch baseline with `POST /baseline`; evaluate the draft with the returned `baselineToken` via `POST /evaluate`. Extend an existing draft with `POST /baseline/instruments`, then use the returned token and baseline source for subsequent evaluation and save. A fresh `POST /baseline` deliberately recaptures. Persist with the current optimistic revision, and confirm a rebase with the exact reviewed token, candidate input and revision. Comparison preserves independent fee, funding, valuation and settlement compatibility flags. [Scenario API](SCENARIOS.md)

For an explicitly selected connected Kalshi USD snapshot, send `useReportedKalshiSnapshot: true` with the actual baseline source. Display quantity and cash source references, leave missing inventory open, and distinguish `holding_no_longer_observed` from closure on rebase. The current evaluator accepts one reporting denomination per scenario. Independent funding buckets preserve actual account identity and may hold scenario-only starting capital. Present known shortfalls alongside unavailable aggregate funding, and show whether allocation and settlement results cover the complete scenario or a subset. Record when deliberately captured public quotes are newer than the financial cutoff. Conditional payout models belong to scenario results and leave reviewed actual risk unchanged.

Run the connected handoff only after Phase 9 authorized validation evidence review. The current backend contract, sample UI and eventual production onboarding are three separately verifiable milestones.

### Phase 6 follow-up

Use `reportedExposure.cash`, `knownPositionSubtotal`, `knownCashSubtotal`, `knownCombinedSubtotal` and identified `eventAllocation` from `/analytics/exposure` for observed current components. Keep this view distinct from effective accounting and use accounting detail to compare the original observations with reconstructed amounts. The allocation denominator covers identified marked event rows and the reported subtotal carries no complete NAV claim. A Polymarket Polygon wallet balance uses `PUSD` independently of the provider's USDC-coded fields. An eligible member-level Kalshi cash candidate requires explicit one-record review through the accounting adjustments API.

Kalshi scenario selection validates the chosen market's native outcome and event directly, including selections from later pages. Show the book midpoint and last-trade provenance separately. A multiple-denomination draft can reuse frozen baseline tokens with `POST /evaluate-denominations`. Display native funding and risk first and label any combined USD value with its assumed rates. Persist, duplicate, compare or rebase it through the [denomination scenario routes](SCENARIOS.md#multiple-denomination-draft-evaluation).

For Sample Portfolio, initialize or resume the [backend Demo Portfolio](DEMO.md) at `/v1/demo`. Read `mode`, the revision and the capture cutoff before making financial API calls. Show `authorized_demo_dataset_unavailable` as its own state. Within a demo, `acquisition: "demo"` identifies hypothetical seed transactions and ordinary corrections affect authoritative replay. Seeded test fixtures remain a separate labelled mode. PR #1's stand-alone sample ledger, market catalog, fee schedule and sample records remain integration references.

Use the Phase 6 backend contracts in the [tracking and product handoff](PHASE7_HANDOFF.md). Historical analytics may display a carried-forward per-instrument reference with stale count and observation age. Current accounting retains strict freshness and separately identifies the last-known estimate. Demo refresh applies reviewed lifecycle evidence in the existing workspace without changing frozen saved scenarios. A managed history interval can advance with an accepted refresh. The `simulated_ledger_complete` status qualifies financial history only. Market metadata, quotes and valuation availability retain independent coverage. Phase 11 owns production guest access and release safeguards.

Phase 10 integrates PR #1 with the [tracking status and shared observation APIs](CONTINUOUS_TRACKING.md). Account, market and valuation clocks stay independent. Historical Replay backend is Phase 8. Use the [Replay API contract](HISTORICAL_REPLAY.md) for compact charts, frozen valuation details, qualified funding, and time-aligned comparisons.

### Jupiter Forecast contract

The local Phase 9A path uses authenticated `GET /v1/market-evidence/jupiter?start=0`, followed by `POST /v1/market-evidence` with `{ "provider": "jupiter", "market": "<eventId returned by discovery>" }`. Use the returned outcome UUID for `/v1/market-references?instruments=<id>` and the independent scratch baseline's `catalog`. The live closed sample returned `status: "identified"`, USDC denomination, `quoteAvailability: "unavailable"`, two canonical outcome IDs, and `price: null` on the reference read. The Scenario Lab accepts a closed instrument only with an explicitly abstract operation. The evaluated 100 USDC example ended at 101 USDC using user-assumed prices, then reproduced identically from the saved scenario.

In Phase 10A, extend the market catalog service and Scenario Lab selector with this returned identity and lifecycle, replace local calculations on the integrated flow with backend evaluate/save/read calls, and display loading, empty, closed, unavailable quote and partial-coverage states. Keep the prototype sample distinct from any authorized real-market Demo. Public wallet tracking, historical price Replay for Forecast and public Demo release remain separate gates. [Live evidence and runbook](PHASE9_SOLANA.md)

#### Forecast follow-up

- Discovery supports `GET /v1/market-evidence/jupiter?start=0&category=crypto&tag=15m&filter=live`. The verified live response was an empty market array with `diagnostics.received: 0`. Omit the status filter to discover closed rounds. Registration now requires both Jupiter and Helius authorization/configuration.
- With an actual owned workspace and a permitted public wallet, send `POST /v1/portfolios/<id>/sources/jupiter` with `{ walletAddress, label }`, then `POST /v1/provider-accounts/<sourceId>/sync?scope=current`. Use existing positions, accounting and exposure reads. Implement partial holdings and missing basis/cash states in the workspace adapter. Keep estimated prices and any P&L unavailable until the corresponding evidence is eligible.
- Enable the separately authorized CoinGecko context and read `GET /v1/market-evidence/jupiter/<eventId>/underlying`. The tested BTC response includes the current indicative quote, UTC history, volatility with its sample count, contract window, independent oracle label, nullable threshold fields, and conditional Up/Down payout vector. Render this in the market detail or Scenario Lab context. Keep the backend source authoritative for these figures.
- The sample-to-live replacement points remain the PR #1 market catalog and workspace data readers and the Scenario Lab valuation/evaluate/save boundary. Use the existing Scenario endpoints for frozen results. The live-price Demo initialization path remains an acceptance gate, so keep the existing sample visibly separate and leave real-price Demo and Replay entry points gated.

#### Phase 10A capability readback

Use `GET /v1/providers` before enabling Forecast choices. Its `forecast` object distinguishes configuration and coverage. For example, configured development returns `discovery: "enabled"`, `identityVerification: "enabled"`, `reportedInventory: "partial_registered_mints"`, `currentReferences: "conditional_no_live_quote_validated"`, and `financialReconciliation: "unavailable"`. The registered Jupiter venue also reports `liveAccess: "enabled"`. Helius and aggregators remain acquisition or verification sources. Use the closed-round and missing-price states even with live access enabled.

The PR #1 integration boundaries are `web/src/data/venues.ts` for enabled venue metadata, `web/src/data/markets.ts` and `web/src/lib/marketContext.tsx` for asynchronous discovery, `web/src/data/workspace.ts`, `web/src/lib/useWorkspace.ts` and `web/src/lib/workspaceContext.tsx` for owner-scoped reads, and `web/src/lib/financeContext.tsx` for canonical financial results. Connect the Sample workspace to the authoritative Sample API. Keep the fixture adapter confined to explicitly labelled fixture development. Actual holdings consume positions and coverage, then authoritative accounting, performance and exposure. The independent scenario adapter consumes backend evaluate, save, read and reevaluate. Keep the Demo entry gated on authorized quote evidence.

Example `GET /v1/market-evidence/jupiter/<eventId>/underlying?asOf=2026-06-11T01:30:00Z` returned the historical retrospective mode with no eligible data from the available recent archive. Without `asOf`, current mode returned BTC/USD, 31 history entries and annualized volatility from 29 contiguous returns. Keep the current and retrospective labels distinct and display missing authoritative open, settlement and basis values as unavailable.

### Phase 9 live outcome acquisition

Use the internal evaluation contract in [the market acquisition report](PHASE9_MARKET_ACQUISITION.md). Discover Hyperliquid via `GET /v1/market-evidence/hyperliquid`, register the exact outcome market with `POST /v1/market-evidence` and provider `hyperliquid`, then request its canonical UUID in `GET /v1/market-references` and `POST /v1/market-references/history`. Observed book times and retrieval times are separate. The validated BTC price-touch Demo uses virtual USDC accounting and actual contract references. Mark midpoints and candle closes as indicative or historical and keep missing listing-time and payout evidence explicit in Replay. Manifold uses a separate virtual MANA path, with no fiat conversion or real-account claim. Preserve Sample and abstract scenario labels and keep deployment gated on external data rights.

### Runtime Hyperliquid USDC Demo and market evidence

Market-only capabilities live in `GET /v1/providers` → `marketData[]`. Keep the existing `items[]` account adapter contract and `forecast` qualification for Jupiter. Use `enabled` and `authorization` to gate selection, the boolean capabilities for supported workflows, and the acquisition response for actual price availability. Hyperliquid supports `btc_usdc_perpetual_mark_touch`. Manifold supports `virtual_binary_cpmm` in MANA, isolated from converted USD/USDC totals. Neither source supports an account connection or background tracking through this contract. Jupiter Forecast and its partially verified Helius inventory remain separate.

- `GET /v1/market-evidence/hyperliquid?q=70000` returns exact native markets with catalog counts and excluded families. `POST /v1/market-evidence` with `{"provider":"hyperliquid","market":"53902"}` registers or refreshes the shared canonical market. A successful registration provides canonical outcome UUIDs and observed, partial or unavailable quote status. Treat `identity_conflict` and `lifecycle_unverified` as reviewable availability states.
- `GET /v1/market-references?instruments=<uuid>` returns decimal-string prices, nullable `lastKnownPrice`, lifecycle, clocks, revision, ETag and optional `liquidity` with `bestBid`, `bestAsk`, `bidQuantity`, `askQuantity`, `absoluteSpread` and `relativeSpread` (as a ratio). Present midpoint as indicative and stale values as qualified. Keep unavailable and closed states explicit.
- `POST /v1/market-references/history` accepts `instrumentId`, `from`, `through` and optional `cursor`. Keep `from` and `through` fixed across pages. Follow the returned `nextCursor` backwards across 48-hour windows. Show `requestedRange`, `queriedRange`, `observationRange`, `partialCoverage` and `missingHourlyCloses`. Replay uses completed historical candle references under explicit execution assumptions and retains unknown listing-open coverage.
- In PR #1's `web/src/data/workspace.ts` and `web/src/lib/workspaceContext.tsx`, map Demo initialization to `POST /v1/demo` and refresh to `POST /v1/demo/refresh` with the current `{portfolioId, revision}`. Consume per-market refresh outcomes before refetching `/v1/portfolios/:portfolioId/tracking/valuation`, `/accounting?view=detail`, `/analytics/performance` and `/analytics/exposure` for the existing charts and panels. These paths share evidence and return authoritative numbers. Original Demo capture quotes remain identifiable as initialization evidence. A partial or failed refresh is an explicit state. Preserve the last genuine evidence with its freshness and show missing references without fixture substitution.
- Use `/v1/simulations/:collectionId/scenarios` via the existing baseline token, evaluate and save flow, and `/v1/simulations/:collectionId/replays` via frozen evaluation previews. Keep hypothetical settlement assumptions visibly separate from verified settlement. `GET /v1/market-evidence/hyperliquid/:id/underlying` returns the contract threshold, deadline, settlement-reference definition, indicative BTC/USD spot and recent history, volatility and available stored contract marks and candles. Use the existing Scenario `rules` and outcome controls for explicitly hypothetical conditional risk.

### Multi-platform acquisition and Demo

PR #1's `web/src/data/providers.ts` should use the new `GET /v1/providers` sections. Read `acquisitionSources[]` by `{venue, acquisitionProvider}`; use `items[]` for account sync adapters, `forecast` for Jupiter and `dflow` for the Solana wrapper. Keep venue filters in `web/src/data/venues.ts` on the execution venue. Configuration and declared support describe what may be attempted. Market references, account coverage and recorded sync results describe actual evidence.

| Workflow | Contract |
| --- | --- |
| Aggregator discovery | `GET /v1/market-evidence/sources/kalshi?status=all&q=bitcoin&source=auto` or substitute `polymarket`. Read `{source,fallback,data:{markets,nextCursor}}`. Retain returned `source` when continuing its cursor. |
| Registration and refresh | `POST /v1/market-evidence` with `{"provider":"kalshi","market":"<native ticker>","source":"auto","follow":true}`. Use exact native IDs. Quote rows carry acquisition source even when the venue remains Kalshi or Polymarket. A Polymarket `native_identity_required` response means exact venue position, CLOB token and collateral association is needed before publishing prices. |
| Price and history | `GET /v1/market-references?instruments=<canonical UUIDs>` returns qualified references with clock, source and optional book depth. Add `source` to `POST /v1/market-references/history` for explicit selection, with requested range and continuation. Archive observations and the bounded `/v1/market-evidence/sources/prediction/trades` tape remain historical references and never post actual financial records. |
| Candidate cross-platform matches | `GET /v1/market-evidence/sources/prediction/matches?q=...` requires authorization for both venues. Show results as algorithmic research suggestions. Maintain independent execution identities and settlement rules. |
| Wallet and records | Existing owned-account sync accepts `?scope=current&source=predexon` for independently mapped Polymarket positions. Review related `/v1/provider-accounts/:accountId/predexon-evidence?kind=trades&from=...&through=...` and Prediction.com `prediction-evidence?kind=positions` as provider evidence. The Hyperliquid account source is `POST /v1/portfolios/:portfolioId/sources/hyperliquid`. Use native Kalshi account binding or the existing reviewed import paths for private financial data. |
| Solana | Jupiter search uses `q` on `GET /v1/market-evidence/jupiter`. The exact native book path and owner-scoped activity are in the linked Solana runbook. DFlow registration requires independent Helius mint checks. Upstream Kalshi quotes remain USD; wrapper inventory remains USDC and receives no upstream USD mark. |
| Demo | Operators curate virtual capital and exact market/timing choices with `npm run demo:dataset -- capture-shared-schema` and `capture-shared PLAN OUTPUT` after acquiring permitted shared history. The browser initializes and refreshes via the ordinary Demo routes. It never constructs a dataset. |
| Overview, Analytics and Risk | Continue using authoritative portfolio valuation, performance, allocations and exposure. Exposure includes category coverage and a `liquidity` known-subset measure of visible top bid value. It shares one visible depth across holdings of the same instrument. It provides an indicative size reference without promising a liquidation value. |
| Underlying and simulation | Hyperliquid's underlying endpoint supports BTC and HYPE and qualifies spot history separately from the native perpetual-mark trigger. The Scenario engine applies explicit hypothetical payout rules across native funding buckets. Replay continues to freeze the exact historical references and working assumptions. |

[Solana routes and evidence](PHASE9_SOLANA.md) · [Hyperliquid runtime and wallet contract](HYPERLIQUID_OUTCOMES.md) · [Predexon normalization](PREDEXON.md)

For native references, `GET /v1/market-catalog/kalshi?status=open` supports open filtering when authorized. Polymarket registration can supply native CLOB depth and source-clock evidence. Kalshi depth is a retrieval-qualified observation with a complementary ask. Consumers should return `nextCursor` unchanged to the same history request. Aggregate cursors can point to additional pages inside the same interval and need not change the displayed date range. Capability discovery's `storedMarketEvidence` is a bounded development sample of canonical observations by venue, source and method. An empty sample leaves availability unverified.

The latest Phase 9 backend rerun validates the ordinary Demo refresh, tracking, exposure, saved Scenario Lab and frozen Replay contracts for Hyperliquid BTC and HYPE. Use the provider and quote availability fields per venue. Jupiter's exact-mint and lifecycle contracts currently lack live active-market pricing acceptance. Polymarket and Kalshi likewise await permitted live evidence. See the [four-venue backend acceptance rerun](PHASE9_MULTIPLATFORM.md#four-venue-backend-acceptance-rerun--6-december-2026).

### PR #11 backend contracts for Phase 10

These are additive and read-only. No trade execution is exposed.
- **`GET /v1/providers`** gains three sections:
  - `jupiterPrediction`: upstreams, JUPUSD denomination, authorization scope and upstream-identity policy.
  - `solanaIngestion`: program, commitment, decoded kinds, stream status and heartbeat, per-wallet `lastSlot`, and failures.
  - `budgets`: per provider and window, with `limit`, `used` and `resetsAt`.
- **Jupiter markets:** `POST /v1/market-evidence` accepts `{ provider: "jupiter", market: "POLY-…" | "<Kalshi ticker>" }` for general Jupiter markets. They are canonical `jupiter` markets with JUPUSD `:yes` / `:no` instruments. `{ provider: "polymarket_gamma", market: "<Gamma id>" }` resolves an aggregator Gamma id to its exact condition before registration.
- **Execution history:** `POST /v1/market-references/history` includes `historical_execution` points with sources `jupiter_chain_verified_fill` (instruction-verified chain fills; legacy `jupiter_chain_fill` rows are excluded) and `jupiter_trade_feed`. Label them as executions. They are never a current price. Jupiter responses carry `valuation`, which describes the qualified last-trade methodology below.
- **Underlying stress:** `POST /v1/portfolios/:id/analytics/underlying-stress` and `GET …/underlying-stress/:runId` (see [Analytics](ANALYTICS.md#conditional-underlying-stress)). Show determinations and reasons, and present the CoinGecko spot as an analytical reference, never as a forecast.
- **Reviewed mappings:** `GET /v1/underlying-mappings` lists them, and `PUT` is a maintainer review action.
- **Jupiter accounts:** Jupiter public-wallet accounts sync `positions` and `history`. Show fill finality: `final` (chain-verified) or `provider_reported`. Unverified fills surface as reconciliation discrepancies, never as booked trades.

### Acceptance-gate contracts (PR #11)

The frontend renders these results. It never recalculates them and never calls a provider directly. [`ACCEPTANCE.md`](ACCEPTANCE.md) exercises every route below in one run against the listening server.

| Area | Route | Contract |
|---|---|---|
| Providers and capabilities | `GET /v1/providers` | `items[]` lists account adapters. `marketData[]` and `acquisitionSources[]` list market capability by `{venue, acquisitionProvider}`. `jupiterPrediction`, `dflow`, `forecast`, `solanaIngestion` (stream, wallets, failures) and durable `budgets` complete the response. |
| Market discovery and registration | `/v1/market-data/search`, `/v1/market-catalog/kalshi/search`, `/v1/market-evidence/jupiter-prediction`, `/v1/market-evidence/hyperliquid`, `POST /v1/market-evidence` | Registration returns `status`, canonical `marketId`, outcome UUIDs with `denomination`, and `quoteAvailability`. `follow: true` adds the market to continuous tracking. |
| Current and historical references | `GET /v1/market-references`, `POST /v1/market-references/history` | `price` is a current reference only while fresh. `lastKnownPrice` is shown when it is stale. History carries `coverage`, `observationRange`, `partialCoverage`, `nextCursor`, the `source` fallback (`predexon` / `prediction`) and Jupiter `valuation`. |
| Demo | `GET/POST /v1/demo`, `POST /v1/demo/refresh` | Refresh returns per-market `refresh[]` and `refreshCoverage`. It never changes hypothetical trades or frozen results. |
| Accounting and management | `/portfolios/:id/accounting`, `/accounting/records`, `/fills`, `/provider-accounts/:id/sync` | Native balances, holdings and discrepancies. Fill rows carry nullable `verifiedNotional`. |
| FX and consolidated reporting | `/fx/reference`, `/preferences/reporting`, `/analytics/reporting-performance` | `ending.components[]` carries each native value with its point-in-time `reference.rate`. Financial incompleteness and FX incompleteness have separate reasons. |
| Analytics | `/analytics/performance?asset=&accounts=` | One settlement asset over the accounts that hold it. Omitting `accounts` selects every account, and the valuation is unavailable unless each one holds the asset. |
| Risk | `/analytics/exposure?asset=` | Settlement result `exact` with worst and best payouts, from reviewed rules only. |
| Underlying stress | `POST /analytics/underlying-stress`, `GET …/:runId` | Without `asset`, every held settlement asset is its own bucket: `assets`, `buckets[]` (each with `netOfBasis`) and `consolidated[]` (`worst`, `best`, `worstNetOfBasis`, `bestNetOfBasis`). Methodology: `sum_of_settlement_asset_bucket_extremes_at_point_in_time_reference`. Joint interpretation: `worst_is_lower_bound_best_is_upper_bound_across_buckets`. `evidence.fx` lists the rates used. |
| Reviewed settlement rules | `PUT/GET /reviewed-binary-rules`, `PUT/GET /underlying-mappings` | Maintainer review on native markets only. Demo and Scenario simulation copies inherit them through their exact native identity. |
| Scenario Lab | `/portfolios/:id/scenarios/…` (portfolio-based), `/simulations/:id/scenarios/…` (independent) | Baseline token, then create, evaluate, duplicate, patch, compare. A saved scenario re-evaluates identically after live marks move. |
| Historical Replay | `/simulations/:id/replays/evaluate`, save, `GET /:replayId`, `/compare` | Venues are `polymarket`, `kalshi`, `hyperliquid` and `jupiter` (JUPUSD only). `research` mode reads completed archives. `knowledge` mode also reads recorded book midpoints, dated by retrieval. `endingReferenceQuality.lastTradeReferenceCount` and `qualified_last_trade_estimate` mark valuations from qualified last trades. |

Keep these concepts in separate fields and never merge them:
- **Who and what:** execution venue (`venue`), acquisition source (`source`, `acquisitionProvider`), native asset (`asset`, `denomination`) and reporting currency (`currency`).
- **Revisions:** financial revision (ledger and evidence revision) and market revision (`marketRevision`).
- **Clocks:** observation time (`observedAt`) and retrieval time (`retrievedAt`).
- **Qualifiers:** `availability`, `coverage` and assumptions (`feeAssumption`, `contractAssumptions`, `assumedUsdPerUnit`).

**Qualified last trade.** A Jupiter instrument without an archived book can be valued at its latest verified execution (`jupiter_chain_verified_fill` or `jupiter_trade_feed`). That value is usable for 24 hours from the execution, and in knowledge mode only from its retrieval time. After that it is unavailable. It is never a current mark and is never copied from an upstream Polymarket price.

**Demo coverage.** The Demo's declared history covers each held market through its latest tracker lifecycle confirmation plus the live-reference window (360 s), capped at the requested cutoff.

**Solana checkpoints.** Wallet history checkpoints are versioned (`v3:<id>`). A legacy `v2:` or bare checkpoint triggers one full re-verification. Migration `0029` demotes legacy-attributed instructions owned by another wallet to `unattributed`.

See the [PR #1 backend coverage matrix](PR1_BACKEND_COVERAGE.md) for shared market selection, manual positions, trade research, and the development account lifecycle contracts.

## Paper Portfolio and tracked Scenario API

Create a paper workspace with `POST /v1/portfolios/paper`. Send `name`, `clientId`, an ISO `inception` and `funding: [{ venue, asset, cash }]` with native cash expressed as decimal strings. The response includes `mode: "paper"` and the virtual account identifiers. Select genuine outcomes through the shared catalog, then use the existing accounting manual-record and preview/confirm routes. Paper trades require explicit native fees and respect the bucket's virtual cash and tracked inventory. Paper records carry the `hypothetical_paper` journal scope.

To save a frozen scenario as Paper, submit `name`, `clientId`, `inception` and the saved `revision` to the saved scenario resource's `/paper/preview` route. Review the returned virtual funding and opening position basis. Submit the same request plus `previewDigest` to `/paper/confirm`. The bundle resource supports the same actions. Conversion writes opening declarations at inception. It preserves the original scenario and rejects missing inception marks or funding that cannot be established.

For a holdings-only Scenario, use `input.scope: "tracked_holdings"` and explicit scenario funding. Use `trackedScope` for the resulting position valuation and hypothetical cash bridge. Whole-account valuations use the existing `bridge` and retain their existing coverage requirements.

Tracked-scope target weighting accepts `weightBasis: "tracked_holdings"` (selected holdings only) or `"tracked_with_virtual_cash"` (selected holdings and explicit scenario funding). The default `"complete_account"` keeps the existing cash-inclusive calculation. Read `weightBasis` and `weightBudget` from evaluation. Funding feasibility remains a separate native-bucket check.

Weighted overlap is available at `POST /v1/portfolios/:id/analytics/overlap` with `asset`, `asOf`, `dimension` and two scope objects `left` and `right`. A scope can provide `portfolioId`, `accounts` (comma-separated) or `venue`. The comparison uses owned native marked holdings and preserves coverage qualifications.

## Verified settlement and historical research

Paper settlements appear in `GET /v1/portfolios/:id/accounting/records?type=redemption` with a lifecycle evidence revision and `postedEffect`. Only verified standard binary evidence can credit virtual cash. An unresolved or conflicting outcome before posting retains qualified holdings without a credit. Use the owner-scoped `POST /v1/portfolios/:id/accounting/paper-settlements` to post eligible paired records idempotently. The tracking worker and a subsequent hypothetical transaction also post eligible settlements. A contrary revision after posting produces `paper_posted_resolution_requires_review` while preserving the posted cash history.

For fresh Scenario-to-Paper inception, include `refreshReferences: true` on preview. On confirmation send the preview's inception and digest, the same source revision and client ID, and the same refresh flag. Paper workspace metadata retains the source Scenario or bundle identity.

Aligned historical observations use `POST /v1/market-references/aligned` with two to eight instruments, UTC grid bounds, an hourly or daily frequency and a historical reference method. Missing samples are null. Correlation uses adjacent paired changes and reports coverage. For selected-market calibration use `POST /v1/market-references/calibration` with exact instrument IDs, forecast cutoff, resolution cutoff and a historical reference method. Portfolio settlement research remains separately scoped under `/analytics/resolved-positions`.

Use `currency` on historical allocation to convert rows at each sampled cutoff. `basis=cash_inclusive` requires eligible selected cash and includes pending entitlements separately. An unresolved conversion qualifies the remaining subtotal.

Aligned references accept `comparisonBasis=native`, `normalized_binary` or `reporting_currency`. The binary basis requires reviewed one-unit payout rules. Provide `currency` for the reporting basis. Use each sample's FX evidence and the pair's coverage when presenting correlation.

The operational inbox supports optional `portfolioId` on `GET /v1/notifications` and `POST /v1/notifications/read-all`. The filter applies before pagination and unread counting. Requests without the filter retain owner-wide behavior.

## Start the four-venue Sample in local integration

Use the backend with the existing authorized development PostgreSQL database and the 16-market live-readiness capture. The database must contain the corresponding canonical catalog and historical evidence. Use the existing authorized integration database or an isolated clone if running acceptance. Keep the approved source capture under the ignored `backend/.local-demo/` directory as `curated-sample.json`. For new demonstration workspaces, prepare `curated-live-readiness.json` by creating the [common-inception capture](SAMPLE_LIVE_READINESS.md#common-inception-capture-candidate) and adding the [second verified settlement](SAMPLE_LIVE_READINESS.md#additional-verified-resolution). Keep the provider settings, credentials, database URL and existing local bearer in the backend’s ignored `.env` file. Never place provider credentials in frontend configuration.

From the repository root:

```sh
cd backend
npm ci
export NODE_ENV=development
export HOST=127.0.0.1
export PORT=3087
export CORS_ORIGINS=http://localhost:5173
export DEMO_CAPTURE_AUTHORIZED=YES
export DEMO_DATASET_PATH="$(pwd -P)/.local-demo/curated-live-readiness.json"
npm run demo:dataset -- validate "$DEMO_DATASET_PATH"
npm run db:migrate
npm run build
npm start
```

Use the frontend’s actual local origin in `CORS_ORIGINS` if it differs. The integration client calls `http://127.0.0.1:3087/v1` with the existing development bearer. The built backend was verified with CORS preflights and authenticated requests from `http://localhost:5173`. This is a local backend API check. The frontend adapter wiring is Phase 10.

1. Read `GET /v1/sample`. If the workspace is absent, initialize with `POST /v1/sample` and `{}`. Repeating the request resumes the same workspace.
2. Refresh with `POST /v1/demo/refresh` and the current `{ "portfolioId": "...", "revision": "..." }`. Use the latest returned revision for subsequent requests. Keep the stable portfolio ID and its hypothetical ledger.
3. Refetch the selected portfolio’s authoritative accounting, tracking, performance and exposure endpoints. Refresh is bounded. Use the response’s refresh coverage and each reference’s timestamps to display freshness. An eligible current mark on one selected outcome does not establish live coverage for the other outcomes.
4. If a previous capture remains selected, an intentional reset in a disposable integration account can send `resetFromPortfolioId` to `POST /v1/sample`. Ordinary startup and refresh preserve the workspace.

The curated workspace contains 3 Polymarket, 6 Kalshi, 3 Jupiter and 4 Hyperliquid markets. It has 37 explicitly hypothetical executions in 13 markets. Three catalog entries are discovery-only. Use the [live readiness checklist](SAMPLE_LIVE_READINESS.md) for current evidence and qualifications.

## Authoritative Sample and shared detail

Use `GET /v1/sample` to open the owner's existing Sample and `POST /v1/sample` with `{}` to initialize it when required. These paths read and initialize the same workspace as `/v1/demo`. Use its returned `portfolioId` for accounting, Analytics, Risk and tracking. For on-demand acquisition use `POST /v1/demo/refresh` with the current Sample portfolio ID and revision.

Use canonical catalog UUIDs with `GET /v1/market-events/:id` and `GET /v1/markets/:id`. Event detail has bounded constituent paging. Market detail includes exact outcome IDs and eligible verified resolution. A market `asOf` qualifies journal evidence by local retrieval cutoff, and catalog metadata and relationship review describe current state. Use the outcome IDs with `/v1/market-references` for current references and the frozen Scenario or Replay response for saved marks. Sample capture UUIDs are owner-scoped and marked with `identity.kind=sample_capture`. A Sample market detail returns `canonicalMarketId` when the provider, exact native ID and asset match a registered canonical market. Direct links, position-specific details and historical chart data have separate coverage in the audit.

Portfolio calibration lives in `GET /v1/portfolios/:id/analytics/resolved-positions`. Select the native asset, interval, and optional venue, accounts, side and category. Calibration uses the released gross acquisition basis divided by settled quantity over verified binary settlements. The seven bands, Brier result and side-specific samples are separate from market-reference calibration and exit-fill research. Matched-market samples require both sides in the selected scope. As this population only includes positions held to settlement, it should be presented as selection-conditioned.

Trade Research accepts a reporting currency without a mandatory native asset filter. Each exit includes its native asset and realized P&L. The reporting view translates native P&L at the exit cutoff and returns the FX evidence. Overlap supports explicit reviewed event, equivalent contract, underlying and directional dimensions. The event review revisions API is a development maintainer workflow and supplies effective classifications by cutoff. Demo refresh can return `refresh_pending` for shared acquisitions still running after the HTTP wait window.

For an owner-scoped Paper portfolio, `GET /v1/portfolios/:id/accounting/paper-settlement-reviews` supplies pending posting conflicts, eligible corroborating revisions and audit decisions. `POST` accepts the settlement ID, conflict revision, corroborating revision and review note. It records a keep decision only when later verified proof corroborates the same original payout. An unavailable or differing proof leaves the conflict open for the amount-correction workflow.

For a Paper payout correction, send `operation: "correct"`, the settlement ID, current conflict revision, later verified corrected revision and note to the settlement review endpoint. With `preview: true` it returns an approval revision, projected cash and realized P&L, and a funding shortfall where applicable. Optional `virtualFunding` is a separate explicit virtual deposit. Confirm with the same inputs and preview revision. Resolved Outcome Research shows the reviewed cash adjustment independently of the verified outcome and calibration fields.

`GET /v1/portfolios/:id/accounting/position-detail` accepts `instrumentId`, optional `account`, `asOf` and paging. It returns scoped ledger holdings and transactions, with verified catalog IDs where available. Sample aliases survive capture refresh revisions. The `asOf` view is a reconstruction from owned evidence. Frozen Scenario and Replay detail should use their existing saved result surfaces.

The unified Explorer supports `provider=kalshi&event=<native event ticker>` for native event expansion, and `provider=polymarket&source=native&q=<keywords>` for native Gamma search. Reuse the returned continuation with the same provider, source and filters. Gamma results can expose verified provider-supplied direct navigation tied to each returned candidate. Exact canonical registration still precedes financial use.

Canonical event and market navigation carries a provider-verified binding and timestamp when available. Sample details reuse the binding through stable aliases. Jupiter detail keeps execution venue navigation separate from `upstreamNavigation`, which identifies a separately mapped upstream venue and market. Historical lifecycle cutoffs use the exact canonical market journal when the Sample alias is mapped.

Repeated verified Paper payout corrections use the last effective payout as their starting point. Preview flags other unresolved settlement conflicts and qualifies projected cash based on already reviewed postings. Accounting retains the original and each adjustment at its own historical cutoff. Resolved Outcome Research reports the cumulative reviewed financial adjustment separately from independent calibration evidence.

Paper creation accepts optional `settlementDelaySeconds` from zero through seven days. It defaults to immediate simulated redemption. Pending verified entitlements remain separate from available virtual cash until the configured credit timestamp.

Risk exposure includes `eventRelationshipContext` for reviewed relationships within the selected canonical event pairs at the requested cutoff. Its payoff basis remains the reviewed contract constraints, so related or equivalent event metadata alone does not change financial settlement.

### Complete Sample refresh coverage

Send `offset: 0` to `POST /v1/demo/refresh` with the Sample portfolio ID and current revision. Pass the returned revision and `refreshCoverage.nextOffset` to the next request until `nextOffset` is null. Every page visits up to four catalog entries. The sweep includes disabled and unsupported providers so the client can account for every mapped holding. `attempted` counts entries visited by the page, including closed and disabled entries. Use each `refresh[]` status to distinguish actual acquisition from a skipped entry or a pending shared request.

Join `trackingCoverage` with the position-detail canonical market ID. It has the provider availability, canonical mapping, lifecycle and quote clocks, last worker attempt and success, and consecutive failed attempts. Use the canonical reference response to decide whether an outcome currently has an eligible mark. An observed acquisition or a recent worker success does not establish a fresh mark for every outcome. Older clients can omit `offset` and keep the bounded rotating call.
