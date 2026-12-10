<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design-system/brand/scevia-logo-on-dark.png" />
    <img src="design-system/brand/scevia-logo-on-light.png" alt="Scevia" width="280" />
  </picture>
</p>

<h3 align="center">Prediction Market Portfolio Intelligence</h3>
<p align="center">Track your positions. Understand your performance. Explore what-if scenarios.</p>

---

## Why Scevia

Active prediction-market traders often hold positions across several markets, such as Polymarket and Kalshi. Platform dashboards show balances and open contracts, but they leave the questions that matter most for the next decision hard to answer:

- What did I actually make after fees?
- Where do my results come from?
- Which single event could hurt me most?
- What would change if I resized a position?

Scevia brings those answers into one workspace built around the sources you choose. It is **read-only** and privacy-first: it never places trades, holds funds, or asks for keys that can trade.

## Modules

**Overview — what you own and what changed.**
Portfolio value against net deposits, realized and unrealized P&L, holdings with drill-down to individual fills, allocation that filters holdings by category or platform, upcoming resolutions, and data freshness.

**Analytics — where your results come from.**
Net P&L by period and platform, reconciled into realized results, changes in open positions, and fees. Attribution by category or platform, entry price vs. outcome, and descriptive patterns that are shown only when there are enough trades to describe.

**Risk — what you're exposed to.**
Exposure grouped by the event that decides the payoff, so the same outcome held on two platforms counts once. It also covers concentration against your own guardrail, a downside ladder, settlement payoffs, and best and worst cases over outcome combinations that can actually happen.

**Scenario Lab — what happens if you change something.**
Build hypothetical portfolios from your current holdings or from scratch: resize what you hold, add markets you don't hold yet, set added capital and assumptions, and use the prices you assume you could trade at. See the effect on portfolio value, allocation and settlement range, explore two events' joint outcomes, and compare scenarios, each measured from its own starting point. Funding gaps are flagged, and no orders are ever placed.

Every figure explains how it is calculated. Positions, events and the trades behind a figure open in a side panel on the page you're on; moving to another module or into a scenario is always an explicit step. Scevia shows payoffs if an event resolves one way or the other. It never presents a probability as its own forecast.

> Scevia currently runs on a bundled **sample portfolio**, labelled as such throughout the app.

## New since 1 Dec 2026: portfolio benchmarks with CoinGecko

