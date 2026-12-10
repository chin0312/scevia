# Scenario Lab: Fixture vs. Live parity

The Fixture (`VITE_SCEVIA_NATIVE=0`) is the UX reference; the backend is the source of truth for every Live figure.
Screenshots in this folder were taken on Dec 9, 2026 from the Fixture sample (port 5174) and the Live sample portfolio
(port 5173, local backend), at 1440×900 and 390×844 (`-mobile`).

| Screen | Fixture | Live |
| --- | --- | --- |
| Home | `fixture-home.jpg` | `live-home.jpg` |
| Build | `fixture-build.jpg` | `live-build.jpg` |
| Analyze | `fixture-analyze.jpg` | `live-analyze.jpg` |
| Compare | `fixture-compare.jpg` | `live-compare.jpg` |
| Independent example (Build / Analyze / Compare) | — | `live-example-build.jpg`, `live-example-analyze.jpg`, `live-example-compare.jpg` |
| Mobile | `fixture-*-mobile.jpg` | `live-*-mobile.jpg`, `live-example-*-mobile.jpg` |

Live screenshots were retaken after the remediation pass (PR #16 review); Fixture screenshots are from the earlier run
and are unchanged.

## 1. Implemented UI

| Area | Live behavior |
| --- | --- |
| Home | Modify current portfolio, Build from scratch, Historical Replay, *Resume* strip for the open draft |
| Home | *Cross-venue research example*: virtual funds per venue on real canonical Sample markets (eligible recent reference only); no portfolio needed |
| Home | Saved scenarios listed by origin (*Independent scenarios*, *From <portfolio>*), opened into Build; secondary actions in a *More actions* menu |
| Build | Position builder, funding, assumptions, Cash & value; the start is frozen for the whole scenario, with an explicit *Refresh the start* when newer data exists |
| Build / Analyze | Latest-draft evaluation: debounced, out-of-order responses ignored, previous result kept under “Updating for your latest changes…”, *Try again* on failure |
| Analyze | Summary, Value bridge, Allocation, Event exposure, Resolution timeline, Settlement range, Outcome matrix, Payoff by event, Positions in detail |
| Analyze | Outcome matrix cells: possible / not possible (reviewed) / excluded by your assumption / feasibility unknown; opens on two related markets |
| Analyze | Underlying price stress **removed** (not in the Fixture) |
| Compare | Draft, start and saved scenarios from both origins, up to 5; draft start labelled *Start, <date>*; per-column currency, mixed-currency note; saved-only markets described from their frozen baselines |
| Compare | Duplicate Saved Scenarios section **removed**; managing lives on Home |
| Copy | Reporting currency shown only when it isn't USD; developer terms removed from notes |
| Public demo | Read-only: Save, Rename, Duplicate, Rebase, Delete hidden; scratch uses the pre-provisioned collection |

## 2. Verified backend behavior

| Behavior | How it was verified |
| --- | --- |
| Holdings of one instrument across accounts/buckets are aggregated exactly before payoffs | `scenario-payoffs.test.ts` (multi-account YES+NO, exact decimals, unknown quantity propagates) |
| Coverage and gaps: unknown quantity, missing basis, unsupported holdings, incomplete inventory make events partial; worst/best only for complete events | `scenario-payoffs.test.ts`; `labModel.test.ts` (UI withholds partial ranges) |
| Cross-venue/multi-asset payoffs are consolidated by the backend over jointly constrained outcomes (`reporting.payoffs`), not summed per asset | `scenario-payoffs.test.ts` (USD+USDC: exclusive 0–150, implies 0–100; missing FX → `missing_fx_reference`; missing rule → `connected_rule_unavailable`) |
| Real backend, saved Sample multi-asset scenario (JUPUSD/USD/USDC) | 56 markets, 47 events, all complete; single-market events reconcile with their markets; joint worst payout ≥ sum of event worsts |
| Public demo: provisioned collection readable, scratch baseline and evaluation allowed, saving refused (403) | `backend.test.ts` public demo test; `npm run demo:provision` |
| Frozen start kept on background refresh; stale/out-of-order evaluation; retry after failure | `web/e2e/live.spec.ts` |

## 3. Remaining limitations

- Provider fee parameters are unavailable for the catalog markets, so the research example runs with fees excluded
  (shown in the assumptions strip). Totals with fees included show as unavailable rather than zero.
- Exact joint payoffs are enumerated per connected component of at most 12 markets; larger or rule-incomplete
  components are partial/unavailable, never approximated.
- *(Superseded.)* A draft captured on the Sample used to show its value as unavailable when a USDC position had no current mark. The public Sample is now valued at its authorized capture, and drafts show only complete values.
- A saved scenario mixing sizing modes or fee settings across positions reopens with a note instead of being rewritten.
- The public demo needs `npm run demo:provision` once per deployment (not run against the deployed demo in this change).
- Per-component single-asset payoffs are still returned by the backend alongside the consolidated ones; the UI reads
  only the consolidated `reporting.payoffs`.
- Fixture screenshots were not retaken.

## Checks run for this change (Dec 9, 2026)

- `web`: `npm run check` (lint, design checks, 396 unit tests in 29 files, build): passed.
- `web`: `npm run test:e2e`: 164 passed.
- `node design-system/lint/design-lint.mjs web/src/pages/live web/src/styles web/src/lib/readOnlyDemo.ts`: 0 errors, 1 pre-existing warning (`app.css:87`).
- `backend`: `npm test`: 271 passed (25 files).

## Final refinement browser evidence

The local connected Lab resolved the versioned cross-venue example at 2026-12-09 16:00 UTC. Build stated that the capital was hypothetical and fees were excluded. Analyze showed the reconciled value bridge. Compare rendered three evaluated columns and distinct settlement ranges for the base example, Crypto downside focus, and Macro and sports focus. The values came from backend evaluations against the frozen baseline. The development proxy now explicitly allows the read-only research endpoint.

Compare offers only supported bases and omits charts when their input coverage is incomplete. Missing authoritative normalized change is withheld. Negative cash stays signed in the underlying result and does not appear as a zero segment in capital deployment.

A public deployment requires an operator-provisioned simulation collection belonging to the public demo owner, plus the approved catalog and archived reference evidence for the example. Public saving stays disabled.

## Integrated main acceptance checkpoint

The integration branch retains batched market/event metadata and public snapshot handling from PR #15. Native Scenario Lab now routes independently of portfolio readiness. The fixed archived example cannot silently switch to present prices, and a failed variant evaluation can be retried without replacing the draft. Analyze and Compare withhold complete inventory metrics when quantities are missing. Replay in public mode uses the operator-provisioned independent collection and hides saving and saved-replay management.

For isolated public verification, migrate and restore an approved sanitized Sample archive to a disposable PostgreSQL database. Set the public demo principal to the prepared owner, pre-provision that owner's simulation-only collection through the local initialization workflow, and verify the authorized canonical nine-market archive before serving. Use the public demo profile from the deployment runbook, with provider acquisition disabled and database TLS verification enabled for hosted infrastructure. Verify public writes fail and that an unrelated owned collection is inaccessible. The dated reference may require evidence beyond the earlier 47-market production export. No production import or deployment was performed by this integration.

**Integrated public desktop and mobile.** Headless Chrome at 1440 and 390 px opened the native Scenario Lab with a disposable public owner who had only a simulation collection and no personal or Sample portfolio. Home, Build, Analyze and Compare passed. All nine instruments resolved and priced at 2026-12-09 16:00 UTC. The old 47-market export lacked enough dated price and FX evidence for this example. Copying only the reviewed nine instruments' eligible shared observations and the corresponding USDC/USD and JUPUSD/USD references from the authorized local source resolved the gap. The isolated foreign portfolio returned 404 and public writes were denied.

**Sample control (superseded by the final acceptance below).** The isolated 47-market Sample at its approved capture held 33 priced open positions after 100 hypothetical executions. Reporting value was 4,045.6756292143 USD. Hyperliquid tracking valued its native account at 994.524285 USDC. This is validation of the original sanitized capture. The revised 46-market local capture and hosted import are separate.

**Final quality pass (2026-12-10).** Fresh `live-home`, `live-example-build`, `live-example-analyze` and `live-example-compare` screenshots (desktop 1440 and mobile 390) were captured against the real local backend at the integrated HEAD. The research example resolved 9 canonical markets on 4 venues and 5 categories, frozen at 2026-12-09 16:00 UTC. All three variants were evaluated by the backend in Compare, with complete category allocation. A text scan of the rendered Analyze and Compare pages found no placeholder states. Overview, Replay and the shared Lab views no longer show Unavailable, Unknown or Unverified labels. The shell omits Data status when there is no portfolio data. A Playwright journey covers the native Lab with no portfolio: research example at its archived reference date, Analyze, Compare, and a failed variant evaluation with retry.

**Regression (superseded by the final acceptance below).** Integrated local suites passed with 299 backend tests, 418 frontend unit tests and 165 Playwright cases. Design lint reported 0 errors.

**Final release acceptance (current).** A disposable copy of the isolated database was used. The public owner's Sample was revised to the 46-market capture:
- 97 trades;
- 32/32 open holdings priced;
- USD 4,043.87.

`web/scripts/accept-public-demo.mjs` passed with the owner holding the Sample and a collection (19 checks) and with the owner holding only a collection (13 checks):
- **Research example:** complete at its reference date.
- **Evaluation:** three variants and a Historical Replay evaluate.
- **Persistence:** all requests are refused with valid bodies (403).
- **Isolation:** cross-owner reads return 404.
- **Browser journeys:** pass at 1440 and 390 px with no placeholder states, persistence controls or page errors.

No table rows changed. The equivalent PR #15 vs PR #16 one-, four- and eight-reviewer comparison showed parity; see `backend/docs/PERFORMANCE.md`. Production observation remains in Issue #20.

The normal Build UI only creates configurations that reopen as one row per position: Amount mode is always `buy_notional`, Shares mode uses exit, target or buy, and there is one fee setting per draft. A saved configuration that mixes modes (created through the API) is reported as not reopenable and is never rewritten.
