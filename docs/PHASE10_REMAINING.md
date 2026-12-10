# Phase 10 demo freeze

Status as of December 9, 2026 (Singapore). The final demo gate is still open.

> Historical record. PR #1 merged on 2026-12-08 UTC (`e3a5b3d`) shortly after this freeze, and later releases are recorded in `docs/PRODUCT_ROADMAP.md`. The steps below are kept as written.

## Verified

- Backend and frontend build, typecheck, lint and local regression suites passed before the final documentation pass. The latest local frontend run passed 388 unit checks and all 160 browser regressions after the Paper transition fix. The previous local backend run passed 255 tests. The latest remote checks are recorded in PR #1.
- The dedicated demo database resumes the authorized capture with catalog revision `5b71ec3d39ea5b2baa3fb87c6dea10dc8804f2e78b237d565ec89a451a07c42b`. The capture has 47 markets, 100 hypothetical executions and 33 positive-quantity holdings. It is recorded in the private [demo runbook](DEMO_RUNBOOK.md).
- On an isolated clone, ordinary browser refresh attempted all 47 markets in 12 batches, registered 33 new references and kept the same portfolio and 33 holdings. Overview matched the backend's USD 4,046.65 valuation on that run.
- The follow-up authoritative Composition read mapped all 33 holdings to 12 subject groups with weights summing to 100% of USD 298.56 in marked holdings. That read separately returned USD 4,046.51 in complete portfolio value, using a later cutoff. NBA, Premier League and US presidential nominations are distinct groups. Underlying Overlap returned shared NBA and nomination exposure across Kalshi and Jupiter.
- Compiled browser navigation returned HTTP 200 with `Accept: text/html`, and an unauthenticated read of the protected portfolio API returned HTTP 401.
- The consolidated Scenario browser contract test verified editing a holding, evaluating, saving and comparing. Live acquisition and browser contract tests are separate.
- Historical carry, source-specific mark expiry and stale carry age are separated. Historical Allocation uses retrospective labels for descriptive research, and knowledge mode rejects that classification clock. Composition uses backend returned position keys to avoid classification requests per holding.

- The Live Sample's three portfolio examples were opened and analyzed in the browser against the compiled backend. Position eligibility comes from the selected portfolio's holdings and market references. A missing FX rate limits cross-asset ranking without hiding usable native examples. The Sample workspace was not modified.
- Compare and Saved scenarios default to Multi-asset, where the consolidated builder saves both portfolio-based and independent scenarios. Two distinct Live Sample examples were saved and compared against the real backend on the isolated workspace. The isolated real-backend browser run passed example evaluation, bundle save and readback, duplicate and compare, independent Scenario evaluation and Scenario-to-Paper conversion. The halved holding's consolidated result matched USD 4,045.79 at the rerun cutoff. Confirmation now opens the new Paper workspace immediately instead of refreshing the original Sample.

## Finish before demo sign-off

1. Complete the production-budget Real Backend browser acceptance and the full Fixture browser suite against the same stable build. Do not count the previous four-journey run as full acceptance. An earlier DeepDive run compared transaction rows against the one-row classification request. The harness now selects the transaction request. The full run subsequently hit the request limit during extra Sample valuation reads and the six-width startup. The harness now reads the page’s valuation rather than requesting it again and sets the visual review workspace before its first navigation. Check the rerun before sign-off.
2. Verify the remaining Analytics and Risk browser views, numerical reconciliation, and desktop and mobile parity. Confirm the historical point, positive/negative exit, calibration, reviewed-relationship and correlation counts from the actual runtime.
3. Verify saved and reopened multi-asset Lab scenarios, rename, duplicate, comparison, supported reference refresh and Scenario-to-Paper conversion. Verify independent Replay and frozen readback. Import or clone the private capture and PostgreSQL evidence for repeatable acceptance without adding records to the normal demo workspace.
4. Verify GitHub frontend and PostgreSQL CI for the final pushed revision. Keep PR #1 open.
5. Hosted authorization, browser identity-provider wiring and approved hosted data import remain release gates. Keep Phase 11 separate.
