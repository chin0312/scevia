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

The activity summary takes executions, side counts, active dates, distinct instruments and traded market and event counts from posted buys and sells. Unposted records remain a separate exclusion count. Market and event counts use catalog identity within each venue. The export and list filters leave the summary scoped to the selected period and portfolio scope.

Native and translated buy and sell volumes each have a separate evidence population. An absent side is zero, an entirely unmeasured side is null and a partially measured side is a qualified subtotal. Explicit platform and declared amounts retain their evidence. Derived amounts require a reviewed one-unit binary contract or the declared synthetic contract of the owning Sample capture. Canonical identity and a price in range are insufficient. Fee totals require a measured fee in the execution asset. Other-asset execution fees are counted as excluded from that asset's total.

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
- `durationMs` runs from the first recorded entry to the close, using actual timestamps. It is measured for a recorded entry with an established opening boundary and a resolved lifecycle.

**Eligibility.** Closed episode statistics require both a qualified opening boundary and a known net result. Exclusion reasons include:

- `open`
- `unresolved_evidence`
- `complete_set_conversion` (a merge books its result on the conversion as a whole)
- `acquisition_cost_unavailable`
- `fee_unavailable`
- `result_unavailable`
- `reporting_reference_missing` (whole-portfolio reporting statistics only)
- `opening_boundary_unverified` (known posted results stay visible, with no exact duration or return on cost)

An excluded episode is counted and listed with its reason. It is never treated as zero.

**History coverage.** The opening boundary is classified separately from account history. A complete declared interval establishes the initial inventory. An accepted opening inventory or position establishes inventory as of its declared time. An exit that reaches flat from qualified inventory establishes a later flat boundary. A first observed entry with no established preceding inventory stays unqualified, including when replaying the recorded trades eventually reaches a local zero. An explicit opening position may qualify the financial result while leaving acquisition time unmeasured. These checks use the posted ledger, account coverage, and its unresolved evidence.

**Reconciliation.** For every asset, the sum of eligible episodes' net realized results, plus excluded episodes' posted realized legs, equals the ledger's realized total for the closing events in the period. `backend/test/episodes.test.ts` asserts this.

## 3. Trading statistics (closed episodes)

The statistics cover only eligible closed episodes in the period. They are computed per settlement asset. For the whole portfolio, they are computed in the reporting currency at each episode's close; an episode without a reference there is excluded as `reporting_reference_missing`, and the figure is labelled a known subtotal.

| Statistic | Definition |
|---|---|
| Win rate | profitable ÷ eligible. A break-even episode (net exactly 0) counts in the denominator and as neither win nor loss. |
| Profit factor | Σ gains ÷ Σ \|losses\|. `no_eligible_episodes` identifies an empty population. `no_losing_episodes` identifies an eligible population with no loss. |
| Expectancy | Σ net ÷ eligible. |
| Average and largest gain/loss | Over profitable or losing episodes respectively. |
| Return on cost | Σ net ÷ Σ fee-inclusive acquisition cost, plus the mean of per-episode returns. |
| Holding period | Mean and median of `durationMs`, over measured episodes only. Unmeasured episodes are counted. |
| Gross → fees → net | One aligned population (`aligned`): eligible episodes whose gross result **and** fees are both known. Gross − fees = net over exactly these episodes; the count left out is stated. |
| Fees | Acquisition and exit fees of the aligned episodes, each counted once. A linked fee charge is part of its execution's fee, never added again. |

