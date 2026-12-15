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

Explore the labelled **Sample portfolio** without creating an account. It holds simulated trades on real Polymarket, Kalshi, Jupiter Prediction and Hyperliquid markets. The hosted service acquires market prices and the required FX references automatically, so valuations, P&L and performance history move with the markets. Every financial figure is calculated by the backend.

The public demo is read-only. Visitors can inspect Overview, Analytics and Risk, compare the portfolio with CoinGecko asset benchmarks, change scenario assumptions in Scenario Lab and run Historical Replay. Saving scenarios, creating portfolios and adding markets that are not already in the catalog are disabled. Personal account onboarding is planned for a later release. Scevia does not custody funds or execute trades.

## About Scevia

Scevia is a cross-platform portfolio intelligence and research workspace for prediction markets. It brings portfolio tracking, performance analysis, cross-market exposure and hypothetical research together while keeping source evidence, currency, freshness and calculation limits visible.

Provider connections are read-only. In authorized workspaces, users can also maintain manual, imported and Paper records. Scevia does not place orders, custody assets, forecast outcomes or recommend trades. In live mode, the backend calculates financial results from recorded transactions, market references and FX evidence; unavailable information remains qualified rather than filled with an assumed value.

## Core Features

### Overview

See supported portfolio value, holdings, accounts, cash, transactions, realized and unrealized P&L, allocation and upcoming resolutions. Market-reference freshness and incomplete coverage are shown with the figures.

### Analytics

Review flow-adjusted performance, returns, drawdowns, period comparisons, composition, historical allocation, attribution and trading research, including cohorts, trade distributions and calibration where evidence permits. Where enabled, compare portfolio time-weighted returns with up to four external asset price series. Research results depend on eligible records and sample size.

### Risk

Inspect concentration and exposure by event, category, platform, account and other supported dimensions; review overlap, qualified event relationships, observed liquidity, aligned historical correlation and conditional settlement outcomes. In portfolio Risk, only reviewed settlement evidence constrains feasible outcomes; hypothetical constraints apply only inside their scenario. These calculations describe exposures and assumptions; they are not probability forecasts.

### Scenario Lab

Build portfolio-based or independent hypothetical portfolios, then Build, Analyze and Compare them with explicit funding, price and fee assumptions. Supported environments can save scenarios and convert eligible scenarios to Paper portfolios. Historical Replay is available when the required market history exists. Scenario results are hypothetical and never place orders.

### Product screenshots

Captured from the public demo on 15 December 2026. Values are the Sample portfolio at that time.

<p align="center">
  <img src="docs/screenshots/production/1-overview.jpg" alt="Overview of the Sample portfolio across four venues" width="49%" />
  <img src="docs/screenshots/production/2-analytics-coingecko-benchmark.jpg" alt="Portfolio time-weighted return compared with Bitcoin, Ethereum and Solana from CoinGecko" width="49%" />
</p>
<p align="center">
  <img src="docs/screenshots/production/3-risk-weighted-overlap.jpg" alt="Weighted overlap between the Kalshi and Jupiter holdings by category" width="49%" />
  <img src="docs/screenshots/production/4-scenario-lab-compare.jpg" alt="Scenario Lab comparison of a modified scenario with its frozen start" width="49%" />
</p>

## Market Data and Integrations

Scevia supports market-data workflows for **Polymarket**, **Kalshi**, **Jupiter Prediction** and **Hyperliquid outcome markets**. Coverage varies by provider, market family and evidence source; current references, history, liquidity and account tracking are not available for every market or venue.

Market venues and data-acquisition providers are distinct. Scevia uses native venue interfaces and configured acquisition providers such as Predexon and Prediction.com where their specific capabilities are enabled. Helius supplies Solana account and transaction evidence; it is not a prediction-market price source. CoinGecko supplies external asset references and benchmarks, not prediction-contract prices or settlement outcomes. The backend preserves source, venue, native identity, denomination and observation time so these data roles are not conflated.

Account tracking is provider-specific. Some workflows use public wallet records, supported account APIs, imports or manual records; Scevia does not claim universal automatic account reconciliation. Provider capabilities and configuration determine which operations are available.

## How Solana Is Used

Scevia includes Jupiter prediction-market discovery and account-data workflows, with Solana identity and transaction evidence for supported instruments. Eligible position and transaction acquisition depends on the account type, exact market mapping and configured source capabilities; no signing key or trade permission is requested.

JUPUSD balances remain in their native denomination; consolidated reporting converts them only when an eligible FX reference is available. Solana-derived positions and history can participate in the same portfolio accounting, analytics and research as supported markets on other venues. The Jupiter and Solana adapters are in [`backend/src/providers/jupiter`](backend/src/providers/jupiter) and [`backend/src/providers/solana`](backend/src/providers/solana).

This is prediction-market portfolio analysis, not perpetual-futures trading or an execution interface. Solana market observations, collateral FX and verified on-chain evidence remain separate kinds of evidence.

## How CoinGecko API Is Used

CoinGecko supports several parts of Scevia: searchable external portfolio benchmarks, historical asset-price context, eligible stablecoin and collateral FX references, and underlying-asset context where supported. Benchmarking is one optional capability within Analytics → Performance, not the purpose of the whole product.

In the Performance report, users can select up to four assets by CoinGecko ID, so shared tickers remain distinct. Scevia compares the portfolio's backend-calculated time-weighted return with each asset's price return over aligned dates and reporting currency. It reports excess return, drawdown and volatility only when the observations and duration support those calculations. These are price returns, not total returns; tokenized securities remain distinct from their underlying assets. Missing observations are gaps, not interpolated prices.

The API key stays server-side. Search and history acquisition are bounded and cached, and the product displays required attribution. CoinGecko spot prices do not substitute for prediction-market contract prices or settlement evidence. **Data provided by [CoinGecko](https://www.coingecko.com/en/api).** See [`backend/docs/BENCHMARKS.md`](backend/docs/BENCHMARKS.md) for endpoint usage, methodology, provider budgets, authorization gates and reconciliation.

The searchable benchmark comparison was added as a distinct feature on 10–11 December 2026 in [PR #25](https://github.com/chin0312/scevia/pull/25); the rest of Scevia's portfolio and research workspace predates that feature. See [`docs/HACKATHONS.md`](docs/HACKATHONS.md) for the dated development and competition record.

On the public demo, benchmarks are enabled for up to four assets and work for the whole portfolio or a single venue in USD, EUR, GBP or USDC. Hosted availability is controlled by a server-side authorization setting.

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

For the hosted Sample dataset and its PostgreSQL evidence, follow [`docs/DEMO_RUNBOOK.md`](docs/DEMO_RUNBOOK.md); the private capture and database export are not committed. See [`backend/README.md`](backend/README.md) for backend setup and API details, and [`backend/docs/DEPLOYMENT_READINESS.md`](backend/docs/DEPLOYMENT_READINESS.md) for hosted deployment and security configuration.

## Documentation

- [Product principles and terminology](PRODUCT.md)
- [Design principles](DESIGN.md) and [component inventory](design-system/components.md)
- [Calculation methodology](docs/METHODOLOGY.md)
- [Current development status and limitations](docs/DEVELOPMENT.md)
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
