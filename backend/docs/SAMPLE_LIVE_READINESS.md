# Sample live-data readiness

This checklist tracks the authorized four-venue Sample after PR #11. Initialize with the [local integration procedure](FRONTEND_INTEGRATION.md#start-the-four-venue-sample-in-local-integration). Keep captures, credential configuration, and private reports outside Git.

- [x] Reproduce a missing result on the merged backend. An ordinary-server check reached Sample Scenario evaluation, where the selected tracked scope had partial valuation and no eligible starting or ending value.
- [ ] Run a complete runtime refresh sweep and verify worker acquisition across restarts. Send `offset: 0` with the existing portfolio ID and revision to `POST /v1/demo/refresh`, then pass back `refreshCoverage.nextOffset` and the newly returned revision until the offset is null. Each page retains the four-market bound. An attempted market can be closed, unavailable or pending. Display its actual status and consult `trackingCoverage` for the canonical mapping and worker attempt clocks. Existing callers can omit the offset and retain the original rotating refresh.
- [ ] Verify fresh eligible held outcomes across all four venues, USD reporting FX and complete current valuation. Record each stale or missing leg and its cause.
- [x] Validate populated archival correlation on a genuine cross-venue Sample pair. Use `POST /v1/market-references/history` and supported provider cursors to extend the shared history when changing the Sample pair.
- [ ] Improve the capture selectively with genuine price history and verified settlement evidence. Validate realized and unrealized results, profitable and losing exits, calibration, composition, attribution, supported return windows and conditional risk on the same workspace.
- [ ] Run populated Scenario, conversion, Replay and detail journeys and final PostgreSQL checks. Record any genuinely unavailable upstream capability separately from implementation work.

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
