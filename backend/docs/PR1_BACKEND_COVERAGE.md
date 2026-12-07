# PR #1 backend coverage

Frontend reference `026f10b03caea048e193432a9a79573ac7219f2c`. This audit covers the existing module and workspace interactions. The backend owns financial calculation and market evidence; page layout, chart selection, Help and other display preferences remain client concerns.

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
| Reporting settings, FX provenance and data coverage | `/preferences/reporting`, `/providers`, `/tracking`, analytics coverage and FX reference objects | Reporting preference is authoritative; UI display and refresh preferences remain local. Server notification inbox, persisted read state and portfolio event notifications remain open. |

The isolated normal-server rerun passed steps 1–27, including a genuine Kalshi link, native identifiers for all four venues, manual holdings and research using synthetic financial entries against a genuine Hyperliquid quote, and approved account pause/resume. A separate run passed both four-venue bundle journeys, with USD reporting of 2032.34726788 for the portfolio-based bundle and 399.9188 for the independent bundle. Both saved bundles matched their previews.

## Holdings-first reads

For every canonical holding in accounting detail and current tracking valuation, `trackedPerformance.scope` is `selected_tracked_inventory`. The block reports the remaining execution notional, acquisition fees where known, fee-inclusive basis, average execution price, and gross and net realized and unrealized metrics. Returns are ratios. This block describes the selected operations on that instrument and account. Use the existing cash, portfolio value and performance coverage fields for whole-portfolio cards. Missing cash history does not prevent holding valuation or gross position performance. Unknown fees leave net metrics unavailable, and an opening position's declared basis alone does not establish its gross execution notional.

Native performance history exposes `trackedHoldings` and opening/ending `trackedAttribution`. Converted performance and current valuation expose reporting-currency known subtotals separately from account NAV and return metrics. Realized values in the tracked snapshots accumulate since the first selected event. Exit-fill research distinguishes the released execution cost from the fee-inclusive basis, the position size immediately before exit from the exit quantity, and gross realized gain from the existing net realized field.

Reviewed Risk includes identified and internally consistent tracked positions in top-of-book liquidity and conditional payouts. Quantity conflicts exclude affected positions. Bounds after execution cost and fee-inclusive basis are separately qualified. Cash-inclusive Risk retains complete-inventory and cash-coverage requirements. Scenario actual-mode baselines can preserve consistent tracked holdings and their mark and performance snapshot with actual cash unavailable.

Manual record preview and confirm are available at `POST /accounting/manual-records/preview` and `/confirm` under the portfolio. Preview returns the normalized proposal and canonical before/after cash and holdings. Confirmation supplies the same payload and the preview revision. It rejects intervening financial changes in the account and returns the existing receipt when an identical confirmed client request is retried.

Manual opening positions accept `openingAcquisitionNotional` and `openingAcquisitionFees` independently. `amount` is still the optional fee-inclusive basis. The API validates a supplied total against declared components, and never derives a missing gross acquisition notional from the total.

Current tracking valuation also includes `reporting.trackedHoldings`, a reporting-currency conversion of eligible marked open positions. Its `completeValue` is scoped to selected tracked holdings. Only the outer `reporting.completeValue` describes a supported complete portfolio value. Market observations retain their quote qualification.

## Remaining integration work against the current frontend

- Paper Portfolio creation, isolated virtual funding and management, and revision-bound Scenario-to-Paper preview and confirmation.
- Jupiter and Hyperliquid share-link coverage, full event choice expansion, and uniform provider-backed discovery filters and continuation.
- Remaining supported manual record families, source and portfolio lifecycle actions, and complete history read models.
- Advanced research dimensions and holding-period methodology, reviewed event relationships, and richer Scenario and Replay interoperability.
- Persisted notification and operational workflows, mode-by-mode parity, and integrated acceptance for the outstanding capabilities.
