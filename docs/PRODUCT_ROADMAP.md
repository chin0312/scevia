# Post-deployment product roadmap

[Issue #2](https://github.com/chin0312/scevia/issues/2) remains the acceptance record for Phases 0–11. The public read-only demo is reachable. Secure self-service access to private portfolios has separate Phase 11 requirements. PR #1 is merged. PR #14 remains open as an onboarding reference. PR #15 tracks hosted performance and PR #16 tracks Scenario Lab.

[Follow-up issue #17](https://github.com/chin0312/scevia/issues/17) tracks the work below.

## P0 · Core product and activation

- [ ] Complete Scenario Lab in PR #16. Validate portfolio and independent Build, Analyze and Compare, frozen references, saved drafts, and read-only public example provisioning.
- [ ] Complete hosted performance in PR #15. Compare equivalent browser workloads and verify progressive loading, request reuse, refresh, resource usage and financial parity.
- [ ] Start onboarding in a separate PR after Scenario Lab acceptance. Review PR #14 for reusable work. Let users research examples or start from scratch before connecting a portfolio. Make Sample optional. Give Overview, Analytics and Risk actionable empty states. Keep Sample records separate from personal portfolios.
- [ ] Complete authorized read-only personal portfolio connections and reconciliation. Support connected, manual, imported and Paper portfolios. Treat CSV and manual records as first-class sources. Preserve provider permissions, owner isolation and the data lifecycle.

## P1 · Improve the existing analysis

- [ ] Design searchable optional CoinGecko benchmarks in Analytics Performance, with no default selection. Support multiple assets, aligned dates and scope, flow-adjusted portfolio returns, and valid excess return, volatility and drawdown. Verify asset identity, coverage, total-return methodology, tokenized RWA distinctions, permissions, plan entitlements, attribution and cost. Use bounded cached acquisition. Consider competition eligibility and deadlines separately from the product decision.
- [ ] Keep the experience USD-centric. Preserve native funding constraints, qualified FX and historical accounting. Keep native balances and reporting preferences in Portfolio Accounts or Settings where appropriate.
- [ ] Audit trading costs and capital efficiency before extending analysis. Prioritize gross and net returns, actual fees, entries and exits, holding periods, turnover and liquidity. Historical slippage requires eligible contemporaneous execution reference evidence.

## P2 · Research

- [ ] Assess portfolio-relevant event context across crypto, equities and RWA, economics, sports, politics, climate and other material categories. Verify permissions, coverage, quality and operating cost. Use Event, Market and Position details for viable contextual research. CoinGecko is one candidate source. Defer where coverage cannot support a useful product.

## Phase 11 · Secure release

- [ ] Verify production authentication, owner isolation, provider authorization, data lifecycle, monitoring, fair use, cost controls, privacy-conscious analytics, internal administration, feedback and support, backups and recovery.
- [ ] Progress from internal QA through private alpha, feedback and remediation, free public beta, and PMF validation. Measure activation and retention before monetization.

## Outside the current scope

A separate Opportunity Cost module duplicates Benchmarking. Generic wallet intelligence, net-worth management, trading execution, custody, AI forecasting and tax reporting are out of scope. Routine stablecoin risk dashboards, market regimes and factor models are deferred. Revisit collateral P&L only when materiality is demonstrated. Underlying research belongs in existing contextual detail, without a standalone crypto-only module.
