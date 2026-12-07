# Final backend completion checklist

PR #11 baseline `ce3167dab2fd6aa505c196fb15378d5a92ead4b7`. PR #1 is reference only. Keep existing architecture and credentials. No actual trades, subscriptions, merge or deployment.

## A. Implementation

- [ ] Sample: curate 12–20 genuine four-venue markets across categories, open and resolved lifecycles, eligible historical entries, multiple entries, partial exits and completed positions. Preserve virtual inputs, idempotency, isolation, refresh and continuous tracking. Exercise valuation, history, composition, attribution, trade results, cohorts, scatter, calibration, overlap, correlation, risk, scenarios and replay.
- [ ] Details: map Sample event, market and outcome aliases to verified canonical IDs. Expose descriptions, categories, lifecycle, resolution rules, composable prices/history/liquidity, relationships, position accounting and transactions, frozen contexts, and eligible official links including correctly labelled venue fallback and Jupiter upstream distinction.
- [ ] Explorer: four-venue event/market search, provider filters, lifecycle/category, stable pagination, event expansion, exact outcome selection, ID/link resolution and canonical registration for all portfolio modes, Scenarios and Replay.
- [ ] Paper: automatic durable settlement, supported Jupiter/Hyperliquid evidence, reviewed transaction/funding corrections, exclude/restore, conflict review and audited reversal, safe void/refund/delayed credit.
- [ ] Research: cross-asset binary calibration with repeated-sample qualification, cross-venue historical FX gross/net P&L, category/venue/account/period filters, entry/age/position/exit bands, trade results, gains/losses, distributions, cohorts, scatter, resolved outcomes, market calibration and eligible maker/taker.
- [ ] Relationships and overlap: durable candidate, confirmed/equivalent/non-equivalent, underlying/direction, revision/supersession and evidence. Apply to details, Risk, overlap and eligible settlement. Support instrument, market, event, reviewed cross-platform event, equivalent contract, underlying and direction with owned scopes and conversion coverage.
- [ ] Composition/performance/correlation: correct cash grouping, current parity, live consolidated history, consolidated period comparison, six-month return, cross-asset correlation regressions, within-period timestamp qualification and real cross-platform attempt.
- [ ] Interoperability: latest PR #1 audit for Actual connected/manual and holdings-first, Paper/Sample, corrections/source lifecycle/notifications, selected context, Scenario-to-Paper, frozen Scenario/Replay and separate native funding.

## A. Integrated acceptance at final HEAD

- [ ] Preserve 34 baseline steps. Add four-venue Sample init/refresh and all analytical modules.
- [ ] Verify Sample event/market/position details, canonical outcomes, current/historical references and eligible navigation.
- [ ] Verify holdings-first Actual Manual without opening cash and independently checked P&L.
- [ ] Verify automatic Paper payout/idempotency and reviewed corrections.
- [ ] Verify cross-venue research, calibration, consolidated composition, overlap, correlation and period comparison.
- [ ] Verify Sample/Paper/independent Scenario, Scenario-to-Paper and frozen Replay.
- [ ] Verify provider/owner isolation, restart, lifecycle and populated migration.
- [ ] Run ordinary built server, tests, lint, typecheck, production build, migrations, dependency audit and PostgreSQL CI. Use genuine live evidence and deterministic arithmetic/failure checks.

## B–E. External dependencies to substantiate independently

- B: provider capability/access, including supported direct navigation coverage.
- C: exact market/archive/payout evidence, including independently proved Jupiter and Hyperliquid settlement.
- D: independent private-account reconciliation evidence.
- E: public release authorization.

## Delivery gate

- [ ] Category A empty. Verify actual latest PR #1 read-only and this checklist.
- [ ] Push final implementation, update PR #11 and Roadmap #2, consolidate coverage, update integration contract and report actual Sample inventory, navigation, validation and remaining B–E dependencies. Keep PR open.

## Implementation log

