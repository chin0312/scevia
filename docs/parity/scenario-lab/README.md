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
| Mobile | `fixture-*-mobile.jpg` | `live-*-mobile.jpg` |

## Capability matrix

| Area | Fixture capability | Live | Source of the figures |
| --- | --- | --- | --- |
| Home | Modify current portfolio, Build from scratch, Historical Replay | ✅ | Backend valuation |
| Home | Resume the open draft | ✅ new `.home-resume` strip | Tab state |
| Home | Saved scenarios, open into Build | ✅ reopened as a draft pinned to its saved frozen baseline | `POST …/denomination-scenarios/:id/draft` |
| Home | Examples | ✅ from this portfolio's eligible holdings; a graceful note when none apply | Backend exposure |
| Home | No open positions | ✅ unavailable note, *Modify* disabled | — |
| Build | Position builder, funding, assumptions, Cash & value | ✅ debounced, stale-safe evaluation | `/evaluate-denominations` |
| Analyze | Summary, Value bridge | ✅ start includes added capital; fees shown as cost | Evaluation bridge |
| Analyze | Allocation (category / platform / event, focus) | ✅ | Evaluation positions |
| Analyze | Event exposure: worst settlement / committed | ✅ | New backend `payoffs.events` |
| Analyze | Resolution timeline | ✅ | Catalog resolution dates |
| Analyze | Settlement range | ✅ with coverage note | `settlement.before / verified / conditional` |
| Analyze | Outcome matrix with “Not possible” cells | ✅ held markets only; impossibility from reviewed exclusions | New backend `payoffs.exclusions` |
| Analyze | Payoff by event | ✅ | New backend `payoffs.events` |
| Analyze | Positions in detail with Edit | ✅ | Evaluation positions |
| Analyze | — | ➕ Underlying price stress (Live only) | Backend |
| Compare | Current portfolio, active draft (unsaved), saved scenarios, up to 5 | ✅ | Saved frozen results |
| Compare | Absolute / Change from start / % of own start | ✅ | — |
| Compare | Value at marks, Settlement range, Capital deployment, Category allocation | ✅ categories beyond the top 5 group as “Other” | — |
| Compare | Detailed table hiding rows unavailable everywhere | ✅ | — |
| Lifecycle | Save, Save as new, Save changes, Rename, Duplicate, Reopen, Delete, Reset | ✅ | Bundle routes |
| Lifecycle | Rebase | ✅ preview → confirm, conflict asks for a new preview | Bundle rebase routes |
| Lifecycle | Paper conversion | ✅ existing ScenarioToPaper flow | Backend digest |

## Known limits (honest, not gaps in the UI)

- A draft captured today on the sample shows value **Unavailable** because one USDC position has no current mark. Saved
  scenarios frozen on Dec 8 are fully valued.
- Exact joint payoffs are enumerated per connected component of at most 12 markets; larger or rule-incomplete
  components are reported as partial/unavailable instead of approximated.
- A saved scenario that mixes sizing modes or fee settings across positions can't be shown as one row per position, so
  reopening it says so instead of rewriting it.
- Examples need an open holding with an eligible frozen price; a portfolio without one gets a note, not a made-up example.
- Public read-only demo: reading, evaluating, comparing and reopening work; save/rename/delete/rebase are refused (403).

## Checks run for this change

- `web`: `npm run check` (lint, design checks, 394 unit tests, build) and `npm run test:e2e` (160 passed, incl. live contracts).
- `node design-system/lint/design-lint.mjs web/src/pages/live web/src/styles/lab.css`: 0 errors.
- `backend`: `npm test`, 259 passed.
