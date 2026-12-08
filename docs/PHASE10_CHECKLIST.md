# Phase 10 — full-stack integration checklist

Durable working checklist for PR #1. Resume from here after a context break. Status: `[x]` done and verified, `[~]` in progress, `[ ]` open, `[!]` blocked (exact reason given).

## Phase 10 — final MVP parity, four-venue Sample and demo readiness

### Parity with PR #13 (backend capabilities in the Fixture layouts)
- [x] Composition: every backend dimension (category, subcategory, underlying, region, platform, outcome, contract type, resolution horizon, account) on four bases (market value, gross cost, cost with fees, positions); allocation history.
- [x] Country removed everywhere (classification, breakdowns, drill-downs, details, comparisons, tests); geography is Region → Event → Position (Fixture region drill-down key fixed).
- [x] Trading research groups including `liquidityRole`; Maker/Taker only from venue-reported fill roles, otherwise a stated "no reported role" message.
- [x] Risk: liquidity (observed books, coverage at the top bid; shown only when books were observed), horizon, relationships, correlation.
- [x] Position detail (Live) shows backend classification: category and subcategory, platform, region, underlying, contract type.

### Navigation and venues
- [x] Platform-first scope: All | Polymarket | Kalshi | Jupiter | Hyperliquid with holding counts and official marks (bundled locally); carried across Overview, Analytics and Risk.
- [x] Four-venue Fixture: Polymarket, Kalshi, Jupiter (JUPUSD), Hyperliquid (USDC); unit and e2e tests generalised.
- [x] One MVP scope across Fixture, Sample, Actual and Paper (same pages, same sections; unavailable capabilities stated, not simulated).
- [x] Hard-coded last-visit summary removed (Fixture summary and movers cover the selected period; position detail shows change since average cost).

### Live Sample
- [x] Expanded with the capture tooling (no fabrication): 36 markets (Kalshi 17, Polymarket 7, Jupiter 6, Hyperliquid 6), 98 executions (schema cap 100), 18 open holdings, 44 exits, 9 calibration observations, eight categories, history from 2026-06-01. Original capture kept for rollback; exactly one Sample.
- [!] Honest gaps: 2026-12-06 history point has JUPUSD unvalued (no Jupiter reference that day); no exit carries a reported fill role.
- [!] Fixture allocation history covers category, platform, outcome and account only: closed fixture trades carry no event classification.

### Checks
- [x] `npm run check`: lint, design lint (0 errors), contrast (0 failures), tokens, 382 unit tests, build.
- [x] e2e (`VITE_SCEVIA_NATIVE= npx playwright test`) including the new `parity.spec.ts`.
- [~] Real-backend acceptance on `127.0.0.1:3088` (`scevia_acceptance_p10b`, cloned from the expanded demo database).
- [x] Demo runbook: `docs/DEMO_RUNBOOK.md` (start, refresh, rate limits, reset, rollback, 25-step demo path).

## Phase 10 — final UI fidelity (Fixture `5f59e36` is the UI spec)

Reviewed HEAD `1d35b27`. The Fixture stays unchanged and hidden (`?devWorkspaces=1`). Sample, Actual and Paper use the Fixture's layouts with backend results; the backend stays the financial authority. Method: capture the Fixture and the Sample per page (`/tmp/fid`, 1440 first, then 1920/1280/1024/768/375), compare side by side, fix, recapture.

### Pages
- [x] Overview: Fixture rail (Summary, Allocation & schedule, Holdings); hero with Value / Net P&L tabs, period, starting-capital line; Summary ("Since your last visit", movers from per-holding tracked P&L, events resolving within 30 days); tiles Realized, Unrealized, Capital committed, Cash (with *By account* drawer), Win rate; allocation donut; upcoming resolutions by event; holdings table in the Fixture's columns with payoff bars. Whole portfolio by default (7 holdings from the backend). The summary's "led by" names a holding that moved in the same direction as the change.
- [x] Analytics: period control bounded by the backend history; summary sentence; statistics with prior period; Performance report (tiles, Net P&L / Value / Return chart, drawdown, monthly heat from the backend TWR index, drawdown periods, trailing returns); Composition (supported dimensions only); Attribution (net P&L bridge, realized by category / platform / market / side / account, exits drawer); Trading research without Maker/Taker.
- [x] Risk: summary sentence; five tiles (capital committed, worst-case settlement P&L, largest event, top-3, resolving within 30 days); concentration by event / category / platform / account on cost basis or market value with the backend's concentration statistics, limit marker and *Edit limit*; concentration profile; overlap and relationships (asset selector inside the card); settlement outcomes (worst/best path, asset selector inside the card); downside ladder; outcome payoffs (verified rules only, otherwise "Unverified rule"); resolution calendar. Per-asset blocks and Visible liquidity removed.
- [x] Scenario Lab: home with three paths (Modify current portfolio, Build from scratch, Historical Replay) and saved scenarios; then Build / Analyze / Compare tabs over one draft. Calculating moves to Analyze; Compare holds the saved-scenario comparison.
- [x] Historical Replay: its own page at `/scenario-lab/replay` (start card, then the builder); no longer embedded in the Lab. A backend portfolio never mounts the Fixture page while it loads.
- [x] Portfolio: Accounts first, as Fixture account cards (venue, sources, tracking, cash, opening state, in figures; Transactions, pause/disconnect and rename where allowed). Unavailable *Record transaction…* is removed rather than disabled. Transaction titles are formatted; "Demo seed" wording replaced by "Sample".

