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
| 4 | Quantity × execution price, price within [0, 1], **only for a catalog-verified binary instrument** (one contract pays one unit) | `execution_derived` for provider evidence, otherwise `user_declared` |
| 5 | Otherwise | `unavailable`, with a reason: `execution_quantity_unavailable`, `execution_price_unavailable`, `execution_price_outside_contract_range` or `contract_unit_unverified` |

**Volume.** Volume is the sum of the measured execution amounts before fees, in the settlement asset (`buy`, `sell`, `total`). Its `completeness` is one of:

| State | Meaning | Volume figures |
|---|---|---|
| `no_executions` | No posted buy or sell in the period | null |
| `no_measured_amounts` | Executions exist, but none has a measured amount | null (never 0) |
| `known_subtotal` | Some executions have no amount | the measured subtotal, labelled |
| `complete` | Every execution has an amount | the total (a genuine 0 is 0) |

`qualification` is `recorded`, `includes_hypothetical` or `hypothetical`.

A volume that includes hypothetical Sample executions is always labelled that way.

**Reporting currency.** Each execution is translated at the backend FX reference for its own timestamp. An execution without a reference makes the reporting total a known subtotal (`missingReference`). It is never converted at another time's rate. When fewer executions translate than are missing, the reporting row is null.

**Active trading days.** Distinct UTC dates with a posted buy or sell. For the whole portfolio this is the **union** of dates across settlement assets (`activity.activeTradingDays`), never the largest per-asset count.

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

**Membership.** A record belongs to an episode only through ledger event identity: each ledger event carries the evidence references (`sources`) it was posted from, and an episode owns the events in its lifecycle. Time ranges are never used. This keeps the following correct (each has a regression test in `backend/test/episodes.test.ts`):

