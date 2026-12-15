# Hackathon Context

Scevia is an ongoing prediction-market portfolio intelligence product. The following competition notes record relevant development contexts; they do not imply eligibility, submission acceptance, an award or a partnership.

## Development period, 1–15 December 2026

The root README's [What Was Built Between December 1 and 15, 2026](../README.md#what-was-built-between-december-1-and-15-2026) is the authoritative summary. It was checked against `main` and the branch histories of the squash-merged pull requests:

| Dates (UTC+8) | Work | Evidence |
|---|---|---|
| 24–27 Nov (before the window) | Frontend prototype and design system; backend foundation: accounting, CSV import, analytics and event risk, scenario and replay engines, Polymarket and Kalshi read-only integrations | `a54bab3`…`2c3b5e0`, PRs #3–#10 |
| 1–4 Dec | No commits | — |
| 5–6 Dec | Venue registry and data-driven presentation, research workspace on a time-aware chart base; Jupiter and Solana evidence, Hyperliquid outcome books, JUPUSD FX; frontend on authoritative backend endpoints | `1005e53`, `ab29451`, `27aed73`, `6682166`, `ab3a819`; PR #11 branch |
| 7–8 Dec | Four-venue portfolio intelligence, multi-currency reporting, portfolio management, composition, overlap, calibration, correlation, trading research, backend Scenario Lab and Historical Replay, Paper portfolios, four-venue Sample | PRs #11, #12, #13; `3f0a406`, `0c2c2aa` |
| 9–10 Dec | Public read-only Railway deployment; hosted performance (caching, coalescing, compression, batching, progressive loading); Scenario Lab evaluation and comparison | `edeceeb`, `0aa9f19`; PRs #15, #16 |
| 10 Dec | CoinGecko portfolio benchmarking | PR #25 (`a98083b`) |
| 10–15 Dec | Closed-position lifecycle, trading statistics, daily and weekly realized P&L, Position DeepDive, continuous market and FX tracking with recovery, reporting-currency consistency | PR #26 (`7f53554`, merged 15 Dec) |
| 15 Dec | CoinGecko attribution on every surface showing CoinGecko data; submission documentation | PR #31 |

Read-only connection of personal accounts on all four venues is in development (PR #24) and isn't part of the released product.

## Solana Perps and Prediction Markets Hackathon

[Official Solana hackathon page](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)

The event's prediction-markets focus aligns with Scevia's work on cross-platform portfolio tracking, analytics, risk and hypothetical research. Scevia uses Jupiter prediction-market data and supported Solana account and transaction evidence as part of the same portfolio workflow used for other venues.

Scevia is an analysis product. It does not provide perpetual-futures trading, market creation, an automated market maker or order execution. Its Solana integration is described in the root README's [How Solana Is Used](../README.md#how-solana-is-used) section.

The official page described a one-week build and listed an 8 December 2026 submission deadline when checked on 11 December 2026. This README makes no claim about a specific entry's acceptance or result.

## CoinGecko Long Tail Hackathon

[Official Trading & Financial Markets track](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/)

### What was added

The CoinGecko benchmark feature was developed on 10–11 December 2026 and merged in [PR #25](https://github.com/chin0312/scevia/pull/25), commit [`a98083b`](https://github.com/chin0312/scevia/commit/a98083b7a950f196428bb64f8c87a76035f6df33). It adds searchable, optional external asset benchmarks to Analytics → Performance. The feature uses CoinGecko asset identity and historical prices to compare price returns with the portfolio's backend-calculated, flow-adjusted time-weighted return.

The feature builds on capabilities that predate the benchmark work: cross-venue accounting and performance, drawdown analysis, Scenario Lab, Historical Replay, and Jupiter prediction-market support on Solana. CoinGecko's pUSD FX reference predates December; the JUPUSD reference and BTC underlying context were added on 5–6 December. The benchmark comparison is the distinct new CoinGecko-powered feature built in the window. CoinGecko data is not ledger data, a prediction-market contract mark or settlement evidence.

The root README retains the competition-requested [How CoinGecko API Is Used](../README.md#how-coingecko-api-is-used) and [How Solana Is Used](../README.md#how-solana-is-used) sections, setup instructions, `.env.example` reference, screenshots and a concise development timeline. The UI attributes CoinGecko data wherever it appears: the benchmark comparison, the asset search dialog and, when a shown rate comes from CoinGecko, Settings › Rates in use (PR #31). Technical endpoint, methodology, rate-budget and authorization details remain in [`backend/docs/BENCHMARKS.md`](../backend/docs/BENCHMARKS.md).

### Three-minute demonstration sequence

1. **0:00 — Overview:** introduce the labelled Sample portfolio and its supported platform coverage.
2. **0:30 — Analytics:** show portfolio time-weighted return and drawdown.
3. **0:50 — Add benchmarks:** search for Bitcoin and select the CoinGecko `bitcoin` identity; add Solana and SP500 xStock to show distinct assets and tokenized-asset labelling.
4. **1:30 — Compare:** hover the aligned chart and connect the portfolio and asset series to the return, excess-return and drawdown table.
5. **2:00 — Explain coverage:** show why SpaceX xStock lacks an opening observation over a longer interval and how the UI offers a rechecked common date range instead of inventing a price.
6. **2:30 — Close:** show attribution, source qualification, read-only access and the handling of missing observations.

This is a walkthrough outline, not a claim that a video was submitted to the organizer.

### Production benchmark screenshots

Captured on 10 December 2026 from the public demo at https://scevia-production.up.railway.app/ after the PR #25 release (`a98083b`). The portfolio is the labelled Sample at its captured cutoff (8 December 2026, 18:52 UTC). The benchmark series and statistics are real CoinGecko prices for that period, reconciled in [`backend/docs/BENCHMARKS.md`](../backend/docs/BENCHMARKS.md#production-acceptance-10-dec-2026-httpsscevia-productionuprailwayapp).

| | |
| --- | --- |
| ![Asset search with CoinGecko IDs](screenshots/benchmarks/1-search.jpg) | ![Portfolio return against Bitcoin, Ethereum, Solana and SP500 xStock](screenshots/benchmarks/2-comparison.jpg) |
| ![Chart hover readout and comparative statistics](screenshots/benchmarks/3-hover-and-statistics.jpg) | ![SpaceX xStock without an opening price and the suggested comparison period](screenshots/benchmarks/4-incomplete-history-recovery.jpg) |

### Listing requirements and recorded status

The track listing requests a public repository and live demo link, a demo video up to three minutes, setup instructions and an `.env.example` without real keys, short README sections on CoinGecko and Solana, two to four screenshots or GIFs, and an explanation of what an existing project built from 1 December. It also requires CoinGecko attribution wherever its data appears and disallows leaked keys or fabricated results. The root README and [`backend/.env.example`](../backend/.env.example) contain the relevant project documentation; the README's four screenshots were captured from the production public demo on 15 December 2026 and label the Sample's trades as simulated.

The official listing checked on 11 December 2026 stated that the complimentary Analyst access form closed on 12 December at 23:59 UTC, access ended on 31 December, and winners were to be announced on 22 December. The listing did not provide a reliable explicit submission cutoff in its track detail at that check; an alternate metadata date of 15 December was unconfirmed. Check the [current listing](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/) for any later change rather than relying on that historical observation.

The project record documents unresolved regional eligibility and whether the existing paid API plan meets the competition's access terms. No eligibility decision, submission acceptance, award or partnership is asserted here. The demonstration sequence above records product flow only; submission status and any external video should be verified separately.
