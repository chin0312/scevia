# Phase 10: work in progress (Dec 9, 2026)

This is a snapshot of unfinished work, committed with the code as it stands. Nothing here has been demoed yet. Phase 10 is **not** ready for final review.

## Done in this commit (code)

- **Currency is never a filter.**
  - The Scenario Lab covers every settlement asset in the reporting currency. There is no asset choice and no "Settles in" select.
  - The backend freezes one baseline per asset at one cutoff. `/evaluate-denominations` evaluates them together and returns one joint settlement range (`jointSettlement`).
  - Frontend files: `web/src/pages/live/labMulti.ts`, `ScenarioLab.tsx`, `LabHome.tsx`, `labViews.tsx`.
- **Lab examples** (`web/src/pages/live/labExamples.ts`). There are three:
  - "Trim crypto, add to rates";
  - "Exit sports longshots";
  - "Halve the largest position".

  Each one is a rule over the portfolio's own open positions. It uses only instruments whose frozen baseline carries the provider's fee schedule, so the analysis is complete. A step with no fee schedule is left out, never priced at a guessed rate. The baseline instrument now exposes `feeSchedule` (a boolean) in `data/live/scenarios.ts`.
- **Overlap:**
  - Underlying, Event, Relationships, Compare portfolios and Compare events all work.
  - Relationships are mapped from canonical events to the held events.
- **Analytics history.** Last observation carried forward is implemented in the backend ledger:
  - `AccountingOptions.carryForward` (`backend/src/accounting/ledger.ts`) applies to historical series only: the historical projection, performance, reporting performance and allocation history.
  - The last eligible mark is carried, labelled `carried_forward_reference`, and becomes `stale_carried_reference` after 7 days.
  - Current-state valuation keeps the 24-hour rule.
- **Allocation history** requests `classification=retrospective_current_catalog`. Reviewed region, subcategory, underlying and binary rules then apply as known at the request's cutoff, so past dates are no longer "Unclassified".
- **Backend:**
  - `REQUESTS_PER_MINUTE` is configurable (600 in development, 100 in production).
  - Joint settlement now spans all settlement assets (`analytics/exposure.ts` `jointSettlement`).

## Local demo data changes (not in git)

- **Kalshi fee schedules.** The Sample capture (`backend/.local-demo/curated-overlap.json`, which is a symlink) now includes the real Kalshi fee schedules for 11 open markets, from Kalshi's public series and event API. They were merged into the Sample through `POST /v1/demo/refresh`. A backup of the original is in `/tmp/curated-overlap.backup.json`.
- **Binary payout reviews.** Standard-binary reviews (`PUT /v1/reviewed-binary-rules`) were recorded for 10 resolved Kalshi markets the Sample held in the past. The evidence comes from Kalshi's historical market endpoint.
- **Event relationships.** Six "related" reviews among the Bitcoin-price events. A price-history backfill of about 90 days for the held Kalshi, Polymarket and Hyperliquid instruments.

## Not finished

1. **Backend: verify the last ledger change.** The last edit, which carries expired live quotes under `carryForward` (no durable fallback), was not covered by a full test run.
   - Only `historical-projection` and `accounting` tests ran after it (18/18).
   - Next: run `npm test` in `backend/` (254 tests before this change), `npm run build`, and restart the demo backend on port 3087.
2. **Analytics: check every chart.**
   - Confirm that allocation history has no unavailable positions on the last two dates once the backend is restarted.
   - Confirm that Contract type is fully classified now that the binary reviews are recorded.
   - Also check: single-platform views, Attribution, Trading research and Correlation (Overlap → Correlation should show coefficients after the backfill).
3. **Lab: finish verification.** Build, the scratch flow (virtual capital on several platforms), Save (bundle) and Compare across assets have not been checked since the refactor.
4. **Frontend tests and checks:**
   - `npm run check` (last passed before the Lab refactor) and `npm run test:e2e`.
   - Update the e2e tests for the Lab changes: the asset Seg, the "Several assets" card and the scratch "Settles in" are all removed, and examples were added.
   - Add unit tests for `labMulti` and `labExamples`.
   - Run design lint on the changed paths.
5. **design-system/components.md:** add the Lab examples, the cross-asset Lab and the joint settlement card.
6. **Docs:**
   - `METHODOLOGY.md`: the Lab across assets (joint range, no asset choice), examples restricted by fee schedule, the backend carry-forward options and labels, retrospective classification in allocation history, and `REQUESTS_PER_MINUTE`.
   - Also update `DEMO_RUNBOOK.md` (fee-schedule refresh, binary reviews), `RESEARCH_INTELLIGENCE.md` and `PHASE10_CHECKLIST.md`.
7. **Wrap-up:**
   - Push and update the PR description.
   - Final report.
   - Reminder: the `.env` key `PREDICTION.COM_API_KEY` must be renamed `PREDICTION_COM_API_KEY`.

## Freeze verification checkpoint

- The rebuilt runtime on port 3087 uses the dedicated `scevia_demo` database and `curated-overlap.json`. The earlier port 3087 run pointed at `scevia_phase10` and served an older persisted 15-market workspace. Sample startup resumes persisted state. The intended capture has 47 markets and 100 executions.
- Historical marks keep the latest eligible observation. Current Composition uses strict eligibility. Reporting performance and Historical Allocation expose carry quality. Historical knowledge mode rejects retrospective classification. Allocation's one-cutoff rows now include exact drill-down keys, avoiding one request per position.
- Scenario funding and operations preserve native denominations. The reporting bridge, normalized return inputs and joint settlement retain their backend scope. The covered shortfall action tops up the native amount. The consolidated browser contract test covers change, analysis, save and compare.
- Composition's Underlying dimension now recognizes evidenced event subjects such as NBA and NFL without changing financial-underlying, stress or settlement mappings.
- Local backend check passed 255 tests and frontend check passed 387 tests, with lint, types, builds, design checks and contrast included. Local demo migrations applied. Test database data stays isolated from the demonstration workspace.
- Still required for the freeze: the complete 100-request-budget browser suite, live refresh and valuation for the expanded capture, independent financial and reference-coverage reconciliation, Scenario/Paper/Replay persistence and the six-width comparison. An earlier browser suite failed on stale Sample expectations and is superseded by the 47-market acceptance configuration. The earlier demo runtime also encountered HTTP 429 and a partial valuation.
- Hosted sign-in, approved shareable data import and external provider authorization remain separate deployment gates. Production serves same-origin API routes with no synthetic workspace fallback.

- On the isolated clone of `scevia_demo`, real-browser journeys 1–4 passed at the 100-request budget before the final thematic round. The Sample retained 33 open holdings and 100 captured executions. A 12-page ordinary refresh attempted all 47 markets and produced 33 new references. The Overview matched the backend's complete 4,046.65 USD valuation. The first DeepDive run exposed a harness collision between a one-row classification request and the transaction request. The harness now compares against the transaction read. The complete suite and six-width check still need to pass with a stable final build.
