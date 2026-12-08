# Sample live-data readiness

This checklist tracks the authorized four-venue Sample after PR #11. Initialize with the [local integration procedure](FRONTEND_INTEGRATION.md#start-the-four-venue-sample-in-local-integration). Keep captures, credential configuration, and private reports outside Git.

- [x] Reproduce a missing result on the merged backend. An ordinary-server check reached Sample Scenario evaluation, where the selected tracked scope had partial valuation and no eligible starting or ending value.
- [x] Run a complete runtime refresh sweep and verify worker acquisition across restarts. Send `offset: 0` with the existing portfolio ID and revision to `POST /v1/demo/refresh`, then pass back `refreshCoverage.nextOffset` and the newly returned revision until the offset is null. Each page retains the four-market bound. An attempted market can be closed, unavailable or pending. Display its actual status and consult `trackingCoverage` for the canonical mapping and worker attempt clocks. Existing callers can omit the offset and retain the original rotating refresh.
- [x] Verify fresh eligible held outcomes across all four venues, USD reporting FX and complete current valuation. Record each stale or missing leg and its cause.
- [x] Validate populated archival correlation on a genuine cross-venue Sample pair. Use `POST /v1/market-references/history` and supported provider cursors to extend the shared history when changing the Sample pair.
- [x] Extend the capture with a second verified settlement and historical reference. The expanded journey populated profitable and losing exits, both calibration surfaces, cash-inclusive composition, historical performance and tracked Risk.
- [x] Run populated Scenario, conversion, Replay and detail journeys and final PostgreSQL checks. Record any genuinely unavailable upstream capability separately from implementation work.

## First live sweep

The ordinary-server sweep visited all 15 configured markets once in four pages. Polymarket reported 3 observed. Kalshi reported 3 observed, 1 unavailable and 1 closed. Hyperliquid reported 4 observed. The 3 Jupiter requests exceeded the foreground wait and were reported pending. The selected Jupiter holding still showed a stale reference after the sweep. The three other selected held outcomes showed recent references.

The run independently checked 12 research exits, a verified 6 USD Kalshi payout, a 2.193 USD tracked Scenario, Paper conversion with 99.299 USD cash, and an 887.278851451453932959153062528 USD frozen Replay ending value. The selected history requests returned 4 Polymarket, 1 Kalshi, 4 Jupiter and 28 Hyperliquid observations. The reporting-currency correlation had zero paired changes. Cash-inclusive composition remained unavailable due to incomplete cash and inventory coverage. Neither result clears the live-data readiness gate.

Next check the completed Jupiter acquisitions and shared background tracking after the foreground timeout. Then choose real held markets with overlapping archive windows and backfill those pairs before revising the capture.

## Archived correlation

The recent-window reporting-currency request remains a qualified missing result. A separate archival check used genuine completed hourly observations for two existing USDC Sample outcomes from Hyperliquid and Polymarket. The common UTC window from December 4 at 10:00 through December 6 at 16:00, 2026 returned 39 paired price changes and a correlation of approximately −0.7627 from the normal API. This statistic describes the historical pair and does not establish related events, contract equivalence or future correlation.

To reproduce, choose two exact canonical outcomes with stored completed hourly references and the same settlement denomination. Put their IDs and hour-aligned UTC bounds in the private curated acceptance plan under `curatedSample.alignedPair` as `{ instruments, from, through }`. The ordinary-server curated runner asserts a finite coefficient and eligible paired changes. Preserve the recent-window qualification separately when judging current coverage.

## Current valuation and return windows

A later ordinary-server read during background acquisition returned seven open holdings with estimated marks across all four venues and an authoritative consolidated value of 4004.911871899262 USD. The independent reconciliation is 1002.533 USD plus 2004.73301 USDC at 0.9999 USD and 999.076198 JUPUSD at 0.998769 USD. The reporting API considered financial and FX coverage eligible at that cutoff. This is a successful point-in-time read, with no guarantee that subsequent quotes remain current.

The current capture's funding buckets begin at different times. A historical query starting before the last bucket's coverage start returned `history_starts_after_period_start`. The same server returned four populated consolidated time-weighted return points when starting at the last bucket's opening on December 6 at 13:37:15 UTC. The initial long-range query therefore needs capture coverage work. Extending today’s marks backward would misstate the return.

