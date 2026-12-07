# Integrated backend acceptance

`scripts/acceptance.ts` is the reusable acceptance runner. It drives the ordinary listening server through its public HTTP routes only. It does not import service code, call providers directly or write to the database. One command runs the whole §13 journey in order and writes a JSON report:

```bash
npm run build
npm run acceptance -- --plan .local-demo/acceptance/plan.json --spawn --regression --report .local-demo/acceptance/report.json
```

| Flag | Effect |
|---|---|
| `--plan <file>` | Required. Markets, scenarios and replay configurations to use. Copy [`acceptance-plan.example.json`](acceptance-plan.example.json) into the git-ignored `.local-demo/` and fill in the account placeholders. |
| `--spawn` | Starts the server with the normal startup command (`npm start`, the built `dist/server.js`), restarts it at step 20 and stops it at the end. Without it the runner uses an already listening server at `SCEVIA_ACCEPTANCE_URL` (default `http://127.0.0.1:$PORT`, port 3011), and step 20 is reported as not run. |
| `--regression` | Step 23 runs `npm run check` (lint, typecheck, tests, build). GitHub PostgreSQL CI is read separately from the pull request. |
| `--report <file>` | Writes every step's status and the financial figures it observed. |

The runner reads `DEV_AUTH_TOKEN` from the environment or `backend/.env` and never prints it. Provider credentials stay in the server's environment, so the runner never holds them. It exits non-zero when any step fails or is not run. Requests that hit a route's per-minute budget (HTTP 429) wait for `Retry-After` and retry, up to three times.

## Steps and pass conditions

A step passes only on actual results. An HTTP 200 that carries an unavailable financial value fails the step and names the missing input.

| # | Step | Routes | Passes when |
|---|---|---|---|
| 1 | Start the ordinary backend | `npm start`, `/healthz`, `/readyz`, `/v1/providers` | Healthy and ready. |
| 2 | Discover and register genuine markets | `/v1/market-data/search`, `/v1/market-catalog/kalshi/search`, `/v1/market-evidence/jupiter-prediction`, `/v1/market-evidence/hyperliquid`, `POST /v1/market-evidence`, `/v1/market-references` | Every venue's discovery returns markets. Each planned market registers with two outcomes. Each venue has two or more registered native markets, at least one with a recent current reference. |
| 3 | Acquire and persist observations | `POST /v1/market-references/history` (native, then `predexon` / `prediction` fallback) | Every venue has persisted historical observations. Fallback rows report their own status. |
| 4 | Initialize the Demo | `GET/POST /v1/demo` | The four-venue Demo exists. |
| 5 | Native balances | `/portfolios/:id/accounting?view=detail` | Every venue has a cash account. Every balance, value and holding mark is known. |
| 6 | Consolidated reporting | `/analytics/reporting-performance` | Ending NAV is complete and equals Σ native value × point-in-time rate. |
| 7 | Overview | `/analytics/denominations`, `/accounting?view=summary` | Every denomination value is known. The Demo replay has zero discrepancies. |
| 8 | Analytics | `/analytics/performance` per settlement asset, over the accounts holding it | Net investment gain is known for each asset. |
| 9 | Risk | `/analytics/exposure` per held asset | Settlement risk is `exact`. |
| 10 | CoinGecko stress | `POST /analytics/underlying-stress` (no `asset`: every held bucket) | Two or more settlement-asset buckets and mapped positions. Every consolidated worst case is known. |
| 11 | Portfolio-based Scenario Lab | `/scenarios/baseline`, `/scenarios`, `/scenarios/evaluate` | Status `calculated`. |
| 12 | Independent Scenario Lab | `/simulations/:id/scenarios/...` | Status `calculated`. |
| 13 | Compare and freeze scenarios | `/duplicate`, `PATCH`, `/compare`, re-evaluate | Re-evaluation of the saved scenario is byte-identical. |
| 14 | Multi-venue Historical Replay | `/simulations/:id/replays/evaluate` (research and knowledge) | Four venues. Both runs `evaluated`. |
| 15 | Historical native and consolidated calculations | — | Ending − starting − investment gain equals the converted external flows. Every native ending is known. |
| 16 | Frozen Replay | `POST /replays`, `GET /replays/:id`, `/replays/compare` | Readback is identical to the saved result. A fee variant is saved and compared. |
| 17 | Demo refresh | `POST /v1/demo/refresh` | Runtime markets were attempted without acquisition failure. Marks do not move backwards. |
| 18 | Hypothetical trades | `/accounting/records` | Demo trade records are identical to before refresh. |
| 19 | Frozen analytical results | stress, replay and scenario readback | All identical to before refresh. |
| 20 | Worker restart and recovery | stop and start `npm start`, `/v1/providers`, accounting | The Solana stream resubscribes and tracking marks advance past the pre-restart mark. |
| 21 | Jupiter account reconciliation | `POST /provider-accounts/:id/sync?scope=history`, `/portfolios/:id/fills`, `/accounting` | Sync completes. Every fill has chain-verified notional. The account has zero replay discrepancies. |
| 22 | Upgrade compatibility | `pg_restore` of a populated pre-upgrade dump into a scratch database, `npm run db:migrate` | All migrations apply. No duplicate fills or Solana evidence. Attribution counts are reported. |
| 23 | Regression | `npm run check` | Passes. |

## Plan rules

- Every capital, execution, fee and scenario figure in the plan is an explicit hypothetical assumption. None is presented as a forecast.
- Markets must be genuine native markets on their own venue. Jupiter JUPUSD markets are registered as Jupiter instruments and are never priced from upstream Polymarket observations.
- Replay cash flows must not share an instant with another observation of the same replay. A market reference recorded at exactly the flow time has no defined order relative to the flow, so the engine reports TWR as unavailable at that point instead of dropping the move. Hourly archives close on the hour, so put flows off the hour (for example `12:30Z`).
- The scratch database name must contain `scratch`, `upgrade` or `acceptance`. Step 22 runs `pg_restore --clean` against it.

### Product capability journeys

Pass `--product-journeys` to add shared-catalog resolution, manual holding valuation,
ledger-derived trade research, pause/resume and four-venue denomination bundles.
Use `--product-only` for the catalog, manual and account checks in isolation or
`--bundle-only` for the portfolio-based and independent bundles. Run on a disposable
copy of the approved local database. The runner labels manually entered test
transactions as synthetic and uses genuine catalog marks. Optional `marketLinks`
in the plan provides the exact share URLs to validate. Without that field the
runner reports native-ID coverage and does not claim live paste-link coverage.
