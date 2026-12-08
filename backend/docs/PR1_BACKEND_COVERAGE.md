# PR #1 backend coverage

Initial frontend reference `3fa498095f1d1cc14a916f0abed5e2e079bca039`. Latest frontend head checked for this backend checkpoint is `d8ebcbadaa6c4b5bc4ecf97d43877e0f9b788807`. Full parity verification remains open. This audit covers the existing module and workspace interactions. The backend owns financial calculation and market evidence; page layout, chart selection, Help and other display preferences remain client concerns.

| Frontend interaction | Backend contract | Coverage and remaining work |
| --- | --- | --- |
| Overview value, cash, positions, realized and unrealized P&L, reporting | `/accounting`, `/analytics/denominations`, `/analytics/reporting-performance`, `/tracking/valuation` | Existing four-venue live coverage. Independent complete private-account history is needed for some KPIs. Resolution win rate and exit-fill win rate require separate denominators. |
| Portfolio listing, creation, rename and account controls | `GET/POST /portfolios`, `PATCH /portfolios/:id`, `/provider-accounts`, `/tracking` | Owner-scoped workspaces. Rename and account label editing are owner-scoped. Archive remains open. |
| Global search, market discovery, Add Position and paste-link | `/market-catalog`, `POST /market-catalog/resolve`, `/market-references` | Bounded, provider-attributed discovery and exact registration. Polymarket and Kalshi links are parsed locally. Jupiter and Hyperliquid use their native IDs. Closed and upcoming coverage remains source-dependent. |
| Manual portfolio and position editing | `/accounting/accounts`, `/accounting/manual-records`, `/accounting/adjustments/preview` and `/confirm` | Exact canonical instrument selection, opening declarations, buys and sells, declared execution amount and idempotent writes. Catalog-backed holdings create shared demand. |
| Connected wallets and source management | `/sources/:provider`, `/provider-accounts/:id/sync`, `PATCH /tracking/accounts/:accountId` under the portfolio | Development owner eligibility is refreshed live. Pause excludes new work and preserves data. Existing Kalshi credential binding and provider permissions remain required. |
| Transactions, imports, CSV review and duplicate decisions | `/accounting/records`, `/fills`, `/imports`, `/accounting/adjustments` | Existing ledger records, review, filtering and partial evidence. Evidence is never silently overwritten by a manual edit. |
| Performance, periods, returns, and attribution | `/analytics/performance`, `/analytics/reporting-performance` | Coverage-qualified TWR, MWR, drawdown, volatility and attribution. Execution volume and fee ratios use authoritative verified or accepted declared notional when present. |
| Trade results, cohort and scatter inputs | `/analytics/trade-research` | Paginated weighted-average exit fills with basis, quantity, fee, realized P&L, return and one- or two-dimensional grouping by market, event, side, account, venue, fee-inclusive entry basis bands or contract-size bands. Exact lot holding period and category remain open; basis per contract is a fee-inclusive basis reference. |
| Risk, event and cross-platform exposure | `/analytics/exposure`, `/analytics/underlying-stress`, `/market-catalog/:id/relationships` | Exact native event membership and observed upstream relations. Event or upstream identity alone establishes no payoff equivalence. Reviewed cross-venue equivalence/related-event management remains open. |
| Portfolio-based Scenario Lab, Build from Scratch, comparison | `/scenarios`, `/simulations/:id/scenarios`, `/evaluate-denominations`, `/denomination-scenarios` | Keeps native funding segregated and saves frozen denomination bundles. The live product journey checks all four venues in each mode. |
| Historical Replay Build, Analyze, Compare | `/simulations/:id/replays`, `/market-references/history` | Existing four-venue Replay with frozen evidence. Qualified last trades may fill a gap before an archive becomes available at the selected cutoff. |
| Reporting settings, FX provenance and data coverage | `/preferences/reporting`, `/providers`, `/tracking`, analytics coverage and FX reference objects | Reporting preference is authoritative; UI display and refresh preferences remain local. Owner-scoped notification inbox includes recent sync failures, reconciliation warnings, and tracked-event schedule hints. |

The isolated normal-server rerun passed steps 1–27, including a genuine Kalshi link, native identifiers for all four venues, manual holdings and research using synthetic financial entries against a genuine Hyperliquid quote, and approved account pause/resume. A separate run passed both four-venue bundle journeys, with USD reporting of 2032.34726788 for the portfolio-based bundle and 399.9188 for the independent bundle. Both saved bundles matched their previews.

## Holdings-first reads

For every canonical holding in accounting detail and current tracking valuation, `trackedPerformance.scope` is `selected_tracked_inventory`. The block reports the remaining execution notional, acquisition fees where known, fee-inclusive basis, average execution price, and gross and net realized and unrealized metrics. Returns are ratios. This block describes the selected operations on that instrument and account. Use the existing cash, portfolio value and performance coverage fields for whole-portfolio cards. Missing cash history does not prevent holding valuation or gross position performance. Unknown fees leave net metrics unavailable, and an opening position's declared basis alone does not establish its gross execution notional.

