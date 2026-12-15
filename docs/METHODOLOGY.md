# Calculation methodology

In the app, the short version of each definition is in `web/src/lib/help.ts`: info tips on figures and Help › Methodology (by concept: portfolio valuation, performance, risk, Scenario Lab, Historical Replay, data coverage, currency conversion) use the same text. This document has the full methods. Keep both in step when a calculation changes.

How every figure in Scevia is derived. The implementation is `web/src/lib/finance.ts`; tests are in `web/src/lib/*.test.ts`. If this document and the code disagree, the code is wrong or this file is stale, so fix one of them in the same change.

## Data model

All calculations read one `PortfolioData` object (`web/src/data/types.ts`):

| Field | Meaning |
|---|---|
| `cashFlows` | Deposits (> 0) and withdrawals (< 0) per platform. |
| `openPositions[].fills` | Buys that make up each open position: date, shares, price, fee. |
| `openPositions[].mark` | Last traded price on the platform. `markAtLastVisit` is the mark at the previous visit. |
| `closedTrades` | Round trips that resolved (`Won`/`Lost`) or were sold early, with total fees and whether those fees were reported (`feeKnown`). |
| `events` | The event that decides each position's payoff. Positions on the same outcome across platforms share an event. |
| `relations` | Known relationships between events (see below). |
| `asOf`, `historyStart`, `lastVisit` | "Today", the first date with data, and the previous visit. |

The app imports data only through `web/src/data/portfolio.ts`.

## Account figures

| Figure | Definition |
|---|---|
| Cost basis (capital committed) | Σ (shares × fill price + fill fee) of open positions: weighted-average cost with acquisition fees capitalized. This is the backend accounting convention (`backend/docs/ACCOUNTING.md`, Phase 3). |
| Average cost | Cost basis ÷ shares (includes acquisition fees). |
| Unrealized P&L | Σ shares × mark − cost basis of open positions (after acquisition fees). |
| Realized P&L | Σ over closed trades of shares × (exit − entry) − that trade's fees. Resolved trades exit at $1 or $0. Sale fees reduce proceeds. |
| Fees paid | Closed-trade fees + fees on fills of open positions (the latter are inside cost basis). Each fee is counted once. |
| Net P&L | Realized + unrealized. |
| Net deposits | Deposits − withdrawals. Never performance. |
| Cash | Net deposits + realized − cost basis of open positions, per platform. |
| Portfolio value | Cash + Σ shares × mark. **Invariant:** value − net deposits = net P&L. |
| Win rate | Trades that resolved in your favour ÷ resolved trades. Early exits are excluded. |
| Allocation share / weight | A position's or segment's shares × mark ÷ Σ shares × mark of open positions in the current platform scope. Cash is excluded. Segment shares sum to 100%, and each segment's positions partition it (`allocation()`). |

Platform filters apply the same formulas to that platform's records. Platform figures always sum to the total.

**Changed in this round (alignment with backend Phase 3).** Earlier versions kept acquisition fees out of cost basis and
subtracted them separately in net P&L. Net P&L, cash and portfolio value are unchanged by the switch; cost basis, average
cost, unrealized P&L, per-event capital at risk and "change in unrealized" (Analytics) now include acquisition fees.
Tests: `finance.test.ts › account identities`, `periods and analytics`.

**Ownership.** These are calculations over the *sample* ledger. For actual portfolios, the backend replay
(weighted average, decimal arithmetic, evidence decisions, settlement entitlements separate from cash) is the accounting
authority; the frontend will consume its holdings, cash and availability fields rather than keep a second ledger
(see `docs/DEVELOPMENT.md › Accounting ownership`). Remaining differences until then:

| Topic | Frontend sample | Backend Phase 3 |
|---|---|---|
| Numbers | JavaScript numbers | Decimal strings, 70-digit working precision, half-even rounding |
| Fees | Always known for open fills; closed trades have `feeKnown` | Reported / estimated / unavailable; an unavailable buy fee invalidates basis |
| Settlement | Pays $1/$0 directly into cash | Records an entitlement; cash moves on redemption |
| Partial exits | Closed trades are pre-aggregated | Buy/sell fills replayed with weighted average |
| Missing marks / opening balances | Not modelled (sample is complete) | Valuation is null; known components are scoped |
| Evidence decisions | None in the portfolio (see Portfolio › Transactions, a sample) | Include / exclude / duplicate / correct / restore, append-only |

## History

Weekly snapshots from `historyStart`, plus `asOf`.

- **Open positions:** each position's mark follows a path from its first fill price, through `markAtLastVisit` at the previous visit, to today's mark.
- **Closed trades:** the mark moves from entry to exit.
- **Fees:** closed-trade fees are recognised at close; open-fill fees at the fill date.

Each platform's curve is its own history, never a scaled copy of the total.

> The sample's intermediate marks are synthetic paths between real anchors. With real data they should come from platform price history. Until then, anything measured *between* snapshots (for example intraweek drawdown) can't be seen.

### Missing observations: last observation carried forward (LOCF)

Real price history has gaps. Charts stay continuous without inventing prices (`web/src/lib/history.ts`, tests in `lib/intelligence.test.ts`):

- **Per instrument, then the portfolio.** Each contract's last eligible observed price (0–1) carries forward until a newer observation arrives. The portfolio is valued from those instrument prices on each date; the previous portfolio total is never copied.
- **No backward fill.** Before a contract's first observation its price is unavailable. A later price never values an earlier date.
- **No carry across settlement.** From the settlement time on, a contract is worth its settlement value (1 or 0 per share).
- **Provenance is kept.** Each carried price keeps its original observation time. It is labelled *observed* on its own date, *at the last observation* once the provider's archive was checked over the gap and published nothing newer, and *provisional* while that check is pending (at most 7 days). An unchecked gap older than 7 days has no value; the chart leaves it open instead of drawing a flat line.
- **Cash flows, trades, fees and settlements** apply at their own times whether or not a price changed.
- **Partial points.** When a held contract has no eligible price on a date, the point keeps its known subtotal (cash plus valued holdings) and the total is unavailable.
- **Qualified metrics.** Return and drawdown need a value on every date. They are flagged when more than a quarter of valued dates use stale carried prices.
- A carried-forward price is a reference, not evidence that anyone could have traded at it.

The backend is authoritative for historical valuation; the frontend presents its observed/carried/stale labels and applies the same rules to Historical Replay.

### Historical Replay (Scenario Lab)
- **Charts per asset:** each settlement asset's native history is drawn from the dates on which that asset can be valued, whether or not the combined chart can be drawn. The combined chart needs a value and a rate for every asset on every date, and appears only when there is more than one asset (with one, the native chart is the same result). A virtual asset (MANA) has no rate, so it never enters a combined chart, but its own history stays visible. The combined total likewise appears only with more than one asset.

A retrospective hypothetical portfolio over a past period (`web/src/lib/replay.ts`, tests in `lib/intelligence.test.ts`). The Phase 8 backend replay engine will own final results; this evaluator validates inputs and presents what follows exactly from the stated assumptions and the recorded evidence.

