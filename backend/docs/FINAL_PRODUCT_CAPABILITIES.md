# Final product capability consolidation

Base main includes PR #11 and PR #12. Initial frontend reference is PR #1 at a7674e62125844d0c4e1517b88ba24f0027fd73e. Follow-up review covers the changed live views at fd1ac74d9a6c5bc06e98a0542cae86ccdc49e7fa. The backend branch does not vendor its web files. Use the [live Sample record](SAMPLE_LIVE_READINESS.md) for evidence obtained on the accepted executable revision. Entries below separate demonstrated behavior from new work and missing evidence.

| Surface | Decision and backend contract | Evidence or frontend binding |
| --- | --- | --- |
| Overview and live holdings | Retain. Portfolio accounting and tracking valuation supply quantity, basis, current mark, P&L and coverage. | Available for Actual, Paper and Sample when evidence supports each value. Keep tracked scope separate from complete cash and account reporting. |
| Accounts, transactions and manual holding entry | Retain. Owner-scoped portfolio, provider-account, correction and accounting routes. | Bind previews and revision-checked confirmation. Holdings-first views must support unknown cash, fees and basis. |
| Portfolios, Paper, Sample | Retain. Portfolio mode/lifecycle contracts and the shared Sample/Demo initialization and refresh routes. | Use Sample live refresh continuation and coverage. Avoid fixture fallback. Unverified Paper payouts must stay unavailable. |
| Composition and history | Retain. Allocation history accepts a single cutoff for a current snapshot. | Market value, gross acquisition cost, fee-inclusive basis, and position counts have separate denominators. Cash-inclusive requires complete evidence. Details below. |
| Performance and attribution | Conditionally retain. Native and reporting performance, periodic returns and attribution depend on eligible opening/closing evidence and FX. | Display method and qualified windows. The accepted Sample produced 101 eligible points. Final-head numerical rerun remains separate. |
| Trading Research, cohorts and scatter | Retain. Trade research uses authoritative exit quantities, pre-exit size, exact notional, and fee or FX coverage. | Keep settled-outcome research separate. Maker/taker is conditional on exact reported fill evidence. Never assign a role to paper or hypothetical fills. |
| Portfolio and market calibration | Conditionally retain. Resolved positions and market-reference calibration. | Accepted Sample had two verified observations per calibration surface. Display population size and exclusions. |
| Risk, liquidity and schedule | Conditionally retain. Exposure, reviewed settlement bounds and underlying stress. | Require eligible books, verified rules, and correct native or FX denominators. Hide liquidation capacity where only indicative marks exist. |
| Overlap, relationships and correlation | Retain qualified comparisons. Reviewed relationship revisions and aligned historical references. | Preserve exact instrument, event, underlying and reviewed direction separately. Genuine archived Sample pair had 39 changes. Do not use correlation as settlement proof. |
| Event, Market and Position details | Retain. Market event, market and position-detail reads. | Use canonical identity, provenance, eligible navigation and portfolio context. Preserve frozen Scenario and Replay reference details. |
| Market discovery | Retain conditional provider search, resolve and registration. | Use exact outcomes, preserve disabled, stale and missing states, and never turn search suggestions into authoritative prices. Catalog pages include shared classification using stored reviewed facts when the exact native market is known. |
| Scenario Lab, conversion and Historical Replay | Retain. Owner-scoped portfolio and independent baselines, authoritative evaluation and immutable saved results. | Preserve scoped hypothetical funds and per-asset assumptions. Use server preview and confirmation for Paper conversion. |
| Notifications | Retain the operational inbox and read actions. | Bind owner and selected portfolio scope. Keep fixture-only notifications outside normal mode. |
| Country | Remove as a product dimension. | Remove Country controls, drill-down grouping and comparison filters. Geographic scope stays in Region. |
| Synthetic fixture controls | Exclude from normal use. | Keep illustrative chart data, implied settlement and unavailable-source substitutions inside explicitly labelled fixture development. |
| Deployment | Conditional. External identity and same-origin serving implemented for pre-provisioned owners. | Hosted live providers and public release require explicit authorization and operational validation. See [runbook](DEPLOYMENT_READINESS.md). |

## Composition contract

Use GET /v1/portfolios/:id/analytics/allocation-history. Groupings include byCategory, byVenue, byAccount, byOutcome, bySettlementAsset, byUnderlying, byRegion, byResolutionHorizon, bySubcategory and byContractType, plus position, instrument, market and event. Monetary measures require a native asset or reporting currency. Count is dimensionless and can span native denominations without FX. An optional asset restricts count to that asset. Cash and entitlements retain separate buckets unless settlement asset, account or venue gives meaningful affiliation.