**Day statistics** (`days.byAsset[]`, and `days.reporting` in the reporting currency, translated at each posting's own time), over UTC dates with financially complete observed realized results. Partial boundary dates participate when their included postings are financially complete.

| Statistic | Definition |
|---|---|
| Active trading days · frequency | Distinct UTC dates with a posted buy or sell ÷ UTC dates intersecting `(from, asOf]` at ledger millisecond precision. A cutoff at midnight includes its new date. The response identifies partial opening and closing dates separately. |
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

A fully qualified zero is a break-even result. An incomplete day with known postings has a separate known subtotal. A day with recorded realized postings and no known amount has a null result and subtotal.

**Period.** The calendar is bounded by the Analytics period `(from, asOf]` (UTC days). Months outside it can't be opened; days outside it are disabled.

**Reporting currency.** Each realized posting is translated at its own time's reference (`postings_translated_at_their_own_time`). This translates native results; it is not an FX-inclusive return. The backend returns a consolidated decimal result for each date and month. Every amount used in a complete result must be known and convertible. A subtotal requires at least one qualified posting in the denomination, even when it sums to zero. The calendar and day drawer consume this same result alongside the native breakdown.

**Drill-down.** A day opens its per-asset breakdown, then the day's actual postings from `GET /analytics/realized-day` (server-paged, 25 per page): each realized leg (a partial exit shows its own +10, never the episode's +30) and each execution, with its time, market, quantity, price and result. The realized postings add up to the day's result. A posting opens the position cycle it belongs to (by ledger event identity) in Position DeepDive.

**Reconciliation.** The sum of complete days equals the ledger's realized total for the same assets and period. The test covers the 23:59:59.999 / 00:00 boundary.

## 5. Routes

| Route | Purpose |
|---|---|
| `GET /portfolios/:id/analytics/position-episodes` | Activity, statistics per asset and in the reporting currency, open-episode count, history coverage, and one server-paged list. Filters: `status`, `settlement`, `result`, `search`, `instrument`, `account`, `asset`, `venue`. Sort: `closedAt`, `openedAt`, `netRealized`, `returnOnCost` or `duration`. `limit` ≤ 100. Returns 422 for `from` > `asOf` or a truncated replay. |
| `GET /portfolios/:id/analytics/realized-calendar?month=YYYY-MM` | Days, totals per asset, the reporting total (null unless complete), the known subtotal and history coverage. Returns 422 for a month after `asOf`. |
| `…/analytics/position-episodes?view=summary` / `view=items` | `summary`: figures only (no list). `items`: the paged list only. Paging the list never reloads the statistics. |
| `GET /portfolios/:id/analytics/position-episodes/export` | The whole filtered population as CSV (bounded at 5,000 rows, 422 `episode_export_limit` above), 6 per minute. Paper and Sample files disclose their mode and hypothetical executions using persisted portfolio metadata. Formula-like text is neutralized before CSV quoting. Validated decimals retain their numeric representation. |
| `GET /portfolios/:id/analytics/realized-day?day=YYYY-MM-DD` | One UTC day's summary and its postings, paged (`limit` ≤ 100). |
| `GET /portfolios/:id/analytics/episode-reference-history?episode=<id>` (or `instrument` + `account`) | Stored reference observations for the episode's window (a day either side, never after the cutoff), or a held position's 30 days. Read-only: no acquisition, no writes, bounded pages ordered by effective time, retrieval time and unique revision. The route returns retrieval time and whether the observation was available at the cutoff. Charts select the last revision per effective timestamp across fetched pages. The archive supports retrospective research. A Sample alias instrument reads its own capture's catalog instrument (`identity: sample_capture_catalog`); an instrument without a verified identity returns none. |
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
| Active trading days | 46 of 184 (25.00%). The earlier elapsed-time calculation reported 46 of 183 (25.14%). The UTC date population includes both partial boundary dates, June 8 and Dec 8. |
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