## Common-inception capture candidate

The disposable validation candidate aligns the four hypothetical capital openings to August 31, 2026 at 04:00 UTC. Market and event identities, original prices, all 36 execution timestamps and fees, and verified resolution evidence are unchanged. The approved 15-market source capture remains intact. The candidate passed the ordinary-server curated journey, produced cash-inclusive historical venue allocation and returned 99 eligible consolidated return points out of 101. Its ending point was qualified as outside the declared history interval on that run. Set `curatedSample.requirePopulatedHistory` to true in the private plan to assert both eligible returns and cash-inclusive composition.

Reproduce on an isolated copy of the authorized integration database with the original capture available:

```sh
cd backend
FX_ARCHIVE_AUTHORIZED=YES npm run fx:archive -- coingecko-jupusd 105
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const original = '.local-demo/curated-sample.json'
const candidate = '.local-demo/curated-common-inception.json'
const capture = JSON.parse(readFileSync(original, 'utf8'))
const inception = capture.capital.map((bucket) => bucket.openedAt).sort()[0]
capture.capital = capture.capital.map((bucket) => ({ ...bucket, openedAt: inception }))
writeFileSync(candidate, JSON.stringify(capture), { mode: 0o600, flag: 'wx' })
JS
npm run demo:dataset -- validate .local-demo/curated-common-inception.json
export DEMO_DATASET_PATH="$(pwd -P)/.local-demo/curated-common-inception.json"
```

Continue with the integration startup instructions using that dataset path. Only use the candidate to initialize a fresh disposable Sample or explicitly reset a disposable Sample. Existing owners keep their current portfolio on ordinary startup and refresh. The checked database had 107 CoinGecko daily JUPUSD references, with earliest observation August 26, and 426 stored Kraken USDC references. These counts include evidence already stored before the bounded backfill.

A separate restarted server with tracking enabled advanced quote clocks without a refresh request for Polymarket, Kalshi and Hyperliquid. The returned canonical mappings covered 15 of 15 Sample catalog entries. Two Jupiter markets still had consecutive worker failures over that run and no newer quote clock. The other Jupiter entry was not shown as a worker attempt. Sample identity and all hypothetical trades were unchanged. Stable four-venue acquisition still requires follow-up.

The ordinary-server regression baseline passed all 34 steps, including the populated PostgreSQL upgrade and backend restart. The candidate was validated separately using the same executable backend.

A serial Jupiter registration probe with the background worker disabled returned observed books for the two existing held-market candidates in 2.47 and 3.15 seconds. The third, discovery-only market returned HTTP 502 `market_evidence_unavailable` in 2.64 seconds. This confirms that the held candidates can provide genuine quotes and that concurrent/background freshness still needs investigation. The next step is to reproduce the shared-worker failure with provider-safe diagnostics, then replace the discovery-only candidate only if the replacement has verified identity, eligible prices and useful history.

## Worker clock and coverage follow-up

The Jupiter market metadata can be retrieved before its book. The worker previously bounded its post-acquisition quote lookup by the earlier metadata clock, which excluded the newly persisted book from its tracking status. Acquisition now returns the latest retrieval clock of its committed eligible quotes and the worker uses that cutoff without changing the lifecycle or freshness clock. A database regression verifies that the correct quote wins while an unrelated, later book stays outside the acquisition. Worker logs expose allowlisted failure categories, canonical IDs and retry counts without provider payloads. The refresh sweep accounts for disabled and unsupported entries explicitly.

The common-inception dataset is the documented configuration for new demonstration workspaces. It retains the original authorized observations and hypothetical executions. In an isolated clone the held Jupiter retry was brought due to avoid waiting out previous runs' accumulated backoff. The first observed cycle then reported an eligible mark for each of the seven open holdings, 4004.834533658834 USD consolidated value, and 101 eligible return points with an eligible ending return. Repeated and restarted readings are tracked separately below.

Two prospective live Jupiter replacements returned observed order books but zero eligible observations from the requested seven-day archive. The existing discovery-only entry remains explicitly unqualified pending a better-evidenced replacement.

### Repeated valuation and restart

The same common-inception workspace returned the following results. Each completed reading used eligible marks for all seven active holdings, and the restart preserved the portfolio, catalog revision and hypothetical trades.