Horizon uses the existing Risk bucket names and a scheduled resolution date eligible at the requested cutoff. The date is a schedule hint and does not prove when a contract settles. The Market detail exposes the classification and its geographic provenance. The region taxonomy reserves Global, North America, South America, Europe, Asia, Africa, Oceania, Multi-region and Unclassified. A reviewed deterministic rule maps the exact Kalshi US Federal Reserve decision series to North America. Missing geographic evidence stays Unclassified. An exact US Federal Reserve series supplies Monetary policy. Reviewed global crypto price mappings supply Global, Crypto price and the reviewed price condition type. Independently reviewed binary rules supply Standard binary. Exact native aliases carry reviewed data onto Sample positions. Unmapped classifications remain explicit. Catalog discovery uses exact stored native facts when available. Trade Research exposes classifications and supports grouping by region, subcategory and contract type, with an optional region filter. Research classifications describe the selected analytical cutoff. Broader reviewed geography and remaining fixture interaction parity remain open.

GET /v1/product-capabilities exposes the allocation dimensions, supported measures, Region taxonomy, deployment profile, supported settlement boundary and configured Sample state. Read provider status separately from GET /v1/providers. For unclassified positions, preserve their amounts and weights in the named unknown group.

The ordinary-server 16-market curated rerun reconciled all seven eligible open positions for Region, Subcategory and Contract type. Region results were four Unclassified, one North America and two Global. The gross-cost horizon rows reconciled to 23.313058073268 USD with zero missing conversions. Of that amount 14.613651173268 USD had no eligible expected-resolution date. The existing resolved payouts and archived correlation checks passed in the same run.

## Working checklist

- [x] Confirm merged PRs #11 and #12 and no competing open deployment PR.
- [x] Implement same-origin SPA serving with API error preservation and restricted external owner authentication. Exercise compiled page and authenticated API contracts independently.
- [x] Add region and horizon breakdowns with mark and acquisition-cost support, and dimensionless cross-asset counts.
- [ ] Finish authoritative classification parity across discovery, details, Sample, Actual, Paper and research. Cover subcategory, contract type and reviewed provider mappings.
- [ ] Finish the page-by-page audit against the latest PR #1, including every relevant fixture and live interaction. Replace or explicitly remove remaining unsupported controls.
- [x] Verify populated classification and composition results on the accepted private 16-market Sample.
- [x] Run the ordinary-server baseline, including restart and populated database migration. The checkpoint run passed 34/34. Run the independent hosted startup and migration smoke against trusted TLS PostgreSQL.
- [ ] Revalidate the retained product scope and PostgreSQL CI at the final consolidation revision.
- [ ] Confirm merged full-stack build, the selected identity provider, PostgreSQL TLS and source-by-source hosted acquisition permissions. No service or public data distribution is authorized by this checklist.

## Frontend bindings for this increment

- In live Composition, extend the snapshot and history dimension mapping for Region, Subcategory, Contract type and Resolution horizon. Send the desired basis to allocation history for horizon cost instead of using the marked-value-only Risk timeline. Keep the timeline for schedule presentation.
- The latest consolidated Composition can use the dimensionless cross-asset count without either an asset or currency. For amount measures, preserve native asset selection or consolidated FX, and enable the horizon snapshot with the same year-window bounds.
- Bind the latest Consolidated Performance surface to reporting-performance as it currently does. Keep points where completeValue or eligible TWR are absent differentiated, and preserve the cutoff label when requesting drawdown through the last eligible point.
- Keep the returned group IDs and backend weights. A named unknown bucket still belongs in the denominator. Use the linked Market Detail classification for position drill-down. Avoid deriving reviewed resolution or geographic facts from titles.
- Remove the Country detail dimension and its geography drill-down grouping from the shared classification helper and fixture views. Display reviewed Global for the qualifying crypto price conditions. Keep insufficient geography Unclassified.
- Read product capabilities for supported combinations, then use portfolio and market evidence status for per-selection availability. Expose supported research region, subcategory and contract-type groupings in the live adapter, and add maker/taker only where actual fill-role availability exists.

The final classified Trade Research run reconciled all 12 exits across three groups. North America and Global each had three exits, and six were Unclassified. It retained both verified settlements and cash-inclusive composition. This run had 100 eligible return points and qualified the ending point as outside the declared history interval. Keep that qualification visible and verify current coverage after the tracking worker has run.

### Specific fixture adjustments

- Remove the Region → Country → Event hierarchy and Country breakdown drawer in the fixture Analytics composition view. The retained path is Region → Event → Position. Partition by authoritative groups and preserve unknown geography.
- Remove the fixture Overview's hard-coded last-visit caption. A real last-visit comparison requires persisted visit state, which is outside the MVP. Use the current portfolio cutoff or an explicitly selected period.
- Keep the fee review drawer for recorded or reviewed fee coverage. The fixture estimated-fee schedule and tooltip arithmetic cannot stand in for unknown provider fees on Actual portfolios.
- Keep the Risk downside ladder and relationship actions only over supported reviewed payoffs. Suppress fixture-derived combinations and any equivalence label inferred solely from shared names, underlying or correlation.

The classified Sample recovered its eligible ending return automatically. After two ordinary worker cycles and a restart, all seven open positions had eligible marks, all 101 return points were eligible, and the latest complete value was 4005.053413896584 USD. Jupiter’s latest held book advanced from 08:08:15 to 08:09:27 UTC across the restart. The Sample, its historical prices, and its 37 hypothetical trades were reused.