Native performance history exposes `trackedHoldings` and opening/ending `trackedAttribution`. Converted performance and current valuation expose reporting-currency known subtotals separately from account NAV and return metrics. Realized values in the tracked snapshots accumulate since the first selected event. Exit-fill research distinguishes the released execution cost from the fee-inclusive basis, the position size immediately before exit from the exit quantity, and gross realized gain from the existing net realized field.

Reviewed Risk includes identified and internally consistent tracked positions in top-of-book liquidity and conditional payouts. Quantity conflicts exclude affected positions. Bounds after execution cost and fee-inclusive basis are separately qualified. Cash-inclusive Risk retains complete-inventory and cash-coverage requirements. Scenario actual-mode baselines can preserve consistent tracked holdings and their mark and performance snapshot with actual cash unavailable.

Manual record preview and confirm are available at `POST /accounting/manual-records/preview` and `/confirm` under the portfolio. Preview returns the normalized proposal and canonical before/after cash and holdings. Confirmation supplies the same payload and the preview revision. It rejects intervening financial changes in the account and returns the existing receipt when an identical confirmed client request is retried.

Manual opening positions accept `openingAcquisitionNotional` and `openingAcquisitionFees` independently. `amount` is still the optional fee-inclusive basis. The API validates a supplied total against declared components, and never derives a missing gross acquisition notional from the total.

Current tracking valuation also includes `reporting.trackedHoldings`, a reporting-currency conversion of eligible marked open positions. Its `completeValue` is scoped to selected tracked holdings. Only the outer `reporting.completeValue` describes a supported complete portfolio value. Market observations retain their quote qualification.

## Product workflows added in this checkpoint

| Workflow | Backend contract | Scope |
| --- | --- | --- |
| Tracked Scenario evaluation | Existing Scenario routes with `input.scope: "tracked_holdings"` | Separately scoped marked holdings and hypothetical cash, explicit virtual funding, native and converted results, saved evaluation and comparison. Observed-account mode can use a supported provider snapshot instead of incomplete reconstructed quantity. |
| Paper creation and ledger | `POST /v1/portfolios/paper`, existing accounting, records, tracking and analytics routes | Owner-scoped virtual native buckets across four venues. Paper trades use exact registered instruments and explicit fees. Writes validate chronological inventory and cash. Source connections, manual-account insertion and actual imports are blocked. |
| Scenario-to-Paper | `POST /v1/portfolios/:id/scenarios/:scenarioId/paper/{preview,confirm}` and the corresponding denomination-bundle and independent collection routes | Preview derives virtual funding and opening inventory from frozen backend results. Confirm binds the source revision, preview digest and client ID atomically. Negative or unknown cash, pending entitlements, and unavailable inception references block conversion. |
| Operational inbox | `GET /v1/notifications`, `POST /v1/notifications/:id/read`, `POST /v1/notifications/read-all` | Owner-scoped pagination and unread counts, deduplicated sync or reconciliation messages, and upcoming-event schedule hints. |
| Entry and exit research | `GET /v1/portfolios/:id/analytics/trade-research` | Provider-supplied category where available. Weighted acquisition age uses proportional release and is unavailable for unproven opening positions or complete-set conversions. Includes execution-price bands, distributions and largest net exits. |
| Event continuation | `POST /v1/market-catalog/resolve` | Kalshi event links expose provider event identity and the native next cursor. Resubmit the same trusted URL with its cursor. |

## Outstanding integration and acceptance

- Complete provider-specific Market Explorer parity, Jupiter and Hyperliquid share-link evidence, and remaining event choice coverage.
- Source capabilities parity and additional reviewed Paper ledger management, delayed credit, void and refund workflows.
- Cross-venue reporting research and period-comparison contracts, durable event relationship review, and related catalog/Risk interoperability.
- Expand operational coverage and acceptance beyond the current inbox event families. Preserve external data rights and independent private-account reconciliation as separate release gates.

The latest frontend research handoff also identifies historical market, event and category allocation, resolved-outcome cohorts and calibration, maker/taker evidence, aligned quote series, and comparable portfolio event weights. These remain open backend research contracts. The frontend uses its Sample calculations for their fixture demonstrations. Grouped canonical tracked attribution is now available on the native performance response, including event, market, category, venue and account with per-metric eligibility counts.

## Additional backend parity

- `POST /v1/portfolios/:id/analytics/overlap` compares two owner-scoped account, venue or portfolio selections at one cutoff and in one native asset. Use a selected marked-position dimension. The denominator includes known unmapped amounts, and missing marks and mappings qualify the comparison. It does not compare full NAV.
- Native performance `returns.drawdownEpisodes` uses the eligible flow-adjusted sampled index and includes peak, trough, recovery, durations and quality. An incomplete index grid leaves the episode series unavailable.
- Scenario input `weightBasis` distinguishes `complete_account`, `tracked_holdings` and `tracked_with_virtual_cash`. Tracked bases require tracked scope. The denominator is fixed before execution. Account cash and the account-wide valuation bridge retain their original eligibility rules.
- `POST /v1/portfolios/:id/archive` and `/restore` preserve the financial journal and the saved work. Archive state appears on the portfolio list. Archived holdings and watches do not drive worker or stream acquisition. An overlapping active workspace or expiring research interest can still drive shared market acquisition. Accounting remains readable.

