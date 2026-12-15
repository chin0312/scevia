# Competitive parity and portfolio quality

Baseline: main `f327fce`. PR #24 owns account identification, initial synchronization, resumable backfill and portfolio entry. This work reads portfolios that are already populated. End-to-end connection acceptance depends on merging PR #24.

Sources were checked on 2026-12-11. Product claims come from each vendor's own pages unless the source is labelled as a third party. A feature is listed only when a source describes it. Classifications are Scevia's audit judgments, not vendor statements.

**Classification**
- **A**: Scevia has it at a satisfactory level.
- **B**: Scevia has it, but it needs refinement.
- **C**: The backend has the evidence, but the frontend exposure is incomplete.
- **D**: Requires backend work.
- **E**: Outside Scevia's scope. This covers trading, social features, rankings, copy trading, signals, AI coaching, tax, journals, and market-wide inference.

**Priority**
- **P0**: Required for this PR.
- **P1**: Refinement in this PR where the evidence allows it.
- **P2**: Later.

The status column shows the state after this PR. Where something changed, the state before is shown as "was …".

## Prediction-market trackers

| Product and source | Verified feature | User value | Scevia status after this PR | Dependency | Priority |
|---|---|---|---|---|---|
| [PredictFolio](https://predictfolio.com/) | Wallet positions, P&L, trade history and performance metrics. Public profiles show volume. | Orientation across positions and results | **A** for own-account positions and results. **A** for execution volume, evidence-classed, with quantity × price only for verified binary contracts and no zero when amounts are unknown (was D). **E** for public profiles and rankings. | Ledger replay, execution evidence | P0 |
| [Polymarket Analytics](https://polymarketanalytics.com/portfolio) ([endpoint index](https://api.polymarketanalytics.com/quickstart)) | Combines several wallets into one portfolio view. Separates a realized P&L time series from leaderboards. | One view across wallets, with realized results over time | **A** for a multi-account portfolio. **A** for the daily realized calendar (was D). **E** for the leaderboard and copy trading. | Ledger, UTC day postings | P0/P1 |
| [Polydata changelog](https://www.polydata.org/changelog) | Scans the full history of closed positions and shows net fee availability explicitly. | Reconcile every closed position | **A**: closed positions are episodes from the full ledger, and an unknown fee excludes the result with a stated reason (was C). | Episode model | P0 |
| [PolyHelper](https://polyhelper.io/) | Profile metrics include profit factor. A P&L calendar supports daily review. Accounting definitions are not published. | A quick read on edge, and a daily rhythm | **A**: profit factor, the calendar bounded by the period, and day-level statistics, each with a published definition and exclusions (was D). | Episode statistics, daily realized | P0 |
| [Polynyx](https://polynyx.com/) ([smart money](https://polynyx.com/polymarket-smart-money)) | Tracks several wallets as one portfolio across Polymarket, Kalshi and Jupiter. Also offers a smart-money tape, a leaderboard, copy trading and model picks. | Cross-venue consolidation | **A** for a cross-venue portfolio. **E** for the smart-money tape, model picks and copy trading. | None | — |
| [Polyinit](https://polyinit.com/) ([builders](https://polyinit.com/builders)) | Market browser, bots, leaderboard, copy trading and builder analytics. | Market discovery and automation | **E**: execution, bots, copy trading and leaderboards are outside a read-only portfolio product. | — | — |
| [OrcaLayer](https://orcalayer.com/) ([FAQ](https://orcalayer.com/faq), [PredAtlas listing](https://predatlas.com/tool/orcalayer), third party) | Realized FIFO P&L, and per-market trade history for a wallet. Adjusts win rates for linked multi-outcome (NegRisk) markets so one win counts once. Split and merge cash is allocated across the linked outcomes. | Win rates that don't double-count linked outcomes | **A** for the principle: a complete-set split or merge is a conversion, never an execution, and its result is counted once (`complete_set_conversion`). **E** for whale tracking and AI coaching. | Ledger conversion legs | P0 |
| [PredictBoox](https://predictboox.com/) | Kalshi and Polymarket positions and fills in one dashboard, with realized and unrealized P&L per position, win rate, ROI and exportable history. Journal notes and tax workflows are paid features. | One dashboard for active traders | **A** for positions, realized results per closed position, win rate and return on cost. **A** for exports: the whole filtered closed-position scope as CSV, bounded and labelled for the Sample (was B). **E** for journal notes and tax. | Episodes | P0 |

## General portfolio trackers

| Product and source | Verified feature | User value | Scevia status after this PR | Dependency | Priority |
|---|---|---|---|---|---|
| [getquin](https://www.getquin.com/portfolio-tracker/) | Supported broker and manual imports, asset detail and portfolio composition. | Routine monitoring | **A** for composition and manual records. **A** for closed-position inspection (was B). **E** for fund look-through. | — | — |
| [Delta: transactions](https://support.delta.app/en/articles/4590298-what-do-all-the-numbers-in-the-transactions-tab-mean) and [connections](https://support.delta.app/en/articles/5765798-broker-account-connections) | Transaction metrics per asset, with stated limits on connection history. | Explains where a total comes from | **A**: the position transactions are server-paged, scoped to the episode by ledger event identity (never by time), and mark excluded and unassociated records. History coverage is stated on each statistic. Connection limits stay with PR #24. | Records, PR #24 | P0 |

## Professional analysis

| Product and source | Verified feature | User value | Scevia status after this PR | Dependency | Priority |
|---|---|---|---|---|---|
| [Portfolio Visualizer](https://api.portfoliovisualizer.com/backtest-portfolio) | Backtests against an explicit benchmark, with drawdowns on a common window and the data-limited start identified. | A fair comparison | **A**: Performance plus the qualified CoinGecko comparison (PR #25). No change here. | — | — |
| [ETF Research Center](https://backup.etfrc.com/funds/overlap.php) | Overlap by weight and by common holdings. | Avoid hidden concentration | **A**: weighted overlap in Risk. **E** for fund holdings. | — | — |

## Trading journals

| Product and source | Verified feature | User value | Scevia status after this PR | Dependency | Priority |
|---|---|---|---|---|---|
| [TradesViz](https://www.tradesviz.com/blog/charts-statistics-reference/) | About 100 overall statistics, including profit factor, expectancy, consecutive wins and fee breakdowns. A daily/weekly/monthly P&L calendar. Executions plotted on trade charts. MFE/MAE. | Diagnose execution quality | **A** for core statistics, a compact table, and a daily calendar whose drill-down lists the day's actual postings. **A** for executions drawn at their recorded time and price on stored reference history, also in the read-only demo (was B: the demo could not read history). **B** for fee breakdowns: per episode, per settlement asset and per execution asset, with platform and account through the scope filters; no single cross-tab. Consecutive wins: P2. **E** for MFE/MAE (it needs intraperiod price extremes per position, which reference history cannot supply reliably) and for the economic-events overlay. | Episodes, reference history | P0 |
| [TradeZella](https://help.tradezella.com/en/articles/7118437-understanding-dashboard-widgets-and-stats) | Net P&L of closed trades, trade win %, day win %, average win/loss, expectancy and profit factor. A colour-coded calendar (green/red/grey). A composite "Zella Score". | A compact daily review | **A** for net realized, win rate, averages, expectancy, profit factor and the calendar. The calendar also separates days with activity but nothing realized, and incomplete days. **A** for day win %, profitable/losing/break-even days and best/worst day over complete realized days (was P2). **E** for a composite score (no published, defensible formula). | Episodes, daily realized | P0 |
| [TraderSync](https://www.stockbrokers.com/review/tools/tradersync) (third-party review) | 40+ reports (win rate, profit factor, expectancy, MAE/MFE, time-of-day), a P&L calendar, and trade replay and simulation. | Pattern finding | **A** for statistics and the calendar. **B**: time-of-day and holding cohorts live in Trading research. **E** for replay simulation, What-If execution and AI. | — | P1 |

## Research reference

| Source | Relevance | Status |
|---|---|---|
| [Becker, prediction-market microstructure](https://www.jbecker.dev/research/prediction-market-microstructure) | Execution role and price are separate analytical questions. | **A/B** for personal entry/exit cohorts, the recorded maker/taker role and settlement calibration. **E** for market-wide inferences from an owner ledger. |

## What this PR adds (four modules, no new module)

- **Overview → Closed positions.** Closed positions are episodes. An episode runs from zero to positive inventory and back to zero, per venue + account + settlement asset + instrument. Search, status, result and sort are served by the backend with server pagination. Each row opens Position DeepDive, which shows:
  - the lifecycle;
  - episode-scoped transactions with pagination;
  - executions on the market's reference history at their recorded time and price;
  - exposure and settlement.
- **Analytics → Trading.** A compact statistics card: four tiles plus one table. It keeps three populations apart:
  - execution activity;
  - closed episodes;
  - settlement outcomes.

  The card is followed by the daily realized P&L calendar (UTC days, labelled *realized*), and then the existing Trading research.
- **Trading research** no longer repeats execution counts, which now come from one authoritative activity read.
- **Risk** groups by canonical event identity, with canonical event titles and standalone markets counted apart, so every section's counts and titles agree (was B: grouped by settlement asset and market).
- Scenario Lab is unchanged. Hypothetical scenario positions never feed any of these figures.

Definitions, exclusions and reconciliation are in [PORTFOLIO_INTELLIGENCE.md](../PORTFOLIO_INTELLIGENCE.md).

## Deliberately excluded

- Social trading, leaderboards, copy trading, smart-money tapes, trade execution, bots and signals.
- AI coaching and composite scores.
- Tax workflows and journal notes.
- MFE/MAE, slippage, turnover (no time-aligned denominator), factor models, Sharpe/Sortino extensions, VaR, Monte Carlo and opportunity cost.
- Market-wide whale inference.

These are either outside a read-only personal portfolio product, or the evidence cannot support them honestly.

## Earlier Sample audit (before this PR, for the record)

Before episodes existed, the six-month read reported 58 posted buys and 38 posted sells. Per asset:

- JUPUSD: 11 buys / 4 sells
- USD: 24 buys / 21 sells
- USDC: 23 buys / 13 sells

Volume was suppressed because no Sample record carried a verified notional. This PR classifies each execution amount by evidence instead. Sample executions are reported as *hypothetical*, and every figure that includes them is labelled that way. The current audit figures are in PORTFOLIO_INTELLIGENCE.md.

## Information hierarchy review

Reviewed public interfaces, demos and vendor documentation on 2026-12-13. Private workspaces were outside the review.

| Reference | What the public evidence shows | Application in Scevia |
|---|---|---|
| [getquin tracker](https://www.getquin.com/portfolio-tracker/) and [Delta transaction metrics](https://support.delta.app/en/articles/4590298-what-do-all-the-numbers-in-the-transactions-tab-mean) | getquin presents value and portfolio allocation as monitoring surfaces. Delta documents acquisition and value metrics inside the asset's Transactions tab. | Lead with allocation and the active measure. Keep acquisition, denomination and transactions in the holding drawer. |
| [Portfolio Visualizer](https://portfoliovisualizer.com/backtest-portfolio) and [ETF Research Center](https://rrii.etfrc.com/portfolios/builder.php) | Portfolio Visualizer separates benchmarked performance from drawdowns and asset decomposition. ETF Research Center puts overlap, component holdings and backtest results in portfolio-specific comparison reports. | Keep Return and its benchmark together. Place contribution analysis and overlap after the main results. |
| [PredictFolio](https://predictfolio.com/), [Polymarket Analytics](https://polymarketanalytics.com/portfolio), [Polydata](https://www.polydata.pro/), [PolyHelper](https://polyhelper.io/) and [Polynyx](https://api.polynyx.com/portfolio) | Public wallet examples and product pages lead with P&L and positions, then surface transaction history, category breakdown or comparative activity. PolyHelper demonstrates a day-by-day P&L calendar. The public descriptions use different performance denominators. | Use position outcomes as the Trading Performance headline, put Daily realized P&L next and keep record-level context in drill-downs. Name the population beside each win rate. |
| [TradeZella](https://www.tradezella.com/trading-journal), [TradesViz](https://www.tradesviz.com/blog/charts-statistics-reference/) and [TraderSync](https://tradersync.com/) | Vendor demos and help group the daily calendar and trade log as routine review surfaces. Detailed statistics and research use separate reports or filters. | Keep daily review visible and make Detailed trading statistics, Closed positions and advanced research expandable within Analytics. |

Scevia keeps portfolio performance first, explains its composition and drivers next, and makes advanced research optional. Risk leads with current exposure, then concentration, overlap, resolution timing and settlement. Coverage belongs beside a figure when it changes the figure's meaning.


For the selective rewind, [TradesViz](https://www.tradesviz.com/pnl-calendar/) and [TradeZella](https://www.tradezella.com/trading-journal) support keeping calendar navigation and performance statistics discoverable. [Portfolio Visualizer](https://portfoliovisualizer.com/backtest-portfolio) and [getquin](https://www.getquin.com/portfolio-tracker) support keeping return, benchmarks and drawdowns together. [PredictFolio](https://predictfolio.com/) and [Polydata](https://www.polydata.org/changelog) reinforce direct access to positions and trade history. Scevia preserves those existing workflows within its current reports and retains the distinction between realized money and time-weighted return.
