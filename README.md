<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design-system/brand/scevia-logo-on-dark.png" />
    <img src="design-system/brand/scevia-logo-on-light.png" alt="Scevia" width="280" />
  </picture>
</p>

<h3 align="center">Prediction Market Portfolio Intelligence</h3>
<p align="center">Track across markets. Understand your returns. Explore what-if scenarios.</p>

---

## Live Demo

[Open Scevia](https://scevia-production.up.railway.app/)

The public demo is **read-only**. It opens a labelled **Sample portfolio**: 32 positions on real Polymarket, Kalshi, Jupiter and Hyperliquid markets, valued from genuine, continuously tracked market evidence. The Sample's **trades are simulated** (labelled "Simulated trades on real markets") and are not anyone's account activity. Scenario Lab and Historical Replay work without an account. The demo doesn't custody funds, execute trades, save changes or connect personal accounts.

## About Scevia

Scevia is a portfolio intelligence and research workspace for prediction markets. It brings tracking, performance analysis, cross-market risk and hypothetical research together across venues, while keeping source evidence, currency, freshness and calculation limits visible.

Scevia is read-only. It never places orders, custodies assets, forecasts outcomes or recommends trades. The backend calculates every financial result from recorded transactions, market references and FX evidence; a missing value stays unavailable rather than being filled with zero.

**What is real and what isn't**

| | Status |
|---|---|
| Markets, prices, order books, lifecycle and settlement evidence | Real, from the venues' own interfaces and verified sources |
| Sample portfolio trades | Simulated, labelled in the product |
| Scenario Lab and Historical Replay | Hypothetical by design, never orders |
| Personal account connection | **Under development.** Read-only connection of personal Polymarket, Hyperliquid, Jupiter and Kalshi accounts is being built and verified ([PR #24](https://github.com/chin0312/scevia/pull/24)); it isn't released in the public demo |

## Core Features

### Overview

Portfolio value and net P&L over time, holdings, cash by account, realized and unrealized P&L, allocation, upcoming resolutions and recent transactions, in USD, EUR or GBP. Every figure shows its data freshness, and the tracker reports whether current quotes are complete.

### Analytics

Flow-adjusted time-weighted returns, drawdowns, daily, weekly and monthly realized P&L calendars, and period comparisons. Also: closed-position lifecycle with a Position DeepDive and transaction inspection, trading statistics (win rate, profit factor, streaks), P&L attribution, trading cohorts and scatter analysis, composition and historical allocation, calibration and weighted overlap. **Benchmark comparison:** compare the portfolio with up to four crypto or tokenized assets from CoinGecko.

### Risk

Concentration by event, category, platform and account; exposure overlap; resolution calendar; settlement analysis with a downside ladder and outcome payoffs; liquidity and aligned historical correlation. Only reviewed settlement evidence constrains feasible outcomes. These figures describe exposure, not probabilities.

### Scenario Lab

Modify the current portfolio, build a hypothetical one from scratch with virtual funds, or run a Historical Replay against past markets and their recorded outcomes. Analyze and compare scenarios, including multi-venue bundles, with explicit funding, price and fee assumptions. Results are hypothetical and never place orders.

### Screenshots

Production public demo, 15 December 2026. The Sample portfolio's trades are simulated; market prices and benchmark prices are real.

<p align="center">
  <img src="docs/screenshots/readme/1-overview.jpg" alt="Overview of the Sample portfolio across Polymarket, Kalshi, Jupiter and Hyperliquid" width="49%" />
  <img src="docs/screenshots/readme/2-analytics-benchmarks.jpg" alt="Analytics Performance comparing the portfolio return with Bitcoin, Ethereum and Solana, with statistics and CoinGecko attribution" width="49%" />
  <img src="docs/screenshots/readme/3-risk.jpg" alt="Risk: capital committed, event concentration and concentration profile" width="49%" />
  <img src="docs/screenshots/readme/4-scenario-lab.jpg" alt="Scenario Lab start: modify the portfolio, build from scratch or run a Historical Replay" width="49%" />
</p>

## Supported Venues and Data Sources

| Venue | Market data in Scevia |
|---|---|
| **Polymarket** | Markets, CLOB midpoints and books, Polygon settlement evidence |
| **Kalshi** | Markets, order books, settlements |
| **Jupiter Prediction** (Solana) | Markets, books, Solana on-chain evidence through Helius |
| **Hyperliquid** outcome markets | Outcome markets and books |

Coverage varies by market family and evidence source. Venues and data providers are kept distinct: Helius supplies Solana transaction evidence, not prices; CoinGecko supplies benchmark asset prices and some stablecoin FX references, not prediction-contract prices, executions or settlement outcomes. Every observation keeps its source, venue, native identity, denomination and time.

## What Was Built Between December 1 and 15, 2026

Scevia existed before December. Between 24 and 27 November 2026 it had a frontend prototype with a design system, and a backend foundation: accounting and CSV import, analytics and event risk, a scenario engine, a historical replay engine, and initial Polymarket and Kalshi read-only integrations. The work below was built between 5 and 15 December; the Git history has no commits from 1 to 4 December.

- **5–6 December: multi-venue architecture and research workspace.** A provider-aware venue registry with data-driven presentation and canonical market identity. Jupiter Prediction and Solana evidence (Helius, chain-verified fills and payouts), Hyperliquid outcome books and JUPUSD FX references. A time-aware chart base with an integrated Performance report; P&L attribution, trading cohorts, scatter analysis and cohort matrices; Risk concentration and settlement analysis.
- **6 December: authoritative backend pages.** The frontend reads the backend's portfolio endpoints, with unified pages, responsive layout and consistent interactions.
- **7–8 December: four-venue portfolio intelligence.** Polymarket, Kalshi, Jupiter and Hyperliquid in one portfolio, with consolidated multi-currency reporting. Portfolio management and record workflows; Composition Explorer, weighted overlap, calibration, correlation and trading research. Backend-powered Scenario Lab and Historical Replay with virtual funding, Paper portfolios, and a validated four-venue Sample.
- **9–10 December: public read-only deployment.** Railway hosting with an enforced read-only demo. Hosted performance and reliability: shared caching, request coalescing, compression, batching and progressive loading. Multi-venue scenario evaluation, comparison and independent research examples.
- **10 December: CoinGecko portfolio benchmarking (new).** The feature built for the CoinGecko track. Searchable CoinGecko asset identities and up to four benchmarks; portfolio time-weighted return aligned with asset price returns; excess return, drawdown and volatility; coverage-aware comparison that suggests a common period when history is missing.
- **10–15 December: portfolio intelligence and continuous tracking.** Closed-position lifecycle, expanded trading statistics, daily and weekly realized P&L, Position DeepDive and transaction inspection. Continuous market and FX tracking with freshness monitoring and automatic recovery. Reporting-currency consistency, longer historical analysis, accurate weighted-overlap visualization and usability polish.
- **15 December: submission readiness.** CoinGecko attribution on every surface that shows CoinGecko data.

Dates follow the commit history (UTC+8). Details and records: [`docs/HACKATHONS.md`](docs/HACKATHONS.md).

## How CoinGecko API Is Used

**Portfolio benchmarking (built 10 December 2026).** In Analytics → Performance, users compare the portfolio with up to four assets at once:

- **Search and identity:** assets are chosen by CoinGecko ID (`/search`, `/coins/markets` for suggestions, `/coins/{id}` for identity and categories), so shared tickers stay distinct and tokenized securities are labelled.
- **Historical prices:** `/coins/{id}/market_chart/range` in bounded windows, in the reporting currency.
- **Comparison:** the portfolio's backend-calculated time-weighted return against each asset's price return over aligned dates, with excess return, maximum drawdown and annualized volatility where the observations support them. Missing observations are gaps, never interpolated; the product suggests a common period instead.

Scevia endpoints: `GET /v1/benchmarks/search` and `GET /v1/portfolios/:id/analytics/benchmark-comparison`. Methodology: [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md#benchmark-comparison); endpoints, caching, budgets and acceptance: [`backend/docs/BENCHMARKS.md`](backend/docs/BENCHMARKS.md).

**Stablecoin and collateral FX.** Where eligible, CoinGecko token prices supply the pUSD (Polygon) and JUPUSD (Solana) to USD references used for consolidated reporting. Settings › Rates in use shows each rate's source.

**Credentials and budgets.** The API key stays on the server. Search and history are cached and run within request budgets, and each use is enabled by its own server-side authorization setting. CoinGecko prices are never used as prediction-contract prices, executions or settlement outcomes.

Data provided by [CoinGecko](https://www.coingecko.com/en/api).

## How Solana Is Used

- **Jupiter Prediction:** market discovery, books and outcome identity for Jupiter's prediction markets, keyed by their Solana market and outcome-token identities.
- **Verified on-chain evidence:** Solana transactions read through Helius verify fills, payouts and lost positions at finalized commitment.
- **Cross-platform analysis:** Jupiter positions take part in the same accounting, analytics, risk and scenarios as Polymarket, Kalshi and Hyperliquid positions (Jupiter positions are part of the public Sample).
- **JUPUSD:** balances stay in their native denomination and are converted for reporting only with an eligible, qualified FX reference.

Implemented in [`backend/src/providers/jupiter`](backend/src/providers/jupiter) and [`backend/src/providers/solana`](backend/src/providers/solana). Connecting a personal Solana wallet is under development and not available in the public demo; Scevia never asks for a key or signature. This is prediction-market portfolio analysis, not perpetual-futures trading or execution.

## Architecture and Tech Stack

- **Web:** React 19, TypeScript, Vite and React Router, with the shared Scevia design system.
- **API and calculations:** Fastify on Node.js 24. The backend is authoritative for accounting, market-reference normalization, FX consolidation, analytics, risk, scenarios and historical replay.
- **Persistence:** PostgreSQL 17 with Drizzle ORM and versioned SQL migrations.
- **Data acquisition:** provider adapters normalize venue identities and source observations; bounded synchronization and evidence history feed the same financial engine.
- **Operations:** one Railway application serves the compiled web app and API; PostgreSQL is a separate persistent service. Deployment and authorization requirements are documented in the backend runbook.
- **Quality:** Vitest, Playwright, design-system checks and GitHub Actions.

```text
Browser ── React/Vite ── same-origin API ── Fastify ── PostgreSQL
                                      ├── provider adapters and evidence store
                                      └── accounting, analytics, risk and research
```

## Getting Started

Local development uses **Node.js 24** and **PostgreSQL 17**. Provider credentials are not required for the seeded development workspace; live acquisition is separately gated and disabled by default.

1. Copy the backend environment template and set a local PostgreSQL URL and a random development bearer of at least 32 characters. Keep `.env` private.

   ```bash
   cp backend/.env.example backend/.env
   ```

2. Start PostgreSQL, apply migrations and run the backend. These commands use the repository's PostgreSQL Docker Compose service and listen on port 3001.

   ```bash
   cd backend
   npm ci
   docker compose up -d postgres
   npm run db:migrate
   npm run db:seed
   npm run dev
   ```

   The seed creates an illustrative development Sample; it does not acquire live provider data.

3. For the native backend integration, create the ignored `web/.env.local` with `VITE_SCEVIA_NATIVE=1`, `SCEVIA_LOCAL_BACKEND_TOKEN` set to the same local bearer, and `SCEVIA_LOCAL_BACKEND_PORT=3001`. In a second terminal:

   ```bash
   npm ci --prefix web
   npm run dev --prefix web
   ```

   Open [http://localhost:5173](http://localhost:5173). The Vite development proxy accepts only the loopback app and routes the scoped `/scevia-local/v1` API through the backend; it does not expose the bearer in the browser bundle. Without the native integration flag, the web app uses its clearly labelled development fixture.

For the authorized captured Sample and its PostgreSQL evidence, follow [`docs/DEMO_RUNBOOK.md`](docs/DEMO_RUNBOOK.md); the private capture and database export are not committed. See [`backend/README.md`](backend/README.md) for backend setup and API details, and [`backend/docs/DEPLOYMENT_READINESS.md`](backend/docs/DEPLOYMENT_READINESS.md) for hosted deployment and security configuration.

## Documentation

- [Product principles and terminology](PRODUCT.md)
- [Design principles](DESIGN.md) and [component inventory](design-system/components.md)
- [Calculation methodology](docs/METHODOLOGY.md)
- [Current development status and limitations](docs/DEVELOPMENT.md)
- [Continuous tracking](backend/docs/CONTINUOUS_TRACKING.md)
- [CoinGecko benchmark integration](backend/docs/BENCHMARKS.md)
- [Local Sample runbook](docs/DEMO_RUNBOOK.md)
- [Backend API and development setup](backend/README.md)
- [Deployment readiness](backend/docs/DEPLOYMENT_READINESS.md)
- [Hackathon development context and submission requirements](docs/HACKATHONS.md)
- [Agent and contributor instructions](AGENTS.md)

## Testing and Contributing

From the repository root:

```bash
npm run check --prefix backend
npm run check --prefix web
npm run test:e2e --prefix web
```

The web check runs lint, design checks, unit tests and the production build. Backend tests use an isolated PostgreSQL-compatible test database when `TEST_DATABASE_URL` is not set. End-to-end tests use Playwright and a local browser. GitHub Actions runs the repository checks in CI.

Before contributing, read [`AGENTS.md`](AGENTS.md), [`PRODUCT.md`](PRODUCT.md) and [`DESIGN.md`](DESIGN.md). Do not commit `.env` files, credentials, private Sample captures or database exports.

---

Polymarket, Kalshi, Jupiter, Hyperliquid and CoinGecko names and marks belong to their respective owners. Scevia is not affiliated with these providers.
