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
- [ ] Sample refresh: handle `refresh_pending` and per-market `refresh[]` / `refreshCoverage`.
- [ ] Official navigation: canonical event/market bindings, Sample aliases, Jupiter `upstreamNavigation`, Hyperliquid fallback.
- [ ] Position DeepDive via `/accounting/position-detail`.
- [ ] Scenario Lab: independent, scratch, multi-denomination, save/reopen/duplicate/compare/rebase, Paper conversion.
- [ ] Historical Replay: build, evaluate, save, reopen, duplicate, rename, delete, compare.
- [ ] Mobile Data Status menu overflow (`web/e2e/overlays-fit.spec.ts`).
- [ ] Request-efficiency audit with before/after counts.
- [ ] Real-backend acceptance hardening (`web/acceptance/real-backend.spec.ts`).

## Journeys (1–30)

Recorded in the acceptance report as they're verified.
