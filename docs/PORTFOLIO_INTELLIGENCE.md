# Portfolio intelligence: execution activity, closed positions and daily realized results

Every figure here comes from the backend's ledger replay (`replayAccounting`, see [backend/docs/ACCOUNTING.md](../backend/docs/ACCOUNTING.md)). The implementation is in `backend/src/analytics/episodes.ts`, with tests in `backend/test/episodes.test.ts`. The frontend formats these figures and never recomputes them.

Three populations are kept apart and never mixed in one figure:

1. **Execution activity**: posted buys and sells.
2. **Closed position episodes**: entry-to-exit cycles.
3. **Settlement outcomes**: verified resolutions, which come from the existing resolved-positions research.

## 1. Execution activity

**What counts.** Posted `buy` and `sell` events in the period `(from, asOf]` count as executions. The following never count:

- complete-set splits and merges (reported separately as `completeSetConversions`);
- deposits, withdrawals and transfers;
- settlements and redemptions;
- fees, rebates and rewards.

An execution that is unposted, because unresolved evidence affects its position, is counted in `excludedUnposted` and left out of the activity figures. Each ledger event counts once, so duplicate observations of one execution are never added twice.

**Execution amount evidence.** Each execution's amount is classified by the first rule that applies:

| Order | Rule | Evidence class |
|---|---|---|
| 1 | Sample/paper acquisition (`demo`, `paper`) | `hypothetical` |
| 2 | Venue-verified notional | `provider_reported` |
| 3 | User-declared notional | `user_declared` |
| 4 | Quantity × execution price, price within [0, 1] | `execution_derived` for provider evidence, otherwise `user_declared` |
| 5 | Otherwise | `unavailable`, with a reason: `execution_quantity_unavailable`, `execution_price_unavailable` or `execution_price_outside_contract_range` |

**Volume.** Volume is the sum of the measured execution amounts before fees, in the settlement asset (`buy`, `sell`, `total`). It reports:

- `completeness`: `complete`, or `known_subtotal` when any execution is unavailable;
- `qualification`: `recorded`, `includes_hypothetical` or `hypothetical`.

A volume that includes hypothetical Sample executions is always labelled that way.

**Reporting currency.** Each execution is translated at the backend FX reference for its own timestamp. An execution without a reference makes the reporting total a known subtotal (`missingReference`). It is never converted at another time's rate.

**Scope.** All figures cover the whole period. The paged closed-positions list never determines them.

## 2. Closed position episodes

**Identity.** An episode is keyed by venue + account + settlement asset + instrument. Its id is the first 32 hex characters of `sha256([key, openingEventId])`.

**Boundaries.**
- An episode opens when inventory goes from zero to positive.
- It closes when inventory returns to zero, through a sell, a settlement or a merge.
- Partial entries and exits belong to the same episode.
- A reopen after a close starts a new episode.

**Opening.**
- `recorded_entry`: an executed buy.
- `declared_opening`: an `opening_position` record. The acquisition time is unknown, so no duration is measured.
- `complete_set_conversion`: a split.

**Settlement.** The status is one of:

- `not_held_to_settlement`;
- `pending_payout`: an entitlement exists but has not been paid;
- `paid`;
- `no_payout`: a losing settlement.

The result is recognized at settlement. A later redemption moves cash and adds no result. Redemptions and paper resolution reviews attach to the episode that owns their entitlement or related event.

**Results.**
- `grossRealized` and `netRealized` are the episode's posted realized legs, net of acquisition and exit fees.
- `returnOnCost` = net realized ÷ fee-inclusive acquisition cost.
- `durationMs` runs from the first recorded entry to the close, using actual timestamps. It is only measured for `recorded_entry` episodes.

**Eligibility.** An episode without a trustworthy net result has `netRealized = null` and one reason:

- `open`
- `unresolved_evidence`
- `complete_set_conversion` (a merge books its result on the conversion as a whole)
- `acquisition_cost_unavailable`
- `fee_unavailable`
- `result_unavailable`
- `reporting_reference_missing` (whole-portfolio reporting statistics only)

An excluded episode is counted and listed with its reason. It is never treated as zero.

**History coverage.** An episode reports `history: declared_complete` when its account's earlier history is declared complete. Otherwise an earlier opening may be missing, and the statistics state how many episodes this affects.

**Reconciliation.** For every asset, the sum of eligible episodes' net realized results, plus excluded episodes' posted realized legs, equals the ledger's realized total for the closing events in the period. `backend/test/episodes.test.ts` asserts this.

## 3. Trading statistics (closed episodes)

The statistics cover only eligible closed episodes in the period. They are computed per settlement asset. For the whole portfolio, they are computed in the reporting currency at each episode's close; an episode without a reference there is excluded as `reporting_reference_missing`, and the figure is labelled a known subtotal.

