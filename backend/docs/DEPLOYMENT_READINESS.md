# Railway deployment preparation

Use one application service and one persistent PostgreSQL service. No service has been provisioned.

## Service settings after the frontend merge

Use the repository root and Node 24. Configure the commands in Railway service settings or the project's existing Railway Infrastructure as Code. Start with one application replica and keep it awake if continuous workers are enabled.

| Setting | Value |
| --- | --- |
| Build | sh backend/deploy/railway-build.sh |
| Pre-deploy | npm run db:migrate --prefix backend |
| Start | sh backend/deploy/railway-start.sh |
| Readiness check | /readyz |
| Listening port | Railway-provided PORT |

The build requires the merged frontend and its lockfile. Keep pre-deploy limited to database work. Railway runs it in a separate container. The startup script serves the compiled SPA on the same origin as the API. API, documentation and missing static paths retain ordinary HTTP errors. Use /healthz for process liveness and /readyz for PostgreSQL connectivity. Hosted database connections require verifiable TLS. Keep TLS overrides out of the database URL. For Railway PostgreSQL, obtain the public root certificate from the authenticated database container at `/var/lib/postgresql/data/certs/root.crt` and match its SHA-256 fingerprint to the database deployment logs. Set the multiline PEM in the application’s `DB_SSL_CA_PEM` variable so both pre-deploy migrations and startup trust the same root. `NODE_EXTRA_CA_CERTS` is also supported when its file is available to both processes. Never copy the database signing key. [Railway pre-deploy](https://docs.railway.com/deployments/pre-deploy-command) · [Railway health checks](https://docs.railway.com/deployments/healthchecks)

## Runtime profiles

| Profile | Authentication and data |
| --- | --- |
| local | Loopback and the ignored development bearer. Uses existing authorized local acquisition and tracking. |
| hosted_demo | External authentication with pre-provisioned owners. HOSTED_SAMPLE_DATA_AUTHORIZED=YES and an absolute DEMO_DATASET_PATH permit an approved captured Sample. |
| production | External authentication with pre-provisioned owners. Public signup, provider activation and Sample distribution require separate release validation. |

Hosted profiles require DATABASE_URL, DB_SSL=true, explicit CORS_ORIGINS, EXTERNAL_AUTH_ISSUER (HTTPS), EXTERNAL_AUTH_AUDIENCE (the API audience) and EXTERNAL_AUTH_PUBLIC_KEY_FILE (absolute path to the issuer's RS256 SPKI public key). Hosted mode rejects DEV_AUTH_TOKEN. Rotate the public key through a planned redeploy with the issuer. An access token must have a valid signature, issuer, audience, subject and lifetime. Map the exact issuer and subject to an existing owner by provisioning users.auth_subject as JSON.stringify([issuer, subject]). The frontend must obtain an API access token from the selected issuer and use same-origin API paths. [JWT verification contract](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md)

Use only approved owner-scoped Sample configuration and shared market, lifecycle and FX evidence. Export those separately from private wallets and unrelated development records. The 16-market capture stays outside Git. See [Sample readiness](SAMPLE_LIVE_READINESS.md).

## Public read-only demo

`AUTH_MODE=public_demo` (only with `DEPLOYMENT_PROFILE=hosted_demo` and production runtime) serves an unauthenticated, read-only demo:

- Every visitor reads as the pre-provisioned owner `PUBLIC_DEMO_PRINCIPAL_ID`. No external issuer is required, and `DEV_AUTH_TOKEN` is still rejected.
- Reads are allowed. So are the non-GET routes that compute without storing anything (`PUBLIC_DEMO_COMPUTATIONS` in `src/http/app.ts`):
  - scenario baseline, evaluation and comparison;
  - overlap and conditional settlement;
  - aligned references and Historical Replay evaluation.
- The hosted Sample is valued at its persisted authorized capture time (`PUBLIC_DEMO_CAPTURED_VALUATION`, default `YES` in `public_demo`; `NO` restores request time). Valuation returns `valuationClock: authorized_capture` and its `asOf`; every analytical read the frontend makes (performance, reporting, composition, allocation history, exposure, settlement, scenario baselines) uses that cutoff, so the public Sample has one stable snapshot. Coverage at the capture was validated on the staging copy of the approved database (47 markets, 100 trades): complete USD value, every open holding on a fresh reference, every FX leg available. Later tracker observations were checked and qualify no better, and they are not part of the capture, so the cutoff is not moved past it. Actual, Paper and independent Replay clocks are unchanged.
- Deterministic analytical reads are reused in process under the PostgreSQL snapshot they observed (`src/http/read-cache.ts`); no Redis or other service is needed. See `PERFORMANCE.md`.
- Every other write answers `403 read_only_demo`. The frontend shows "This public demo is read-only."
- Set `REQUESTS_PER_MINUTE` (for example 600) so the Scenario Lab's parallel previews fit.
- Independent scenarios (Build from scratch, the Lab's research example) need the demo owner's simulation collection, which the read-only gate can't create at request time. Provision it once with `PUBLIC_DEMO_PRINCIPAL_ID=<owner> npm run demo:provision` (idempotent). Previews and evaluations in it persist nothing; saving stays refused. Without it, the Lab says building from scratch isn't available.
- The hosted database must already hold the owner, the Sample portfolio (its capture is stored with it) and the shared market, lifecycle, FX and review evidence. Copy those from an approved environment; never copy private wallets or unrelated workspaces.

## Recovery and rollout

Take and rehearse a database backup before migration. Retain the previous artifact and its schema compatibility requirements. Roll back the application only while the schema remains compatible. If rollback requires a schema restore, restore the backup to a separate PostgreSQL instance and verify ownership and evidence before switching. Record the backup cutoff and account for later writes. Verify graceful SIGTERM and lease recovery.

After PR #1 merges, build the real frontend, verify browser authentication and signed-out behavior, test the production ingress rate budget and confirm PostgreSQL TLS. Validate the approved Sample import and restart on the intended host. Hosted provider acquisition is disabled by default. Verify the deployment rights, intended audience and data retention before granting each source flag. Never copy local evaluation flags into hosted configuration as a substitute for approval.

The current PR #1 artifact was built from a temporary read-only source export. A local built-server test loaded its Replay deep link, loaded the hashed Vite bundle, returned a JSON 404 for an unknown API path and passed database readiness. A separate production-mode HTTP regression checks external owner isolation, rejection of the development bearer, and wrong-audience and unprovisioned claims. The compiled server also started in hosted-demo mode against disposable PostgreSQL using a trusted local TLS certificate. Migrations, readiness, the SPA route and the signed-out gate passed. Browser identity, Railway TLS and worker rights still require the intended environment.

The audited PR #1 build still selects live mode through Vite development flags and sends its requests under the local development proxy prefix. Before a hosted release, the frontend integration must enable live mode in the intended hosted profile, replace that transport prefix with the same-origin API route, and attach issuer access tokens through its runtime authentication flow. Do not inject the local bearer in a production bundle. Serving the compiled HTML and bundles does not establish browser API authentication.

## Hosted source and worker configuration

These flags apply only to externally authenticated hosted_demo or production profiles. Each must be explicitly set to YES. Keep all others unset or NO. Local settings never grant hosted access. The public market endpoints can serve approved data to the configured application audience. Restrict ingress separately if the data is only approved for private demonstration.

| Capability | Hosted authorization and dependencies |
| --- | --- |
| Polymarket public market data | HOSTED_POLYMARKET_MARKET_DATA_AUTHORIZED. The market stream separately requires HOSTED_POLYMARKET_MARKET_STREAM_AUTHORIZED and the tracking worker. |
| Polygon resolution verification | HOSTED_POLYGON_RPC_AUTHORIZED with the server-side HTTPS POLYMARKET_POLYGON_RPC_URL, plus HOSTED_POLYMARKET_CTF_RESOLUTION_AUTHORIZED for supported CTF proof. Requires Polymarket public market authorization. No hosted wallet synchronization is enabled. |
| Kalshi public market data | HOSTED_KALSHI_MARKET_DATA_AUTHORIZED and KALSHI_ENVIRONMENT=production. No exchange account credential is used. |
| Jupiter Prediction | HOSTED_JUPITER_POLYMARKET_AUTHORIZED and HOSTED_JUPITER_KALSHI_AUTHORIZED with JUPITER_API_KEY. Both upstream approvals are needed because the existing service exposes both families. Public historical execution collection also needs HOSTED_JUPITER_EXECUTION_FEED_AUTHORIZED and the tracking worker. Forecast and private wallet ingestion remain local. |
| Hyperliquid and Manifold | HOSTED_HYPERLIQUID_MARKET_DATA_AUTHORIZED or HOSTED_MANIFOLD_MARKET_DATA_AUTHORIZED. Manifold remains MANA-only. Optional Hyperliquid underlying context needs HOSTED_COINGECKO_HYPERLIQUID_CONTEXT_AUTHORIZED and a CoinGecko Pro key. |
| Predexon and Prediction.com | Set HOSTED_PREDEXON_POLYMARKET_MARKET_DATA_AUTHORIZED, HOSTED_PREDEXON_KALSHI_MARKET_DATA_AUTHORIZED, HOSTED_PREDICTION_POLYMARKET_MARKET_DATA_AUTHORIZED, or HOSTED_PREDICTION_KALSHI_MARKET_DATA_AUTHORIZED individually. Set the selected service credential server-side, including PREDICTION_COM_API_KEY for Prediction.com. |
| FX acquisition | HOSTED_ECB_FX_AUTHORIZED, HOSTED_KRAKEN_USDC_FX_AUTHORIZED, HOSTED_COINGECKO_PUSD_FX_AUTHORIZED, and HOSTED_COINGECKO_JUPUSD_FX_AUTHORIZED act independently. CoinGecko requires the existing Pro or Demo credential. Bounded historical backfill additionally needs FX_ARCHIVE_AUTHORIZED=YES (hosted: HOSTED_FX_ARCHIVE_AUTHORIZED=YES). Each source keeps its own schedule and backoff (ECB at its publication window, Kraken every 15 minutes, CoinGecko every 20 minutes per token), so one failing source never delays another. FX_REFERENCE_RETENTION_DAYS (1–366) sets the window after which intraday references are compacted to one per day; daily archives and ECB fixings are kept. DefiLlama evaluation retains its separate local archive path. |
| Shared market worker | HOSTED_MARKET_TRACKING_AUTHORIZED and MARKET_TRACKING_RETENTION_DAYS. Tune MARKET_TRACKING_INTERVAL_MS within its supported range. The worker services eligible shared markets for owned workspaces and uses existing leases and budgets. Hosted account collection is disabled and local account allowlists have no effect. |

Secrets belong in application service variables or narrowly readable runtime mounts. Only the configured public issuer verification key may be bundled as a public artifact. Use an isolated authorized database to rehearse the Sample import, including native identities, outcome mappings, lifecycle evidence, archived quotes and required FX. Validate the private manifest before importing it, provision the external owner, and use the ordinary /v1/sample initializer. Copy approved evidence only and independently reconcile the seven open holdings and both settlement postings. A hosted configuration flag records operator authorization. It does not certify a provider license or deployment health.

## PR #16 deployment handoff

Deployed on 2026-12-10; see the release record below. Every step below is a maintainer action. Secrets stay in Railway variables or private files and never go into Git, issue comments or command lines that get recorded.

**Before merging, prevent an unprepared auto-deploy.** The production service deployed main after PR #15 merged. If the service deploys main automatically, a PR #16 merge would start the new build against a database that has neither the revised Sample nor the research evidence. The app would still serve, but the research example would be incomplete and Build from scratch would be unavailable. Before merging, do one of the following:
- pause automatic deploys for the service;
- prepare the database first (steps 2–5), then merge.

| # | Step | Needs |
| --- | --- | --- |
| 1 | **Backup and rollback.** Take a PostgreSQL backup and record its cutoff. Keep the PR #15 deployment (`c02acbd`) available for rollback. No new migration was added after PR #15 (same `drizzle` set), so an application rollback stays schema-compatible. | Railway access, maintainer approval |
| 2 | **Revised Sample.** Approve the 46-market capture (97 trades, 32 open holdings). Build the sanitized export with `backend/deploy/copy-demo-database.sh` (`EXPECTED_MARKETS=46 EXPECTED_TRADES=97 EXPECTED_OPEN_HOLDINGS=32`, a reviewed `APPROVED_EVIDENCE_SQL`, a disposable `scevia_stage_*` database). Restore it over authenticated private transport. Alternatively, revise the existing Sample with the ordinary `/v1/sample` initializer. A reset creates a new Sample portfolio and leaves the previous one in place. | Sample approval, database credentials |
| 3 | **Research evidence.** The nine research markets need their canonical market, lifecycle and archived quote evidence at 2026-12-09T16:00:00Z, plus USDC/USD and JUPUSD/USD FX. Copy only this approved shared evidence and no private records. | Evidence approval, database credentials |
| 4 | **Dataset and flags.** Set `HOSTED_SAMPLE_DATA_AUTHORIZED=YES` and an absolute `DEMO_DATASET_PATH` to the approved capture on a private runtime mount. The research example's categories come from it; without it the example is incomplete. Keep `REQUESTS_PER_MINUTE` at a value that fits the Lab (see `PERFORMANCE.md`; the default 100 was exhausted by automated acceptance runs from one address). | Railway variables and volume, maintainer approval |
| 5 | **Migrations and owners.** Railway's pre-deploy runs `npm run db:migrate --prefix backend`. Then run `PUBLIC_DEMO_PRINCIPAL_ID=<owner> npm run demo:provision` once against the production database. It is idempotent and creates the owner's simulation collection. | Database credentials |
| 6 | **Order.** Steps 1–5, then merge, then deploy (or resume auto-deploy). Never deploy before steps 2–5. | Maintainer authorization |
| 7 | **Health and reconciliation.** Check `/healthz` and `/readyz`. Confirm `product-capabilities` reports `hosted_demo` and `readOnlyDemo`. Check that `/v1/sample` shows 46 markets and 97 trades, that tracking valuation prices all 32 open holdings with a complete USD value, and that `/v1/scenario-examples/research` returns `complete: true` with nine markets. | Public URL only |
| 8 | **Browser acceptance.** Run `node web/scripts/accept-public-demo.mjs` only against an isolated copy, since it refuses non-loopback hosts. On production, repeat the same journey manually (Sample pages, Lab, research example with three variants, Replay) at desktop and mobile widths. | Reviewer |
| 9 | **Monitoring (#20).** Repeat the one-, four- and eight-reviewer workload against the public URL and compare with the PR #15 production baseline. Record 429s and p95 from Railway HTTP logs. | Railway logs |

Rollback: redeploy `c02acbd`. If the Sample or evidence import must be undone, restore the step 1 backup to a separate instance, verify it, and switch only after that check.

### PR #16 production release record (2026-12-10)

- **Revision:** merged main `0dc72c233bbc9e7dee043e6672f4906634562916` (tree identical to the approved HEAD `7b8fc34`). Required CI passed. The previous executable was `c02acbd`, served by docs-only deployment `628b0a6`. The service has no deployment triggers, so automatic deploys stay off.
- **Backup:** a custom-format `pg_dump` of the production database, taken from inside the PostgreSQL service at 2026-12-10 08:43:20 UTC. It was restored to a scratch database and verified (2 portfolios, 1 owner, 39 migrations). It is kept privately outside Git. PR #16 adds no migrations (39 in both trees; no `backend/drizzle` or `backend/src/db` changes since `c02acbd`), so redeploying `c02acbd` stays schema-compatible.
- **Import:** one transaction with preconditions, built from a staging copy of the backup. It adds:
  - the revised Sample created by the ordinary `/v1/sample` initializer from the approved 46-market capture, with provider acquisition disabled (1 portfolio, 4 file-import accounts, 4 import batches, 46 simulation-scoped markets, 92 instruments, 36 events);
  - 2,187 archived observations for the nine research instruments (all at or before 2026-12-09T16:00:00Z);
  - 42 USDC/USD and JUPUSD/USD references.

  Nothing was updated or deleted. The previous Sample portfolio is kept. A rehearsal on a second backup copy matched the staging result for all 49 tables, and production row counts after release match the rehearsal.
- **Configuration:**
  - unchanged: `hosted_demo`, `public_demo`, the existing public owner, database TLS, CORS, `REQUESTS_PER_MINUTE=600`, no provider acquisition flags;
  - added: `PUBLIC_DEMO_CAPTURED_VALUATION=YES`, `HOSTED_SAMPLE_DATA_AUTHORIZED=YES`, `DEMO_DATASET_PATH=/data/demo/sample-r2.json`;
  - the capture (SHA-256 prefix `a8217d29`) is on a new 5 GB service volume mounted at `/data`, owner-only permissions.
- **Provisioning:** `npm run demo:provision` ran twice in the application container. Both runs returned the existing collection `73eecfb2…`, owned by the public owner. The owner has one simulation collection.
- **Outage:** attaching the volume made Railway remove the running deployment and build the service source (merged main) immediately. The public URL was unavailable for about one minute until the new deployment passed `/readyz`. The data import had been rehearsed and was applied during that build. A second as-is redeploy picked up the new variables with one failed health probe. **Attach volumes before a release window, or expect a redeploy from source.**
- **Rollback:** redeploy `c02acbd` (`railway redeploy --commit c02acbd…`) and unset the three added variables. The imported rows are additive and readable by the previous executable. Restoring the backup is a separate, approved operation on a new instance.

Production acceptance passed at the public URL; see `PERFORMANCE.md`.

### PR #25 production release record (2026-12-10 UTC): CoinGecko benchmarking

- **Revision:** PR #25 squash-merged as `a98083b7a950f196428bb64f8c87a76035f6df33`, tree identical to the approved HEAD `a410fb6`. Required CI (`backend`, `check`) passed on both. Production previously ran `0dc72c2` (deployment `473314f8`). The service still has no deployment triggers; this release was deployed manually.
- **Schema and data:** no migrations or dependency changes since `0dc72c2`. No database writes, no volume change, no Sample import or refresh. Rollback stays schema-compatible.
- **Configuration (set with `--skip-deploys`, then one deploy):**
  - added `COINGECKO_PRO_API_KEY` (server-side, piped from the local environment, never printed) and `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=YES`;
  - unchanged: `hosted_demo`, `public_demo`, the public owner, database TLS, CORS, `REQUESTS_PER_MINUTE=600`, `PUBLIC_DEMO_CAPTURED_VALUATION`, `HOSTED_SAMPLE_DATA_AUTHORIZED`, `DEMO_DATASET_PATH`; no other CoinGecko gate was set, so FX, forecast, Hyperliquid and underlying context stay off.
- **Authorization:** the key's `/key` plan is reported as "Other" with Analyst-level limits (500 per minute, 500,000 monthly credits). CoinGecko's pricing page lists Analyst under the commercial licence ("Data provided by CoinGecko" plus a hyperlink; no redistribution). The maintainer confirmed on 2026-12-10 that this key's plan permits hosted display. If it is the hackathon key, access ends 31 Dec 2026; set `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=NO` before then unless a paid plan replaces it.
- **Deploy:** `railway redeploy --commit a98083b…` at 17:34:46 UTC; deployment `0e01d350` live at 17:36:49 UTC. A 2-second probe saw one `/readyz` 502 at 17:36:41 during the switchover (under 10 s, versus about one minute for PR #16).
- **Rollback:** redeploy `0dc72c2` (`railway redeploy --commit 0dc72c233bbc9e7dee043e6672f4906634562916`) and remove the two variables. To disable benchmarks only, set `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED=NO` and redeploy as-is: the capability turns off and the UI shows no control.

Production acceptance: see `BENCHMARKS.md` (Production acceptance).

## Continuous tracker runtime (PR #26)

- **Writer pool.** A public demo serves every visitor request through a read-only database session. Tracking, FX collection, gap detection and recovery write through a separate acquisition pool (`acquisitionDatabase`), so the tracker runs without a browser and visitors still cannot write. Notifications derived at request time are returned without being stored.
- **Clock.** `PUBLIC_DEMO_CAPTURED_VALUATION=YES` keeps the fixed-capture regression mode (every read at the capture cutoff). With `NO`, reads use the request time, and live coverage comes from the tracker.
- **Health.** `GET /opsz/tracking` reports per-provider held, open, fresh and failing quotes with classified reasons, FX source status (last attempt, last success, last observation, consecutive failures) and recovery job counts. `GET /v1/portfolios/:id/tracking/readiness` gives the user-facing state.
- **Priority.** Quotes are claimed by deadline: held quotes nearing expiry, held quotes missing or failed, markets changing lifecycle, other held markets, then watchlists and research. Request success and quote success are recorded separately, and rate limits honour `Retry-After`.
- **Recovery.** Gap detection runs every 15 minutes per portfolio and enqueues durable `history_recovery_jobs`. Jobs are leased (five minutes), resume after a restart and back off on errors; refusals are unsupported, empty histories are exhausted and reopened after 24 hours (at most three attempts). See METHODOLOGY › Continuous tracking.
- **Retention.** `MARKET_TRACKING_RETENTION_DAYS` and `FX_REFERENCE_RETENTION_DAYS` set the full-resolution window; older intraday rows are compacted to the last observation per series (instrument, source, method) and day, never deleted wholesale.
- **Operations health.** `GET /opsz/tracking` is served only with the deployment's `OPERATIONS_TOKEN` as a bearer token (404 otherwise).

### PR #26 acceptance notes

- **Market search in Build from scratch and Replay.** Polymarket and Kalshi text search use the Predexon or Prediction.com catalog. On a hosted profile they need HOSTED_PREDEXON_POLYMARKET_MARKET_DATA_AUTHORIZED and HOSTED_PREDEXON_KALSHI_MARKET_DATA_AUTHORIZED with PREDEXON_API_KEY, or the HOSTED_PREDICTION_* pair with PREDICTION_COM_API_KEY. Without them those two venues answer `provider_disabled`; Jupiter and Hyperliquid search, and adding markets from holdings, still work. Enabling them is an operator decision about the provider terms, not a code change. Jupiter search asks for each event's markets (`includeMarkets=true`); without it every Jupiter result had no market to choose.
- **Adding a searched market in the public demo.** Choosing a search result identifies the market through `POST /market-catalog/resolve`, which records its catalog identity and quotes. The public demo's read-only gate refuses it (`403 read_only_demo`), so the demo can search but can't add a new market; the picker says so. Allowing it means adding the route to `PUBLIC_DEMO_COMPUTATIONS`, which lets anonymous visitors trigger provider requests and shared catalog writes (rate limited to 12 a minute). That is an authorization decision for the maintainer.
- **One tracker per Jupiter key.** Two runtimes sharing one JUPITER_API_KEY hit Jupiter rate limits and briefly leave a Jupiter quote stale (the product shows a known subtotal, then recovers). Run one tracking runtime per key.
- **Soak status.** Unattended tracking ran about 18 hours in total across release candidates. Apart from the first sample after a restart, every sample was ready with all 32 holdings valued; the only non-200 answers were rate limits during load tests on the same runtime. No single build has completed 24 hours yet; that run is a production Beta requirement.
- **Empty archive answers.** Only Kalshi's native candlesticks and Hyperliquid candles can confirm that a period had no trade. An empty answer from Predexon, Prediction.com or Polymarket's sampled history ends as `provider_coverage_unverified` and is retried; it never becomes a carried last observation.

### PR #26 production release record (2026-12-15 UTC): current-clock Sample and continuous tracking

- **Revision:** PR #26 squash-merged as `7f5355473f9de9f9f082cc4e3ebb0bb7085bfec5` (tree identical to the approved HEAD `22f10fe`); `CI` and `Backend` passed on main. Production previously ran `a98083b` (deployment `0e01d350`). The merge did not trigger a deployment; `railway redeploy --commit 7f53554…` created deployment `e4fd489b-aa35-4b1e-b418-c18d6f6e80c0`, live at 09:50:34 UTC.
- **Backup:** custom-format `pg_dump` taken inside the PostgreSQL service at 09:47:07 UTC, restored to an isolated scratch database and verified (39 migrations, 1 owner, 3 portfolios, 49 tables). Kept privately outside the repository.
- **Schema and data:** the pre-deploy step applied migrations 0039 and 0040 (a new `history_recovery_jobs` table and defaulted columns on `market_tracking`). Both are additive, so the previous executable remains schema-compatible. No Sample import, transaction change or manual evidence import: missing ECB, PUSD and recent market history are acquired by the tracker and recovery jobs.
- **Configuration (set with `--skip-deploys`, then one deploy):**
  - `PUBLIC_DEMO_CAPTURED_VALUATION=NO`;
  - `HOSTED_MARKET_TRACKING_AUTHORIZED=YES`, `MARKET_TRACKING_RETENTION_DAYS=90`, `FX_REFERENCE_RETENTION_DAYS=90` (default 5-minute market interval);
  - `HOSTED_POLYMARKET_MARKET_DATA_AUTHORIZED`, `HOSTED_KALSHI_MARKET_DATA_AUTHORIZED` with `KALSHI_ENVIRONMENT=production`, `HOSTED_HYPERLIQUID_MARKET_DATA_AUTHORIZED`, `HOSTED_JUPITER_POLYMARKET_AUTHORIZED`, `HOSTED_JUPITER_KALSHI_AUTHORIZED` and `JUPITER_API_KEY`;
  - `HOSTED_ECB_FX_AUTHORIZED`, `HOSTED_KRAKEN_USDC_FX_AUTHORIZED`, `HOSTED_COINGECKO_PUSD_FX_AUTHORIZED`, `HOSTED_COINGECKO_JUPUSD_FX_AUTHORIZED`, `HOSTED_FX_ARCHIVE_AUTHORIZED`, reusing the existing `COINGECKO_PRO_API_KEY`;
  - a new `OPERATIONS_TOKEN`;
  - unchanged: `hosted_demo`, `public_demo`, the public owner, database TLS, CORS, `REQUESTS_PER_MINUTE=600`, `HOSTED_SAMPLE_DATA_AUTHORIZED`, `DEMO_DATASET_PATH`, `HOSTED_COINGECKO_BENCHMARK_AUTHORIZED`. Predexon and Prediction.com stay disabled, and `POST /market-catalog/resolve` stays outside the public allowlist.
- **Service:** one replica, sleep disabled, health check `/readyz`. Local trackers that shared the Jupiter key were stopped before the deploy.
- **Result:** `valuationClock: request_time`; 46 markets, 97 simulated trades and 32 open holdings as approved. All 32 holdings were valued within minutes of startup, with fresh quotes from all four venues and no missing FX. `/opsz/tracking` answers only with the operations token.
- **Rollback:** redeploy `a98083b` (`railway redeploy --commit a98083b7a950f196428bb64f8c87a76035f6df33`) and set `PUBLIC_DEMO_CAPTURED_VALUATION=YES` and `HOSTED_MARKET_TRACKING_AUTHORIZED=NO`. To keep this executable on the fixed capture instead, set only those two variables and redeploy as-is. A schema restore is a separate operation on a new database.
- **Public demo limits:** Build from scratch cannot add markets because every addition goes through `POST /market-catalog/resolve`, and Polymarket and Kalshi search needs an aggregator. The cross-venue research example, portfolio scenarios and Historical Replay use registered markets and work.

### PR #24 integration contract

PR #24 consumes these interfaces and must not duplicate them:
- `GET /v1/portfolios/:id/tracking/readiness` → `{ asOf, state, clock, held, markets, recovery }`; `state` is one of `ready`, `updating`, `initial_sync`, `temporary_interruption`, `recovery_required`, `unsupported`.
- `GET /v1/portfolios/:id/tracking/valuation?currency=&asOf=` → the request-time valuation; `asOf` (at most a day back) pins a second currency to the same evidence.
- `GET /v1/portfolios/:id/analytics/position-episodes?netSeries=daily` → `tradingRealized.netPoints[]` with optional `carried` and `stale` counts; hourly points when the period is two days or shorter.
- `GET /opsz/tracking` for operations only; it is not a product surface.
- Writes stay behind the read-only gate in the public demo.

### Request cost (measured)

Measured in the accelerated harness for one Kalshi market: 170 provider requests over 12 hours including the outage and rate-limit retries, against 144 nominal quote refreshes at the five-minute cadence (plus hourly metadata). Hyperliquid quotes have a two-minute freshness window and refresh about every minute. For the Sample's 32 held markets (25 on five-minute venues, 7 on Hyperliquid) that is about 25 × 300 + 7 × 1,500 ≈ 18,000 requests a day, all on public endpoints except Jupiter (keyed). CoinGecko uses two credits per hour per token (PUSD, JUPUSD), about 96 credits a day, plus one archive call per recovered stablecoin range. ECB and Kraken are free. These are estimates from the configured cadences and one measured harness run, not a billing record. No paid infrastructure, Redis or message broker is required.