- a partial exit followed by a close;
- a close and a reopen at the same timestamp;
- several episodes of one instrument;
- a redemption posted after the next episode has started;
- a late settlement correction (paper resolution review);
- several accounts, and identical timestamps across assets;
- complete-set conversions (split and merge legs);
- fee charges linked to their execution (merged into the execution's fee and sources).

Position transactions in episode scope report `membership: ledger_event_sources`. Each record has an `association`: `posted_event`, `same_event_not_in_results` (a duplicate or excluded record of a posted event) or `no_posted_event`. The count of position records that belong to no posted event is returned as `unassociated`.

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
| Gross → fees → net | One aligned population (`aligned`): eligible episodes whose gross result **and** fees are both known. Gross − fees = net over exactly these episodes; the count left out is stated. |
| Fees | Acquisition and exit fees of the aligned episodes, each counted once. A linked fee charge is part of its execution's fee, never added again. |

**Day statistics** (`days.byAsset[]`, and `days.reporting` in the reporting currency, translated at each posting's own time), over complete realized UTC days in the period only:

| Statistic | Definition |
|---|---|
| Active trading days · frequency | Distinct UTC dates with a posted buy or sell; ÷ calendar days in the period. |
| Profitable · losing · break-even days | Complete realized days with a net > 0, < 0 and exactly 0. |
| Day win rate | Profitable ÷ complete realized days, break-even included in the denominator. |
| Average profitable · losing day | Mean over profitable or losing days. |
| Best · worst day | Largest and smallest complete day, with its date. |

Incomplete days and days with executions but nothing realized are counted apart and never enter these figures.

**Monetary sort.** Sorting by net result compares exact decimals in one denomination: the selected settlement asset, or (whole portfolio) the reporting currency at each episode's close. A value that cannot be stated in that denomination sorts last. `sort.monetary` names the basis.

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

**Period.** The calendar is bounded by the Analytics period `(from, asOf]` (UTC days). Months outside it can't be opened; days outside it are disabled.

**Reporting currency.** Each realized posting is translated at its own time's reference (`postings_translated_at_their_own_time`). This translates native results; it is not an FX-inclusive return. A day with any untranslated asset shows no whole-portfolio figure; it shows "See day" with its native amounts per asset. The month total is likewise null when any day is incomplete or lacks a reference, and the native totals per asset are shown instead.

**Drill-down.** A day opens its per-asset breakdown, then the day's actual postings from `GET /analytics/realized-day` (server-paged, 25 per page): each realized leg (a partial exit shows its own +10, never the episode's +30) and each execution, with its time, market, quantity, price and result. The realized postings add up to the day's result. A posting opens the position cycle it belongs to (by ledger event identity) in Position DeepDive.

**Reconciliation.** The sum of complete days equals the ledger's realized total for the same assets and period. The test covers the 23:59:59.999 / 00:00 boundary.

## 5. Routes

| Route | Purpose |
|---|---|
| `GET /portfolios/:id/analytics/position-episodes` | Activity, statistics per asset and in the reporting currency, open-episode count, history coverage, and one server-paged list. Filters: `status`, `settlement`, `result`, `search`, `instrument`, `account`, `asset`, `venue`. Sort: `closedAt`, `openedAt`, `netRealized`, `returnOnCost` or `duration`. `limit` ≤ 100. Returns 422 for `from` > `asOf` or a truncated replay. |
| `GET /portfolios/:id/analytics/realized-calendar?month=YYYY-MM` | Days, totals per asset, the reporting total (null unless complete), the known subtotal and history coverage. Returns 422 for a month after `asOf`. |
| `…/analytics/position-episodes?view=summary` / `view=items` | `summary`: figures only (no list). `items`: the paged list only. Paging the list never reloads the statistics. |
| `GET /portfolios/:id/analytics/position-episodes/export` | The whole filtered population as CSV (bounded at 5,000 rows, 422 `episode_export_limit` above), 6 per minute. Sample files start with a comment line saying executions are hypothetical. Text cells are protected against spreadsheet formula injection. |
| `GET /portfolios/:id/analytics/realized-day?day=YYYY-MM-DD` | One UTC day's summary and its postings, paged (`limit` ≤ 100). |
| `GET /portfolios/:id/analytics/episode-reference-history?episode=<id>` (or `instrument` + `account`) | Stored reference observations for the episode's window (a day either side, never after the cutoff), or a held position's 30 days. Read-only: no acquisition, no writes, bounded pages with a stored cursor. A Sample alias instrument reads its own capture's catalog instrument (`identity: sample_capture_catalog`); an instrument without a verified identity returns none. |
| `GET /portfolios/:id/accounting/position-detail?episode=<id>` | The episode with its lifecycle events, and that episode's transactions (by ledger event identity) with stable server pagination. Returns 404 for an unknown episode. |

All routes are owner-verified and read-only. The episode analysis is memoized per evidence snapshot and scope, so the summary, list, day and export reads of one snapshot replay the ledger once.

## 6. Sample reconciliation (cutoff 2026-12-08T18:52:12.112Z)

Two isolated copies were read with this branch's backend. Neither is production, and nothing was written to either.

| Copy | Catalog revision | Markets | Trades | Open holdings |
|---|---|---|---|---|
| Approved Sample (final release acceptance copy) | `8dd3fe09…` | 46 | 97 | 32 |
| Earlier staging copy (superseded 47-market capture) | `da3293b3…` | 47 | 100 | 33 |

**Why the counts differ.** The six-month Analytics period starts at 2026-06-08T18:52:12.112Z. Both captures have 4 trades before it, so the approved Sample has 93 executions in the period (56 buys, 37 sells) and the staging copy 96 (58 buys, 38 sells). The staging copy's extra market adds 3 executions and 1 open position (33 open episodes against 32). Every open episode matches one open holding. Closed positions are identical: 13.

**Approved Sample, whole portfolio in USD, six months:**

| Figure | Value |
|---|---|
| Executions | 93 (JUPUSD 15, USD 45, USDC 33); volume complete per asset: 112.62 JUPUSD, 277.60 USD, 218.47 USDC, all hypothetical |
| Active trading days | 46 of 183 (union across assets; the largest single asset had fewer) |
| Closed positions | 13; 12 with a USD result (1 USDC position has no USD reference at its close) |
| Net realized | +$40.18 (gross +$43.58 − fees $3.40, over the same 12 positions) |
| Win rate · profit factor · expectancy | 83% · 12.25 · +$3.35 |
| Return on cost · median holding period | +39.4% · 26 days |
| Days | 28 complete realized days: 13 profitable, 14 losing, 1 break-even (day win rate 46%); 7 incomplete days excluded. Best day +$8.25 (Jul 19), worst −$1.46 (Oct 20) |
| Per asset | USD: 10 closed, net +33.58 USD, profit factor 10.41. USDC: 3 closed, net +7.09 USDC, no losses |

**Day-level reconciliation.** Dec 7 (UTC) in the staging copy: postings −0.33 USDC and +0.64 USDC (two Hyperliquid exits) add up to the day's +0.31 USDC, and −0.12 JUPUSD to its JUPUSD result.

**Stored reference history.** 12 of the 13 closed positions have stored observations in their window (8 to 161 each). A Sample alias instrument reads its own capture's catalog instrument. Reading all of them left the stored observation and history-window row counts unchanged (29,878 / 0).

These figures describe the hypothetical Sample. They don't establish live provider coverage.

**Actual portfolios.** No isolated environment holds a connected Actual portfolio. Connection and backfill acceptance belongs to PR #24. The Actual path is covered by the backend integration test on an Actual portfolio with catalog-backed recorded records: episodes, membership by ledger event, day postings, export and stored history (`backend/test/backend.test.ts`, "catalog-backed manual records"). Captured Jupiter on-chain fills are verified at the decoder and ingestion level (`backend/test/solana-ingestion.test.ts`).

## 7. Known limits

- MFE/MAE is not computed. Reference history has no reliable intraperiod extremes for each position.
- Execution markers are drawn at their recorded time and price on the stored reference history. The scale is never clamped, buys, sells and settlements have different shapes, and gaps longer than 6 hours (or 4× the usual spacing) are left open. The chart never acquires history: the public read-only demo makes no POST for it.
- Turnover is not shown. No time-aligned denominator (average invested capital per day in the same population) exists, and a turnover against a point-in-time value would mislead.
- Slippage is not computed: there is no recorded intended price.
- Episodes whose account history is not declared complete may have an earlier, unrecorded opening. They are counted and labelled.
- Connection backfill and its coverage are owned by PR #24.

## 8. Risk: canonical event identity

Risk groups holdings by the catalog's **canonical event** (`instrument.event`): every market and outcome of one event, across accounts and settlement assets, is one event. An instrument without a verified event stays its own row, is labelled a standalone market, and is never counted as an event. Titles are the canonical event names (`GET /market-events/names`); a venue ticker is never shown as a title, and the market title is used instead. Header, summary, concentration, largest event, top-3, downside ladder, resolution timeline and group detail all read the same grouping, so their counts and titles agree. On the approved Sample: 32 positions across 23 events. On the staging copy, with one extra market: 33 positions across 24 events, with resolution buckets 8 + 2 + 7 + 3 + 4 = 24.

Amounts in different settlement assets are combined only in the reporting currency, each holding at its own asset's rate. Without every rate, an event's figure is shown only when it has a single asset, natively. An event with several holdings opens as a group of its positions.

## 9. Request budget

| Interaction | Requests |
|---|---|
| Analytics load | 1 statistics read (`view=summary`), 1 calendar month, 1 settlement-outcome read |
| Closed positions: tab, filter, sort, page | 1 list read each (`view=items`); statistics are never reloaded |
| Search | Debounced at 300 ms: typing "bitcoin" sends 1 request |
| Calendar day | 1 `realized-day` page; further pages on demand |
| Episode Market tab | 1–4 stored-history pages; no acquisition |

Stale responses are discarded: each read is keyed by its full query, so a late response for an earlier query never replaces the current one. On the approved Sample (isolated copy, local), reads took 4–86 ms. A repeated summary took 4 ms, because the replay is memoized per evidence snapshot and scope.

## 10. Integration contract with PR #29 (contextual research)

PR #29 owns contextual research, external data providers and World evaluation. This PR adds no provider and no context. The boundary:

- **Identity.** Both use canonical catalog identities: event (`instrument.event` / `GET /market-events/names`), market and instrument. A Sample alias instrument resolves to its own capture's catalog instrument, as in `/analytics/episode-reference-history`. Research context should key on the same canonical ids.
- **Stored history.** `GET /portfolios/:id/analytics/episode-reference-history` reads stored observations only. Any new acquisition stays outside the public read-only demo (the POST is not allowlisted).
- **Surfaces.** Episodes, calendar and statistics stay in Overview → Closed positions and Analytics → Trading. Context belongs in PR #29's surfaces. A contextual panel inside Position DeepDive should be added by PR #29 as one of its existing sections, without changing these figures.
- **Shared files.** `backend/src/http/app.ts`, `design-system/components.md` and `web/vite.config.ts` are not modified by this PR's second pass, apart from additive `components.md` entries.

## 11. Acceptance screenshots

`docs/screenshots/portfolio-intelligence/` holds real-backend captures of the approved Sample (46 markets, 97 trades, 32 open holdings) at 1920, 1440, 1024, 768 and 390 px:

- `trading-statistics-*`: the statistics card.
- `calendar-day-*`: the calendar with the December 7 drill-down.
- `closed-positions-*`: the closed-position list.
- `episode-execution-chart-*`: an episode's executions on stored reference history.
- `risk-*` and `risk-concentration-*`: Risk by canonical event.

The capture run also checked for page errors, 5xx responses, placeholder wording, and horizontal overflow (page and detail panel). It found none.