**Final hardening checks.** The fixed release window runs from June 8 at 18:52:12.112 UTC (exclusive) to December 8 at the same time (inclusive). The browser's Analytics period preset starts June 9 for this cutoff and displays 46 of 183 dates. The approved clone's observation and history-window counts remained 32,090 and 0 before and after all 13 reference-history reads. Twelve episodes had reference observations. The public demo rejected a notification write with HTTP 403. A separate pre-existing notification GET writes when candidates are present, which reproduces HTTP 500 on the read-only clone on main and this branch. [Follow-up #30](https://github.com/chin0312/scevia/issues/30)

Local cold and warm requests used one process and the same read-only approved clone. The first and repeated summary reads took 286 and 164 ms. Items took 243 and 50 ms, the month took 243 and 20 ms, the day took 210 and 18 ms, stored history took 180 and 18 ms, and the position-basis allocation took 247 and 26 ms. These are single local observations during the verification run. The CoinGecko tests used recorded transports.

## 7. Known limits

- MFE/MAE is not computed. Reference history has no reliable intraperiod extremes for each position.
- Execution markers are drawn at their recorded time and price on the stored reference history. The scale is never clamped, buys, sells and settlements have different shapes, and gaps longer than 6 hours (or 4× the usual spacing) are left open. The chart never acquires history: the public read-only demo makes no POST for it.
- Turnover is not shown. No time-aligned denominator (average invested capital per day in the same population) exists, and a turnover against a point-in-time value would mislead.
- Slippage is not computed: there is no recorded intended price.
- Episodes whose preceding inventory cannot be established retain their posted results. Exact holding period, return on cost and closed-episode outcome statistics require a qualified lifecycle.
- Connection backfill and its coverage are owned by PR #24.

## 8. Risk: canonical event identity

Risk groups holdings by the catalog's **canonical event** (`instrument.event`): every market and outcome of one event, across accounts and settlement assets, is one event. An instrument without a verified event stays its own row, is labelled a standalone market, and is never counted as an event. Titles are the canonical event names (`GET /market-events/names`); a venue ticker is never shown as a title, and the market title is used instead. Header, summary, concentration, largest event, top-3, downside ladder, resolution timeline and group detail all read the same grouping, so their counts and titles agree. The position key is venue, account, settlement asset and instrument. The approved Sample reconciles 32 position rows to 32 instrument rows and 23 events on $351.003719160351… of committed basis. The Actual regression records $30 and $70 in the same instrument, a $10 opposing outcome and $20 in a second market of the same event. All three groupings reconcile to $130 USD. An additional 30 JUPUSD stays native where reporting FX is missing, and an opening position without acquisition evidence has no cost row. On the staging copy, with one extra market: 33 positions across 24 events, with resolution buckets 8 + 2 + 7 + 3 + 4 = 24.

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

## Product polish

Analytics runs in this order: Performance → Trading Performance → Portfolio Composition → Attribution → Trading Research. The Trading Performance summary leads into the realized calendar, then expandable statistics and closed-position records. The Return tab houses benchmarking. Unusable months, trailing windows and optional comparisons stay out of the presentation. MTD labels an included month-to-date interval. Selected dates identifies a clipped analysis interval.

Risk runs Exposure Summary → Concentration → Overlap & Relationships → Resolution Calendar → Settlement Analysis → Liquidity. A portfolio settlement outcome requires coverage of every modeled position, and concentration percentages require a qualified denominator. Reviewed individual outcomes and observed order books still have their own scopes.

### Approved Sample evidence audit

The unresolved USD episode is **Will China invade Taiwan by September 30, 2026?**, closed 2026-08-24 00:00 UTC, with **+0.49 USDC** realized. The isolated capture has Kraken USDC/USD daily closes stamped August 23 (0.9999) and August 24 (1.0000) at 00:00 UTC. Both were retrieved December 6 at 16:15:14.749 UTC. The episode and realized-day routes use the rate known at the timestamp. Earlier or same-time observations collected later therefore cannot establish the USD result. An evidence update would require authenticated publication or retrieval evidence available at the cutoff. No observation, transaction, identity or capture revision was changed.

The broader review used existing valuation, composition, attribution, calendar, exit-fixture and settlement responses. Recorded native results remain inspectable where the USD conversion is missing. Risk shows reviewed outcomes at the scope they support, and stored market history stays retrospective. See the PR acceptance evidence for counts and reconciled financial results.

The unified calendar defaults to daily realized P&L and drills from years to months to dates. Monthly and annual time-weighted returns use the performance index where the required boundaries exist. Trading statistics, closed positions, drawdowns, trailing returns and Trading Research remain directly visible. Their selectors load the requested views.


Relationships uses positive portfolio holdings across market trading states. The approved Sample reconciles to 32 holdings and 23 catalog events. All 23 capture event aliases resolve, and none of those held event pairs has a confirmed relationship in the catalog. The Relationships tab shows the empty state for this Sample. A reviewed relationship test holds one closed market and verifies both the matrix and the affected-position list.


Final trading statistics are collapsed by default and expand on their section link. The base summary is shared with the headline tiles. The Sample's unrounded average win/loss ratio is 2.4509400493 (displayed as **2.45**). In USD-qualified closure order the longest winning streak is **4**, the longest losing streak is **1**, and the current streak is **2 wins**. An unconverted closure splits the sequence.

The fixed six-month audit starts June 8, 2026 at 18:52:12.112 UTC. It includes 184 UTC dates and 46 active dates. The 6M control uses a 182-day lookback and starts June 9 at the same time, yielding 183 dated buckets and the same 46 active dates. Both use exclusive-open, inclusive-close boundaries.

The fixed Sample window's 26 weeks reconcile to 47 realized postings. Of the 21 weeks with realized postings, 14 have complete USD results; the remainder retain native amounts or activity details. The deterministic two-venue Actual ledger reconciles the Dec 29–Jan 4 week to +3 USD on December 31 and +2 USD on January 1, with 0 USD in the following week. Its 2025 TWR is +1.50% for both venues together, +2.00% for Kalshi and +1.00% for Hyperliquid. The approved Sample remains the read-only financial baseline.

### Analytics consolidation

The approved Sample and deterministic Actual preview confirmed qualified reporting valuations across the full portfolio and its populated venues. The earlier platform view substituted the busiest settlement asset and discarded the reporting series' monetary fields. Analytics now uses its venue-scoped reporting contract throughout, keyed by mode and the financial and market revisions. Polymarket and Kalshi recover qualified net and realized results and any qualified cost metrics. The Sample's Jupiter and Hyperliquid still have gaps in their reporting-currency P&L evidence; available TWR and drawdown remain visible and the calendar retains complete native-denominated results.

Performance now contains the summary and chart, calendar, supporting drawdown and trailing return tables, both statistics populations, and the paginated Closed positions list. Current Composition shows its valuation date. Allocation history follows the selected range. Attribution groups include their record count and open server-paged exit records even when they were absent from the first global page. A deterministic Actual portfolio with 110 exits reconciled to +$11 across five pages. The attribution bridge and the exit totals have separate evidence requirements.

Long-history portfolios show **Recent history** for the page's latest 365 days and can use custom dates for an earlier one-year window. The annual calendar remains a bounded, on-demand historical view. Full-lifetime TWR, peak-to-trough drawdown, and episode statistics beyond that window require an explicitly qualified continuous backend contract. The approved Sample capture was preserved. Connected-account production acceptance still requires PR #24 and authorized data. PR #29 remains a separate research workstream.

### Trading-first revision

The main performance card displays closed-position statistics alongside trading P&L. Closed Positions starts collapsed and reads records when opened. The trading chart and summary can render independently of portfolio valuation data. All reads the full recorded episode population under the existing ledger replay limits. Longer valuation or calendar queries continue to carry their own bounds.

The approved Sample fixed audit interval recovered the previously excluded closed outcome using cutoff exchange rates. The qualified USD closed-position result increased from $40.18 across 12 outcomes to $40.67 across 13 outcomes, while the directional win rate rose from 83.3% to 84.6%. The full trading-posting population for that interval contains 47 postings totaling $35.78 after fees. Current unrealized P&L was $6.01. The fixed interval's opening holdings do not have a fully qualified unrealized result, so period net trading P&L is unavailable.

Live Risk retains repeated exposure, weighted portfolio comparison, and correlation. The dedicated event attribute comparison and relationship tabs were removed. Reviewed relationships still inform economic identity and the settlement and scenario constraints. The archived Cross-venue example treats market category as descriptive metadata. All nine contract identities and their archived prices are still checked before opening Build.

The approved Sample's all-history trading figures are $38.91 realized and $6.01 unrealized, for $44.92 net. For the fixed audit period, all five venue selections reconcile the trading summary to the backend calendar under the USD cutoff rate. The formerly excluded +0.49 USDC outcome contributes +$0.489902 USD. With all 13 outcomes, profit factor is 12.39, the average win/loss ratio is 2.25, and the longest winning streak is six.

USDC display uses observed exchange rates. The approved Sample clone contains token-to-USD observations and no fiat reference rows. The EUR and GBP requests preserve trading direction and withhold unconvertible amounts. This clone does not establish production fiat coverage. Actual and Paper scenarios retain their own frozen assumptions.


### Approved Sample readiness probe

On a disposable copy of the approved Sample, the existing FX importer stored 508 ECB USD and GBP reference observations for 2025-12-15 through 2026-12-11 and three additional Kraken USDC/USD observations. The approved source database was untouched. The copy still held 32,090 shared market observations and zero market history windows after the initial read-only checks. A separate authorized Polymarket archive request later added one history window and deduplicated all market observations against the existing archive. ECB historical observations were recorded with the actual retrieval timestamp. A strict valuation cutoff before retrieval cannot use them without independent publication-time evidence. See the [ECB reference rate series](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.eu.html).

For the audit period ending 2026-12-08 at 18:52:12.112 UTC, the original USD reference still reproduces +35.7826945 over 47 postings. Re-expressing that same population using the newer FX snapshot at 2026-12-13 at 16:14:28.886 UTC qualified 45 of 47 postings in each reporting currency. The measured subtotals were +35.8835969 USD, +33.1641376 EUR, +27.6937131 GBP and +35.8907750 USDC. The remaining two postings require fresh settlement-asset references. These figures are partial subtotals and are unsuitable as consolidated totals.

At the original USD cutoff, the lifetime result remains +38.9106945 realized and +44.9169110 net. The API also returned the lifetime result for YTD and 1Y because both requested intervals began before activity. The original knowledge-time 1W, 1M, 3M and 6M periods lacked sufficient qualified opening marks for Net P&L. Their realized results were +3.5446252, +7.1783845, +7.3166245 and +35.7826945 USD. The independent opening-cutoff read fixes an evidence selection problem. The retrospective view uses the existing historical archive to value those boundaries separately from knowledge-time replay.

The opening mark inventory found 17 of 17 held positions without qualified marks at 1W, 13 of 13 at 1M, 10 of 10 at 3M and 1 of 3 at 6M. All 32 closing positions had qualified marks. The sole 6M gap was a Polymarket USDC instrument with a June 3 mark that had expired for that valuation. The native daily history contains a June 8 reference at 0.972, with a 24-hour resolution and a December retrieval timestamp. This supports retrospective research. It does not establish the sample's publication time or eligibility for the strict opening valuation. See the [Polymarket token price history contract](https://docs.polymarket.com/api-reference/markets/get-a-tokens-price-history).

The stored Kalshi and Hyperliquid archives use historical closes. Kalshi separates recent and historical data and publishes per-data-type archive cutoffs. Hyperliquid's native candle feed limits reads to its latest 5,000 candles for the requested interval. Request sizes alone cannot guarantee that a held outcome traded in the required window. See [Kalshi historical data](https://docs.kalshi.com/getting_started/historical_data) and [Hyperliquid Info API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint).

Jupiter documents owner positions and P&L history. The result belongs to that owner and therefore cannot value positions in the hypothetical Sample. The configured Jupiter adapter still lacks a qualified price archive for this calculation. See [Jupiter Position Data and History](https://developers.jup.ag/docs/prediction/position-data).


The retrospective close at the same audit cutoff qualifies all eight scopes. The official Kalshi historical closes for the existing September Fed decision contract filled the last 3M opening gap. The isolated clone added 15 shared observations and one further archive window. The September 8 NO close was 0.53 USD. Polymarket's earlier acquisition deduplicated all observations. The 32,105-observation and two-window counts apply to the isolated clone after authorized backfill, while ordinary dashboard reads preserve them.

| Fixed audit scope | Realized in USD | Net in USD | Qualified cumulative chart points |
| --- | ---: | ---: | ---: |
| 1W | +3.54 | +17.48 | 6 of 9 |
| 1M | +7.18 | −7.62 | 25 of 32 |
| 3M | +7.32 | +7.93 | 69 of 93 |
| 6M | +35.78 | +37.32 | 159 of 185 |
| YTD | +38.91 | +45.10 | 317 of 343 |
| 1Y | +38.91 | +45.10 | 341 of 367 |
| All, from recorded inception | +38.91 | +45.10 | 166 of 192 |
| Custom, November 20 through cutoff | +2.53 | +17.13 | 15 of 20 |

Lifetime realized is unchanged. Retrospective closing marks produce +6.1905796 unrealized versus +6.0062165 in knowledge time. The difference of +0.18436312 USD explains the change in lifetime Net P&L from +44.9169110 to +45.1012742. The chart endpoint exactly equals each listed retrospective result. The daily and weekly calendar may still omit intervals with missing qualified boundaries. The latest reporting snapshot continues to require refreshed JUPUSD/USD references for the two uncovered realized postings.

At the fixed six-month cutoff, retrospective FX qualified all 47 realized postings in USD, EUR, GBP and USDC. The selected currency is used at the same cutoff for episode totals, trade research, the realized calendar and the attribution bridge. In the same currency order the verified realized amounts were +35.7826766, +32.9338947, +27.5557897 and +35.7898346. Verified Net P&L was +37.3210386, +34.3497824, +28.7404629 and +37.3285043. The small USD difference from the knowledge-rate run comes from selecting qualified retrospective stablecoin references. The ECB selector admits official archived reference dates only from the following UTC day when the archive lacks precise publication evidence.

For the approved Sample at the capture cutoff, the backend-return calendar displayed daily and weekly returns plus a +1.16% inception-to-cutoff return. These are flow-adjusted time-weighted returns. Net P&L and realized P&L remain available as separate measures. The attribution waterfall uses the same trading net result as the headline and includes non-exit realized postings when they contribute. The exit groups qualify independently.

Weighted overlap uses each selection's own denominator. Its schematic intersection labels the backend percentage and the unmatched weights, and the archived Sample comparison showed 44.2%. Exact instrument repetition is offered only where the identical instrument and settlement asset are held by more than one account. The daily, weekly, monthly and annual ranges retain bounded reads. Multi-year Net P&L calendars and whole-application reporting-currency parity remain open.

### Product references for this readiness review

- [TradeZella's calendar methodology](https://help.tradezella.com/en/articles/10528734-how-the-dashboard-calendar-calculates-and-shows-daily-profit-loss-p-l) explains when closed-trade results appear on the calendar. [TradesViz](https://www.tradesviz.com/pnl-calendar/) documents daily analysis and the calendar-to-trades workflow. These references validate keeping a realized-only view and transaction drill-down alongside portfolio performance.
- [getquin portfolio performance](https://www.getquin.com/portfolio-performance/) and [Portfolio Visualizer documentation](https://www.portfoliovisualizer.com/faq) establish investor-performance and benchmark views as distinct from a trading journal. Our TWR uses the ledger's externally funded valuation intervals and its own qualified chain-linked return index.
- [PredictFolio](https://predictfolio.com/), the [Kesin App Store listing](https://apps.apple.com/ca/app/kesin-prediction-tracker/id6794515587), and [Polydata's changelog](https://www.polydata.org/changelog) describe trader performance views. Polydata names its Polymarket trade-P&L series. The other public product views do not establish an equivalent reconstruction method or prove the coverage of a private account.
- [ETF Research Center Fund Overlap](https://www.etfrc.com/funds/overlap.php) displays overlap by weight and common holdings. The diagram here is schematic. It complements the exact normalized weight and composition charts.
- [Polymarket Data API](https://data-api.polymarket.com/v2/docs) publishes wallet trading P&L separately from contract price history. [Predexon](https://predexon.com/) and [Prediction.com](https://prediction.com/api/docs/v2/prices) document additional historical APIs. [Helius transaction history](https://github.com/helius-labs/core-ai/blob/main/helius-plugin/skills/build/references/enhanced-transactions.md) and [DFlow prediction markets](https://github.com/helius-labs/core-ai/blob/main/helius-plugin/skills/dflow/references/dflow-prediction-markets.md) describe Solana transaction evidence and contract price data. Endpoint coverage, transaction decoding and permitted storage must be established independently for each use.

### Runtime acceptance coverage

| Workflow | Backend evidence | Status at this checkpoint |
| --- | --- | --- |
| Overview value, cash and held positions | Tracking valuation and position allocations, with per-account and per-position scope | Approved Sample exercised. Net P&L now uses the same trading summary as Analytics. Cash and holding totals use converted amounts. Provider-native transaction details and settlement terms retain their contract units. |
| Analytics performance and comparison | Position episodes with marked holdings, realized postings and explicit prior-period scope | Eight scopes reconciled on the approved Sample. Full-history charts beyond the bounded valuation window remain conditional. |
| P&L and returns calendar | Realized posting reads, the trading P&L series and the reporting-performance index | Daily, weekly, monthly and annual in the Sample capture. Multi-year realized history was exercised on a deterministic Actual portfolio. A multi-year Net P&L series remains open. |
| Trading statistics, episode list, export and stored position history | Posted ledger executions, closed episodes and qualified price observations | Deterministic Actual and Paper cases plus the approved Sample. Empty and incomplete scopes retain absent results. Actual exports are distinct from hypothetical Paper exports. Cross-owner reads return 404 and public writes return 403. |
| Attribution and trade research | Canonical trading summary, exit fills and verified settled outcomes | Backend-based waterfall reconciles to the headline. Grouped exits, cohorts, scatter, matrix and calibration can require more records or reviewed outcomes than a portfolio contains. |
| Composition and Risk | Position, event and category allocations on qualified marked or fee-inclusive basis | Approved Sample holdings, weighted overlap, composition and correlation were exercised. Exposure reports remain conditional on sufficient eligible prices, mappings and settlement evidence. |
| Scenario Lab | Saved evidence snapshots, portfolio and independent scenario evaluations | The archived Sample example opened in Build, ran in Analyze and displayed comparison results. Full reporting currency normalization across saved and historical scenario analysis remains open. |
| Benchmark comparison | CoinGecko price history, the portfolio return index and qualified USD/USDC references | Tested endpoint permissions, provider failure isolation and USDC conversion with deterministic transport. No live CoinGecko credential was available in this validation environment. |
| Actual connected account | Authorized account fills, balance and lifecycle evidence | Automated tests and isolated deterministic Actual acceptance are complete for the exercised cases. Connected account acceptance remains dependent on #24 and approved account access. |

The isolated validation preserved all eight approved import batches. Read-only checks left 32,105 observations and two market-history windows on the backfilled copy. The original approved database retained 32,090 observations and zero history windows. No production configuration or data was used for the local writes.
