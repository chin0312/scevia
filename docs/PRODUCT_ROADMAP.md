# Post-deployment product roadmap

[Issue #2](https://github.com/chin0312/scevia/issues/2) remains the acceptance record for Phases 0–11. The public read-only demo is reachable. Secure self-service access to private portfolios has separate Phase 11 requirements. PR #1 is merged. PR #14 remains open as an onboarding reference. PR #15 merged and deployed. PR #22 merged the deployment evidence. PR #16 (Scenario Lab) merged as `0dc72c2` and was deployed to the public demo on 2026-12-10 after production acceptance. PR #25 (CoinGecko benchmarks) merged as `a98083b` and was deployed with benchmarks enabled on 2026-12-10. PR #24 (onboarding) continues independently. Issues #18, #19 and #21 are closed. Issue #20 stays open for the shared proxy rate limit and continued production observation.

[Follow-up issue #17](https://github.com/chin0312/scevia/issues/17) tracks the work below.

## P0 · Core product and activation

- [x] Complete Scenario Lab in PR #16. Released 2026-12-10 (`0dc72c2`). Portfolio and independent Build, Analyze and Compare, frozen references, the research example with three variants, Replay and read-only public provisioning passed production acceptance at desktop and mobile widths.
- [x] Ship hosted performance in PR #15 and record rollout in PR #22.
- [x] Complete integrated financial and hosted acceptance, including Issues #18, #19 and #21. Issue #20 remains open for the shared proxy rate limit and continued production observation.
- [ ] Start onboarding in a separate PR (unblocked by the Scenario Lab release; can run in parallel with benchmarking). Review PR #14 for reusable work. Let users research examples or start from scratch before connecting a portfolio. Make Sample optional. Give Overview, Analytics and Risk actionable empty states. Keep Sample records separate from personal portfolios.
- [ ] Complete authorized read-only personal portfolio connections and reconciliation. Support connected, manual, imported and Paper portfolios. Treat CSV and manual records as first-class sources. Preserve provider permissions, owner isolation and the data lifecycle.

## P1 · Improve the existing analysis

- [x] Searchable optional CoinGecko benchmarks: PR #25 merged as `a98083b` and released to the public demo on 2026-12-10 with hosted activation confirmed by the maintainer (see `backend/docs/BENCHMARKS.md`, Production acceptance). Original scope: in Analytics Performance, with no default selection. Support multiple assets, aligned dates and scope, flow-adjusted portfolio returns, and valid excess return, volatility and drawdown. Verify asset identity, coverage, total-return methodology, tokenized RWA distinctions, permissions, plan entitlements, attribution and cost. Use bounded cached acquisition. Consider competition eligibility and deadlines separately from the product decision.
- [ ] Keep the experience USD-centric. Preserve native funding constraints, qualified FX and historical accounting. Keep native balances and reporting preferences in Portfolio Accounts or Settings where appropriate.
- [ ] Audit trading costs and capital efficiency before extending analysis. PR #26 adds actual fees per episode and in total, gross versus net realized, entries and exits, holding periods and return on cost; turnover, liquidity and slippage remain open. Prioritize gross and net returns, actual fees, entries and exits, holding periods, turnover and liquidity. Historical slippage requires eligible contemporaneous execution reference evidence.

## P2 · Research

- [ ] Assess portfolio-relevant event context across crypto, equities and RWA, economics, sports, politics, climate and other material categories. Verify permissions, coverage, quality and operating cost. Use Event, Market and Position details for viable contextual research. CoinGecko is one candidate source. Defer where coverage cannot support a useful product.

## Phase 11 · Secure release

- [ ] Verify production authentication, owner isolation, provider authorization, data lifecycle, monitoring, fair use, cost controls, privacy-conscious analytics, internal administration, feedback and support, backups and recovery.
- [ ] Progress from internal QA through private alpha, feedback and remediation, free public beta, and PMF validation. Measure activation and retention before monetization.

## Outside the current scope

A separate Opportunity Cost module duplicates Benchmarking. Generic wallet intelligence, net-worth management, trading execution, custody, AI forecasting and tax reporting are out of scope. Routine stablecoin risk dashboards, market regimes and factor models are deferred. Revisit collateral P&L only when materiality is demonstrated. Underlying research belongs in existing contextual detail, without a standalone crypto-only module.

## Competitive parity and portfolio quality

Audit actual frontend workflows and backend evidence before expanding scope. Use PredictFolio, Polymarket Analytics, Polydata and PolyHelper to investigate prediction-market trader workflows, Portfolio Visualizer for investment analysis, and getquin and Delta for everyday tracking. Record verified observations, source links, user value, dependencies and acceptance criteria. Classify candidates as verified, needing refinement, supported but not exposed, requiring implementation, or outside scope. Competitor presence alone does not establish demand.

Three capability levels guide priority. Advanced concepts don't come before complete Level 1 workflows.

1. **Level 1 · Market expectations.** Reconcile value and P&L, open and closed positions, execution history, fees, trading volume, distinct markets, win/loss statistics and category/platform results. Distinguish outcome wins, profitable exit fills and profitable closed position episodes. Include verified held-to-settlement results and exclude transfers and duplicate records from volume.
2. **Level 2 · Professional analytics.** Searchable external benchmarks, return and drawdown statistics, trade cohorts, entry/exit performance and trading cost analysis. Improve existing reporting, flow-adjusted returns, benchmarks, attribution, cohorts, calibration, trading costs and capital efficiency. Prefer meaningful covered populations to more charts.
3. **Level 3 · Scevia differentiation.** Build cross-venue consolidation, event overlap and joint risk, independent research, scenario simulation and historical replay on trustworthy portfolio fundamentals.

Core trading statistics (volume, markets traded, active and closed positions, gross and net results, fees, profitable and losing positions, average gain and loss, profit factor, return on cost, holding period, frequency, turnover) belong in existing Overview and Analytics surfaces, with every denominator defined and partial exits counted within one position episode. No separate Trader Intelligence page.

Evaluate a Daily P&L Calendar within Analytics. Define the timezone and distinguish realized P&L from net P&L. Choose realized-only if valuation and flow evidence cannot support net P&L. Missing days stay missing. Use existing Position details for execution markers, position lifecycle and remaining basis, entry/exit prices, fees, holding period, settlement and qualified risk. Reference observations are distinct from executions, and slippage requires contemporaneous evidence. Apply the product quality standard globally to Overview, Analytics, Risk, Records, Position details, Replay and shared controls.

After PR #16 merges, Benchmarking may proceed alongside Onboarding if dependencies and file ownership are independent. Evaluate later benchmarking extensions for aligned owner-selected portfolios or accounts, such as venue versus combined or Actual versus Paper. Reuse Analytics Performance, with comparable coverage and normalization. Public trader rankings, copy trading and whale tracking remain out of scope.

PR #26 (in review, not merged or deployed) completes the Level 1 workflows within the existing modules. It adds:

- **Overview:** closed positions as episodes, with search, filters and server pagination, and Position DeepDive (lifecycle, episode-scoped transactions, and executions on the reference history).
- **Analytics → Trading:** a compact statistics card, with execution activity classed by evidence, episode statistics, and settlement outcomes kept separate.
- **Daily realized P&L calendar** (UTC).

See the [competitive review](research/COMPETITIVE_PARITY.md) and [PORTFOLIO_INTELLIGENCE.md](PORTFOLIO_INTELLIGENCE.md).

Still open:
- Day win %.
- A closed-position export.
- Turnover against a complete time-aligned denominator.
- Historical slippage, which needs contemporaneous execution references.

MFE/MAE remains out of scope.