| Check | Consolidated USD value | Eligible return points | Ending return |
| --- | ---: | ---: | --- |
| First completed cycle | 4004.834533658834 | 101 | Available |
| Following ordinary cycle | 4004.776069505834 | 101 | Available |
| Read after server restart | 4004.77797790723 | 101 | Available |

The held Jupiter book advanced on the first two cycles. The restarted read retained the latest eligible book within the existing freshness window. A fresh worker acquisition after restart still needs a separate observation. The curated research query produced 12 exits, including four positive and six negative converted net results. The remaining two were outside those positive/negative counts. The portfolio and market calibration were populated with one independently verified settled market. A single outcome remains limited evidence for calibration even though the calculation is usable.

To repeat the restart check, initialize a disposable workspace using the common-inception configuration. With continuous tracking enabled, record Sample identity, the active position marks, held market quote clocks, and `reporting-performance` ending coverage for two ordinary worker intervals. Stop and restart the built backend using the same database and authorized capture. Repeat the reads and confirm that holdings and hypothetical trades remain unchanged while the worker advances quote clocks. Use the existing startup flags and provider budgets. A recent quote retained across restart and a fresh quote acquired after restart are different checks.

### Additional verified resolution

The source for the expanded candidate is the private common-inception capture. Register `KXFEDDECISION-26OCT-H0` through `POST /v1/market-evidence` with `provider: "kalshi"` and `source: "native"`. The verified contract paid 1 USD per YES contract. Backfill both returned outcome IDs through `POST /v1/market-references/history` from `2026-10-21T18:00:00.000Z` through `2026-10-28T17:59:00.000Z`. The checked archive returned seven historical observations per side.

Use `npm run demo:dataset -- capture-shared PRIVATE_PLAN PRIVATE_OUTPUT` with that single native market, the existing USD funding bucket, and one explicitly hypothetical purchase of two YES contracts at `2026-10-22T04:00:00.000Z`. The assumed fee is zero. The eligible historical reference was 0.89 USD, so the purchase costs 1.78 USD and the verified payout contributes 2 USD. Append the captured market and quote to a copy of the common-inception capture, append the trade with its quote index shifted by the original quote count, and set the capture timestamp to the later of the two actual capture timestamps. Validate the result with `npm run demo:dataset -- validate .local-demo/curated-live-readiness.json`. The USD cash expectation rises from 1000.34 to 1000.56 and total supported payout rises from 6 to 8 USD. Keep the canonical journal, archived quotes and FX in the same authorized integration database. Existing Sample workspaces retain their captured inventory.

The expanded 16-market workspace cleared the ordinary-server curated acceptance with 37 hypothetical executions, four positive and six negative converted exits, 8 USD in independently checked payouts, two eligible samples in each calibration surface, and 101 eligible return points including its ending point. Cash-inclusive composition was populated. The archived cross-venue correlation retained its 39 paired changes. Frozen Replay readback remained 887.278851451453932959153062528 USD. The generated file is `backend/.local-demo/curated-live-readiness.json` and stays outside Git. In the private plan use `minimumCalibrationSamples: 2` and `requirePopulatedHistory: true`.

On a subsequent restart run of the common-inception workspace, the worker advanced the held Jupiter book from 02:57:35 to 02:58:42 UTC after restart. All seven open holdings retained eligible marks and the ending return stayed eligible. The expanded capture adds a fully settled position and passed the same restart sequence.

## Final acceptance

The expanded Sample retained its portfolio identity, catalog revision and all 37 hypothetical trades through two ordinary worker cycles and a restart. All seven open holdings had eligible marks and all 101 consolidated return points remained eligible. Complete valuations were 4004.909633933686 USD and 4004.904084488686 USD in the two cycles, and 4004.910068291012 USD after restart. The held Jupiter book advanced from 03:02:17 to 03:03:29 UTC across restart.

The ordinary-server baseline passed 34/34 and the curated step 35 passed. Lint, TypeScript, 245 backend tests, production build and PostgreSQL CI passed on the accepted executable revision. The discovery-only Jupiter market remains qualified. The replacement probes produced live books without eligible seven-day history. The two verified calibration outcomes demonstrate the feature with a small population.
