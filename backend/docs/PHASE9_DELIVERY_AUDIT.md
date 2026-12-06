# Phase 9 delivery audit

**Baseline.** The reviewed head of PR #11 was `976d86b`. This audit records the integrated acceptance run described in [ACCEPTANCE.md](ACCEPTANCE.md). It ran on 7 December 2026 (Singapore time) against the ordinary built server (`npm start`). Status applies to the internal development workflow. Phase 10 frontend integration and Phase 11 external release have separate acceptance criteria. PR #1 was not modified.

## Integrated acceptance (§13)

One command ran all 23 steps against the listening server: `npm run acceptance -- --plan … --spawn --regression`. **Result: 23 passed, 0 failed, 0 not run.** Each step passed on actual financial results, because an HTTP 200 carrying an unavailable value fails a step. The local plan and report stay in the git-ignored `.local-demo/acceptance/`. [`acceptance-plan.example.json`](acceptance-plan.example.json) is the sanitized template.

### Four-venue live matrix

| Venue | Registered native markets (step 2) | Current reference | Persisted history (step 3) |
|---|---|---|---|
| Polymarket (USDC) | `0x1e55…baa2` BTC dip to 40k; `0x02de…41e8` BTC 150k | `polymarket_clob` / stream, observed | Native daily samples (2 per leg). Predexon hourly fallback adds 67 closes for the BTC-40k YES leg. |
| Kalshi (USD) | `OAIAGI-27`; `KXBTCVSGOLD-26` | `kalshi_book`, observed | Native closes (3 per leg). Prediction.com hourly fallback adds 67 closes for `KXBTCVSGOLD-26` YES. |
| Hyperliquid (USDC) | `58379` BTC touch 55k; `59652` BTC touch 40k | `hyperliquid_outcome_book`, observed | Hourly closes: 41 and 30 in the bounded window, with continuation available. |
| Jupiter (JUPUSD) | `POLY-1339768` BTC ↓40k; `POLY-7559110` Satoshi moves BTC | `jupiter_orderbook`, observed | Verified executions (`jupiter_chain_verified_fill`, `jupiter_trade_feed`) under the qualified last-trade method. Upstream Polymarket prices are never copied. |

Discovery returned markets on every venue: Polymarket search, Kalshi catalog search, Jupiter prediction discovery and the Hyperliquid outcome listing.

### Supporting-provider matrix

| Capability | Result |
|---|---|
| Predexon fallback | Polymarket history is live. Its hourly closes agree with the native daily samples where both exist (0.172 vs 0.1675 and 0.610 vs 0.611). Kalshi history through Predexon returned `502 market_history_acquisition_failed` for `KXBTCVSGOLD-26` (open, B). |
| Prediction.com fallback | Kalshi history is live: 67 hourly closes through `source: "prediction"`. |
| Durable budgets | Reported in `GET /v1/providers` → `budgets`. Routes return 429 with `Retry-After`, and the runner waits those out. |
| CoinGecko underlying | Live spot of 46,657, used for multi-bucket stress. |
| Stablecoin FX | Point-in-time references, archived: JUPUSD 0.999353 and USDC 0.9997. |
| Solana / Helius | The stream subscribed and resubscribed after restart. Wallet backfill and instruction verification ran. Checkpoints are v3. |
| DFlow | Identity and wrapper path implemented. No genuine, separately attributable wrapper book is available (C). |
| Hyperliquid account path | Normalization through `POST /portfolios/:id/sources/hyperliquid` is implemented. No populated approved account was validated (D). |
| Continuous tracking | Marks kept being recorded across the restart (step 20). Lifecycle confirmations keep Demo coverage current. |

### Demo: native and consolidated (steps 4–9)

| Venue | Cash | Holding | Mark | Native value |
|---|---:|---|---:|---:|
| Hyperliquid | 334.69 USDC | 400 YES `58379` | 0.43406 | 508.314 USDC |
| Polymarket | 406.8 USDC | 200 YES | 0.4595 | 498.7 USDC |
| Kalshi | 407.405 USD | 150 NO `OAIAGI-27` | 0.624 | 501.005 USD |
| Jupiter | 337.31 JUPUSD | 300 YES `POLY-1339768` | 0.5405 | 499.46 JUPUSD |

- **Consolidated NAV:** 2,006.85 USD = 499.46 × 0.999353 + 501.005 × 1 + 1,007.014 × 0.9997. The runner recomputed it from the components.
- **Since Dec 5:** opening 1,999.41, TWR +0.37%, maximum drawdown −0.015%. The Demo replay has zero discrepancies.
- **Analytics** (per asset, over the accounts holding it): USDC net gain +7.014 (TWR +0.70%), USD +1.005 (+0.20%), JUPUSD −0.54 (−0.11%).
- **Risk:** exact settlement results. USDC worst 0 / best 600, USD 0 / 150, JUPUSD 0 / 300.

### CoinGecko stress (step 10)

