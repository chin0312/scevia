# Demo runbook

Local, private demonstration of the Scevia MVP. Nothing here deploys publicly. Never commit `.env`, `web/.env.local` or anything under the backend's `.local-demo/`; never print database URLs or bearer tokens.

## Start

1. Backend (demonstration database `scevia_demo`, port 3087), from the backend checkout after `npm run build`:
   `NODE_ENV=development HOST=127.0.0.1 PORT=3087 CORS_ORIGINS=http://localhost:5173 DEMO_CAPTURE_AUTHORIZED=YES DEMO_DATASET_PATH="$PWD/.local-demo/curated-overlap.json" node dist/server.js`, with `DATABASE_URL` pointing at `scevia_demo` (from your local `.env`; the provider key name there is `PREDICTION_COM_API_KEY`).
2. Frontend, in `web/`: `VITE_SCEVIA_NATIVE=1 npm run dev`, then open http://localhost:5173/overview. `web/.env.local` (mode 600) holds the local backend URL and token.
3. The Sample appears as "Sample portfolio". The Development fixture is only shown with `?devWorkspaces=1` in a development build.

## Before the demo

- Refresh marks: the data-status pill in the top bar → *Refresh now*. The frontend follows `refreshCoverage.nextOffset` through successive pages of up to four markets, until all 47 markets have been attempted and reports each market's tracking state. The backend allows 8 refresh batches a minute, so a full refresh pauses once for about a minute (the status pill keeps spinning) and then continues; it takes more than a minute when a request limit is reached. Current quote eligibility follows the source’s freshness policy. A completed sweep can still report stale, closed or failed markets.
- Rate limits: about 100 requests a minute per client; market history about 10 a minute; allocation history about 8 a minute. If a page shows "rate limited", wait a minute and use *Try again*. Avoid opening many research tabs in quick succession.

## Reset

- Reset the Sample to its captured state: `POST /v1/sample` with `{"resetFromPortfolioId": "<current Sample id>"}`. Holdings, history and identity come from the capture again; user scenarios are separate and kept.

## Rollback

- To return to the previous 16-market capture, start the backend with `DEMO_DATASET_PATH=.local-demo/curated-live-readiness.json` and reset the Sample as above. Both captures stay on disk; only one Sample is offered at a time.

## Demo path (25 steps)

1. Overview, All platforms: hero value and net P&L, period control.
2. Summary: change over the selected period, movers, events resolving soon.
3. Platform switch: Polymarket, Kalshi, Jupiter, Hyperliquid (counts and official marks), back to All.
4. Tiles: realized, unrealized, capital committed, cash *By account*, win rate.
5. Allocation donut and upcoming resolutions.
6. Holdings table: open, recently closed, activity.
7. Position detail: classification, official link, mark history, exits.
8. Analytics: performance report (value, TWR, drawdown, monthly heat, trailing returns).
9. Composition: Category, then Region → Event → Position; switch bases (value, gross cost, cost with fees, positions).
10. Allocation history by category and by platform.
11. Attribution: net P&L bridge; realized by platform and market; exits drawer.
12. Trading research: cohorts, research groups; Maker/Taker (no reported role → stated, not split).
13. Calibration: 9 resolved observations.
14. Risk: summary and tiles.
15. Concentration by event, category, platform, account; edit limit.
16. Overlap and relationships (verified rules only).
17. Correlation: recent window and custom window.
18. Settlement outcomes: worst and best path per settlement asset.
19. Liquidity: observed books, covered at top bid.
20. Resolution calendar and horizon.
21. Scenario Lab: modify current portfolio, add a hypothetical position (fees via the venue's schedule or unavailable).
22. Analyze and save; Compare with the baseline.
23. Historical Replay: enter held instruments on a past date, evaluate, save.
24. Portfolio: accounts, sources, transactions, coverage (read-only Sample).
25. Settings reporting currency, Notifications, Help; close on Overview.

## Private capture and database

The active capture is `curated-overlap.json`, captured at 2026-12-08 18:52 UTC. It contains 47 markets (7 Polymarket, 21 Kalshi, 10 Jupiter, 9 Hyperliquid), 105 captured quote rows and 100 hypothetical executions. The local file's SHA-256 is `f022b05cd9082bcb81d9a131a9cf7a198001bb40e02d5edb1475531fc5f35d01`. Previous captures remain available for rollback.

The capture and PostgreSQL evidence are separate inputs. Use the existing authorized `scevia_demo` database as the source for an approved, access-controlled PostgreSQL custom-format export. Store the export and capture outside Git with owner-only permissions. For the same trusted local owner, restore into a new empty database with `pg_restore --no-owner`, run `npm run db:migrate` against that database, then compile and start the services above. Preserve the original owner identity in this private rehearsal. The operator must use an export approved for the intended audience and retention. Historical marks, canonical identity aliases, FX, binary reviews, reviewed market relationships and persisted results come from PostgreSQL. A copy of just the JSON is insufficient. Without an approved full export, a fresh environment needs a separately prepared evidence import.

Read `GET /v1/sample` before any reset. A persisted Sample takes precedence over the configured capture path. Compare its capture timestamp, catalog revision and trade count. A Sample recreated from JSON can have a different catalog revision and may lose access to previously reviewed aliases. Run acceptance with a separate database and endpoint. Do not reset the demo workspace to launch acceptance.

## Fixture backup

Run `VITE_SCEVIA_NATIVE=0 npm run dev` in `web/` and open `/overview?devWorkspaces=1` in a separate local browser context. Choose the fictional Sample. Show Overview and platform scopes, Analytics and Composition, Risk and Overlap, then build and compare a hypothetical Scenario and run Replay. Identify the records as fictional. If the Live Sample is partial, switch explicitly to this backup and identify the changed workspace.

The compiled build uses same-origin `/v1/`. Hosted identity-provider sign-in and owner provisioning remain separate release checks under the [deployment runbook](../backend/docs/DEPLOYMENT_READINESS.md).
