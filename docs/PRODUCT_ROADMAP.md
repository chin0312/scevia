# Product roadmap

Status verified on 2026-12-11 against `main` at `f327fce` (PR #27), open pull requests and the public deployment.

This is the detailed roadmap: sequencing, dependencies and acceptance criteria. It does not replace the other sources:

| Source | Role |
| --- | --- |
| `PRODUCT.md` | Durable product direction and constraints |
| `AGENTS.md` | Engineering rules and Git workflow |
| [Issue #2](https://github.com/chin0312/scevia/issues/2) | Master Phase 0–11 acceptance record |
| [Issue #17](https://github.com/chin0312/scevia/issues/17) | Concise active post-deployment tracker |
| This file | Current roadmap, sequence, dependencies and acceptance |
| `docs/DEVELOPMENT.md` | Technical implementation guidance |
| Provider, methodology and acceptance documents (`backend/docs/*`, `docs/METHODOLOGY.md`) | Detailed evidence |

Status words are used narrowly. **Implemented**: code exists. **Merged**: on `main`. **Deployed**: running on the public read-only demo. **Locally verified**: accepted on a local or disposable copy with real provider data. **Provider acceptance pending**, **hosted authorization pending** and **secure external release pending** are separate gates. A public read-only demo does not satisfy any of them for private portfolios.

## Released foundations

Everything in this section is merged. Items marked deployed run on the [public read-only demo](https://scevia-production.up.railway.app/) (`hosted_demo`, `public_demo`, sanitized Sample valued at its authorized capture, every write refused, no provider acquisition and no continuous tracking configured).

| Foundation | Evidence | State |
| --- | --- | --- |
| Core accounting and canonical data architecture | PR #3 (Phase 1), PR #5 (ledger, reconciliation, CSV), PR #6 (analytics and event risk), PR #7 (scenario engine) | Merged 2026-11-25/26 |
| Multi-platform portfolio foundation | PR #4 (Polymarket, restricted), PR #8 (Kalshi and cross-platform contracts), PR #9 (continuous tracking foundation), PR #11 (real-data acquisition and validation), PR #12 (Sample live readiness), PR #13 (backend capabilities and hosted readiness) | Merged; four venues (Polymarket, Kalshi, Jupiter, Hyperliquid) in the Sample |
| Integrated frontend and backend | PR #1 merged 2026-12-08 as `e3a5b3d` (formal Phase 10 integration of the frontend with the authoritative backend) | Merged and deployed |
| Hosted public read-only MVP | `backend/docs/DEPLOYMENT_READINESS.md` (public read-only demo, recovery and rollout) | Deployed |
| Hosted performance | PR #15 `c02acbd`, rollout recorded in PR #22 (`backend/docs/PERFORMANCE.md`) | Deployed 2026-12-10 SGT |
| Scenario Lab and independent research | PR #16 `0dc72c2`, release record PR #23 (46-market Sample, 97 trades, 32/32 holdings priced, research example with nine markets across four venues) | Deployed 2026-12-10 |
| Historical Replay | Engine PR #10 (`8e174df`); integrated in PR #1; public evaluation in PR #16 (saves refused, Issue #21 closed) | Deployed (evaluation only) |
| Optional searchable CoinGecko benchmarking | PR #25 `a98083b`, deployment `0e01d350` at 17:36 UTC; acceptance recorded in PR #27 (`backend/docs/BENCHMARKS.md`, Production acceptance) | Deployed 2026-12-10 with hosted activation confirmed by the maintainer |

Issues #18, #19 and #21 are closed. [Issue #20](https://github.com/chin0312/scevia/issues/20) stays open for per-client rate limiting behind the shared proxy and continued production observation.

Known limits of the released scope: benchmarking covers the whole portfolio and price return only, and EUR or GBP comparisons need an opening FX reference that the current Sample lacks. If the CoinGecko key is the hackathon key, its access ends on 31 Dec 2026 and `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED` must be turned off before then unless a paid plan replaces it.

## Open pull requests

| PR | Scope | State on 2026-12-11 |
| --- | --- | --- |
| [#24](https://github.com/chin0312/scevia/pull/24) | Native onboarding, account connection and automatic portfolio tracking | Open, HEAD `6976f09` (merged with `f327fce`). Backend 377, web 453 and Playwright 182 passed locally; the GitHub `check` job for this HEAD has not completed. Final capability enforcement and merge acceptance pending. Not deployed. |
| [#26](https://github.com/chin0312/scevia/pull/26) | Initial competitive feature parity (execution history and closed-position inspection) | Draft, HEAD `e71af55`, CI passed. Not merged or deployed. |
| [#14](https://github.com/chin0312/scevia/pull/14) | Earlier onboarding and research entry | Draft, conflicting. Historical reference only. Close only after its replacement (#24) is accepted and the maintainer approves. |

## Development sequence

1. **Released foundations** (above).
2. **P0 · Native Onboarding & Personal Portfolio Connectivity.** Finish and merge PR #24, then provider acceptance one venue at a time.
3. **P1 · Competitive Feature Parity & Portfolio Quality.** The current active implementation workstream (PR #26 first).
4. **P2 · Contextual Research & Data Coverage.** After P1. Bounded provider feasibility and permission review (P2A, P2B) may run in parallel with P1 when it is independent and useful; product implementation priority stays with P1.
5. **Owner-selected portfolio and account comparison.** After core portfolio statistics are trustworthy.
6. **Phase 11 · Secure Release Readiness.** Preparation may overlap any earlier stage; it gates every external private portfolio.
7. **Private Alpha**, then **Free Public Beta & PMF Validation**.

## P0 · Native Onboarding & Personal Portfolio Connectivity

Accepted product direction (`PRODUCT.md`, `docs/ONBOARDING.md` in PR #24):

- Account-first onboarding. *Add account* is the one primary action, and the first portfolio is created when the first account is confirmed.
- Automatic tracking first, CSV second, manual entry third.
- Sample is optional and labelled. Scenario Lab and Historical Replay work without a portfolio.
- Platform-specific account identification, verified again at registration and fail-closed. A public address is an identifier, never proof of ownership; keys, seeds and signatures are never requested.
- Reliable synchronization and historical backfill, with readiness taken from stream checkpoints, leases, enrollment and valuation, never from a record count.
- Authoritative financial reconciliation through the backend replay.
- Real market tracking for every eligible position, whatever its source. Account synchronization is not market tracking: only connected accounts discover later activity; CSV and manual records are declared snapshots.

**PR #24 status.** Implemented and locally verified; open. One backend acquisition policy (`providers/acquisition.ts`) decides what the client offers and is enforced at lookup, registration, interactive sync and background enrollment. Only Jupiter is accepted. Local evaluation is development-only and ignored in hosted and public-demo environments. CSV and manual market tracking were verified on real Kalshi catalog markets (reimport deduplication, automatic watches, mark refresh, tracking after restart).

**Verified Jupiter acquisition scope** (local, disposable database copy, the developer's own wallet; not hosted):

- 277 distinct finalized fills (2026-08-19 → 2026-12-06) and 71 settlements, with zero replay discrepancies. A repeat read stored 0 new records and 0 duplicates.
- Basis and realized P&L known for 163 of 163 positions.
- Current-position coverage is partial (registered forecast mints only).
- Cash is unknown, because the venue does not provide it. It is never shown as zero.
- One residual position (on a market recorded as resolved, without a resolution or payout record) stays open and unvalued until eligible evidence exists. It is never closed or paid out by assumption.

Successful local acceptance is not hosted release readiness. Hosted environments enroll no accounts, and the public demo refuses every sync and mutation.

**Remaining provider dependencies.** Unaccepted providers stay gated.

- [ ] Merge PR #24 after its final capability enforcement and merge acceptance (including a completed GitHub `check` run on the final HEAD).
- [ ] Polymarket: data-use and Terms of Use review (`backend/docs/POLYMARKET.md`), then populated-account acceptance.
- [ ] Hyperliquid: authorized evaluation (`HYPERLIQUID_ACCOUNT_EVALUATION_AUTHORIZED`), then populated outcome-market account acceptance.
- [ ] Kalshi: a verified native export sample (header, trade, fee, settlement and deposit rows) before export auto-detection. Signed account access stays behind Kalshi's ISV onboarding.
- [ ] Jupiter: settlement evidence for the residual position, and current-inventory coverage beyond registered forecast mints.
- [ ] Hosted account-tracking authorization and worker capacity (Phase 11).
- [ ] Integrate and validate the Add Account → first records → populated portfolio journey with P1 after PR #24 merges.

## P1 · Competitive Feature Parity & Portfolio Quality

The current active workstream. Evidence and the competitor matrix live in `docs/research/COMPETITIVE_PARITY.md` (PR #26). Competitor presence alone does not establish demand. Audit actual frontend workflows and backend evidence before expanding scope, and classify candidates as verified, needing refinement, supported but not exposed, requiring implementation, or outside scope.

Three capability levels set priority. Advanced concepts don't come before complete Level 1 workflows.

1. **Complete baseline portfolio tracking and investment statistics.** Value and P&L, open and closed positions, execution history, fees, trading volume, distinct markets, win/loss statistics and category and platform results.
2. **Professional portfolio and trading analytics.** Benchmarks, return and drawdown statistics, cohorts, entry and exit performance, trading costs, capital efficiency and calibration. Prefer meaningful covered populations to more charts.
3. **Cross-venue prediction-market-specific differentiation.** Consolidation, event overlap and joint risk, independent research, scenario simulation and Historical Replay, built on trustworthy fundamentals.

**PR #26 implemented scope** (draft, not merged; verified on the sanitized Sample only):

- Competitor evidence matrix.
- Account-scoped closed-position inspection; pending entitlements stay outside the closed inventory list.
- Posted buy and sell counts, and qualified native-denomination execution volume, in the existing Trade Results view.
- Sanitized Sample evidence: 58 buys and 38 sells over six months (the 38 sells equal the posted exit-fill count).
- Records without verified notionals are excluded from trading volume and counted as exclusions.

These are not evidence that the trading statistics below are complete.

### Definitions that apply to every statistic

- Distinguish outcome wins, profitable exit fills and profitable closed-position episodes.
- Partial exits belong to one position episode and are never counted as separate closed positions. Reopening after a flat position starts a new episode; settlement closes an episode only with settlement evidence.
- Every statistic states its population, denominator, fee treatment (gross or net of actual fees), FX eligibility for cross-denomination totals and historical coverage.
- Missing notionals, fees, prices or conversions are exclusions with counts, never zero.

### Progress and acceptance

| Capability | Destination | Status | Acceptance |
| --- | --- | --- | --- |
| Competitive evidence matrix | `docs/research/COMPETITIVE_PARITY.md` | Implemented in PR #26 | Merged with sources, user value and classification |
| Posted execution counts and eligible trading volume | Analytics › Trade Results | Native counts and native volume implemented in PR #26; consolidated volume open | Reconcile native volume on authorized provider data; verify fee and FX eligibility before consolidated volume |
| Distinct markets traded | Overview / Analytics | Open | Canonical market identity; account and period scope |
| Open and closed positions | Overview, Portfolio, Position details | Closed inspection implemented in PR #26 | Account + instrument identity; flat inventory distinct from episodes |
| Closed-position episodes | Analytics, Position details | Open | Episode evidence across partial exits, reopenings and settlement |
| Profitable and losing position statistics | Analytics | Open | Episode-based, with the three win definitions kept apart |
| Average gains and losses | Analytics | Open | Depends on episodes |
| Profit factor | Analytics | Open | Depends on episodes; undefined when there are no losses |
| Return on acquisition cost | Analytics, Position details | Open | Fee-inclusive basis; stated denominator |
| Gross and net results | Overview, Analytics | Partly existing; gross no longer fills the net column (PR #26) | Actual fees only; unknown fees stay unknown |
| Fees and trading costs | Analytics | Open | Actual fees; no inferred historical slippage without contemporaneous reference evidence |
| Holding periods | Analytics, Position details | Open | Episode open and close times from postings |
| Trading frequency and turnover | Analytics | Open | Defined interval; turnover needs qualified consolidated volume |
| Capital efficiency | Analytics | Open | Defined capital base and coverage |
| Daily P&L Calendar | Existing Analytics | Open | See below |
| Position Performance DeepDive | Existing Position details | Open | See below |
| Global product quality review | All surfaces | Open | See below |

**Daily P&L Calendar** belongs in existing Analytics. Define the timezone and the posting date. Use realized-only reporting where daily net performance can't be supported by valuation and external-flow evidence, and keep net investment and external flows separate. Missing observations stay missing, never zero.

**Position Performance DeepDive** belongs in existing Position details. It shows actual executions (with markers), basis and remaining basis, fees, entry and exit prices, holding period, remaining inventory, settlement and qualified exposure. Reference observations are distinct from executions. Historical slippage is not inferred without contemporaneous evidence.

**Known Risk identity defect** (found in PR #24 acceptance, not fixed there). The Risk header counts markets rather than distinct canonical events: a two-market event shows "2 events" in the header and "1 event" in the summary. Multi-market events are named by one market's title. Fix: count distinct canonical events, use the canonical event identity and title, and keep event count, identity, title and exposure consistent across the header, event exposure, detailed analysis and every other surface.

**Global product quality review.** Apply *Fix it or remove it* across Overview, Analytics, Risk, Portfolio, Position details, Scenario Lab, Replay and shared controls. Fix capabilities at the source or narrow them to a trustworthy scope. Never hide real missing financial evidence and never invent values.

Core trading statistics extend existing Overview and Analytics surfaces. There is no separate Trader Intelligence page.

## P2 · Contextual Research & Data Coverage

A dedicated stage after P1. It is not a CoinGecko underlying-price feature. It covers existing and potential prediction-market providers, multiple event categories and relevant contextual evidence. Provider count is not a goal: prioritize actual user coverage, source quality, unique data value, cost and operational sustainability, within the existing low-cost development strategy unless the maintainer approves otherwise.

### P2A · Additional prediction-market provider and data-source evaluation

World is an evaluation candidate, not an approved or completed integration. Evaluate other venues and supplementary sources only where the product's actual coverage gaps justify it. No candidate is added automatically.

Start each evaluation with: official API access and documentation; account and regional eligibility; authentication requirements; data-use and redistribution rights; historical data retention rights; plan entitlements; API costs; rate limits; reliability and operating burden.

Then assess, per candidate:

- Market and event discovery.
- Canonical event, market, outcome and instrument identity.
- Supported market URL resolution.
- Current and historical outcome prices.
- Trading volume and liquidity, where qualified.
- Market lifecycle.
- Resolution and settlement evidence.
- Public account identification.
- Account positions and execution history.
- Fees, balances and redemption evidence, where available.
- Continuous market tracking.
- Continuous personal account tracking.

Market-data access is not personal account tracking. A terminal market is not an observed settlement or cash redemption.

### P2B · Existing data coverage and evidence audit

Review the existing sources and separate current active integrations from disabled adapters, evaluation-only sources, expired entitlements and proposed integrations. Audit market, category and historical coverage; observation frequency; canonical identity quality; event relationships; current reference coverage; account execution, position and cash coverage; settlement and redemption evidence; freshness and provenance; duplicate acquisition; provider authorization; API consumption and cost.

Starting point from existing documentation (to be verified in the audit, not acceptance):

| Source | Role today | Recorded state | Initial classification |
| --- | --- | --- | --- |
| Polymarket | Identity, books, wallet history | Public market tracking validated locally; wallet sync implemented; account acquisition gated on terms review | Requires provider access |
| Kalshi | Markets, books, candles; CSV | Public market tracking validated; signed account access needs credentials and ISV onboarding (waitlisted); CSV mapping explicit | Requires provider access |
| Jupiter Prediction | General markets (JUPUSD), wallet positions and history | Account acquisition accepted locally; inventory coverage partial | Requires refinement |
| Hyperliquid | Outcome books and accounts | Market data regression passed; account acquisition gated | Requires provider access |
| CoinGecko | Benchmarks; stablecoin FX; underlying spot and history | Benchmarks deployed; underlying stress verified locally (PR #11); plan expiry possible on 31 Dec 2026 | Requires refinement |
| Helius | Finalized Solana transactions, history, WebSocket | Live locally with continuous ingestion; not hosted | Requires refinement |
| Predexon | Fallback discovery and history; DFlow analytics | Polymarket history live; Kalshi history failed; DFlow wallet analytics need an eligible plan | Requires provider access |
| Prediction.com | Fallback books and listing dates | Book fallback validated; 900 requests per month | Requires refinement |
| ECB, Kraken | Fiat and USDC FX | Validated locally; hosted acquisition off | Requires refinement |
| Manifold | Play-money MANA markets | Isolated play-money source | Not currently justified for real portfolios |
| DFlow, Goldsky, Predictefy, HyperSync | Evaluated candidates | Not integrated (`backend/docs/DATA_SOURCES.md`) | Not currently justified until a coverage gap requires them |
| World | Candidate venue | Not yet evaluated | Requires provider access |

Identify which gaps materially limit existing analytics, Risk, Scenario Lab, Historical Replay or future contextual research, and produce a prioritized data-coverage and acquisition matrix.

### P2C · Multi-category underlying and event context

Use category-appropriate evidence rather than forcing every market into a crypto asset model. These are candidate capabilities, not established coverage. Verify availability, identity mapping, historical access, freshness, permissions, quality, retention and cost before implementation.

| Category | Candidate contextual evidence |
| --- | --- |
| Crypto | Underlying price history, verified thresholds and volatility |
| Equities and tokenized RWAs | Correctly identified securities, indices and corporate events. A tokenized instrument is not assumed identical to its traditional underlying. |
| Economics and monetary policy | Official releases, observations and release schedules |
| Sports | Schedules, results and qualified historical statistics |
| Politics and elections | Official election or policy evidence; appropriately identified polling data |
| Climate and weather | Eligible observations and historical weather data |
| Other material categories | Assessed when user holdings justify them |

CoinGecko is one candidate context provider. Reuse its authorized asset identity, historical price and caching infrastructure where appropriate. No standalone crypto-only Underlying Intelligence module.

### P2D · Contextual research integration

Integrate supported context into existing Event details, Market details, Position Performance DeepDive, relevant Risk analysis, and Scenario Lab and Historical Replay where the evidence supports those workflows. No large standalone Research Dashboard.

- Make context useful for understanding the actual investment, its contract conditions, material risk factors and event lifecycle.
- Preserve source provenance and as-of semantics. Historical research never introduces future knowledge.
- Keep contract prices, underlying asset prices, external contextual observations, verified settlement conditions, actual resolution outcomes and hypothetical assumptions distinct.
- Never turn underlying price movements into prediction-market probabilities without a separately justified and validated methodology, and never present context as a Scevia forecast.
- Never invent missing context or apply an unrelated category's model. Expose only coherent, useful and supported components.

### P2 acceptance

Deliverables:

- [ ] Candidate and verified provider matrix.
- [ ] Existing coverage-gap matrix.
- [ ] Category-specific contextual data feasibility.
- [ ] Verified source and authorization evidence.
- [ ] Historical and identity-mapping methodology.
- [ ] Cost and request-budget estimates.
- [ ] Prioritized user workflows.
- [ ] Concrete acceptance criteria for implementation.

Classify every proposal as **verified and ready**, **requires refinement**, **requires provider access**, **requires new implementation**, **not currently justified**, or **outside scope**. An API investigation alone does not complete P2.

## Owner-selected portfolio and account comparison

An Analytics extension after core portfolio statistics are trustworthy, kept separate from external context and provider expansion. Compare the user's own portfolios or accounts: one platform against the combined portfolio, several owned portfolios, Actual against Paper, or owner-selected account groups. Reuse Analytics Performance and the Benchmarking infrastructure with comparable scopes, periods, coverage and normalization. No public trader rankings, whale tracking or copy trading.

## Provider and hosted release dependencies

| Dependency | Blocks | Owner |
| --- | --- | --- |
| Polymarket data-use and terms review, then populated-account acceptance | Polymarket account acquisition | Maintainer (legal and provider review) |
| Hyperliquid authorized evaluation and populated outcome-market account | Hyperliquid account acquisition | Maintainer |
| Kalshi verified native export sample; ISV onboarding for signed access | Kalshi export auto-detection; signed account access | Maintainer, Kalshi |
| Jupiter residual settlement evidence and inventory beyond registered mints | Complete Jupiter positions | Provider evidence |
| Hosted account-tracking authorization and worker capacity | Any hosted personal tracking | Maintainer (Phase 11) |
| CoinGecko plan entitlement after 31 Dec 2026 (if the hackathon key) | Hosted benchmarks and context | Maintainer |
| Per-client rate limiting behind the Railway proxy (Issue #20) | Concurrent public use | Engineering, with deployed proxy evidence |

## Phase 11 · Secure Release Readiness

All existing requirements in Issue #2 remain. Preparation may overlap earlier stages. No external user receives access to a private portfolio until all relevant security, privacy, provider and operational gates have passed.

- [ ] Production authentication and owner isolation.
- [ ] Hosted account-tracking authorization and provider permissions.
- [ ] Credential lifecycle and revocation.
- [ ] Privacy and data minimization; retention, export and deletion.
- [ ] Backup and recovery.
- [ ] Monitoring and error reporting.
- [ ] Worker capacity.
- [ ] API usage and cost controls.
- [ ] Fair-use and abuse protection (Issue #20 covers the shared proxy rate limit).
- [ ] Privacy-conscious product analytics.
- [ ] Internal administration.
- [ ] Support and feedback.
- [ ] Production deployment and recovery acceptance.

## Private Alpha

Representative real prediction-market traders. Validate time to first meaningful portfolio analysis, account connection success, financial accuracy, data completeness, usability, reliability, user feedback and repeat usage. Resolve significant issues before wider release.

## Free Public Beta & PMF Validation

The initial Beta is free. Measure acquisition, activation, retention, module adoption, portfolio connection success, repeat research usage, cost per active user, and feedback and demonstrated needs. No monetization or premium gating before sufficient PMF evidence.

## Outside the current scope

- Trade execution and custody.
- Copy trading, whale tracking and public trader rankings.
- Generic wallet intelligence and generic net-worth management.
- A standalone Opportunity Cost module (Benchmarking covers it).
- A standalone crypto-only intelligence module.
- Generic news aggregation.
- Unsupported AI forecasts.
- Tax reporting.

Deferred until actual demand and evidence justify them: advanced factor models, market regimes, routine stablecoin risk dashboards and other speculative analytical modules. Revisit collateral P&L only when materiality is demonstrated. Provider expansion must not undermine financial correctness, privacy or cost discipline.
