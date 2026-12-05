# Phase 9A Solana Forecast validation

Validation on 5 December 2026 used disposable PGlite and the normal authenticated Scevia HTTP handlers. Credentials were loaded from the operator's existing ignored local env. The public repo contains normalized code and synthetic regression inputs. No live provider payloads or keys were committed.

## Capability and authorization record

| Source | Documented capability | Actual observation and applied limit |
| --- | --- | --- |
| Jupiter Prediction v1 | `api.jup.ag`, `x-api-key`, event list/search/detail, encoded market IDs, book, public-wallet positions/orders/history and P&L. Forecast native `bisonfi` is distinct from upstream Kalshi and Polymarket. | Bounded crypto list returned three closed BTC rounds and exact paired Token-2022 mints. Live and new returned empty successful pages. Individual market lookup returned closed / resolving with null result. Book probe was unavailable. The canonical event-detail read identified two outcomes with an explicit trading window but no eligible mark or payout. The tested pair was native Solana USDC collateral. No approved wallet was supplied. |
| Helius Solana mainnet JSON-RPC | Key on the fixed mainnet RPC gateway. Finalized commitment and parsed SPL mint accounts. Standard reads generally cost one credit, and some archival calls cost ten. | Mainnet genesis and finalized slot verified. The native USDC mint is initialized SPL Token with six decimals, and both exact Forecast outcome mints are initialized Token-2022 mints with six decimals. Program instruction, fill, fees, owner inventory, entitlement and redemption attribution remain unverified. |
| CoinGecko Analyst | Pro host and `x-cg-pro-api-key`. Current USD references, contract-specific prices and history. | Current SOL, BTC and ETH and exact Polygon pUSD / native USDC plus Solana native USDC returned HTTP 200. Thirty-day daily requests for SOL, BTC, ETH and exact Polygon pUSD each returned 31 points. Backend current and BTC history normalizers passed live validation. These are indicative USD references. Forecast BTC uses Chainlink, so CoinGecko is a separate analytical reference. No SOL-linked contract or conditional asset-risk calculation was validated. |
| Predexon | Keyed market and archive API, plus documented DFlow wallet P&L. | Existing local key alias `PREDEXON_API_KEY` found. Upstream evaluation scope for Kalshi / Polymarket not established. No provider call or production adapter. DFlow history and any wallet-specific research require an approved sample and applicable upstream rights. |
| Prediction.com | Keyed quotes, market search and candles under API terms §§6–7. | No matching credential in the inspected local file. Upstream venue rules apply. No call. Prioritize a single licensed source before adding alternatives. |

[Jupiter OpenAPI](https://developers.jup.ag/docs/openapi-spec/prediction/prediction.yaml) · [Native Forecast mechanics](https://developers.jup.ag/docs/prediction/forecast.md) · [Jupiter API license §2](https://developers.jup.ag/docs/legal/sdk-api-license-agreement.md) · [Helius terms](https://www.helius.dev/terms) · [Helius credits](https://www.helius.dev/pricing) · [CoinGecko licensing and attribution](https://www.coingecko.com/en/api/pricing) · [Predexon DFlow](https://docs.predexon.com/api-reference/dflow/pnl) · [Prediction.com terms](https://prediction.com/terms-of-service)

Jupiter's internal-development grant was used only for native Forecast. Confirm external demo display, caching and regional requirements. No upstream native venue data was acquired via Jupiter. Use CoinGecko attribution where the applicable plan permits display. The hackathon listing advertises complimentary Analyst access through 31 December. Actual remaining quota, account billing state and production costs were not available in the tested responses. The first trace observed Jupiter list response sizes of 60–5,726 bytes and 291–412 ms for successful requests. The first Helius calls were 43–510 bytes and 17–50 ms. CoinGecko current calls were 126–245 bytes and 301–312 ms. These timings are single-run observations. Requests were bounded with no paid add-ons or trade calls.

## Validated vertical slice

- The Forecast adapter accepts only a matched native pair with the exact event PDA, two distinct mints, complementary directions and matching trading windows. A closed round stops exposing any current quote after its documented close. Null, stale and unsupported observations retain their qualifications.
- Authenticated `GET /v1/market-evidence/jupiter?start=0` lists bounded normalized native rounds. `POST /v1/market-evidence` accepts `{ provider: "jupiter", market: "<Forecast event ID returned by discovery>" }` and writes the normal canonical event, market, instruments and lifecycle evidence. Repeated selection returned the same instrument IDs. No cross-venue equivalence is inferred. The v1 native scope is Forecast only.
- The real catalog sample feeds the independent scratch scenario end to end. Virtual 100 USDC, 10 contracts at an expressly assumed 0.40 and zero assumed fees left 96 USDC. An expressly assumed 0.50 mark added 5 USDC for a total of 101 USDC. Saved baseline and inputs matched readback and reproducing the frozen evaluation gave the same 101. This is an abstract scenario on a closed real market. The execution and mark were assumptions.
- The real-market Demo and market-price Historical Replay are **not validated**. The sampled Forecast round had no authentic current or historical price or verified resolution result. `/forecast` is documented as forecast data, not a verified executable-price archive. No actual portfolio position, cash, cost basis, entitlement, fee or redemption was posted. No Jupiter wallet registration, continuous synchronization or automatic settlement path is enabled.

Run locally from `backend` with the actual ignored env file, after confirming the evaluation scope:

```sh
node --env-file=/absolute/path/to/backend/.env --import tsx scripts/validate-jupiter-live.ts --confirm-internal-forecast-evaluation --confirm-coingecko-evaluation
```

Set `JUPITER_FORECAST_DATA_AUTHORIZED=YES` and `JUPITER_API_KEY` for loopback backend use. Helius is opt-in through the live validator. CoinGecko Pro accepts `COINGECKO_PRO_API_KEY`, `COINGECKO_ANALYST_API_KEY` or the existing local alias `COINGEKCO_API_KEY`. The existing Demo key continues to use the Demo host and header. Keep keys backend-only. The CoinGecko market-price readers expose source timestamps and never act as settlement proof.

## Phase 10 and submission sequence

1. **Solana milestone, 8 December.** Obtain a live usable native market or an approved historical snapshot and confirm external display rights. Connect the canonical discovery route and independent frozen scratch path in the frontend. Keep closed and missing-price states explicit and label assumptions. Obtain real quote and lifecycle evidence before configuring a real-market Demo. An approved wallet and independent reference records are a separate prerequisite for actual reconciliation.
2. **CoinGecko milestone, 15 December target.** Use the new reference readers to validate a contract with independently reviewed underlying asset, threshold and oracle window. Show indicative CoinGecko price context separately from authoritative settlement and implement conditional payoff only after contract mapping passes. Use the established Risk and Scenario models. CoinGecko quote and archive clients are implemented, while this analytical view and frontend integration remain pending.
3. **Release.** Require venue display/retention scope, production auth, provider budgets, freshness operations and account reconciliation as described in the roadmap.

### Contribution record

The accounting and reconciliation engine, analytics, event risk, frozen Scenario Lab and Replay, shared observations, FX and demo infrastructure predate this hackathon iteration. New work in this iteration includes native Jupiter Forecast normalization and registration, a public finalized Helius mint verifier, CoinGecko Pro and underlying price readers, and an isolated live scenario check. No trading, frontend merge or public deployment was performed.

[Solana Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) · [CoinGecko Long Tail challenge](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)