> Built for the Long Tail hackathon (Trading & Financial Markets track) as a new, clearly separate feature of an
> existing project, developed on 10–11 Dec 2026 in [PR #25](https://github.com/chin0312/scevia/pull/25). Everything else in this README predates it. Technical detail: [`backend/docs/BENCHMARKS.md`](backend/docs/BENCHMARKS.md).

**What it does.** In Analytics → Performance → Return, *Compare with an asset* searches CoinGecko and compares the
portfolio's time-weighted return with the price return of up to four assets — Bitcoin, Solana, or tokenized stocks
such as SP500 xStock — on the same dates, in the same currency. The table shows each return, the portfolio's excess
return in percentage points, maximum drawdown and (over 30+ full days) annualized volatility. Nothing is selected by
default, and nothing is requested until you choose an asset.

**Why CoinGecko is essential.** It is the only data source for the comparison: `/search` finds assets (the CoinGecko id
is the identity, so assets sharing a ticker stay distinct), `/coins/{id}` identifies tokenized assets by their
"Tokenized …" categories, and `/coins/{id}/market_chart/range` supplies hourly prices in USD, EUR or GBP.

### How CoinGecko API is used

- The key stays on the server (`x-cg-pro-api-key` header to fixed paths); the browser only talks to Scevia.
- History is read in epoch-aligned 90-day windows (always hourly), cached and coalesced; finished windows are immutable.
- For each report date (period opening, each UTC day end, the cutoff) the price is the latest hourly observation at or
  before it, at most two hours old. No later price, interpolation or zero-filling is ever used; a missing price is a gap.
- An asset without a price at the start or end is not compared, and Scevia offers a common interval only when one
  genuinely resolves it. A portfolio complete loss shows −100%, distinct from "no price"; a zero provider price is treated as no price.
- 429s honour `Retry-After`; 4xx rejections aren't retried; one asset's failure never discards the others.
- Calls are bounded (an in-process limit everywhere, plus a separate durable budget outside the public demo), and every view shows
  "Data provided by [CoinGecko](https://www.coingecko.com/en/api)". No raw price data is exported.

### How Solana is used

Scevia's Solana support predates this feature: it reads **Jupiter prediction-market** positions from Solana
(`backend/src/providers/solana`, `backend/src/providers/jupiter`), values JUPUSD collateral from CoinGecko's exact
Solana token reference, and consolidates them with the other venues. Benchmarks can then put those positions next to
SOL or tokenized stocks such as xStocks.

### How the comparison works

The portfolio's cumulative return index is rebased to the comparison start (`index(t)/index(start) − 1`); the benchmark
is `price(t)/price(start) − 1`. Both use one interval and schedule, so the chart, hover readout and table agree. Excess
return is a difference in percentage points, not alpha. See [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md#benchmark-comparison).

### Running it

1. `cp backend/.env.example backend/.env` and set your CoinGecko key and `COINGECKO_BENCHMARK_AUTHORIZED=YES`
   (`.env.example` holds no real keys). Never commit `.env`.
2. Start the backend (see [`backend/README.md`](backend/README.md)) and the web app (`cd web && npm run dev`).
3. Open Analytics. Without the flag, the capability is off and no benchmark control appears.

Hosted activation is separate (`HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=YES`) and is a maintainer decision.

### 3-minute demo

1. *(0:00)* Overview of the Sample portfolio: positions across Polymarket, Kalshi and Jupiter on Solana.
2. *(0:30)* Analytics → Performance: time-weighted return, drawdown.
3. *(0:50)* *Compare with an asset*: search "btc" — several assets share BTC; pick Bitcoin by its CoinGecko id. Add Solana and SP500 xStock (tokenized stock label).
4. *(1:30)* Hover the chart: portfolio and benchmarks on the same dates; the table's return, excess (pp) and drawdown.
5. *(2:00)* Add SpaceX xStock over a long period: it has no opening price; *Try Jun 13 – …* suggests a period, which Scevia checks again for every asset.
6. *(2:30)* Attribution, read-only design, and how gaps and provider limits are handled.

Screenshots: add 2–4 captures of steps 3–5 under `docs/` before submitting.

## Tech stack

- **App:** React 19, TypeScript, Vite, React Router. Charts are hand-built SVG.
- **Calculations:** a single pure TypeScript module over a typed portfolio model.
- **Design system:** W3C DTCG design tokens compiled to CSS custom properties, enforced by a design lint and a WCAG contrast check.
- **Quality:** Vitest unit tests, Playwright end-to-end tests, and GitHub Actions CI.

## Repository

```text
web/                 the Scevia web app
  src/data/          portfolio model (types.ts), data entry point, bundled sample
  src/lib/           calculations (finance.ts), scenario state, formatting
  src/pages/         Overview, Analytics, Risk, Scenario Lab
  src/components/    app shell, overlays, charts, shared UI
  e2e/               end-to-end journeys
design-system/       tokens, component inventory, design lint, brand assets
docs/                development notes and calculation methodology
PRODUCT.md · DESIGN.md · AGENTS.md
```

## Getting started

Requires Node 20 or newer.

```bash
cd web
npm install
npm run dev        # http://localhost:5173
```

## Testing

From `web/`:

```bash
npm run check      # lint, design-system checks, unit tests, typecheck + build
npm run test:e2e   # end-to-end journeys (Playwright; uses a local Chrome)
```

CI runs both on every pull request.

## Contributing

Read [`AGENTS.md`](AGENTS.md) before changing the UI. It is short and lists the hard rules: semantic tokens only, reuse listed components, and keep every number coming from the calculation layer.

- Product principles and terminology: [`PRODUCT.md`](PRODUCT.md)
- Visual intent: [`DESIGN.md`](DESIGN.md)
- How figures are calculated: [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md)
- Current state, limitations and integration plan: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)

---

Polymarket and Kalshi names and logos are trademarks of their respective owners. They are used only to identify the platforms; Scevia is not affiliated with either.
