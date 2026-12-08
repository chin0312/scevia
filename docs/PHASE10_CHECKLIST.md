# Phase 10 — full-stack integration checklist

Durable working checklist for PR #1. Resume from here after a context break. Status: `[x]` done and verified, `[~]` in progress, `[ ]` open, `[!]` blocked (exact reason given).

## Baseline

- Backend PR #11 merged as `9d11e2c` (handoff `8e25322`, executable `78f4529`). Merged into `feat/frontend-prototype` with no conflicts and no `web/` changes.
- Local integration: backend at `9d11e2c` on `127.0.0.1:3087` (documented port), isolated PostgreSQL clone of the authorized development database (`scevia_phase10`), curated capture at `backend/.local-demo/curated-sample.json` (15 markets, 36 trades, revision `c436004e…`). The development database itself is not modified.
- Frontend dev proxy: `SCEVIA_LOCAL_BACKEND_PORT` (default `3087`) and `SCEVIA_LOCAL_BACKEND_TOKEN` in the ignored `web/.env.local`.

## Integration fixes

- [x] Revision-conflict warning compared per-endpoint digests (performance evidence depends on its `from` window; catalog digests cover different sets). Now compares the cutoff and the shared `coverageRevision` only.
- [x] Performance and exposure requested without `accounts`, so the backend selected every account and withheld every Sample valuation (TWR, MWR, drawdown, value history all unavailable). Requests now carry the accounts that hold the asset (scope discovery); the comparison request repeats the evaluated selection.
- [x] Ending investment gain read from a field the ending point doesn't carry; now the bridge's `netInvestmentGain`.
- [x] Overview counted `observed` marks, a state the backend never returns (`estimated` / `stale` / `unavailable`).
- [x] Overview summary showed only the first account's cash for a multi-account asset; now every account, with the backend's denomination group total.
- [x] Sample refresh: `refresh_pending` and per-market statuses with `refreshCoverage`; one retry on `demo_workspace_changed`.
- [x] Official navigation: verified Polymarket market/event links, Jupiter execution venue plus `upstreamNavigation`, venue fallback for Kalshi/Hyperliquid (never labelled as a direct market link).
- [x] Position DeepDive ledger via `/accounting/position-detail`.
- [x] Scenario Lab (verified against 3087): portfolio-based and Build from scratch (simulation collection, virtual buckets), catalog markets via MarketSearch extending the frozen baseline, added capital and scenario-only accounts, outcome assumptions (conditional view only), save, reopen, rename, duplicate, delete (confirmed), compare, rebase preview/confirm (copy or replace), reference refresh (scratch), several-asset bundles (evaluate, save, read back, compare, duplicate, delete), Scenario-to-Paper and bundle-to-Paper (backend rules: frozen references must be ≤2 min old on Hyperliquid / ≤6 min elsewhere; Sample markets can't refresh — explained in the UI), underlying stress.
- [x] Historical Replay (verified against 3087): independent build with virtual funding per venue/asset, holdings or any catalog market (open or closed), per-position entry date, size (amount/contracts/share), reference or assumed price, fee mode, optional exit, date range, research/knowledge mode, reporting currency, unverified-window opt-in; result with value chart and operation markers, missing operations, funding, operations, evidence notes; save with readback, reopen, rename, duplicate, delete (confirmed, DELETE ?revision), compare (index chart only when comparable).
- Backend note (not changed, frozen scope): `DELETE /replays/:id` with `content-type: application/json` and an empty body answers 500 (Fastify empty-body error) instead of 400. The frontend sends no body or content type, so it isn't a blocker.
- [x] Mobile menu overflow (Data status, Portfolio, Help, Notifications, Account at 375px): the opening animation's `transform` overrode the inline shift; now `translate` + layout offsets. `overlays-fit.spec.ts` requires the 8px margin from the first frame (fails on the old code, passes at all five sizes).
- [x] Request-efficiency audit. Backend requests on an initial page load against 3087 (Sample, three assets, dev server), measured with the shared-read dedupe bypassed vs. enabled:

  | Page | Before | After | Notes |
  | --- | --- | --- | --- |
  | Overview | 36 | 15 | identical in-flight/recent GETs shared per transport (1.5s window, cleared by any write) |
  | Analytics | 34 | 15 | exposure/performance stay one per asset (distinct queries) |
  | Risk | 29 | 12 | |
  | Scenario Lab | 36 (24 at the pre-Phase-10 page) | 19 | one baseline capture per setup (ref-guarded), market titles from cached market detail instead of per-market resolve, saved replays listed only when the Saved view opens |

  No artificial waits were added; the backend rate limits (100/min global, 8/min refresh, 6/min stress) are unchanged.
- [ ] Real-backend acceptance hardening (`web/acceptance/real-backend.spec.ts`).

## Journeys (1–30)

Recorded in the acceptance report as they're verified.