### Intentional deviations (original → reason → backend limitation → minimal change)
- Overview starting-capital line → shown only without external cash flows → the backend reports flow boundaries, not a net-deposits series → line omitted when flows exist.
- Overview movers → Fixture shows price moves → a quantity change is not a price move → per-holding tracked P&L change from `/analytics/performance`.
- Payoff bars → Fixture models every market → only verified settlement rules have payouts → "Unverified rule" instead of a guessed payoff.
- Attribution fees per group → not reported in the reporting currency → table shows exits and realized; an "Other realized" row reconciles exits to the bridge (settlements, conversion timing).
- Cash tile → Fixture Balances card → native balances per venue live in the tile's *By account* drawer.
- Maker/Taker cohort, unsupported Composition dimensions, trading-cost and return-window sections, Visible liquidity → no backend capability → removed from navigation.
- Lab examples → Fixture examples are fixture-specific → not offered for backend portfolios.
- Account cards → no per-account record count or last-observed time from the backend → cards show tracking, cash and opening state instead.
- Saved scenarios on the Lab home → a card with the backend's list and comparison rather than Fixture tiles (each keeps its frozen baseline).

### Fidelity round: defects found and fixed
- An empty Actual portfolio crashed Risk (no scope): Overview, Analytics and Risk now treat a portfolio without assets as the whole portfolio.
- The hero showed an unavailable value with no reason: it names the missing reporting reference and shows the native amounts.
- Risk at 375 px: the concentration and settlement header controls ran outside their cards; they now wrap (the Fixture's `exp-tools`).
- Historical Replay: a duplicate `#replay` id, and its start flag lost while the portfolio loaded (Fixture page mounted meanwhile); fixed with location state and a loading guard.

### Fidelity round: checks
- `npm run check`: lint, design lint (0 errors), contrast, tokens, 374 unit tests, build.
- e2e (`VITE_SCEVIA_NATIVE= npx playwright test`): 156 passed.
- Real-backend acceptance (backend `1d35b27` tree on `127.0.0.1:3088`): final full run 36 tests passed: journeys 1–28 and 31–36, the six-width review and the Fixture / Sample / Actual / Paper comparison; 29 and 30 (fault injection) then passed in their own run. **35 pass, 1 unavailable (13: recent-window correlation, too few paired changes), 0 blocked, 0 fail.**
- Harness changes only (never the product): Lab journeys enter Build from the Lab home; pacing also respects allocation history's 8-a-minute limit; the modes review waits for the one-minute budget before creating portfolios; journey 13 waits for the relationships text; a market search the page shows as unavailable is retried once by the journey and reported.
- Found, not fixed (backend, out of scope): the backend's market-catalog search occasionally never answers (the request is logged without completion); the dev proxy then returns 502 and the picker says "Market search isn’t available right now" with Try again.

## Phase 10 — product unification, Sample readiness and user experience

Backend: PR #12 merged as `00315d3` (approved HEAD `c29cc3d`), plus one integration-blocking fix in this PR (below). Demonstration backend `127.0.0.1:3087` on the isolated database `scevia_demo`; acceptance backend `127.0.0.1:3088` on `scevia_acceptance_p10` with its own owner (`DEV_PRINCIPAL_ID`) and its own dev server on `127.0.0.1:5174`. The original `scevia_phase10` database is untouched.

### Workspace hygiene (§2)
- [x] Inventory before cleanup (demonstration owner, `scevia_demo`): 24 portfolios created by tests or probes, each identified by evidence, not by name: 1 "Stress validation" (an assistant probe, matched to its session log), 1 browser probe ("P10 scratch … (paper)"), 22 "Acceptance actual/paper/scratch <run>" whose run tokens decode (`Date.now().toString(36)`) to within a minute of each portfolio's `created_at`. Deleted in the clone only (cascade). Kept: the Sample and its ledger, evidence, history, catalog and provider configuration; the seed's test fixture portfolio (backend `mode=fixture`, never offered); superseded demo workspaces (hidden by `/v1/sample`; the API can't archive demo workspaces); the independent simulation collection.
- [x] The development fixture is offered only on explicit request in a development build (`?devWorkspaces=1`); a stored fixture selection falls back to the Sample. Paper shows "None yet." when empty.
- [x] Acceptance is isolated: its own backend, database, owner and dev server; every portfolio it creates is recorded at start and archived afterwards, also after a failure (`acceptance/cleanup.json`). Last run: 3 created, 3 archived (HTTP 200).

### One product, backend calculations (§3–§4)
- [x] Default scope is the whole portfolio in the reporting currency (USD), shared across pages (`useScope`): Overview (hero, tiles, allocation donut, upcoming resolutions, holdings with Open / Recently closed / Activity), Analytics (consolidated performance: value, TWR, drawdown, trailing returns; all-asset composition and allocation history; trade research across assets), Risk (USD event concentration from `allocation-history?currency`; settlement, liquidity and schedule listed per settlement asset, never added across assets), Scenario Lab (explicit draft asset; several-asset bundles combined by the backend).
- [x] Natives are never combined without the backend's conversion; per-asset sections say so.
- [x] Drawdown: when the live cutoff is after the declared complete history the backend withholds the cutoff's drawdown; the page then shows the backend's own drawdown through the latest eligible point, labelled with that date.

### Sample (§5)
- [x] Capture revision `f8a67e72…`: 16 markets (Polymarket 3, Kalshi 6, Jupiter 3, Hyperliquid 4), 37 executions, 7 open holdings (USD 2, USDC 4, JUPUSD 1), 6 closed, complete value ≈ 4,005 USD.
- [x] Refresh continuation: the frontend follows `refreshCoverage.nextOffset` through every page (revision carried, one retry on a moved revision) and reports "Refreshed all 16 Sample markets in N batches" with each market's tracking state, or exactly where it stopped.
- [x] Backend fix (integration-blocking, with a regression test): the Sample's per-revision catalog copy dropped the captured category, so allocation by category was entirely unmapped. `backend/src/demo/workspace.ts` now writes the capture's category; `backend/test/backend.test.ts` fails without it.

### Research (§8)
- [x] Correlation accepts the portfolio's closed positions (labelled) and a custom UTC window. Archival check, computed by the backend: held Hyperliquid "BTC 55000" YES × closed Polymarket "Bitcoin dip to $40,000" YES, Dec 4 10:00 to Dec 6 16:00 UTC: −0.7627 over 39 paired hourly changes. Nothing is hard-coded; aligned requests are debounced with a retry.
- [x] Relationships: Matrix and List of reviewed relationships between held events; the within-portfolio level points to them.

### Defects found and fixed in this round
- Scenario Lab rebuilt its scenario root on every render; the rebase dialog re-previewed during confirm (stale token, 409, dialog lost). Root memoized, effect keyed on ids; a genuine stale preview shows "Not rebased … Preview again".
- Top bar overflowed at 1280 and 1024 with longer portfolio names: name capped with an ellipsis, short form below 1100 px, search can shrink.
- Mobile tile values (e.g. "1,000.00 USDC") ran past their tile: they wrap at the space.
- The reporting-asset sentence listed an asset twice; correlation coefficients now use the typographic minus.

### Journeys (1–36)

Final run (`mxegz801`, PR HEAD `97cd907`) against backend `00315d3` (+ category fix) on `127.0.0.1:3088` / `scevia_acceptance_p10`: **35 pass, 1 unavailable, 0 blocked, 0 fail.** Journey 13 stays qualified for the recent window (fewer than 10 paired changes per pair); the archival pair passes in journey 35. The owner was clean on the first run (`initialization_required`, initialized by the frontend's own workflow); later runs resume it.

| # | Journey | Result | Backend route | Assertion | Evidence | Blocker |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Ordinary startup: merged backend and frontend | pass | GET /v1/sample, /v1/portfolios | frontend renders; backend answers /sample (available) and /portfolios (32 portfolios) | genuine | — |
| 2 | Initialize or resume the curated Sample | pass | GET /v1/sample | Sample 88d4610b ready: 16 markets (PM 3, Kalshi 6, Jupiter 3, HL 4), 37 executions; all 7 open holdings shown across assets by default | genuine | — |
| 3 | Refresh the Sample without losing holdings or identity | pass | POST /v1/demo/refresh | Refreshed all 16 Sample markets in 4 batches: 10 with a new reference, 4 still being acqui; same portfolio id, 7 holdings kept | genuine | — |
| 4 | Overview and transaction history | pass | GET tracking/valuation, analytics/denominations, accounting/records | hero equals the backend complete value 4,005.41 USD; transactions list the backend's page of 25 of 86 records, every instrument named | genuine | — |
| 5 | Event, Market and Position DeepDive | pass | GET accounting/position-detail, markets/:id, market-events/:id | position ledger shows the backend's 3 transactions; market detail opens | genuine | — |
| 6 | Official event or market links | pass | GET markets/:id (navigation, upstreamNavigation) | 1 verified direct links, 5 venue fallbacks labelled as such: View official market → polymarket.com/market/will-bitcoin-hit-150k-by-decembe; Open Hyperliquid → app.hyperliquid.xyz/; Open Hyperliquid → app.hyperliquid.xyz/; Open Hyperliquid → app.hyperliquid.xyz/ | genuine | — |
| 7 | Supported historical prices | pass | POST market-references/history | reference history chart drawn from market-references/history | genuine | — |
| 8 | Portfolio Composition and Historical Allocation | pass | GET analytics/exposure, analytics/allocation-history | composition donut and allocation history drawn from the backend | genuine | — |
| 9 | Performance and attribution | pass | GET analytics/reporting-performance, analytics/performance | all assets: value 4,005.41 USD and TWR 0.2% equal the backend; USDC scope: 2,004.83 USDC with attribution known_posted_and_marked_components | genuine | — |
| 10 | Trading Research and Cohort Matrix | pass | GET analytics/trade-research (groupBy, secondaryGroupBy) | 4 cohorts and a Entry price by Holding period matrix; every count and win rate equals the backend (12 exit fills) | genuine | — |
| 11 | Eligible resolved-outcome Calibration | pass | GET analytics/resolved-positions, POST market-references/calibration | calibration from verified settlements rendered | genuine | — |
| 12 | Within Portfolio, Weighted Overlap and exposure matrices | pass | POST analytics/overlap | within-portfolio view shown; weighted overlap of the portfolio vs its Hyperliquid accounts 63.8% equals the backend ratio | genuine | — |
| 13 | Reviewed Relationships and qualified Correlation | unavailable | GET market-events/:id, POST market-references/aligned | relationships: none recorded between held events (unclassified pairs never shown as independent); correlation qualified as unavailable: recorded history too sparse | genuine | the Sample’s recorded reference history gives fewer than 10 paired changes per pair |
| 14 | Create an Actual manual portfolio | pass | POST /v1/portfolios | created and read back Acceptance actual mxegz801 (actual) | deterministic | — |
| 15 | Add a holding without mandatory cash | pass | POST accounting/manual-records/preview, /confirm | opening holding of 10 saved with unknown basis and no cash record (new manual account, so saved without a preview as the dialog states); read back as opening_position | deterministic | — |
| 16 | Preview, confirm and read back a manual transaction | pass | POST accounting/manual-records/preview, /confirm | buy of 10 at 0.25 (fee 0) confirmed from its preview; records 1 → 2 | deterministic | — |
| 17 | Create a Paper Portfolio | pass | POST /v1/portfolios/paper | Acceptance paper mxegz801 created with 1,000 USDC on Polymarket and read back as paper | deterministic | — |
| 18 | Record and read back hypothetical Paper trades | pass | POST accounting/manual-records (paper) | paper buy of 10 at 0.25 previewed and recorded; read back as a hypothetical_paper record (3 → 4) | deterministic | — |
| 19 | Evaluate a portfolio-based Scenario | pass | POST scenarios/baseline, /evaluate | sell 1 contract (fee excluded) on the frozen Sample baseline; shown ending value 2,004.81 USDC equals the backend bridge | genuine | — |
| 20 | Build and evaluate an independent Scenario | pass | POST simulations/:c/scenarios/baseline, /baseline/instruments, /evaluate | virtual 1,000 USDC on Polymarket, a catalog market added to the frozen baseline, 20 contracts bought; saved in the simulation collection and read back | genuine | — |
| 21 | Evaluate a multi-denomination Scenario | pass | POST scenarios/evaluate-denominations, /denomination-scenarios | USD + USDC combined at backend reference rates (ending 3007.38 USD); saved and read back | genuine | — |
| 22 | Save, reopen, compare and revise Scenarios | pass | POST scenarios, PATCH /:id, /duplicate, /compare, /rebase, /delete | saved, reopened (backend re-evaluation), duplicated, renamed, compared, rebased as a copy and deleted (confirmed); list read back | genuine | — |
| 23 | Convert an eligible Scenario into a Paper Portfolio | pass | POST simulations/:c/scenarios/:id/paper/preview, /confirm | scenario opened as a paper portfolio from its eligible frozen references (preview → confirm); read back as paper | genuine | — |
| 24 | Construct an independent Historical Replay | pass | POST simulations/:c/replays/evaluate | 100 USDC of a Hyperliquid outcome at an assumed 0.30 from 500 USDC virtual funding (backend: funded); ending 528.36 USD equals the backend summary | genuine | — |
| 25 | Evaluate, save, reopen and compare frozen Replays | pass | POST replays, GET /:id, PATCH, /duplicate, /compare, DELETE | saved once with readback (ending 528.357158999999971592841 matches), reopened, duplicated, compared, copy deleted with confirmation | genuine | — |
| 26 | Portfolio and source lifecycle actions | pass | POST portfolios/:id/archive, /restore; GET sources | archive and restore confirmed and read back from the portfolio list (archivedAt set, then cleared); sources listed | deterministic | — |
| 27 | Notifications | pass | GET /v1/notifications | 1 notification(s), 1 unread, listed from the backend | genuine | — |
| 28 | Sample, Actual and Paper isolation | pass | GET portfolios/:id/tracking/valuation, /scenarios | Sample keeps 86 records and 7 holdings; the actual portfolio has only its own 2 records and no Sample scenarios; paper has 4 | deterministic | — |
| 29 | Provider failures, stale data and unavailable states | pass | GET market-catalog (fault injection), Data status | data status qualified (Data status Sample portfolio, valued as of Dec 8, 2026 Market data Sha); a failed catalog search shows a failure, never a list | fault-injection | — |
| 30 | No synthetic fallback when the authoritative backend fails | pass | GET /v1/sample (fault injection) | a failed /sample shows a failure state; no fixture or invented data appears | fault-injection | — |
| 31 | Clean owner and selector hygiene | pass | GET /v1/sample, /v1/portfolios | owner started as available; selector offers 34 portfolios, no development fixture and no earlier acceptance leftovers | deterministic | — |
| 32 | One scope shared across pages | pass | GET analytics/exposure per asset | all 7 holdings in USD, USDC and JUPUSD by default; USDC chosen on Overview carries to Risk (4 holdings), and back to all assets | genuine | — |
| 33 | Recently closed positions and activity | pass | GET tracking/valuation, accounting/records | 6 closed positions (quantity 0 in the backend valuation) listed; 30 recent records in Activity | genuine | — |
| 34 | Whole-portfolio event concentration in USD | pass | GET analytics/allocation-history (byEvent, currency) | largest event 28.6% and 5.2 effective events equal the backend's USD concentration; settlement per asset | genuine | — |
| 35 | Archival correlation of a held and a closed outcome | pass | POST market-references/aligned (custom window) | Dec 4 10:00 to Dec 6 16:00 UTC: -0.7627 over 39 paired hourly changes, from the backend (held HL outcome × closed Polymarket outcome) | genuine | — |
| 36 | Consolidated history and drawdown | pass | GET analytics/reporting-performance | value, cumulative return and drawdown charts from 101 backend points; maximum drawdown 0.1% at the cutoff | genuine | — |

### Visual review (§11)
- [x] `widths.spec.ts` at 1920/1440/1280/1024/768/375: the Sample's pages and targeted states (108 captures) and Fixture, Sample, Actual and Paper side by side on Overview, Analytics and Risk (72 captures); 0 layout findings.

## Earlier rounds

## Baseline

- Backend PR #11 merged as `9d11e2c` (handoff `8e25322`, executable `78f4529`). Merged into `feat/frontend-prototype` with no conflicts and no `web/` changes.
- Local integration: backend at `9d11e2c` on `127.0.0.1:3087` (documented port), isolated PostgreSQL clone of the authorized development database (`scevia_phase10`), curated capture at `backend/.local-demo/curated-sample.json` (15 markets, 36 trades, revision `c436004e…`). The development database itself is not modified.
- Frontend dev proxy: `SCEVIA_LOCAL_BACKEND_PORT` (default `3087`) and `SCEVIA_LOCAL_BACKEND_TOKEN` in the ignored `web/.env.local`.

## Integration fixes

- [x] Revision-conflict warning compared per-endpoint digests (performance evidence depends on its `from` window; catalog digests cover different sets). Now compares the cutoff and the shared `coverageRevision` only.
- [x] Performance and exposure requested without `accounts`, so the backend selected every account and withheld every Sample valuation (TWR, MWR, drawdown, value history all unavailable). Requests now carry the accounts that hold the asset (scope discovery); the comparison request repeats the evaluated selection.
- [x] Ending investment gain read from a field the ending point doesn't carry; now the bridge's `netInvestmentGain`.
- [x] Overview counted `observed` marks, a state the backend never returns (`estimated` / `stale` / `unavailable`).
- [x] Overview summary showed only the first account's cash for a multi-account asset; now every account, with the backend's denomination group total.
- [x] Sample refresh: `refresh_pending` and per-market statuses with `refreshCoverage`; one retry on `demo_workspace_changed`.
- [x] Official navigation: verified Polymarket market/event links, Jupiter execution venue plus `upstreamNavigation`, venue fallback for Kalshi/Hyperliquid (never labelled as a direct market link).
- [x] Position DeepDive ledger via `/accounting/position-detail`.
- [x] Scenario Lab (verified against 3087): portfolio-based and Build from scratch (simulation collection, virtual buckets), catalog markets via MarketSearch extending the frozen baseline, added capital and scenario-only accounts, outcome assumptions (conditional view only), save, reopen, rename, duplicate, delete (confirmed), compare, rebase preview/confirm (copy or replace), reference refresh (scratch), several-asset bundles (evaluate, save, read back, compare, duplicate, delete), Scenario-to-Paper and bundle-to-Paper (backend rules: frozen references must be ≤2 min old on Hyperliquid / ≤6 min elsewhere; Sample markets can't refresh — explained in the UI), underlying stress.
- [x] Historical Replay (verified against 3087): independent build with virtual funding per venue/asset, holdings or any catalog market (open or closed), per-position entry date, size (amount/contracts/share), reference or assumed price, fee mode, optional exit, date range, research/knowledge mode, reporting currency, unverified-window opt-in; result with value chart and operation markers, missing operations, funding, operations, evidence notes; save with readback, reopen, rename, duplicate, delete (confirmed, DELETE ?revision), compare (index chart only when comparable).
- Backend note (not changed, frozen scope): `DELETE /replays/:id` with `content-type: application/json` and an empty body answers 500 (Fastify empty-body error) instead of 400. The frontend sends no body or content type, so it isn't a blocker.
- [x] Mobile menu overflow (Data status, Portfolio, Help, Notifications, Account at 375px): the opening animation's `transform` overrode the inline shift; now `translate` + layout offsets. `overlays-fit.spec.ts` requires the 8px margin from the first frame (fails on the old code, passes at all five sizes).
- [x] Request-efficiency audit. Backend requests on an initial page load against 3087 (Sample, three assets, dev server), measured with the shared-read dedupe bypassed vs. enabled:

  | Page | Before | After | Notes |
  | --- | --- | --- | --- |
  | Overview | 36 | 15 | identical in-flight/recent GETs shared per transport (1.5s window, cleared by any write) |
  | Analytics | 34 | 15 | exposure/performance stay one per asset (distinct queries) |
  | Risk | 29 | 12 | |
  | Scenario Lab | 36 (24 at the pre-Phase-10 page) | 19 | one baseline capture per setup (ref-guarded), market titles from cached market detail instead of per-market resolve, saved replays listed only when the Saved view opens |

  No artificial waits were added; the backend rate limits (100/min global, 8/min refresh, 6/min stress) are unchanged.
- [x] Real-backend acceptance (`web/acceptance/real-backend.spec.ts`): 30 journeys, serial on one page. A journey fails on an assertion, a page error or any unexpected 5xx/429; shown figures are compared with the page's own backend answers; every mutation is read back. Outcomes: pass, unavailable (qualified, never counted as a pass), blocked (with reason). Evidence: genuine (authorized Sample / catalog references), deterministic (records this suite created), fault-injection (journeys 29–30 only). Between journeys the harness keeps its rolling request count under the backend's 100/min limit and records the wait (268 s in the final run); nothing waits inside a journey or in the product.
- [x] Defects found by acceptance and fixed: Sample instruments shown as "Unnamed instrument" in record lists; paper save refusals shown generically; duplicate `#summary`; two false passes in my first draft of the suite (Replay funded the wrong bucket; correlation read before it loaded), both now asserted.
- [x] Visual review (`web/acceptance/widths.spec.ts`) at 1920/1440/1280/1024/768/375: each page opened once and resized in place; 108 screenshots; fails on page overflow, controls outside their card, ragged card rows, overlays outside the viewport. Fixed: Replay holding buttons (overflow at 375), correlation matrix (overflow at 375), overlap score layout on mobile, allocation-history axis labels (clipped end label, repeated same-day label).
- [x] CI failure (overlays-fit at 375×700 on Linux): focusing a menu's first item scrolled the page and carried the top bar off-screen. Focus now uses `preventScroll`; 375×480 added to reproduce locally.

## Journeys (1–30)

Final run on PR HEAD `16ce6da` against backend `9d11e2c` (127.0.0.1:3087, isolated database `scevia_phase10`): **28 pass, 2 unavailable, 0 blocked, 0 fail.**

| # | Journey | Result | Backend route | Assertion | Evidence | Blocker |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Ordinary startup: merged backend and frontend | pass | GET /v1/sample, /v1/portfolios | frontend renders; backend answers /sample (available) and /portfolios (26 portfolios) | genuine | — |
| 2 | Initialize or resume the curated Sample | pass | GET /v1/sample | Sample 5aaa714b resumed: 15 markets (PM 3, Kalshi 5, Jupiter 3, HL 4), 36 executions; 4 holdings shown | genuine | — |
| 3 | Refresh the Sample without losing holdings or identity | pass | POST /v1/demo/refresh | Refreshed 4 of 15 Sample markets: 4 with a new reference. The backend refreshes a bounded ; same portfolio id, 4 holdings kept | genuine | — |
| 4 | Overview and transaction history | pass | GET tracking/valuation, analytics/denominations, accounting/records | hero equals the backend complete value 4,004.61 USD; transactions list the backend's page of 25 of 84 records, every instrument named | genuine | — |
| 5 | Event, Market and Position DeepDive | pass | GET accounting/position-detail, markets/:id, market-events/:id | position ledger shows the backend's 3 transactions; market detail opens | genuine | — |
| 6 | Official event or market links | pass | GET markets/:id (navigation, upstreamNavigation) | 1 verified direct links, 3 venue fallbacks labelled as such: View official market → polymarket.com/market/will-bitcoin-hit-150k-by-decembe; Open Hyperliquid → app.hyperliquid.xyz/; Open Hyperliquid → app.hyperliquid.xyz/; Open Hyperliquid → app.hyperliquid.xyz | genuine | — |
| 7 | Supported historical prices | pass | POST market-references/history | reference history chart drawn from market-references/history | genuine | — |
| 8 | Portfolio Composition and Historical Allocation | pass | GET analytics/exposure, analytics/allocation-history | composition donut and allocation history drawn from the backend | genuine | — |
| 9 | Performance and attribution | pass | GET analytics/performance | value 2,004.45 USDC and time-weighted return 0.1% equal the backend; attribution known_posted_and_marked_components present | genuine | — |
| 10 | Trading Research and Cohort Matrix | pass | GET analytics/trade-research (groupBy, secondaryGroupBy) | 3 cohorts and a Entry price by Holding period matrix; every count and win rate equals the backend (6 exit fills) | genuine | — |
| 11 | Eligible resolved-outcome Calibration | unavailable | GET analytics/resolved-positions, POST market-references/calibration | calibration qualified as unavailable: no position settled in the period (never a fabricated rate) | genuine | no Sample position has a verified settlement in the selected period |
| 12 | Within Portfolio, Weighted Overlap and exposure matrices | pass | POST analytics/overlap | within-portfolio view shown; weighted overlap of the portfolio vs its Hyperliquid accounts 62.9% equals the backend ratio | genuine | — |
| 13 | Reviewed Relationships and qualified Correlation | unavailable | GET market-events/:id, POST market-references/aligned | relationships: none recorded between held events (unclassified pairs never shown as independent); correlation qualified as unavailable: recorded history too sparse | genuine | the Sample’s recorded reference history gives fewer than 10 paired changes per pair |
| 14 | Create an Actual manual portfolio | pass | POST /v1/portfolios | created and read back Acceptance actual mxebtngp (actual) | deterministic | — |
| 15 | Add a holding without mandatory cash | pass | POST accounting/manual-records/preview, /confirm | opening holding of 10 saved with unknown basis and no cash record (new manual account, so saved without a preview as the dialog states); read back as opening_position | deterministic | — |
| 16 | Preview, confirm and read back a manual transaction | pass | POST accounting/manual-records/preview, /confirm | buy of 10 at 0.25 (fee 0) confirmed from its preview; records 1 → 2 | deterministic | — |
| 17 | Create a Paper Portfolio | pass | POST /v1/portfolios/paper | Acceptance paper mxebtngp created with 1,000 USDC on Polymarket and read back as paper | deterministic | — |
| 18 | Record and read back hypothetical Paper trades | pass | POST accounting/manual-records (paper) | paper buy of 10 at 0.25 previewed and recorded; read back as a hypothetical_paper record (3 → 4) | deterministic | — |
| 19 | Evaluate a portfolio-based Scenario | pass | POST scenarios/baseline, /evaluate | sell 1 contract (fee excluded) on the frozen Sample baseline; shown ending value 2,004.44 USDC equals the backend bridge | genuine | — |
| 20 | Build and evaluate an independent Scenario | pass | POST simulations/:c/scenarios/baseline, /baseline/instruments, /evaluate | virtual 1,000 USDC on Polymarket, a catalog market added to the frozen baseline, 20 contracts bought; saved in the simulation collection and read back | genuine | — |
| 21 | Evaluate a multi-denomination Scenario | pass | POST scenarios/evaluate-denominations, /denomination-scenarios | USD + USDC combined at backend reference rates (ending 3006.8 USD); saved and read back | genuine | — |
| 22 | Save, reopen, compare and revise Scenarios | pass | POST scenarios, PATCH /:id, /duplicate, /compare, /rebase, /delete | saved, reopened (backend re-evaluation), duplicated, renamed, compared, rebased as a copy and deleted (confirmed); list read back | genuine | — |
| 23 | Convert an eligible Scenario into a Paper Portfolio | pass | POST simulations/:c/scenarios/:id/paper/preview, /confirm | scenario opened as a paper portfolio from its eligible frozen references (preview → confirm); read back as paper | genuine | — |
| 24 | Construct an independent Historical Replay | pass | POST simulations/:c/replays/evaluate | 100 USDC of a Hyperliquid outcome at an assumed 0.30 from 500 USDC virtual funding (backend: funded); ending 528.36 USD equals the backend summary | genuine | — |
| 25 | Evaluate, save, reopen and compare frozen Replays | pass | POST replays, GET /:id, PATCH, /duplicate, /compare, DELETE | saved once with readback (ending 528.357158999999971592841 matches), reopened, duplicated, compared, copy deleted with confirmation | genuine | — |
| 26 | Portfolio and source lifecycle actions | pass | POST portfolios/:id/archive, /restore; GET sources | archive and restore confirmed and read back from the portfolio list (archivedAt set, then cleared); sources listed | deterministic | — |
| 27 | Notifications | pass | GET /v1/notifications | 1 notification(s), 1 unread, listed from the backend | genuine | — |
| 28 | Sample, Actual and Paper isolation | pass | GET portfolios/:id/tracking/valuation, /scenarios | Sample keeps 84 records and 4 holdings; the actual portfolio has only its own 2 records and no Sample scenarios; paper has 4 | deterministic | — |
| 29 | Provider failures, stale data and unavailable states | pass | GET market-catalog (fault injection), Data status | data status qualified (Data status Sample portfolio, valued as of Dec 8, 2026 Market data Sha); a failed catalog search shows a failure, never a list | fault-injection | — |
| 30 | No synthetic fallback when the authoritative backend fails | pass | GET /v1/sample (fault injection) | a failed /sample shows a failure state; no fixture or invented data appears | fault-injection | — |

## Demo freeze continuation

- [x] Preserve bounded current quote and last-trade eligibility while making historical carry visible in native and reporting history.
- [x] Route scenario funding and trades by native denomination. Keep financial totals in the reporting currency and preserve explicit example fee assumptions.
- [x] Add Lab source-routing, example identity and consolidated Scenario browser regressions.
- [x] Identify the expanded capture and distinguish its database evidence from the earlier 15-market workspace.
- [x] Add descriptive event subjects for Composition Underlying. Retain financial evidence independently.
- [ ] Complete genuine refresh, financial reconciliation and the full production-budget browser run on the final expanded workspace.
- [ ] Verify all Fixture and Live journeys at desktop and mobile widths, Scenario and Replay persistence and Paper conversion before declaring the freeze.
- [!] Hosted browser identity-provider wiring and authorized hosted data import remain separate release gates.
- [x] Map the four nomination holdings from their reviewed party-nomination category and explicit event labels. The final isolated request mapped 33/33 holdings across 12 subject groups, with a reconciled denominator and no unknown group. Display scope remains distinct from reviewed settlement and financial stress.