| Statistic | Definition |
|---|---|
| Win rate | profitable ÷ eligible. A break-even episode (net exactly 0) counts in the denominator and as neither win nor loss. |
| Profit factor | Σ gains ÷ Σ \|losses\|. Null with `no_losing_episodes` when there is no loss; never infinity. |
| Expectancy | Σ net ÷ eligible. |
| Average and largest gain/loss | Over profitable or losing episodes respectively. |
| Return on cost | Σ net ÷ Σ fee-inclusive acquisition cost, plus the mean of per-episode returns. |
| Holding period | Mean and median of `durationMs`, over measured episodes only. Unmeasured episodes are counted. |
| Fees | Σ acquisition + exit fees of eligible episodes, with the count of episodes with an unknown fee. |

Settlement outcomes (verified wins ÷ verified settlements) come from `/analytics/resolved-positions` and are shown as a separate group.

## 4. Daily realized P&L calendar

**Days.** UTC days are used: `[00:00:00.000, 23:59:59.999]`. The calendar is labelled **realized**. It is not total P&L, and it excludes unrealized changes and external flows.

**A day's value.** For each asset, a day's value is the net of the realized legs posted that day:

- `trading`: sells and merges;
- `settlement`: settlements and paper resolution reviews;
- `other`: standalone fees, rebates and rewards.

Redemptions are excluded because the result was already recognized at settlement, so a settlement is never counted twice. A merge is counted once, on its conversion leg. Fee legs in a different asset from the event are skipped.

**States.** Each day is one of:

- **complete**: every posting has a known result;
- **incomplete**: at least one posting's result is unknown, so the figure is null;
- **executions without realization**: trades occurred, but nothing was realized;
- **no activity**: the day is absent.

A day with a known zero result shows 0. An incomplete day never shows a number.

**Reporting currency.** Values are translated at the day's reference. A day with any untranslated asset shows no whole-portfolio figure; it shows "See day" with its native amounts per asset. The month total is likewise null when any day is incomplete or lacks a reference, and the native totals per asset are shown instead.

**Drill-down.** A day opens:

- its per-asset breakdown;
- the episodes closed that day, from the server-paged episode list;
- from there, Position DeepDive.

**Reconciliation.** The sum of complete days equals the ledger's realized total for the same assets and period. The test covers the 23:59:59.999 / 00:00 boundary.

## 5. Routes

| Route | Purpose |
|---|---|
| `GET /portfolios/:id/analytics/position-episodes` | Activity, statistics per asset and in the reporting currency, open-episode count, history coverage, and one server-paged list. Filters: `status`, `settlement`, `result`, `search`, `instrument`, `account`, `asset`, `venue`. Sort: `closedAt`, `openedAt`, `netRealized`, `returnOnCost` or `duration`. `limit` ≤ 100. Returns 422 for `from` > `asOf` or a truncated replay. |
| `GET /portfolios/:id/analytics/realized-calendar?month=YYYY-MM` | Days, totals per asset, the reporting total (null unless complete), the known subtotal and history coverage. Returns 422 for a month after `asOf`. |
| `GET /portfolios/:id/accounting/position-detail?episode=<id>` | The episode with its lifecycle events, and that episode's transactions with stable server pagination. Returns 404 for an unknown episode. |

Both analytics routes are owner-verified and served through the read cache.

## 6. Sanitized Sample audit (staging copy, cutoff 2026-12-08T18:52:12Z)

**Activity** (96 executions: 58 buys, 38 sells; all hypothetical Sample executions):
- JUPUSD: 15 executions. Volume 112.62 JUPUSD; 2 executions lack a USD reference.
- USD: 48 executions.
- USDC: 33 executions.

**Closed episodes.** There are 13 closed and 33 open.
- USD: 10 closed (8 profitable, 2 losing), net +33.58 USD.
- USDC: 3 closed, net +7.09 USDC.

**Whole portfolio in USD** (12 of 13 episodes; 1 USDC episode has no USD reference at its close):

| Statistic | Value |
|---|---|
| Net realized | +$40.18 |
| Gross realized | +$43.58 |
| Fees | $3.40 |
| Win rate | 83% |
| Profit factor | 12.25 |
| Return on cost | +39.4% |
| Median holding period | 26 days |

**December calendar.**
- Dec 2, 4 and 5: activity only.
- Dec 6: incomplete in USD (the USDC result has no reference).
- Dec 7: +$0.19.
- Dec 8: +$0.02.

These figures describe the Sample. They do not establish live provider coverage.

## 7. Known limits

- MFE/MAE is not computed. Reference history has no reliable intraperiod extremes for each position.
- Execution markers are drawn only when the instrument has a verified reference history. Otherwise the executions are listed without a chart.
- Episodes whose account history is not declared complete may have an earlier, unrecorded opening. They are counted and labelled.
- Connection backfill and its coverage are owned by PR #24.
