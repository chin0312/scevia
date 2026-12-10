# Competitive parity and portfolio quality

Baseline main a98083b. PR #24 at ba73653 owns account identification, initial synchronization, resumable backfill and portfolio entry. This work uses populated portfolio reads. End-to-end connection acceptance depends on merging #24.

## Primary evidence and implementation matrix

A means satisfactory, B needs refinement, C has backend evidence with incomplete frontend exposure, D requires backend work, E is outside scope. Scevia classifications are audit judgments.

| Source | Observed workflow and user need | Scevia status and priority |
|---|---|---|
| [PredictFolio dashboard](https://predictfolio.com/) | Public profiles show value, positions, volume and P&L together for quick orientation. | B for own-account holdings, D for authoritative execution volume. E for rankings. |
| [Polydata changelog](https://www.polydata.org/changelog) | Full-history closed-position scanning and explicit net fee availability support reconciliation. | C, P0. Tracking exposes flat inventory and position detail exposes scoped executions. D for episode statistics. |
| [PolyHelper walkthrough](https://polyhelper.io/) | Profile metrics show profit factor and a P&L calendar supports daily review. The walkthrough leaves accounting definitions unspecified. | D, P0 for eligible episode statistics. Calendar is P1 and deferred pending daily realized postings and coverage. |
| [Delta transaction help](https://support.delta.app/en/articles/4590298-what-do-all-the-numbers-in-the-transactions-tab-mean) and [connection guidance](https://support.delta.app/en/articles/5765798-broker-account-connections) | Asset-level transaction metrics and explicit connection-history limits help explain totals. | C, P0. Reuse authoritative position-detail and server-paged Records. Sync ownership stays in #24. |
| [getquin FAQ](https://www.getquin.com/portfolio-tracker/) | Supported broker and manual imports, asset details and composition support routine monitoring. | A for composition. B for closed position inspection. Fund look-through is outside scope. |
| [Polymarket Analytics public trader table](https://polymarketanalytics.com/traders) and [Falcon endpoint index](https://api.polymarketanalytics.com/quickstart) | Profiles show P&L and win percentage. The endpoint index distinguishes realized P&L time series from the leaderboard. | B for clear result labels. D for daily eligible realized series. E for rankings and copy trading. |
| [Portfolio Visualizer sample backtest](https://api.portfoliovisualizer.com/backtest-portfolio) | Sample allocations run against an explicit benchmark and report drawdowns on a common window, with the data-constrained start identified. | A for existing Performance and qualified CoinGecko comparison. No expansion here. |
| [ETF Research Center sample overlap](https://backup.etfrc.com/funds/overlap.php) | Shows overlap by weight, count of common holdings, and exposure differences. | A for weighted portfolio overlap in Risk. Fund-level holdings and cross-asset ETF look-through are E. |
| [Becker microstructure paper](https://www.jbecker.dev/research/prediction-market-microstructure) | Execution role and price are distinct analytical questions. | A/B for personal entry/exit cohorts, recorded liquidity role and settlement calibration. E for market-wide inferences from an owner ledger. |

## Product audit and scope

- Overview valuation uses qualified tracking evidence; Performance uses historical reconstruction. Current holdings and closed inventory are separate from lifecycle episodes. Prioritize inspecting closed inventory even when P&L is incomplete.
- Accounts, Records and source coverage already hold account/instrument identity, inclusion decisions and provenance. Retain server paging and the revision-bound manual/CSV workflows. PR #24 owns acquisitions and empty-state recovery.
- Existing Analytics performance, CoinGecko benchmarks, allocation and attribution preserve selected scopes. The trade research route groups posted sells. Resolved research and calibration use settlement evidence. Neither fill counts nor instrument counts identify episodes.
- Risk exposes reviewed settlement and overlap. Position detail uses canonical accounting and classification, and market resolution alone cannot establish account payout.
- Scenario Lab and Historical Replay remain independent of Actual accounting. Shared drawer, table and status components apply to the populated portfolio experience.

## Deferred definitions and dependencies

Verified execution volume needs posted buy/sell notionals, excluding duplicate records and non-executions. Native amounts stay separate and qualified reporting FX belongs at execution time. An episode starts with a known opening and ends at the next authoritative flat transition per account and instrument. Partial exits contribute to that episode, and reopening starts another. Unknown openings cannot establish duration or return. Profit factor requires positive eligible results divided by absolute eligible losses and is omitted with no eligible losses. Daily realized P&L needs eligible posted results, an explicit timezone and fee, settlement and FX rules. Daily equity change can include external flows. Turnover requires a complete time-aligned denominator. No new provider, World API or secure-release work is included.

## Implemented and verified on the sanitized Sample

- Overview keeps closed inventory visible without net P&L and opens the existing ledger table at the captured cutoff for the selected account and instrument. The sanitized Sample reconciled to $4,045.68 and 33 open holdings, with 13 flat positions.
- The six-month read reported 58 posted buys and 38 posted sells. Counts per asset (buys / sells) were JUPUSD 11 / 4, USD 24 / 21, and USDC 23 / 13. The 38 sells reconciled to the posted exit-fill count across the full page range. None of these Sample records had an explicit verified execution notional. The UI suppressed both volume amounts and reported exclusions.
- The browser opened the closed ledger at 1920, 1440, 1024, 768 and 390 pixels. The same run visited Records, Trade Results and Risk against the PostgreSQL staging copy. This establishes the Sample experience and does not establish live provider coverage.
- Initial workspace request shape is preserved. The analysis response gains a compact breakdown by asset computed from ledger replay already performed by Trade Results. A position ledger request is made when the user opens a detail. Production latency was not measured.