- [x] Sample detail identity mapping on `GET /v1/market-events/:id` and `GET /v1/markets/:id`. Exact provider/event, market/asset and outcome identity checks preserve Sample ledger identifiers. Owned capture navigation uses validated links when stored and otherwise supplies labelled official venue navigation. Existing tests cover an owner-scoped binary capture, canonical ID readback and another owner's denial. Canonical catalog direct-link coverage and live multi-venue outcome validation remain open.
- [x] Consolidated historical cash and pending entitlement grouping by venue, account and settlement asset. Event grouping retains separate cash and entitlement rows. Regression covers all four groupings for confirmed cash.
- [x] Consolidated reporting period comparison with equal-duration and eligible-TWR qualification. HTTP regression checks two unchanged USD periods against an independently expected zero difference. The common rolling series adds a 182-day daily-grid window with complete-grid qualification.
- [x] Aligned correlation now reports effective same-grid pairs separately from actual observation clock skew. The regression verifies a 60-second skew in an otherwise exactly correlated series.
- [ ] Resume with the first open implementation item above. In particular, Sample curation, genuine resolved-outcome journeys, Paper corrections and reviewed relationship write management remain Category A. The prior acceptance suite alone does not clear the gate.
- [x] The bounded `demo:dataset capture-shared` plan accepts up to 20 markets, including Jupiter, with the established canonical evidence requirements. It defaults the category to stored market classification. The actual curated 12–20 market inventory and resolved research acceptance remain open.
- [x] Shared capture consumes verified, nonconflicting, acquisition-time eligible binary settlement proofs already present in the canonical lifecycle journal. It preserves the evidence revision and verification timestamp and never invents a payout. The deterministic capture regression covers later verified Kalshi proof.
- [ ] Live rerun launched with the configured isolated four-venue dataset. Report path is `/private/tmp/scevia-product-acceptance-mb1bxE/report.json` and sanitized runner log is `/tmp/scevia-completion-live.log`. This reruns the baseline dataset and does not validate the unfinished larger Sample or all new journeys.

Local validation of the implementation above passed 241 backend tests, typecheck and production build. Lint exited successfully with the existing acceptance-runner warning. Production dependency audit reported zero vulnerabilities. Isolated migrations and genuine four-venue discovery passed during the live rerun. Final-HEAD PostgreSQL CI and the expanded mandatory product suite are unverified. The PR branch remains unpushed at this interruption.

## Recovery and curated live Sample