Historical native allocation is available at `GET /v1/portfolios/:id/analytics/allocation-history` for instrument, account and venue. It samples canonical positions as of each cutoff with bounded UTC sampling and pagination. Current market classification is excluded from historical grouping.

## Settlement and research contracts

| Workflow | Backend contract | Scope |
| --- | --- | --- |
| Paper binary settlement | Existing accounting and transaction journal routes | Known final Kalshi or supported finalized legacy Polymarket binary proof projects a virtual entitlement and immediate credit at evidence availability. The journal contains the lifecycle evidence revision and posted effect. Closing alone supplies no payout. A conflicting proof keeps the current payout unavailable. Earlier point-in-time results retain the evidence then available. |
| Refreshed Scenario-to-Paper | Saved scenario or bundle `/paper/{preview,confirm}` | Preview with `refreshReferences: true` gets eligible fresh references and assigns the inception cutoff. Confirm uses the returned inception and digest. Paper persists the source scenario ID and revision. Native inception and qualified reporting totals appear on preview. |
| Sources | `PATCH /v1/portfolios/:id/tracking/accounts/:accountId` | Explicit `disconnect` and `reconnect` retain the source ID and checkpoints. Disconnection suspends acquisition. Ordinary resume requires a connected source. |
| Historical composition and overlap | `/analytics/allocation-history`, `/analytics/overlap` | Historical native marked value, gross and fee-inclusive basis and position count. Historical category uses a conservative catalog timestamp unless explicit retrospective classification is selected. Unknown mapping remains visible. Overlap additionally supports a reporting currency and common marked, gross or net basis, with FX coverage and excluded conversions. |
| Aligned history and correlation | `POST /v1/market-references/aligned` | Same-method hourly or daily references, with original timestamps, gaps, bounded pages and pairwise correlation of adjacent paired changes or returns. Sparse and constant series retain explicit unavailable results. |
| Verified held-to-settlement research | `GET /v1/portfolios/:id/analytics/resolved-positions` | Posted settlement records supported by independently verified binary evidence. Population stays separate from exit-fill research. Rows provide payout, released basis and realized result where eligible. |
| Market-reference calibration | `POST /v1/market-references/calibration` | Explicit selected YES/NO references before verified closure, seven fixed bins, empirical selected-side frequency and Brier score. Market-reference research stays separate from account exit results. |

Still open are advanced Paper corrections and nonstandard settlement, full Market Explorer parity, reviewed relationship authoring, full current and historical composition parity, complete calibration populations, cross-venue Trading Research, and report-currency comparison parity. Reviewed provider proof and private-account reconciliation are separate evidence gates.

Native performance accepts `compareFrom` and `compareThrough` for a second flow-adjusted period in the same financial selection. Return differences require equal elapsed durations and eligible returns on both sides. Native and consolidated performance expose eligible 7-, 30-, 90- and 365-day rolling and trailing windows. Windows with missing or irregular daily index samples stay unavailable.

The backend now persists verified Paper settlement and redemption as an atomic pair of virtual ledger records. A later contrary payout produces a review discrepancy while preserving already-posted effects and dependent trades. Reviewed correction of posted resolutions and independently supported Jupiter and Hyperliquid payout evidence remain open.

Historical composition accepts a reporting denomination and a cash-inclusive basis with cash and pending entitlement rows. Missing conversions and financial gaps remain qualified. Aligned reference comparison supports native, reviewed one-unit binary and reporting-currency bases. Coverage claims for these additions are limited to deterministic contract checks until the corresponding genuine cross-platform journeys pass.

## Sample and unified detail checkpoint

| Requirement | Contract and qualification |
| --- | --- |
| Authoritative Sample | `GET/POST /v1/sample` and legacy `GET/POST /v1/demo` use the same owner-specific workspace. Existing portfolio, Demo refresh, Scenario and Replay contracts supply financial results. The acceptance runner checks both names resolve to the same capture. |
| Event and Market details | `GET /v1/market-events/:id` and `GET /v1/markets/:id` resolve registered catalog UUIDs. Tests cover constituent and outcome identity, delayed proof, and preservation of trading-close evidence. |
| Remaining independently implementable | Sample research curation and full product journey; complete metadata and outcome mapping across all Sample holdings; detail position and frozen-context links; retained official link provenance; Explorer parity; reviewed Paper corrections; live resolved-market Sample calibration and full research filters; reviewed relationship authoring; consolidated trading research, correlation, overlap and performance acceptance; remaining portfolio and operations parity. |
| External evidence and release | Independent Jupiter and Hyperliquid settlement proof, genuine overlap in eligible paired history, private-account reconciliation and applicable public distribution rights remain separately qualified. |

Portfolio calibration now extends the resolved-position endpoint with seven acquisition-reference bands, side-specific summaries, same-market both-side summaries, Brier score and population exclusions. The settlement regression verifies 0.40 weighted acquisition price, 4.80 gross gain and a 0.36 Brier score. This test uses deterministic settlement evidence.