- **Trading window.** Opening (`listedAt`) and trading close (`closesAt`) govern execution: no entry before opening, no entry or discretionary exit after close. Expected resolution is a schedule hint; verified resolution is evidence. A later resolution never extends trading (closed Nov 20, resolved Nov 23 → an entry or sale on Nov 21 is invalid; holding to settlement settles on Nov 23). With a timestamped close, a same-day trade before it is valid. An unrecorded close is a caveat ("assumes it was still trading"), never replaced by the expected resolution; after a verified resolution nothing trades. Older saved replays that stored the resolution as the close are restored with the close unknown.
- **Virtual funding.** Capital is simulated per bucket (venue + native asset: USD, USDC or PUSD), independent of real accounts and freely editable. Funds never move between buckets and nothing is borrowed. A shortfall (a purchase above the bucket's simulated cash at that time) makes the replay an **unfunded what-if**: values are shown as such, returns are not calculated, and *Add …* raises that bucket's capital by the shortfall. If a fee before a purchase is unknown, the funding can't be assessed (**funding unknown**).
- **Sizing.** Shares, an amount at the assumed execution price, or a % of that bucket's starting capital, rounded down to the 0.01 share step.
- **Prices and fees.** Entry and exit use the execution prices the user states; fees use `estimateFee()` with the replay's fee assumption. An **unknown fee is never zero**: cash after it is known only partially (`knownCash`, `cashComplete: false`), so the ending value, fees, return and every later value-over-time point are unavailable or partial. An explicitly excluded fee is a valid zero.
- **Settlement.** A held position settles at the verified resolution time (1 or 0 per share) as hypothetical cash in its bucket.
- **Valuation.** Open holdings use recorded observations with LOCF. Positions in the same instrument are aggregated, so each instrument is valued once. The chart shows the supported segment (from the first date after which every date can be valued) and says where it starts; a series with no such segment is unavailable.
- **Settlement asset.** Each market's native asset is what the market service establishes (never inferred from the venue). Positions are funded only from a bucket with the same venue and asset; a market whose asset isn't established can't be funded or valued.
- **Native first, then combined.** Results are per denomination (ending value, net investment gain, return, realized P&L, fees), each with its own native value series. The combined series converts every native point (cash and holdings alike) at the rate for that date; starting capital uses the start date's rates and the ending value is the last point, so the KPI, chart, return and drawdown agree (USD 1,200 + PUSD 1,500 at 0.90 = 2,550 USD, tested). Rates are the reference rates captured in the replay (frozen; newer references are taken only explicitly) or the replay's explicit hypothetical overrides (saved with it); USD-only replays need none. Without a rate the combined value is unavailable, never at parity. Rates never move funds.
- **Hindsight.** Every replay is retrospective selection (`hindsight: true`), resolved markets or not. It is neither actual performance nor a point-in-time strategy backtest.
- **Trading-day edge.** With a date-only close, a trade on the closing day is valid but qualified (no close time recorded).
- **Comparison.** Each difference is listed (period, markets, dates, sizes, capital, native assets, conversion rates and their basis, execution prices, fees, funding status, evidence); monetary drawdowns are marked not comparable on different bases. Returns are compared only with the same period, assets and rates, and fee method, all funded and complete; absolute amounts additionally need the same capital. A normalized chart (index 100 at the start) needs a complete value history over the same period for every replay.

## Periods

- **Ranges:** 1D = the trailing 24 hours, 1W = 7 days, 1M = 30 days, 3M = 91 days, 6M = 182 days, 1Y = 365 days, YTD from Jan 1 (UTC) of the data date's year, All from `historyStart`. A preset is available only when the history covers its whole span. A custom range must lie inside [`historyStart`, `asOf`] with start before end. A trade belongs to the period in which it **closed** (start exclusive, end inclusive), so consecutive periods never double count.
- **Period net P&L:** net P&L at the end minus net P&L at the start. Deposits are excluded by construction.
- **Decomposition:** net = realized + change in unrealized − fees on new fills.
  - Realized counts each trade closed in the period **in full**, including P&L that built up before the period started. That earlier part reappears as a negative contribution in "change in unrealized", so the rows always add up.
- **Prior period:**
  - same-length window immediately before;
  - for YTD, the same calendar span last year;
  - shown as unavailable when it starts before `historyStart`.
- **Largest drawdown:** the largest peak-to-trough fall in cumulative net P&L **on weekly snapshots** within the period.

## Returns, drawdown and calendar returns (Analytics)

Implementation: `web/src/lib/analytics.ts` (`performanceFromSeries`), shaped like the backend performance response (`twr`, `annualizedMwr`, `annualizedVolatility`, `maximumDrawdown` as quality-labelled metrics with an availability and a reason).

- **Interval return** = (closing value − net external flow in the interval) ÷ opening value − 1. Deposits and withdrawals never count as gains. With the bundled weekly snapshots the flow is assumed at the interval end, so every return is labelled an *estimate*; the backend values immediately before and after each flow.
- **Time-weighted return** links the interval returns. A nonpositive opening value (or a nonfinite closing value) breaks the chain: the period's return and maximum drawdown are unavailable, even if an earlier part of the period could be calculated (a prefix is never presented as the whole period), and every later index point is null, never patched or interpolated. Fewer than two valuations: unavailable.
- **Drawdown** is the fall of the flow-adjusted index from its prior peak at each sampled date; **maximum drawdown (sampled)** is the deepest, with its peak, trough and recovery dates taken from the same index. Sampling can miss a deeper intraperiod fall. No fall below an earlier peak is a calculated zero, not unavailable. The P&L drawdown in Period comparison is the money fall of cumulative net P&L, a different measure shown under its own name; the two are never combined.
- **Monthly returns** are approximate: the sampled interval returns that end in a month are compounded. A weekly interval that started in the previous month is counted whole in the month it ends in (`crossesBoundary`), because no month-boundary valuation exists in the sample and none is invented. They aren't exact calendar-month returns; the backend's calendar-period returns replace them at integration. The first and last months of a period are partial. A month with any unavailable interval is unavailable. Labels include the year when the period spans more than one.
- **Annualized money-weighted return** needs dated investor cash flows from the accounting service, and **annualized volatility** needs daily valuations. Neither is calculated from the weekly sample; both show *Unavailable* with that reason. Sharpe, Sortino, alpha, beta and benchmarks aren't shown.

**Backend results (development connection).** For a backend portfolio these figures are the backend's own (`GET /analytics/performance`), shown as returned. Its ratios (TWR, drawdown, volatility, money-weighted return, allocation weights, HHI, top shares, relative spread, fee-to-notional) are fractions: 0.155 is 15.5%, −0.126 is −12.6%, 0 is 0.0%, and a missing ratio is *Unavailable*, never 0% (`fmtRatio`, tested in `data/live/contracts.test.ts`). Nothing is recalculated in the frontend.

## Attribution, trading patterns and trade analysis

- **Attribution** groups closed trades in the period by category, platform, market or side. Each group shows trades, P&L before fees, fees and realized P&L separately. Below the groups: total realized, change in unrealized (including fees on new purchases) and net P&L, as before. Nothing is force-allocated: the change in unrealized isn't split across groups in this build.
- **Trading patterns** (`cohorts`) group closed trades by one attribute: entry price (under $0.20, $0.20 to under $0.40, …, $0.80 and above), side, category, platform, holding period (opened to closed: under 7, 7 to 30, 31 to 90, over 90 days; missing, invalid or reversed dates form an *Unknown dates* cohort, never a zero-day holding), position size (entry notional = shares × entry price, in each trade's own settlement asset, not converted: under 250, 250 to under 1,000, 1,000 to under 5,000, 5,000 and above) or exit type (resolved in your favour, resolved against you, sold before resolution). One optional filter (side, platform or category) is applied before grouping; the chart and the table read the same cohort result.
  - *Trades* counts closed trades; *Resolved* counts those settled at $1 or $0. Win rate uses resolved trades only, so sales before resolution never count as wins or losses.
  - *Return on entry* = net P&L ÷ entry notional. Average gain and loss are over trades with a positive or negative net result.
  - For entry-price cohorts the average entry price of resolved trades is shown next to the win rate. It's the market's price, not a verified probability.
  - Any cohort under 30 trades flags *Limited sample size*. The exit-type view adds the hindsight note on exits whose event later resolved in your favour (the outcome wasn't known at exit time).
  - Holding period and position size use trade-level open and close dates and entry notional from the bundled records. The backend performance response doesn't provide these cohorts yet (a Phase 10 candidate).
- **Trade analysis:** largest gains and losses (net, after fees), with every trade reachable through *View all*; return distribution (return on entry in six bins; trades without entry notional are counted as excluded); realized P&L by market, grouped by canonical market id when the source gives one and otherwise by platform and title, so same-title markets stay distinct, sortable and complete on request; **closed-trade activity** by closing month (closed trades, their entry notional, fees, realized). It isn't monthly execution volume: posted-fill activity comes from the accounting service. **Fee burden** = fees ÷ entry notional, labelled an estimate when any fee was estimated and unavailable without trades.
- Patterns describe what happened. A profitable past cohort doesn't establish a profitable strategy.

## Concentration, settlement paths and resolution timing (Risk)

- **Basis:** concentration can be read on cost basis (capital committed, including purchase fees) or market value (shares × latest mark). A position without a usable value is counted as missing, never as zero. The concentration limit applies to cost basis by event.
- **Grouping:** event (the same outcome on two platforms counts once), category, platform or account.
- **Metrics** (`concentration`): the largest group's share and top-3 and top-5 shares, **HHI** = Σ share², and **effective exposures** = 1 ÷ HHI, all from the same known inputs. Effective exposures describe how spread the sizes are; they aren't independent risks.
- **Missing versus zero** (`knownSubtotal`): a group's amount is the sum of its known values; a missing or nonfinite value is counted, never summed, and a group with no known value has no amount (shown *Unavailable*), which differs from a confirmed zero (known, weight 0). When anything is missing the denominator is a known subtotal and the view says *Known values only*.
- **Settlement outcomes** (`pathSummary`, `pathContributions`): for the portfolio's worst and best feasible joint outcome (the same enumeration as the worst-case tile), the gross payout ($1 per winning share), settlement P&L against cost, change from current marked value (unavailable if any holding lacks a mark), the value with cash, and each event's P&L *under that same joint outcome*, drawn as a diverging bar. The event rows add up to the path total; incompatible individual worst cases are never combined. Holdings without a supported settlement rule are counted and excluded, and then every value is marked partial (*With cash, known subtotal*). Pending entitlements aren't part of these values; cash and payout aren't converted across assets. The **worst-case tile** reads the same `pathSummary` of the worst path: its P&L and its change from today's value cover the same holdings as the report (never a supported-holdings payout against the whole portfolio's marked value); the change is unavailable when a holding lacks a mark, and the tile says *Partial* when holdings without a supported settlement rule are excluded.
- **Resolution windows** (`resolutionBuckets`): capital committed by scheduled resolution date in six windows: overdue (date passed without a recorded settlement), within 30 days, 31 to 90 days, 91 to 365 days, later, and no date. A scheduled date isn't a settlement, redemption or cash date.
- The bundled enumeration is limited to 16 events. At integration the backend's connected-component solver replaces it (with its own documented bounds and per-component availability), so the 16-event limit isn't a product limitation.

## Research workspace calculations

- **Range selection.** A range picked on a chart, a monthly cell or a drawdown episode becomes the page period (`{ start, end }`), and every figure is recalculated by the same functions as a preset period. Sampled snap points are the series' observation dates.
- **Drawdown episodes** (`drawdownEpisodes`): each fall of the flow-adjusted index below a prior peak, from that peak to the deepest point and the first sampled date back at or above the peak (or *not yet*), deepest first. Same index as the maximum drawdown, so the deepest episode's depth equals it. None for a flat series (a calculated zero drawdown) or a broken chain (unavailable).
- **Attribution bridge** (`attributionBridge`): realized before fees (realized + fees on closed trades), minus fees on closed trades, plus change in unrealized (which already includes purchase fees on positions still open), equals net P&L. Deposits never appear. Tested to reconcile for several periods.
- **Trade scatter:** each closed trade with an entry notional (and, for holding period, known dates) at (entry price or days held, return on entry). Excluded trades are counted. Trades within a few pixels of each other are drawn as one point with their count (gray when it mixes gains and losses); selecting it lists those trades. Entry prices are per-share prices in each contract's own asset and carry no currency symbol.
- **Cohort matrix:** cohorts of one attribute split by a second (the same `cohorts` definitions). A cell shows its metric and the metric's own sample: resolved trades for resolved win rate, trades otherwise. No trades shows "—", a metric without eligible trades shows "n/a", and cells whose sample is under 5 aren't colored. One filter (side, venue or category) is applied before grouping and shared by cohorts, scatter and matrix.
- **Concentration profile:** groups with a known positive value, largest first, against cumulative share of the known total, with an equal-weight line. A partly valued group (some holdings without a value) is placed by its known subtotal and drawn hollow; a confirmed zero is placed at the flat end; a group with no known value is counted, not included.
- **Settlement range:** worst and best feasible settlement value = cash + gross payout of that joint outcome, compared with today's marked value of the same holdings plus cash. When some holdings have no supported settlement rule, today's value covers only the supported ones; when any of those has no mark, today's value is unavailable (never the full account value). Values sit in a row above a proportional axis.
- **Scheduled-resolution curve:** capital committed to events scheduled to resolve by each date. Overdue capital starts at today; undated events are counted, not placed. It isn't a cash release.
- **Replay comparison:** flow-adjusted return from each replay's start on its own observation dates (a replay has no contributions after its start). `comparisonGate` refuses the shared chart, with reasons, unless periods, native assets and rates, and fee methodologies match, every replay is funded with a complete history and a positive starting value, and no virtual currency is combined with another asset.
- **Time axes:** positions come from instants (`lib/timescale.ts`): a date is UTC midnight, a full ISO timestamp keeps its time and offset. Ticks use the smallest round interval (1/5/15/30 minutes, 1/3/6/12 hours, 1/2/7/14 days with weeks starting Monday, 1/3/6 months, 1/2/5/10 years) giving at most count + 1 ticks, aligned to UTC boundaries. Labels show times for sub-day spans (with the date where the day changes), days, months or years, and the year on the first tick and where it changes. Readouts show the date, plus the UTC time when the observation has one. Unavailable values end the line, a single point or flat series gets a padded domain, and a prior period is shown only aligned by elapsed time (time of day kept) and labelled so.
- **Virtual currencies (MANA):** shown only in their own unit with no currency symbol, never converted, never added to another asset (`realMoneyTotal` sets them aside) and never part of real portfolio value. They need no exchange rate, so they raise no missing-rate warning.
- **Market references:** decimal strings are parsed exactly and a missing value stays unavailable. A stale reference shows its last known price as such, never as current; a resolved market has none. The midpoint is (bid + ask) ÷ 2, shown only as indicative, and the relative spread is a ratio shown as a percentage. **Price precision:** contract prices are shown with the significant decimal places the source used (`pricePlaces`: at least 2, at most 8), one precision shared by the bid, ask, price and absolute spread so distinct prices never round to the same text (0.046905 stays 0.046905, not 0.047). The midpoint gets one more place only when halving needs it. Money keeps 2 places, quantities their own precision, and the relative spread one decimal of a percent. History pages are requested for one fixed range; observations are merged by revision, and the result is partial when hourly closes remain missing, a page was capped, or pages remain.

## Composition, overlap, calibration and trailing returns

- **Composition** (`composition`, `compositionOf`, `groupOf`): open positions grouped by one dimension on one of four bases, the same four the backend reports: market value (shares × latest mark, cash excluded), gross cost (shares × execution price, before fees: cost with fees − fees), cost with fees (capital committed incl. purchase fees) and position count (each open position counts 1, shown as a number of positions, never as money). Primary dimensions are Category, Underlying, Region, Platform, Outcome, and under More: Subcategory, Resolution horizon, Settlement asset, Contract type, Account. **Country is not a classification** (the backend excludes country grouping): it appears in no breakdown, drill-down, hierarchy, detail or comparison. A Region's group detail lists its events (`hierarchyOf(['region','event'])`), and the geographic treemap is Region → Event → Position. Event, market and position are treemap levels and drill-downs, not breakdowns. Each dimension is exclusive, so weights add to 100% of one denominator: an event with several recorded underlyings or regions goes to one *Multiple …* group (no allocated weights exist to split it); recorded *none* is its own group (*No financial underlying*); unrecorded is *Unclassified*. Geography is the event's subject: *Global* (the whole world), *Non-geographic* (e.g. a crypto price), otherwise its regions. Classifications come from recorded metadata only; nothing is inferred from titles. Weights are fractions of the known total; a position without a value is counted and excluded, never valued at zero. Concentration statistics belong to Risk, not Composition. A backend portfolio reads every dimension from the backend (`allocation.by*` rows and `allocation-history` snapshots for category, underlying, region, platform, outcome, subcategory, contract type, resolution horizon and account) on the chosen basis; position membership of a classified group comes from each position's backend `classification` (position detail). A platform scope sends `venue=` to the reads that support it.
- **Overlap levels** (`overlapOf`), never added together: exact instrument (same contract and side in two or more accounts), event (two or more positions on one event, opposing sides flagged), verified relationship (two held events linked by a `verified` source fact; annotations and scenario assumptions excluded). **Platform comparison**: O(A, B) = Σ min(wA, wB) over the event weights of two platforms on the chosen basis, 0 to 1; unavailable unless both compositions are complete.
- **Repeated exposure** (`repeatedExposure(scope, level, basis)`), the visual Within-portfolio view, one level at a time: instrument (same contract and side in two or more accounts), event, underlying or category (two or more positions with the same KNOWN key). Opaque groups (Unclassified, *Multiple …*, *None*) never repeat: an unknown shared by two positions isn't evidence of the same exposure. Repeated, held-once and unclassified shares are parts of one denominator (the scope's known amount on the basis) and add to 1. A backend portfolio sums the backend's own allocation weights of the repeated groups on one dimension (`byInstrument`, `byEvent`, `byCategory`); its unmapped holdings stay outside every group. Underlying is unavailable for a backend portfolio until the backend classifies it.
- **Count basis**: each open position counts 1, so weights are shares of the number of positions. **Hierarchy** (`hierarchyOf`, treemap): nested groups (e.g. category → event → position); a node's value is the known subtotal of its positions on the basis, so children always reconcile to their parent; positions without a value are counted in `missing`, never valued at zero. A backend portfolio's treemap uses the backend's allocation rows for each group and its per-position known marked value for leaves; nothing is re-aggregated.
- **Allocation history** (`allocationHistory`): at each weekly history date, Σ (shares held on that date × mark on that date) per category, platform, outcome or account, for the positions held on that date (open positions with fills on or before it, closed trades between their open and close dates), never today's positions applied backwards; cash excluded. Weights are shares of that date's total; a date with no holdings is a gap (null), not zero, and a stacked chart never fills a gap with zero. Drift = current weight − weight at the selected date. A backend portfolio uses `GET /analytics/allocation-history` (daily, weekly or monthly sampling so a range fits one page of 31 cutoffs) on one basis: marked value, gross acquisition notional, fee-inclusive basis, position count, or cash-inclusive (cash as its own group, a separate view from position-only allocation). With a reporting currency (`currency`, not with counts) every native asset is converted with the backend's FX at each cutoff; missing conversions, unmarked and unmapped positions are counted per cutoff and stated. A cutoff whose availability is `known_subset` is marked partial, `unavailable` is a gap. The share view draws the backend's weights of its stated denominator as they are: they're never rescaled to sum to 100%.
- **Overlap scope and basis**: `overlapOf(scope, basis)` uses only positions in the chosen platform scope and the chosen basis (market value or cost basis). **Findings** state each level's count and its share of the scope's total on that basis; the shares are separate facts about overlapping sets and are never added.
- **Source comparison** (`compareSources`): two sources (whole portfolio, a platform, an account) grouped on the same dimension (category, underlying, event, market) and basis. O(A, B) = Σ min(wA, wB) over every comparable key; opaque keys (Unclassified, *Multiple …*, *None*) are never shared, even when both sides hold one. Unavailable when either side has a position without an amount or holds nothing. The overlap donuts draw each side on its own denominator: the shared part of each group, min(wA, wB), identical on both sides and adding to O, plus that side's unmatched weight 1 − O; percentages from the two sides are never put in one pie. Venn regions count keys held only by A, by both (comparable keys only), only by B. The backend portfolio's weighted-overlap diagram is proportional: two equal circles (each side normalized on its own) whose lens area, 2r² acos(d/2r) − (d/2) √(4r² − d²), equals O(A, B) of either circle's area; d is solved by bisection, 0% leaves a gap and 100% makes the circles coincide. An unavailable O draws no diagram. Difference bars show wB − wA. A backend portfolio uses `POST /analytics/overlap` (the backend's Σ min over its mapped groups; unmapped amounts stay in each denominator and in no shared row; `comparable_known_subset` is stated with each side's unpriced, unmapped and missing-conversion counts). A side is a whole owned portfolio (Actual, Paper or the Sample), one platform or one account; on market value, gross acquisition notional or the fee-inclusive basis; in one native asset or, across assets, in the reporting currency with the backend's FX. A weight the backend doesn't send stays missing, never 0. Results are cached for five minutes per portfolio, financial revision and query (at most 24). Scenarios aren't a source this endpoint accepts.
- **Exposure matrix** (`exposureMatrix`, in Within portfolio): rows are the chosen level's groups, columns platforms or accounts. In the Sample portfolio each column is its own denominator, so rows are never summed across columns. A backend portfolio's cells default to the same rule: each column's denominator is the backend's known value for that platform or account (`allocations.byVenue` / `byAccount`). *Of portfolio* is an explicit option that divides every cell by the portfolio's known marked value; the footnote states which denominator is in use. Groups with an opaque or unmapped key never count as repeated, and a multi-position group opens its positions.
- **Mark-change correlation** (`markCorrelation`): Pearson correlation of weekly mark changes (not price levels) between two open positions, using only weeks where both were held at the start and end of the week (no carry-forward or interpolation across gaps); fewer than 8 common weeks is unavailable. The strongest qualified pairs are listed with their common weeks. Correlation of marks isn't a settlement relationship and doesn't change Risk's outcome set. A backend portfolio uses `POST /market-references/aligned`: 2–8 canonical instruments (a Sample capture's outcome maps to its `canonicalInstrumentId` from market detail; a holding without one isn't compared), grid-aligned bounds (30 or 90 days daily, 7 days hourly), the last actual observation in each period (no carry-forward or interpolation), correlation of adjacent price changes or returns. A pair under 10 paired changes is faded; a missing coefficient keeps the backend's reason.
- **Entry-price bands**: under 0.10, 0.10–0.20, 0.20–0.40, 0.40–0.60, 0.60–0.80, 0.80–0.90, 0.90 and above (lower bound inclusive, upper exclusive). The backend's trade research keeps its own four `entryBasisBand` bands; the two aren't merged.
- **Calibration** (`calibration`): resolved trades only, per entry-price band (optionally YES and NO in matched bins): average entry price against the share settled in your favour, and their gap in probability points. Bins under 30 resolved trades are a limited sample. Exits before resolution are a separate population. The entry price is a market price, not a Scevia forecast.
- **Trailing returns** (`trailingReturns`): 7D, 30D, 90D, 6M, YTD (from the last 31 December), 1Y and All windows on the flow-adjusted index of the selected period, from the sampled point on or before the window start to the last point. Unavailable when the history doesn't reach the window start, when the nearest sampled point is more than max(7 days, a quarter of the window) before it, or when the chain is broken; never annualized. **Rolling returns** (`rollingReturns`) use full windows of 4 sampled intervals only; `rollingStats` gives the latest, average, highest and lowest of the windows with a value and counts broken ones.
- **Trading research views** (Sample and backend share the tabs Cohorts, Scatter, Matrix, Calibration, Trade results). Cohorts has presets: *Entry price* (bands), *YES/NO* (each side its own population, then matched bands: only entry-price bands where both sides have trades), *Maker/Taker* and *Custom* (any attribute); each shows a chart or a table of the same cohort result, not both. The Sample matrix is a heatmap of any two cohort attributes over a chosen population (all closed, resolved, sold early); colour intensity is |value| ÷ the largest |value| among cells with at least 5 trades in the metric's own sample (resolved trades for win rate), and smaller cells are faded and left out of the scale. **Liquidity role**: the opening fill's role as the venue reported it (maker or taker); trades without a reported role are their own group and are never assigned one. In the Sample portfolio the role is a deterministic, labelled sample attribute. **Trade results** (one place, inside Trading research): largest gains and losses with counts of gains, losses and break-even (|net| < 0.005), results by market, the distribution of return on entry and monthly activity with the fee burden.
- **Backend portfolio research.** Every view groups exit fills by one or two backend dimensions (`groupBy`, `secondaryGroupBy`), including `event`, `category`, `entryExecutionPriceBand` (before fees), `entryBasisBand` (with fees) and `holdingDurationBand` (quantity-weighted age of the released inventory); bands are the backend's four, lower bound included, never re-derived. The matrix draws the backend's two-dimension groups as a heatmap with a 5-fill minimum; distribution, largest gains and losses and daily exits are the backend's. Calibration reads `GET /analytics/resolved-positions` (posted settlements with a verified binary outcome, a population separate from exit fills): the backend's wins over eligible records, overall and for YES and NO, and its `calibration` object: seven fixed bands (0–0.1, 0.1–0.2, 0.2–0.4, 0.4–0.6, 0.6–0.8, 0.8–0.9, 0.9–1), each with its sample count, mean reference (the weighted gross acquisition price, never the fee-inclusive basis), resolution frequency and gap, plus the Brier score, for all records, YES and NO, matched markets (both sides held in scope) and distinct forecasts (one sample per market outcome; repeated postings merged). Band counts must add up to the stated sample count (otherwise a contract error). Records without a verified outcome or a known acquisition price are excluded and counted, not treated as losses. Bands under 30 settlements are marked limited. The frontend never re-bands. Maker/Taker is unavailable until the backend returns liquidity roles. A missing count in the response is a contract error, never zero; gross realized, average entry execution price and the position size before the exit are the backend's fields. Tracked attribution is the backend's per-position change (`trackedAttribution.changes`), null when either end is unavailable; grouped attribution (event, market, category, venue, account) is the backend's `trackedAttribution.by*` subtotals with their eligible and unavailable position counts, never summed in the frontend. Periodic returns (daily, weekly, monthly) are the backend's `periodicReturns` time-weighted returns with quality; a partial period is labelled, an unavailable return keeps its reason. The maximum drawdown episode (peak, trough, recovery) is the backend's `returns.drawdownEpisode`. Trailing windows are the backend's `trailingReturns` (7, 30, 90, 182 and 365 days ending at the cutoff), each available only with an eligible exact daily boundary; otherwise null with its coverage reason. The period comparison requests the same performance with `compareFrom`/`compareThrough` set to the preceding period of equal length and shows the backend's `periodComparison` (both returns and gains, and the difference only when `comparable`). Rolling statistics aren't in the backend contract and aren't derived from periodic returns. Settlement after basis is the backend's `grossPayoff` / `feeInclusivePayoff`. Exposure counts (unmarked positions, measured and open instruments for liquidity, undated positions, pending entitlements) and the liquidity and resolution-schedule blocks are unavailable when the backend doesn't send them, never zero or an empty list; a concentration top-share without a weight is a contract error.

## Descriptive patterns

The fixed Longshots, Early exits and Largest contributor cards are generalized into the trading-pattern explorer above (entry price covers longshots, category covers the largest contributor). The early-exit hindsight measure remains under the exit-type view: what holding would have paid on exits whose event later resolved in your favour. The outcome wasn't known at exit time, so it doesn't show an exit was a mistake. Patterns describe what happened; they aren't statistical tests or predictions.

## Settlement and relationships

- **Payoff:** a contract pays $1 per share if its side wins, otherwise $0.
- **Event P&L for an outcome:** Σ payout − cost basis of that event's positions (fees already paid are excluded).
- **Event exposure** (`eventExposureOf`) evaluates **both outcomes explicitly**. For each outcome, every holding is paid by its own side: P&L(YES) = Σ YES shares − cost, P&L(NO) = Σ NO shares − cost. Opposing holdings on the same event therefore offset at settlement.
  - Capital committed stays the gross cost. Example: 100 YES @ $0.60 + 60 NO @ $0.40 → cost $84, P&L(YES) = +$16, P&L(NO) = −$24.
  - **Single-sided** events are labelled for / against the user.
  - **Mixed** events (side `Mixed`) are labelled by outcome (If YES / If NO), and "best" / "worst" are simply the better and worse outcome.
  - **Max loss** = max(0, −min(P&L(YES), P&L(NO))). It is used by the downside ladder, the top-3 / busiest-week losses and the largest single-event loss in scenarios. Concentration and guardrails stay on gross capital committed.
  - The same per-holding payout rule drives portfolio best/worst cases, so event and portfolio figures agree (tested).
- **Binary assumption:** every contract settles at $1 or $0 on YES/NO. Multi-outcome markets, partial or non-$1 settlements (which the backend models; see `backend/docs/FRONTEND_INTEGRATION.md` in PR #3), and automated cross-platform matching are not modelled. They will follow provider data.

**Event relationships are settlement logic, not correlation.**
- They say which **joint outcomes are possible**. They never say how likely anything is.
- Excluding a combination changes the deterministic best/worst range, never a probability.
- Scevia doesn't estimate correlation and doesn't assume that unrelated events are independent.

| Class | Effect on joint outcomes |
|---|---|
| Equivalent settlement | Must resolve the same way. Equivalent contracts share a settlement group (`eventId`) and are merged into one event. |
| Complementary | Exactly one resolves YES: both-YES and both-NO are excluded. |
| Mutually exclusive outcomes | Both can't resolve YES; that combination is excluded. |
| Implication (A ⇒ B, directional) | If A resolves YES, B resolves YES: only A YES with B NO is excluded. B resolving YES says nothing about A. |
| Related, no constraint | Every combination stays possible; nothing is netted. A descriptive note. |
| Unknown / unclassified | No constraint. This is not an assumption of independence; it simply removes nothing. |

**Provenance** (`Relation.provenance`) decides whether a relationship constrains:

| Provenance | Where it comes from | Constrains? | Used by |
|---|---|---|---|
| `verified` | Source facts: settlement rules or a reviewed source relationship | Yes (equivalent, complementary, mutex, implication) | Risk and every scenario |
| `annotation` | Descriptive notes (e.g. "US macro outlook") | **Never**, whatever its class: a note can't remove a possible loss | Display only |
| `hypothetical` | A scenario's own constraint (Setup → Settlement constraints) | Yes, in that scenario only | That scenario's best/worst, matrix and comparison |

- **Risk** uses source relationships only (`sourceRelations()`).
- **A scenario** uses `withConstraints(sources, constraints)`. A pair that already has a verified relationship can't be overridden, and duplicate pairs are ignored.
- **Inconsistent constraints:**
  - With mutex, equivalent and implication constraints only, "everything resolves NO" is always feasible, so a range exists.
  - Complementary constraints can leave no feasible outcome (e.g. A ⊕ B, B ⊕ C, A ⊕ C). The engine then returns *unavailable* (`rangeIssue = 'no-feasible-outcome'`), never Infinity.
  - A scenario's own hypothetical constraints stay mutex or equivalent; complementary and implication arrive only as verified source facts.
- **Sample data:**
  - The Fed contracts on Kalshi and Polymarket share a settlement group (verified equivalence in the sample).
  - Fed / CPI / recession carry a "related" annotation.
  - There are no other constraints. Older stored scenarios that set the sample BTC × ETH pair to mutually exclusive are migrated to a hypothetical constraint in that scenario only.
- **Later, only if provider structures justify it:**
  - mutually exclusive outcome sets (e.g. Polymarket negative-risk events, where at most one market resolves YES);
  - "exactly one" constraints;
  - cross-provider equivalence after review.

  These would arrive as verified source facts, not frontend inference.

**Best and worst cases** enumerate every joint outcome of the events in scope, skip infeasible ones, and take the max/min. Nothing is adjusted after the fact.

**Enumeration cap.**
- **The cost:** exact enumeration takes 2^n combinations for n events.
- **The cap:** above `MAX_JOINT_EVENTS` (16 events), the range is reported as **unavailable**. It is never approximated, and the enumerator refuses to run.
- **Why 16:** it keeps the count and the mask arithmetic far inside safe limits; JavaScript bitwise operators are 32-bit.
- **Before unrestricted real portfolios:** a bounded or decomposed method is needed that preserves exactness. For example, events with no constraints between them separate, so their extremes add independently.

- **Portfolio-level figures** (Risk tiles) always use every holding.
- **Table filters** compute their own subtotal range and never change portfolio figures.
- An **empty filter** has no range, which is different from "no risk".

## Scenarios

A scenario is a **hypothetical portfolio**:
- a starting point;
- optional added capital;
- scenario-level assumptions;
- positions, each with a target quantity at an **assumed price** (0.01–0.99).

It is evaluated by `simulate()`, the same engine for every mode. Actual holdings, cash and history never change.

**Starting points.**
- **Current portfolio:** the actual holdings and per-platform cash from the selected sources.
- **Empty portfolio:** no holdings, no cash, no history.

Each scenario is measured against **its own starting point**: the baseline plus added capital, with no trades.

**Added capital** is per platform and explicit:
- It is contributed capital: it raises cash and the starting value equally, and is never counted as a gain.
- It is validated: 0 to 100,000,000. Invalid values are ignored by the engine, flagged in the UI and block Save.
- Cash is never moved between platforms. A purchase beyond one platform's cash is that platform's shortfall.

**Positions.**
- **Held instrument:** an actual position, by its position id. It starts at its current quantity and mark ("No change").
- **New instrument:** keyed by `provider:marketId:outcome` and carrying an instrument reference:
  - provider, event, market and outcome;
  - category and resolution date;
  - reference price and timestamp;
  - the source (sample or provider).

  It starts at zero shares. It is valued at its reference price; if there is none, market value and allocation are **unavailable**, never 0.
- **Quantities** are from 0 to 10,000,000 in steps of 0.01 share (the hypothetical input step). Venue lot sizes and minimums aren't enforced: they will come from instrument metadata, and no exchange rule is invented meanwhile.
- **Sizing.** A target can be entered three ways that describe the same position (`targetShares`):
  - *Shares*: the quantity.
  - *$ Amount*: the target position value **at the assumed price**; shares = amount ÷ price, rounded **down** to 0.01 (never spends more than typed). Fees are on top.
  - *% of start*: a percentage of the scenario's **starting value at reference marks** (cash and added capital included); amount = % × starting value, then as above.
  Switching the view converts the display only. Typing sets the target in that unit, and the typed unit is saved, so a later price change keeps the typed amount, not the share count. A % of start is not a market-value weight: if the assumed price differs from the mark, the position's weight at marks differs (tested).
- **Incomplete or invalid rows are excluded from results and block Save.** A missing quantity or price is never read as 0.

**Trades.**
- **Buy:** cost basis += shares × price + estimated fee (acquisition fees are capitalized); cash −= shares × price + estimated fee. Realized P&L is unchanged.
- **Sell / exit:** realized += shares × (price − average cost) − fee; cost basis falls in proportion; cash += proceeds − fee.
- **Fees:** see *Trading fees on hypothetical trades* below. Slippage and order-book depth are not modelled.

**Trading fees on hypothetical trades** (`lib/fees.ts`, `estimateFee`, used by the engine; the UI only shows what the engine computed).
- **Published structure,** checked 2026-11-25:
  - **Polymarket:** fee = C × feeRate × p × (1 − p).
    - Takers only; makers pay 0.
    - The rate is set per market or category: 0.05 for sports, elections and similar; 0.01 for crypto, economics, weather and similar; 0 for fee-free categories.
    - Fees are rounded to 5 decimals.
    - Source: docs.polymarket.com/trading/fees.
  - **Kalshi:** taker = round up(0.07 × C × P × (1 − P)) to the next cent.
    - Maker fees (0.0175 ×) apply only on non-standard series, and series multipliers can differ.
    - The schedule took effect 2026-07-07.
    - The official page couldn't be opened from our network, so these figures come from published summaries of the schedule. Re-verify against the official PDF before relying on them for real data.
- **Modes per scenario:**
  - *Provider estimate* (default): uses each market's fee parameters and an **assumed order role**. Taker is the default; the user can choose maker. Whether an order fills as maker or taker isn't known in advance.
  - *Custom*: a % of notional (0–10%), rounded up to the cent.
  - *Excluded*: trades shown before fees.
- **Missing parameters:** a market without fee parameters gives an **unavailable** fee, never $0.
  - The trade stays in the results before that fee, and it is flagged on the row.
  - The fees row reads "+ unavailable", and the before/after footnote explains it.
  - A custom fee includes it.
- **Parameters in this build:** illustrative sample values based on the published formulas (`data/sampleFees.ts`), stored on the market (`FeeSchedule`, with source, reference and effective date). In Phase 2 they come from provider metadata (e.g. Polymarket `feeRateBps` per market).
- **Historical fees** are source records (reported, estimated or unavailable) and are **never** recalculated with today's schedules or scenario settings (tested).

**Inputs.**
- **Parsing:** quantities, prices, capital and fee % are parsed strictly (`lib/inputs.ts`).
  - Scientific notation, signs, and extra decimals are rejected.
  - Prices take up to 3 decimals; shares and money take up to 2 decimals.
- **While a field is empty, being typed or invalid, the row has no value** for it: it is excluded or marked invalid, and the previous value is never reused.

**Results are expressed as portfolio value.**
- "Value at mark" changes only by the gap between the assumed price and the reference price, plus fees.
- "Value if worst/best feasible outcome" = cash + $1 per winning share. These are unavailable above 16 events, or if constraints leave no feasible outcome.
- **"Worst single-event outcome"** is shown as a signed settlement outcome (−$5,000 → −$3,000 is an improvement of +$2,000).
  - Higher is better; the delta, colour and text agree.
  - Fees and funding shortfall: lower is better.
  - Cash, capital committed, positions at mark and events held are transfers or counts, and are never judged better or worse.
- Any change whose either side is unavailable is itself unavailable. It is never coerced to 0.

**Funding shortfall.**
- When purchases exceed a platform's cash, the trades stay in the results as if funded, and cash goes negative.
- The shortfall is shown per platform.
- It is a property of the scenario, not an input error, so the scenario can still be saved.

**Assumptions.**
- **Shared facts** (never edited in a scenario): holdings, cash, marks, verified relationships and market fee parameters.
- **Per scenario:**
  - starting point;
  - added capital;
  - fee treatment (provider estimate with an assumed role, custom, or excluded);
  - optional **hypothetical settlement constraints** between events in that scenario.

**Hand-offs and starting points.**
- **Into a current-portfolio scenario:** a hand-off adds a held position at its current quantity and mark (no trade).
- **Into an empty-portfolio scenario:** the position is added from zero with no quantity or price. The user can explicitly choose "copy my current quantities as purchases".
- **Switching an existing scenario's starting point:** asks whether to keep target quantities (which then mean something else) or reset held positions. The ask appears only when held positions would change meaning.

**Funding and allocation.**
- Added capital, available cash, cash after trades, funding shortfall, open-position value and net value are shown separately.
- Negative cash is a **funding need**, shown as such ("needs $X funding"). It is never clamped to 0, and never shown as a negative or ordinary cash share.

**Saved definition vs. market data.**
- The saved state is what the user controls:
  - name and starting point;
  - capital, fees and constraints;
  - positions with instrument identity (provider, market, outcome), quantities and assumed prices.
- Reference prices, timestamps and fee parameters are a market-data snapshot carried with each new instrument. Refreshing them doesn't make a scenario "unsaved"; results show the reference time.
- Identity is **provider + market + outcome**. Sharing an event and a side doesn't make two positions the same contract.

**Analysis (Scenario Lab › Analyze).** Each chart answers one question and has an exact table or text equivalent.

| View | Definition |
|---|---|
| Summary | Value at reference marks and feasible settlement range are primary; cash after trades, capital committed, estimated fees and funding required are secondary. Each shows its start value. |
| Value bridge | Start value (before added capital) + added capital + Σ traded shares × (mark − assumed price) − estimated fees = scenario value at marks. Purchases and sales themselves are transfers between cash and contracts, never gains or losses. Unavailable when a traded instrument has no mark. Reconciles exactly (`workspace.test.ts`). |
| Settlement range | Worst and best feasible value (cash + $1 per winning share) at the start and in the scenario, with the value at marks marked. No midpoint or distribution is drawn: outcomes are not weighted by likelihood. |
| Allocation | Market value at reference marks by category, platform or event. One denominator per view: *open positions* (cash excluded) or *incl. cash* (cash + positions). Cash-inclusive is unavailable when cash is negative (a funding requirement). Selecting a segment filters the position table. |
| Event exposure | Per event, all holdings netted: worst settlement P&L (min over outcomes, vs. cost basis) or capital committed (cost basis incl. fees), before → after. |
| Resolution timeline | Committed capital still exposed after each month, by **scheduled resolution date**. Resolution is not a confirmed redemption date; cash timing is not modelled. |
| Outcome matrix | P&L of two events' positions in each joint outcome. A cell is "Not possible" when it can't be extended to a feasible outcome of the whole scenario: constraints are followed through other events (A ≡ B and B × C ⇒ A and C can't both be YES), so a pair never looks possible when the portfolio isn't. The cell names the linked constraints and their provenance. |
| Positions in detail | Start and scenario shares, trade, notional, fee, value at mark and cost basis per position. |

**Comparison (Scenario Lab › Compare).**
- The user picks up to five scenarios (and whether to show the actual portfolio).
- Bases: *absolute*; *change from start* (value − the scenario's own starting value at marks); *% of own start* (only when that starting value is positive; otherwise unavailable).
- Scenarios are flagged as differently set up when any of these differ: starting portfolio, added capital **per venue** (equal totals on different venues are different funding), fee treatment, constraints, or the date of the actual portfolio they start from.

**Comparison table.**
- Each column shows its starting point (with the portfolio date), added capital by venue, starting value and assumptions.
- Each change is shown "vs. start", that is, against that scenario's own starting point, so added capital and different baselines are not read as performance.

**Saved state.**
- A save snapshots name, positions, starting point, added capital and assumptions.
- Revert restores the snapshot. Reset returns a never-saved scenario to its start: empty, the duplicate's source or the example.
- Stored scenarios from older formats migrate to "current portfolio" with shared assumptions.
- A current-portfolio scenario records the date of the portfolio it started from (`baseAsOf`). If the actual portfolio has moved on, the scenario says so ("created from your portfolio as of …") instead of silently rebasing.
- The sizing unit (`size`) is part of the saved state.

## Reporting currency

Portfolio money is held in the USD reporting basis and shown in the selected reporting currency at the latest eligible reference (`lib/fx.ts`, `lib/format.ts`). Native balances, prices, quantities and payouts keep their units. Combined amounts across native assets convert each asset at its own reference; a missing reference makes the converted value unavailable (shown in USD with the code), never zero or parity. Historical performance needs the reference for each valuation date (backend); the development fixture's references are constant and labelled, so its historical charts are a constant-rate view. Changing the currency never re-evaluates or rewrites a saved scenario or replay.

Selectable reporting currencies are USD, EUR and GBP. Conversion sources are selected automatically per leg (ECB reference rates for fiat, Kraken for USDC, CoinGecko for pUSD). A rate older than the staleness threshold is marked out of date, and a missing rate makes the converted figure unavailable. Native assets (USD, USDC, pUSD) are never treated as each other.

## Paper portfolios and Historical Replay (backend)

- **Paper creation**: one to six funding buckets, each a venue and settlement asset the backend supports (Polymarket USDC or pUSD, Kalshi USD, Jupiter USDC or JupUSD, Hyperliquid USDC), cash as an exact decimal, an inception not in the future, and a stable client id per draft. Every record is `hypothetical_paper`; paper figures never enter an actual portfolio.
- **Paper trades** use the manual-record preview and confirm against the portfolio's virtual bucket for that venue and asset. The fee is explicit (0 if none). The backend refuses trades out of chronological order, outside the market's trading window, or beyond the bucket's cash or shares. **Paper settlements** post settlement records only for markets with a verified resolution; posting twice adds nothing.
- **Scenario to Paper**: the backend previews the opening (cash and positions at cost per asset, from the scenario's eligible frozen references, or fresh eligible venue quotes at a new inception when *refreshReferences* is chosen) and confirm creates exactly the previewed digest; a changed scenario revision is a conflict, never a silent re-preview.
- **Historical Replay (backend)**: buckets are funded with exactly the entered amounts, summed as decimals; the entry date must be a real calendar date before the end of the replay, which is fixed at the cutoff the card opened with. Position ids follow the instrument, so the same selection has the same configuration. A preview can be saved once, before its expiry; a saved replay is read back before it's listed, and reopening shows its frozen result. Comparison is the backend's: each dimension (period, reporting, methodology, fees, shared evidence, grid, coverage) is reported, and a normalized index exists only when all are comparable.
- **Replay funding in the reporting currency**: starting capital is translated at the replay start, closing cash at its end, and the lowest known cash (and the capital it would need) at the time that low point occurred (`minimumKnownCashAt`). Replays frozen before this translation show the account's own amount.
- **Source connection**: disconnecting a connected account or wallet stops collection and marks it disconnected; records already received stay in every figure. Resuming a disconnected account isn't possible; it has to be reconnected.

## Backend pages: presentation derivations (Phase 10 fidelity)

These are arithmetic on backend results for display; they never replace a backend figure.
- **Cash (Overview tile, Lab home)**: reporting complete value minus tracked holdings' complete value, both from the backend valuation in the reporting currency. Unavailable when either is missing.
- **Capital committed**: the backend allocation's denominator on the fee-inclusive basis (`byInstrument`, reporting currency) at the cutoff; per event it is the sum of its instruments' rows.
- **Worst-case settlement P&L (Risk tile)**: minus capital committed (every open position pays nothing). Verified relationships can only make it better. The settlement card shows the backend's own worst/best paths per settlement asset.
- **Downside ladder**: cumulative committed capital of events, largest first.
- **Outcome payoffs**: the backend's verified payout per instrument (worst/best) minus its fee-inclusive basis; positions without a verified rule have none.
- **Monthly returns (Performance report)**: ratio of the backend TWR index at consecutive month ends minus one; realized per month is the change in tracked net realized. Period and monthly changes require measured values at both report boundaries. When a P&L chart starts at a later covered valuation, it names that starting date.
- **Attribution bridge**: changes between the period's first and last eligible points of tracked net realized, fees on closed, and net P&L; change in unrealized = net P&L change − realized change. The table's "Other realized" row is the bridge's realized minus the sum of exits (settlements and conversion timing).
- **Summary movers**: per-holding change in tracked net unrealized plus net realized since the start of the selected period (no stored "last visit"), from `/analytics/performance`; the "led by" holding moved in the same direction as the whole-portfolio change.

## Phase 10 parity changes (Dec 2026)

- **Overview summary (both modes)** covers the selected period: net P&L change from the period's first to last point, and each holding's mark change from the period start (or its first fill, if later). The Development fixture no longer keeps a hard-coded last-visit date in its summary or position details (the position detail shows the mark change since average cost).
- **Platform scope (Live).** The page filter is the venue (All, Polymarket, Kalshi, Jupiter, Hyperliquid). A venue that is the only one on its settlement asset uses that asset's scope; a venue sharing an asset with another (Polymarket and Hyperliquid both settle in USDC) reads `performance` and `exposure` for its own accounts, and its totals come from the backend's venue-specific `ending.value` and `trackedHoldings` subtotals. Settlement assets are never assumed interchangeable; the reporting currency (Settings) converts money only and never changes the investment universe.
- **Maker/Taker (Live)** groups exit fills by the fill role the venue reported (`liquidityRole`, today only Kalshi fills with `is_taker`). It is offered only when an exit in the selected portfolio, platform and period has a reported role (`liquidityRoleCoverage.maker + taker > 0`, from the same first-page read); otherwise the preset and the Liquidity role grouping are not offered. Simulated Sample trades have no role and are never given one.
- **Liquidity (Live Risk)** lists the backend's observed order books for held instruments (best bid and ask, relative spread, quantity covered at the visible top bid). It appears only when books were observed and is indicative, never liquidation proceeds.
- **Fixture venues.** The Development fixture covers Polymarket (USDC), Kalshi (USD), Jupiter (JUPUSD, a manual account, CoinGecko JUPUSD/USD at 1 in the fixture FX table) and Hyperliquid (USDC, a manual account). Jupiter and Hyperliquid fixture positions have no fee schedule, so a hypothetical fee on them is unavailable, never zero.

## Cross-asset analysis in the reporting currency (Dec 2026)

Analysis pages never filter by settlement asset. The reporting currency (Settings) only converts money; every page covers every settlement asset of the selection.
- **Joint settlement (Risk, `GET /analytics/settlement`)**: one enumeration over every settlement asset with open positions (at most 6). Each asset's logic groups pay their asset's reference rate into the reporting currency per unit, so worst and best paths are portfolio-wide rather than per asset. Reviewed constraints are deduplicated across assets, and a held asset without a rate makes the result unavailable (`missing_fx_reference`), never partial. Cash is the converted cash of the same scope.
- **Cross-asset reviewed logic**: per-asset exposure and Lab baselines include reviewed rules whose other leg settles in another asset as zero-leg logic groups, so a constraint that spans assets is still applied rather than reported as `connected_rule_unavailable`.
- **Scenario Lab payoffs (Analyze, Compare)**: the backend's consolidated `reporting.payoffs` for the whole scenario across settlement assets (one joint enumeration in the reporting currency, holdings aggregated per instrument across accounts and buckets). An event's worst settlement is shown only when its coverage is complete; otherwise it is n/a with the backend's reason. A market or event absent from a view counts as exactly zero only when that view's inventory is complete. Outcome-matrix cells are possible (verified), impossible (reviewed exclusion), excluded by the scenario's own assumption, or feasibility unknown; only verified-possible cells are ranked for best and worst. The worst single-event outcome is unavailable unless every event is complete.
- **Outcome payoffs (Risk)**: each event's better/worse payoff is converted at the backend's reference rate for the cutoff (the joint settlement's `fx`). With no rate, the native amount is shown with its asset.
- **Overlap**: every level uses one denominator, the backend's known marked value of all settlement assets in the reporting currency (`/analytics/allocation-history`, `byPosition`). At the Event level, events a maintainer confirmed equivalent across platforms (event relationship reviews, matched through each Sample capture's canonical event) form one group; Compare portfolios uses the backend's `byReviewedEvent` dimension for the same rule. At the Underlying level, positions whose reviewed underlying is "none" are shown as "No financial underlying" and never form a repeated group.
- **Reviewed event underlying**: an event's underlying comes from its reviewed classification (`underlying`, effective from `underlyingReviewedAt`) after a market-level underlying mapping and before subject facts. It is never inferred from titles.
- **Correlation history** uses `historical_archive`: each venue's archived history, whichever kind it publishes (Kalshi and Hyperliquid daily closes, Polymarket daily samples); each observation keeps its own method. Jupiter publishes no price archive, so Jupiter instruments have no coefficient.
- **Expired live marks (ledger)**: a Hyperliquid outcome-book mark is live for 120 s. Once it expires, the position's value falls back to the latest durable (non-live) reference that is at most 24 h old; otherwise it is unmarked.
- **Lab fee modes**: provider estimate (the venue's published taker schedule via `estimateFee()`), a custom % of notional (up to 10%), or excluded, as in the Fixture.
- **Lab examples (Live)**: rules over the portfolio's own open positions, offered only where they apply, in the settlement asset where they change the most positions: trim crypto by half and add 50% to the largest rates position; exit sports positions marked below 0.30; buy the opposite side of the largest position at half its shares. Each prefills an unsaved draft against a fresh baseline at frozen marks.

## Phase 10 history and Scenario Lab

Ordinary historical valuation uses the last eligible reference at each cutoff and can carry it forward. A live book past its source-specific window is an historical estimate. Non-live marks older than 24 hours can be carried: at the last observation once the archive was checked over the gap, provisionally for up to seven days before that check, and not at all after seven unchecked days. Qualified last trades retain their own maximum age. A single-cutoff Composition request uses current mark eligibility. Missing marks and missing FX remain unavailable. Reporting history exposes per-point `carriedReferenceCount` (provisional) and `lastObservationCount` and the oldest mark in `marketReferenceQuality`. Historical allocation reports counts for marked bases. Aligned correlation uses observed changes. Replay retains its own cutoff and evidence-mode rules.

Retrospective allocation uses each cutoff's held positions and the request cutoff's reviewed classification. The historical knowledge clock requires `known_by_cutoff`. These display classifications do not establish historical execution, settlement or Replay eligibility. Composition and Underlying Overlap use `byUnderlyingSubject` for evidenced league, institution and other event themes alongside financial mappings. Financial mappings retain priority. Composition excludes positions without an established subject and reports the excluded population. Its weights use the known-subject denominator. Overlap reports coverage separately. Theme membership gives no authority for settlement relationships, correlation or financial-underlying stress.

Scenario Lab freezes one baseline per native asset and evaluates them together. Funding follows the account or selected instrument's denomination. The reporting bridge and joint settlement use the backend's returned values and rates. Funding shortfalls and Build trade amounts retain their native amounts for editing. Example steps apply together to exact holdings. Provider fees are used where all required schedules are available, otherwise the example states the fee-excluded assumption.

### Saved multi-asset scenario comparison

Compare uses frozen evaluation values and saved reporting conversions. Change from start subtracts each scenario’s own starting value, and % of own start divides that change by positive starting value. Both can reflect funding changes. Investment gain is shown separately using the backend result. Open-position allocation groups saved marked values by settlement asset. A shared monetary settlement axis requires a common reporting currency.

See the [product roadmap](PRODUCT_ROADMAP.md) for delivery priorities and [Issue #2](https://github.com/chin0312/scevia/issues/2) for release acceptance.

### Current platform value and reporting P&L

Overview uses the tracking valuation's account totals at its stated cutoff for current platform value, in the reporting currency: the sum of the platform's accounts' backend-translated complete values (`cash[].reporting.portfolioValue`), only when every account is translated. The platform's value history, allocation and committed capital use `reporting-performance` and `allocation-history` with `venue=` and the reporting currency. Recent activity shows each record's amount translated at the record's own time (`accounting/records?currency=`, the owner's reference sources). A trade recorded without a cash amount uses its exact notional, quantity × price (`reporting.amountBasis: quantity_times_price`); fees are reported separately. A record without a reference shows its native amount with its asset, never relabelled, and a record with neither shows no amount. Historical performance can use carried reference prices under its own methodology, so the last chart point can differ from that current value. A converted tracked P&L subtotal excludes positions with missing conversion evidence and carries that missing coverage. Overview reports a whole-scope P&L only when every contributing amount is covered. A genuine complete zero remains zero.

When the selected reporting currency has no qualified reference for a held asset, Overview shows no whole-portfolio value or P&L in that currency. A known subtotal of zero is not a zero result. Native amounts stay visible, and Overview offers USD reporting as the recovery. A complete zero with full conversion coverage stays zero.

## Benchmark comparison

The Performance report can compare the portfolio with up to four CoinGecko-listed assets (`backend/src/benchmarks/compare.ts`; technical detail in `backend/docs/BENCHMARKS.md`). Figures come from the backend.

- **What is compared.**
  - Portfolio: the consolidated reporting-currency time-weighted return index, the same computation as the report. Deposits and withdrawals are not counted as performance.
  - Benchmark: the asset's **price return**, `price(t) / price(start) − 1`. No dividends, distributions or yield are included. A tokenized stock or ETF is its listed token, not the traditional security.
- **Rebasing.** The portfolio's cumulative index is rebased to the comparison start, `index(t) / index(start) − 1`. Cumulative percentages are never subtracted.
- **Schedule and time zone.** All calendar cutoffs are UTC. The observation dates are the report's own points: the period opening instant, each UTC day end (23:59:59.999Z) and the cutoff.
- **Benchmark observation for a date.** The latest CoinGecko hourly price at or before that instant, at most two hours old. A later observation is never used. A date without one is a gap: it is not interpolated and not zero.
- **Effective interval.** The interval runs from the period opening to the latest point where the portfolio's return is eligible. Every series uses the same interval. When that point precedes the cutoff, the response carries both (`end`, `requestedEnd`) and the UI states the effective end. With benchmarks shown, the Return chart, its hover readout and the table all use the comparison's own portfolio series, so they share the interval, schedule, normalization, currency and database snapshot.
- **Portfolio availability.** The comparison is unavailable (`portfolio_return_unavailable`) when the opening point isn't eligible, when no later point is eligible, or when the opening index isn't positive (returns from it are undefined). Each case has its own reason.
- **Coverage statuses.** Only observations inside the interval (from the opening minus the two-hour tolerance to the end) count; cached provider data outside it is ignored.
  - `no_observations`: no observation inside the interval.
  - `missing_opening`: no eligible price at the opening. The first in-period observation is returned. A later start (`suggestedFrom`, the next UTC midnight after that observation) is offered only if that midnight and the end are both priced and the date precedes the end date.
  - `missing_ending`: no eligible price at the end. The last in-period observation is returned, and `suggestedThrough` is the latest report date after the opening with a price, when one exists.
  - `compared`: prices at both ends. Intermediate dates without a price stay gaps (`observed` < `scheduled`).
  - For several assets, the UI offers one common interval: the latest suggested start and the earliest suggested end, only when the start precedes the end, clamped to the portfolio's history. The backend checks the new interval again.
- **Values.** Portfolio index and benchmark price are treated differently.
  - *Portfolio index:* finite and non-negative. Zero is a valid level: a complete loss shows −100%, distinct from unavailable. A negative or non-finite index is missing.
  - *Benchmark price:* only a finite, strictly positive CoinGecko price is an observation. A zero price can't be told apart from a provider data error, so it is dropped like a negative or non-finite one, and that date becomes a gap (or a missing opening or ending). A benchmark therefore never shows −100% from a zero price.
  - A non-finite result is never emitted.
- **Currency.** Benchmarks are priced by CoinGecko in the report's currency (USD, EUR or GBP). Both series then include that currency's moves.
- **Statistics.** All are computed on the same schedule. Each is withheld with its own reason (`observation_gaps`, `insufficient_duration`, `complete_loss`).
  - *Return* is the change between the first and last points.
  - *Portfolio excess* is the portfolio's return minus the benchmark's, in percentage points. It is not alpha.
  - *Maximum drawdown* is the lowest `level / prior peak − 1` within the interval. It is reported only for a series observed at every point (otherwise `observation_gaps`).
  - *Annualized volatility* is the sample standard deviation (n − 1) of simple returns between consecutive UTC day ends, × √365 (crypto assets trade every calendar day, so the 365-day convention is used for every series). It is reported per series with at least 30 such intervals (otherwise `insufficient_duration`), only for a series observed at every point, and not after a level of zero, where the next daily return is undefined (`complete_loss`).
- **Not provided.** Beta, factor models, risk-adjusted rankings, hypothetical dollar opportunity cost and attribution against a benchmark are not provided.

### Execution activity, closed position episodes and daily realized P&L

These definitions are in [PORTFOLIO_INTELLIGENCE.md](PORTFOLIO_INTELLIGENCE.md). The backend computes them from the ledger replay (`backend/src/analytics/episodes.ts`).

- **Execution activity.** Posted buys and sells in the period. Each execution's amount carries one evidence class: provider-reported, execution-derived (quantity × price), user-declared, hypothetical Sample, or unavailable. Volume excludes the following:
  - complete-set conversions;
  - deposits, withdrawals and transfers;
  - settlements and redemptions;
  - unposted and duplicate records.

  Quantity × price is used only for a catalog-verified binary instrument (one contract pays one unit). Volume is a known subtotal when an amount or reporting reference is missing, and null (never 0) when no execution has a measured amount. Active trading days across assets are a union of UTC dates.
- **Closed positions.** A closed position is an episode: inventory goes from zero to positive and back to zero, per venue + account + settlement asset + instrument. Partial exits stay in one episode, and a reopen starts a new one. Records belong to an episode only through the ledger events they were posted as, never by time. A pending payout is kept separate from a paid settlement. An episode without a trustworthy net result is excluded with its reason and never counted as zero.
- **Statistics.** Statistics cover eligible closed episodes only.
  - Win rate = profitable ÷ eligible. Break-even episodes count in the denominator.
  - Profit factor = Σ gains ÷ Σ |losses|. It is omitted when there are no losses.
  - Expectancy = Σ net ÷ eligible.
  - Return on cost = Σ net ÷ Σ fee-inclusive cost.
  - Holding period is measured from actual timestamps.
  - Gross, fees and net are shown over one aligned population (episodes with a known gross result and known fees).
  - Day statistics use complete realized UTC days only: profitable, losing and break-even days; day win rate (break-even in the denominator); average and best/worst day; active trading days ÷ calendar days as frequency.

  Settlement outcomes are a separate population. Whole-portfolio figures translate each native result at its own time (episode close or posting); this is not an FX-inclusive return. Turnover and slippage aren't computed: there is no time-aligned denominator or intended price.
- **Daily realized P&L.** Days are UTC days. The calendar shows realized results only, never total P&L. A redemption adds no result, so a settlement is counted once. Each day is one of four states: complete, incomplete (no figure shown), executions without realization, or no activity. The calendar is bounded by the Analytics period. A day's drill-down lists its actual postings, which add up to the day's result.

Trade Results still groups posted exit fills. These are a third population and are never mixed with episodes.

### Position episodes, execution amounts and the realized calendar

- Fee-inclusive Risk basis follows the posted position identified by venue, account, settlement asset and instrument. Reporting conversion happens before grouping. Concentration weights use the corresponding known-basis denominator. Missing basis or FX is a coverage gap.
- Execution amount uses the recorded platform or declared notional when present. The quantity × price fallback requires one-unit binary economics established by a reviewed rule or the Sample's synthetic contract. Counts, active dates, and distinct catalog markets and events use posted executions. Each side and denomination qualifies volume independently.
- A qualified opening inventory or a later established flat position can establish an episode even with incomplete earlier account history. A locally reconstructed flat position from an unqualified entry does not establish that boundary. Return on cost and eligible-episode statistics use qualified lifecycles and known amounts. Daily realized P&L includes qualified posted results independently of episode eligibility.
- Trading frequency divides posted execution dates by the UTC dates included in `(from, asOf]` at ledger millisecond precision. Partial boundary dates are included. A posting population can be financially complete on a partial date. Daily, monthly and drill-down subtotals require at least one known posting in the stated denomination. The reporting calculation converts each posting at its own time and sums exact backend decimals.

### Analytical scope in the product

Position win rate counts completed cycles with a financial result. Exit win rate counts recorded sales with a net result in the selected denomination. Settlement win rate counts positions held through a verified outcome. Day win rate counts UTC days with a fully stated realized result within the selected interval. These populations have separate denominators.

Portfolio settlement ranges require coverage for every open position. Concentration percentages require a qualified cost or marked-value denominator. Composition names its observed denominator and keeps missing classifications visible as a separate group. Monthly return requires eligible boundaries, with MTD used for a month still in progress. The historical FX cutoff remains the time the source evidence could be known.


### Realized P&L and returns calendar

The calendar uses the same UTC realized postings for days, months and years, including recognized fees and settlements. Opening cutoffs are exclusive and closing cutoffs inclusive. Monthly and yearly results aggregate exact amounts on the server. Each posting uses exchange-rate evidence available at its own timestamp. A missing amount keeps the consolidated result incomplete. Complete native amounts remain available in their own currencies, and a recorded zero remains a result.

Return shows the time-weighted index change over measured month or year boundaries. It accounts for deposits and withdrawals. Days continue to show realized P&L. Custom and clipped periods carry their dates. Standard Analytics windows are limited to a year. With All selected, the annual calendar can look back up to five UTC calendar years, with each historical return window requested within the existing one-year limit.


### Position streaks and weekly realized P&L

Average win/loss ratio divides the unrounded average gain by the absolute unrounded average loss after fees. It uses the same closed positions as win rate, with break-even positions excluded from both averages. If either side is empty the ratio is unavailable.

Streaks follow financial closure time across the selected position episodes. Break-even, unknown results and missing conversion interrupt a streak. Simultaneous known wins or losses of the same sign count together. A simultaneous batch containing mixed, break-even or unknown outcomes breaks the sequence. The metric is withheld without declared history, and an unknown final closure leaves no current streak.

Weeks start on Monday at 00:00 UTC and end at Sunday close. Weekly totals sum the same daily postings as the other calendar views, even when a week crosses a month or year. Posting periods use an exclusive opening and inclusive closing timestamp. Calendar drill-down can narrow the displayed period while retaining the valuation cutoff for the ledger replay. Monthly and annual returns use qualified time-weighted boundaries. Historical return reads are cached by portfolio, platform, account, asset, currency, dates and evidence revision. With All selected, annual history is bounded to five calendar years. Weekly Return is unavailable.

### Analytics scope and historical bounds

Analytics applies the same consolidated reporting-performance contract to the whole portfolio and to an individual venue. A venue includes all of its relevant accounts and settlement assets. The server translates eligible amounts and calculates the return index on that selected population. The benchmark comparison follows the same selection: a venue's return index is compared with the benchmark on that venue's own schedule, without switching the page to All platforms.

**All** opens at the portfolio's first recorded history boundary. Analytics periods, custom ranges and the backend's performance, realized-period, Net P&L, allocation-history and comparison reads accept up to ten years (`MAX_ANALYTICS_DAYS`, 3,660 days). Longer reads are processed in segments rather than refused: FX references are loaded in 366-day pieces and merged by revision, and provider and tracking evidence are read in bounded pages within one snapshot. Every figure is still computed once over the whole range from those inputs; segment results are never averaged or chained. Beyond the bounds a read reports a work limit instead of a partial total. The benchmark comparison keeps its one-year window. The annual calendar can review up to five UTC calendar years when opened from the historical preset. Its earlier years use bounded reads and their own qualified return boundaries. The application reports no lifetime TWR, drawdown, or combined episode statistics outside the page window.

Calendar realized P&L uses postings within the selected opening-exclusive, closing-inclusive UTC interval. Performance's monetary changes use complete reporting valuations at both period boundaries. Exit attribution uses native ledger exit results or the reporting conversion at each exit; its groups report the recorded and qualified counts, and drill-downs page within the selected group. The exit total requires a qualified result for every exit. Completed-position statistics use the cycles closed during the selected window. These populations can produce different valid totals.

Current Composition uses the current valuation snapshot and includes held exposure after a market stops trading. Allocation history follows the selected Analytics range and uses bounded sampling. Ineligible points remain gaps. Drawdowns measured through an earlier point display that date; drawdown durations end at the last measured point in each continuous segment.

### Trading proceeds and portfolio valuations

The Analytics and Overview trading summaries read recognized postings from the same ledger used for position episodes. Trading P&L includes reducing sales, settlement entitlements, complete-set conversions and applicable fees and rebates. Deposits, withdrawals and account-level rewards are outside this trading population. Redemption of a recorded entitlement does not realize the settlement a second time. A period with no realized postings produces a zero and a flat realized P&L line only when all in-scope account and settlement-asset histories declare complete trading coverage across the period: the declared history covers the period, opening inventory is declared at its start, and no unresolved evidence affects positions or trading fees. Opening cash, cash balances and unclassified transfers belong to cash accounting and don't decide whether trading realized anything. An uncovered period without postings has no reported amount. The trading calendar also shows zero on a recorded execution date with no realized postings when the ledger declares coverage for the included portion of the day. Such a date stays outside the realized-day win-rate population.

Realized results in the trading summary and Analytics calendar use one qualified FX rate per asset at the report cutoff. The daily cumulative series starts at zero immediately before the first included posting. The All preset starts immediately before the first recorded history boundary. Portfolio valuation history, historical TWR, benchmark returns and frozen scenario inputs retain their own historical methodology. The current FX reference policies use a five-day age limit for fiat references, six hours for the supported intraday CoinGecko token references, 25 hours for DeFiLlama polygon references and 24 hours for other market references. Missing and conflicting conversions remain missing.

Period net trading P&L adds realized postings to the change in fee-inclusive marked unrealized P&L, using the same cutoff conversion for both holdings boundaries. This uses holdings and cost evidence independently of the cash valuation. Each boundary loads its own shared market marks. Overview and Analytics use retrospective valuation for the financial report, admitting qualifying archived marks by their observation time. The knowledge-time API remains available for strict cutoff checks, and neither archived retrievals nor the valuation report rewrite replay history. Both modes use existing mark freshness and remaining-basis rules. A missing position basis, mark or conversion can withhold that total while realized trading results remain available.

**Trading-history completeness (contract shared with account import, PR #24).** A period with no realized posting reports a verified zero only when every account bucket in scope (venue, account, settlement asset) declares its history with a `history_complete` event covering the whole period and an `opening_inventory` at the same instant, and no trading evidence is unresolved. Cash history is not required: an undeclared opening cash balance or an unclassified transfer makes cash accounting incomplete, not trading. Account import supplies these two declarations; without them the period's realized amount is unavailable, never zero (`episodes.test.ts`, "verifies a trading zero from trading evidence alone").

Directional closed-position results use known native signs. Break-even positions are included in the win-rate denominator and break streaks. Missing trading history withholds continuous streak claims. Simultaneous closures count as a batch only when each result shares the same nonzero sign. Amount-based ratios use the qualified reporting-currency population.

Trading display rates use the selected portfolio snapshot even when the trade interval ends earlier. USDC is available as a reporting denomination using qualified market references. Conversions from USD use the inverse USD market price of USDC, and conversions from another asset use eligible reference legs. The historical benchmark comparison continues to use its supported fiat quote currencies.


The Analytics Net P&L line and headline share the same realized postings, opening and closing holdings, reporting currency and fee treatment. The daily valuation series uses UTC day close and the exact selected endpoints; a period of up to two days (1D) uses hourly closes and the last mark of each hour, and recognizes each realized posting at its own timestamp (a sale at 12:00 counts in the 12:00–12:59 hour, the same hour its unrealized change leaves the holding), never at the end of its UTC day. Daily, weekly, monthly and annual figures keep the daily cumulative series. Its last point is the headline amount. Missing valuations or unconverted postings leave gaps. Net P&L calendar figures are changes in this decimal cumulative series at the corresponding daily, Monday–Sunday weekly, monthly and annual boundaries. A period may have qualified endpoints even if some intervening daily results are missing. TWR calendar periods use the ratio between exact boundary values of the backend's flow-adjusted return index. A missing index or a −100% opening index leaves the period return unmeasured. Returns are never added or divided by portfolio turnover.

Reporting-currency benchmark prices use provider USD observations for USDC and convert them at each eligible valuation cutoff using qualified USD/USDC references. A missing reference leaves that comparison point blank. The benchmark still measures price return and shares the portfolio's comparison schedule. FX does not change provider request budgets.

## Continuous tracking: historical valuation, recovery and retention (Dec 2026)

**Two valuation policies.** The current (live) valuation uses only references inside their freshness windows (`tracking/freshness.ts`); an expired reference makes the holding unvalued. Historical points of the Net P&L series use a bounded carry-forward policy instead: at each close a holding is valued at its last qualified reference observed at or before that close, never one observed later. Each carried reference is classified (`ledger.ts` `carried()`):
  - **last observation** (`lastObserved`): a completed or exhausted recovery job checked the provider's archive over [mark, cutoff] (an `archive_checked` evidence row) and found no newer close. The last observation is the defensible value. Only an archive that publishes a close for every traded period (Kalshi's own candlesticks, Hyperliquid candles) can answer this way; an empty answer from an aggregator (Predexon, Prediction) or a sampled price history (Polymarket) may be a coverage gap, so it ends as `provider_coverage_unverified`, is retried with backoff and is never an archive check: those prices stay provisional.
  - **provisional** (`carried`): the archive hasn't been checked yet and the mark is at most 7 days old. The value is shown, labelled provisional, and recovery is queued.
  - **unchecked gap**: unchecked and older than 7 days. The holding has no value at that point (`last_known_reference`, `marketValue` null) and the point's Net is unavailable, so the chart doesn't connect it.
  Missing acquisition (no reference at all), unsupported sources (no archive, e.g. Jupiter) and terminal states (settlement) stay distinct: the first two are unavailable unless a check covers them, the last uses the settlement value. Each point reports both counts and the chart readout says so. Lifetime Net = cumulative realized + ending unrealized; period Net = period realized + ending unrealized − opening unrealized. The chart's last point is the headline. Carry-forward never extends the live valuation and never fills a gap with an invented price.

**Worked reconciliation (Sample, 3M to 2026-12-08 18:52:12.112Z).** Realized +7.3166 + ending unrealized +6.1903 − opening unrealized 5.5759 = **+7.9311 USD**. The opening holds 10 KXFEDDECISION-26SEP-H0 NO shares (basis 5.55). Its Sample mark of 0.58 is from 1 September; Kalshi's daily close on 8 September is 0.53, so the opening unrealized is −0.25, not +0.25. A store without that archival close previously carried the 0.58 mark (+7.4311, 0.50 lower). Under the current policy that mark is an unchecked gap at the opening, so the period's Net is unavailable until recovery acquires the close. `accounting.test.ts` reproduces the case.

**Lifecycle knowledge at a past cutoff.** The lifecycle journal records changes, and the tracking row keeps the latest confirmation. Lifecycles only advance (open → closed → resolved), so for a retrospective cutoff a market whose later confirmation shows the same lifecycle it had at the cutoff (per the journal) was in that lifecycle throughout. A knowledge-time read uses the journal alone.

**Readiness.** `GET /portfolios/:id/tracking/readiness` classifies each open held market from its acquisition state: Ready (quote inside its window), Updating (scheduled refresh or recovery queued), Initial sync (never acquired), Temporary interruption (failing for under 30 minutes since the last qualified quote), Recovery required (30 minutes or more, or a recovery job failed) and Unsupported (provider or identity can't be tracked). The portfolio shows the most severe state. Captured-valuation deployments report `authorized_capture`. Readiness also reports whether the runtime's tracking worker is running (`tracker.running`). A manual Sample refresh asks the backend to sweep the Sample's markets unless that worker is running; a request-time valuation alone doesn't show that anything keeps quotes current.

**Automatic gap recovery.** Every 15 minutes the runtime compares held intervals with stored evidence and enqueues durable jobs (`history_recovery_jobs`):
- market days with no qualified daily observation, until trading closes;
- FX days whose close can't be converted. A EUR day is covered by its own ECB fixing; weekends and TARGET holidays are not gaps. A stablecoin day is covered only when an observation lies inside its source's freshness window before the close, so intraday prices that stop mid-day still leave the close as a gap, to be recovered from the daily archive.

Jobs are leased, resumable after restart and measured against the days they must cover, so a range already covered by another job or live collection completes without another provider call. Provider refusals are recorded as unsupported, an empty provider history as exhausted (reopened after 24 hours, at most three times), and errors back off. Nothing is synthesized: a recovered day is an original provider observation.

**Layered retention.** Within the retention window every observation is kept. Beyond it, intraday market observations and FX references are compacted to the last original observation per series and UTC day, which is what daily valuation and FX conversion select, so long-term P&L, Return and Allocation stay reproducible. Archival daily series (historical market closes, ECB fixings, daily stablecoin archives) are never removed.

**Pinned reporting valuations.** A request-time valuation read in another reporting currency is pinned to the instant of the first read (`asOf`, at most a day back), so both currencies describe the same evidence while tracking continues.