- [x] Recovery commits pushed. The ordinary recovery suite completed 34/34 and PostgreSQL CI passed at the recovery head.
- [x] Curated and initialized 15 genuine markets (3 Polymarket, 5 Kalshi, 3 Jupiter, 4 Hyperliquid). Used crypto, economics and technology. 36 hypothetical executions in 12 markets came from eligible stored references; three other markets remain discovery-only. Both outcome sides, multiple entries, partial and full exits, and one verified resolved Kalshi Fed position are represented.
- [x] Expanded Sample ordinary-server smoke checked idempotent Sample/Demo identity, acquisition of four bounded refresh candidates, unchanged holding quantities, four-bucket cash reconciled independently, 6 USD verified Kalshi payout, one eligible portfolio-calibration sample and four venue groups in consolidated history. Some current references remain unavailable. Full all-module acceptance of this inventory remains open.
- [x] Shared capture permits exact public Jupiter historical executions as retrospective reference prices, with preserved provenance. Sample portfolio calibration now resolves captured instrument aliases to the verified provider journal while retaining the virtual ledger identity.
- [ ] Continue expanded Sample research acceptance and Paper correction workflow. Private disposable artifacts are `/tmp/scevia-curated-plan.json`, `/tmp/scevia-curated-sample-1796655296900.json`, and `/tmp/scevia-curation-acceptance-retry.log`. These development artifacts are excluded from Git.
- [x] Paper adjustment preview/confirm now permits reviewed corrections to virtual opening cash, manual funding and manual buy/sell fields, with exclusion/restoration for eligible manual transactions. It replays the chronologically ordered ledger before confirming, rejects intermediate negative cash and dependent invalid inventory, and refuses to rewrite existing settlement quantities. Regression verifies rejected funding/inventory edits, valid opening-cash correction and reset, and repeat-confirm idempotency. 241 backend tests passed.
- [ ] Paper settlement conflict/reversal, eligible void/refund and delayed credit still require implementation. The generic Paper adjustment path deliberately excludes settlement posting records.
- [x] Weighted Overlap supports reviewed underlying conditions and directions, equivalent reviewed events, and equivalent settlement contracts with outcome-side preservation. It applies exact Sample/native mappings and keeps unmapped exposure in the denominator. Conflicting equivalence and exclusivity prevent group merging. The HTTP regression covers reviewed directional mapping and exact weights. Genuine cross-venue overlap acceptance and reviewed relationship lifecycle still remain open.
- [x] Trade Research accepts a reporting currency with no mandatory asset filter, retains each exit's native amounts, and ranks/groups using historically translated net and gross P&L. FX selection uses each exit cutoff and preserves missing conversions and legs. A deterministic non-parity EUR test verifies that a later FX observation cannot alter an earlier trade translation. 241 backend tests passed.
- [x] Event review now has append-only candidate, confirmation, rejection and supersession through `/v1/event-relationships/revisions`. Canonical event pairs and revision preconditions are enforced. Writes are restricted to the configured development reviewer. Details and reviewed event overlap use the latest eligible revision; a rejected equivalence blocks merging through an alternate reviewed path. The regression covers stale revision, historical cutoff and confirmation superseded by rejection. Populated isolated migration and 242 backend tests passed.
- [ ] Continue unfinished Paper settlement correction/reversal and remaining Explorer parity. Event relationship reviews classify event overlap only; they do not authorize contract-level equivalence or alter Risk payouts. Further relationship/Risk interoperability still requires separately reviewed contract and direction evidence and matching contract logic.
- [x] Curated ordinary-server step 35 is repeatable with `npm run acceptance -- --plan /tmp/scevia-curated-harness-plan.json --spawn --curated-sample-only` in the isolated development setup. It passed for the 15-market capture and verified 12 exits, converted research, 6 USD payout, calibration count 1, self-overlap 1 and unchanged positions after refresh. The development report is `/tmp/scevia-curated-harness-report.json`.
- [x] Fixed a live Sample refresh regression exposed by a socket timeout on a serial mix of provider calls. Refresh starts at most four shared acquisitions and waits up to six seconds, with `refresh_pending` for unfinished observations. The acquisition pipeline keeps its provider budgets and existing deduplication.
- [ ] Resume outstanding Category A at Paper settlement review: build an explicit audited review/correction flow for persisted proof conflicts, with funding and dependent-position validation. Then finish remaining Explorer direct discovery/link parity, cross-asset calibration and complete the rest of the integrated list above. Do not rerun discovery or the baseline alone as a substitute.
- [x] Resolved Outcome Research can combine verified outcomes across native settlement assets without combining money. Rows retain the asset, canonical market and native cash amounts. Calibration includes a distinct canonical market/side cohort, quantity weighted within each sample, with repeated postings counted separately. The HTTP regression exercises an unfiltered read and confirms unchanged exact arithmetic. A live multi-asset resolved acceptance still requires multiple verified resolved holdings.
- [x] Copied the private curated plan, capture and acceptance plan/report into ignored `backend/.local-demo/` with restricted permissions. Curated step 35 also passed against the built backend at `fa21de2`. Earlier run 34/34 plus this focused journey are separate evidence. Full final-head acceptance remains open.
- [x] Paper conflict inbox and corroborated-keep decision use the ordinary owner-scoped `/accounting/paper-settlement-reviews` contract. Require later verified provider proof for the same original result and pin both revisions in immutable audit evidence. An eligible review clears the discrepancy only from its recorded cutoff. Cash and dependent trades remain unchanged, and repeated confirmation returns the existing receipt.
- [ ] Next Paper implementation task is the alternate-payout correction branch. A contradictory winner or amount still needs separately verified proof, preview/confirm and a linked non-contribution cash/P&L adjustment with funding and dependent-inventory checks. Continue eligible void/refund and delayed credit after that. The corroborated-keep flow must not be used to close an actual contradiction.
