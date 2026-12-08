# Frozen MVP backend acceptance

PR #11 is frozen for internal MVP acceptance. The executable backend under test is `78f452909781d48bd897eda2272e009ced70d647`. The handoff commit changes documentation only. PR #1 remains the frontend reference for the subsequent integration.

## Acceptance gate

| Check | Evidence |
| --- | --- |
| Ordinary-server baseline, steps 1–34 | Passed 34/34 with zero failures and zero skipped on the frozen revision in isolated PostgreSQL. Covered worker restart, populated upgrade, holdings-first tracking, four-venue Scenario and Paper, and frozen Replay. |
| Curated ordinary-server Sample, step 35 | Passed on the frozen revision with the existing approved capture and isolated PostgreSQL. |
| Frontend integration origin | Passed CORS preflight, initialization, idempotent resume, authenticated refresh and accounting readback at `http://localhost:5173`. Refresh attempted 4 of 15 markets and retained all 12 holding rows and quantities. |
| Backend checks | Lint, typecheck, 243 tests, production build, isolated database migrations and production dependency audit passed. The audit found zero vulnerabilities. |
| PostgreSQL CI | [Backend CI #116](https://github.com/chin0312/scevia/actions/runs/47964568941) passed on the frozen backend revision. |

Use the existing authorized capture and private configuration. The startup commands and client request sequence are in the [frontend integration handoff](FRONTEND_INTEGRATION.md#start-the-four-venue-sample-in-local-integration). Keep raw licensed data and credentials outside Git.

## Verified Sample evidence

The existing inventory has 15 genuine markets across Polymarket (3), Kalshi (5), Jupiter (3) and Hyperliquid (4). The portfolio uses 36 hypothetical executions in 12 markets and includes three discovery-only markets. Curated acceptance verified stable Sample/Demo workspace identity, four native cash buckets, 12 eligible research exits, a 6 USD payout, canonical position and market detail, eligible navigation, recent and stale reference handling, composition, performance, Risk, Scenario Lab and frozen Replay. It independently checked overlap and the Paper conversion funding. Gross acquisition composition was available. The current cash-inclusive composition query was explicitly qualified as unavailable due to incomplete cash and inventory coverage.

| Venue | Selected outcome’s current reference | Historical observations for that outcome |
| --- | --- | ---: |
| Polymarket | Recent, 0.9965 USDC | 4 |
| Kalshi | Recent, 0.3505 USD | 1 |
| Jupiter | Stale, current price withheld | 4 |
| Hyperliquid | Stale, current price withheld | 28 |

These are observations for one selected held outcome per venue during the acceptance run. Historical observations have observation-only coverage. Cross-platform correlation correctly reported insufficient paired changes and withheld the coefficient. The frozen four-venue Replay preserved its ending value of 887.278851451453932959153062528 USD and its sampled detail.

## Deferred beyond MVP

- **Paper settlement.** Unsupported void and refund operations stay unavailable. Automatic settlement, delayed credit and reviewed corrections require supported, independently verified evidence. Unavailable external payout proof, including unverified Jupiter and Hyperliquid cases, leaves settlement unavailable.
- **Provider and Explorer parity.** Nonessential filters, direct links, historical depth, and provider-specific parity can follow the MVP. Use labelled venue fallbacks when exact direct navigation is unavailable.
- **Advanced research.** Additional maker/taker coverage, denser aligned history, and further cross-venue research enhancements can follow the MVP. Qualification and coverage stay visible.
- **External reconciliation and release.** Broader independent private-account reconciliation and public data-use and deployment approval remain separate milestones.

Further changes during this acceptance are limited to reproducible blockers, critical financial or security errors, and data-integrity regressions. The prior exhaustive development checklist remains in Git history.
