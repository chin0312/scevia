# Sample live-data readiness

This checklist tracks the authorized four-venue Sample after PR #11. Initialize with the [local integration procedure](FRONTEND_INTEGRATION.md#start-the-four-venue-sample-in-local-integration). Keep captures, credential configuration, and private reports outside Git.

- [x] Reproduce a missing result on the merged backend. An ordinary-server check reached Sample Scenario evaluation, where the selected tracked scope had partial valuation and no eligible starting or ending value.
- [ ] Run a complete runtime refresh sweep and verify worker acquisition across restarts. Send `offset: 0` with the existing portfolio ID and revision to `POST /v1/demo/refresh`, then pass back `refreshCoverage.nextOffset` and the newly returned revision until the offset is null. Each page retains the four-market bound. An attempted market can be closed, unavailable or pending. Display its actual status and consult `trackingCoverage` for the canonical mapping and worker attempt clocks. Existing callers can omit the offset and retain the original rotating refresh.
- [ ] Verify fresh eligible held outcomes across all four venues, USD reporting FX and complete current valuation. Record each stale or missing leg and its cause.
- [ ] Backfill overlapping archived observations for real held outcomes using `POST /v1/market-references/history` and its supported provider-specific cursors. Validate a populated aligned correlation result before claiming readiness.
- [ ] Improve the capture selectively with genuine price history and verified settlement evidence. Validate realized and unrealized results, profitable and losing exits, calibration, composition, attribution, supported return windows and conditional risk on the same workspace.
- [ ] Run populated Scenario, conversion, Replay and detail journeys and final PostgreSQL checks. Record any genuinely unavailable upstream capability separately from implementation work.

## First live sweep

The ordinary-server sweep visited all 15 configured markets once in four pages. Polymarket reported 3 observed. Kalshi reported 3 observed, 1 unavailable and 1 closed. Hyperliquid reported 4 observed. The 3 Jupiter requests exceeded the foreground wait and were reported pending. The selected Jupiter holding still showed a stale reference after the sweep. The three other selected held outcomes showed recent references.

The run independently checked 12 research exits, a verified 6 USD Kalshi payout, a 2.193 USD tracked Scenario, Paper conversion with 99.299 USD cash, and an 887.278851451453932959153062528 USD frozen Replay ending value. The selected history requests returned 4 Polymarket, 1 Kalshi, 4 Jupiter and 28 Hyperliquid observations. The reporting-currency correlation had zero paired changes. Cash-inclusive composition remained unavailable due to incomplete cash and inventory coverage. Neither result clears the live-data readiness gate.

Next check the completed Jupiter acquisitions and shared background tracking after the foreground timeout. Then choose real held markets with overlapping archive windows and backfill those pairs before revising the capture.