Three mapped positions in three settlement-asset buckets, consolidated to USD.

| Scenario | Worst | Best | Worst net of basis | Best net of basis |
|---|---:|---:|---:|---:|
| Crash to 38k | 199.94 | 349.94 | −313.67 | −163.67 |
| Rally to 60k | 699.69 | 849.69 | 186.07 | 336.07 |
| Range 45–50k | 299.81 | 449.81 | −213.81 | −63.81 |

### Scenario Lab (steps 11–13)

- **Portfolio-based (USDC):** sell 150 Hyperliquid YES and buy 60 USDC of Polymarket YES, with explicit 1% fees. Bridge: 1,007.014 − 0.016 execution − 1.245 fees = 1,005.753, with 0 unexplained. Settlement is exact.
- **Independent (Kalshi, 500 USD):** Kalshi provider fees of 5.60 and 4.13. Ending 487.876.
- **Comparison and freezing:** a copy with 2% fees ended at 491.606. The saved scenario re-evaluated identically both before and after the Demo refresh.

### Historical Replay (steps 14–16)

Positions: Kalshi NO, Polymarket YES, Hyperliquid YES and Jupiter YES, plus a 50 USD deposit.

| Run | Window (UTC) | Starting | Ending | TWR | Max drawdown | Fees | Quality |
|---|---|---:|---:|---:|---:|---:|---|
| Research | Dec 4 11:00 → Dec 6 16:00 | 799.59 | 887.28 | +5.22% | −8.21% | 2.52 | qualified last-trade estimate |
| Knowledge | Dec 6 15:25 → 16:20 | 799.75 | 840.88 | −1.13% | −1.39% | 2.52 | carry-forward reference estimate |

- **Calculation check:** in both runs, ending − starting − investment gain = 50.000000 USD, the converted deposit. Every native ending is known.
- **Freezing:** saved readback was identical.
- **Comparison:** the fee variant compares as incompatible on `fees` and `coverage`.
- **Flow timing:** a flow that shares an instant with an hourly close makes TWR unavailable at that point, so the plan places flows off the hour.

### Runtime (steps 17–22)

- **Demo refresh:** all 4 runtime markets returned `observed`. Afterwards, the hypothetical trades and the frozen stress, Replay and scenario results were identical.
- **Restart:** the ordinary process was stopped and restarted at 16:58:33Z. The new process produced a Solana heartbeat at 16:59:03Z and a tracking mark at 16:59:08Z.
- **Jupiter reconciliation:** history sync complete. All 277 fills have chain-verified notional, with zero replay discrepancies. The cash balance stays `opening_cash_unknown` because there is no opening statement (D).
- **Upgrade:** a populated pre-0026 dump applied all 30 migrations without duplicate fills or evidence. Afterwards 115 instructions are attributed and 263 are demoted to `unattributed`. Its legacy checkpoints force one full re-verification.

### Validation (§14)

| Check | Result |
|---|---|
| Lint, typecheck, tests (23 files, 227 tests) and production build | Pass |
| Clean migrations on an empty PostgreSQL database | 30/30 |
| Upgrade migrations from the populated pre-0026 schema | Pass |
| Seed | Idempotent: 1 portfolio and 2 sources after two runs |
| Built-server HTTP smoke | Covered by the acceptance run |
| `npm audit` | 0 vulnerabilities |
| GitHub PostgreSQL CI | Read from the pull request |

## Outstanding items (§15)

No category A (independently implementable) item is open.

| Item | Category | Precise missing input |
|---|---|---|
| Kalshi history through Predexon | B | Predexon returns `market_history_acquisition_failed` for `KXBTCVSGOLD-26`. Prediction.com covers the same market. |
| Provider fees for Hyperliquid outcomes, Jupiter and Demo Polymarket copies | B | No published machine-readable fee schedule. Scenarios and Replay use explicit fee assumptions. |
| Continuous native Polymarket and Kalshi history | B / C | Native endpoints return sampled history, so hourly coverage depends on the Predexon and Prediction.com archives. Continuity is never claimed. |
| Jupiter book history before tracking began | C | There is no upstream archive of JUPUSD books. Knowledge mode starts from recorded books, and research mode uses qualified last trades. |
| `close_up` / `close_down` opening values and verified past-touch evidence | C | Independently verified oracle opening values. |
| DFlow wrapper valuation | C | A genuine, separately attributable DFlow wrapper book. |
| Full Jupiter balance and P&L reconciliation | D | An independent opening-cash or account statement for the approved wallet. |
| Private Kalshi account, and populated Polymarket and Hyperliquid accounts | D | A signed private Kalshi scope, and populated approved Polymarket and Hyperliquid accounts with statements. |
| Production authentication, deployment, licensing display terms, and a long quota soak | E | Release approval (Phase 11). |

All category-A backend acceptance gates are closed. Final acceptance belongs to the maintainer review of PR #11. Items B–E stay open until the inputs named above are available.
