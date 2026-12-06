# Component inventory

Load this file when building or changing UI. **Reuse before creating.** Adding a component means adding an entry here in the same change.
Reference implementation (concept stage): `design-concepts/v2/assets/components.css`. Class names below are the concept classes.

Required states for every interactive component: **default, hover, focus-visible (2px `focus-ring`), active, disabled**. Data components also need **loading (skeleton), empty, error, partial-data**.

## Shell
- **AppShell** `.shell`: top bar + left section rail + main. Use for every product page. Don't use for modals or onboarding.
- **TopNav** `.topbar`: brand wordmark (`/brand/scevia-logo.png`, 28px tall), the 4 areas (Overview, Analytics, Risk, Scenario Lab), then six utilities, one job each: **Search** (⌘K palette) · **Portfolio** (`PortfolioSelector` + `DataStatus`, see below) · **Help** menu (opens `HelpCentre` at a tab; feedback link) · **Notifications** (`NotificationCentre`) · **Settings** (gear → `SettingsModal`) · **Account** (`AccountMenu`). No item appears in two utilities. The top bar is `z-index: --z-dropdown` at every width; on phones the utilities wrap to their own row and menus are capped to the viewport (`Menu` width `min(width, 100vw − 16px)`, anchored to the top bar). Don't add top-level areas.
- **PortfolioSelector** (`components/Workspace.tsx`, `.ws-chips`, `.ws-opt`): the chip names the selected portfolio and its valuation date. Menu: *Portfolios* (`menuitemradio`: Sample portfolio · fictional, Demo portfolio · real markets, virtual capital), *My portfolios* (empty state; *Create portfolio* disabled with its reason), the selected portfolio's accounts with venue and native asset, and the five *Manage portfolio* links. Switching never changes a scenario, record or input.
- **DataStatus** (`components/Workspace.tsx`, `.ds-pill`, `.ds-list`): the pill shows the least current of market, account and valuation (`summaryState`, `lib/freshness.ts`), with a dot whose tone comes from the state. It reads *Streaming* only when all three stream; there is no single "Live" light. The menu lists every stream (market, account, valuation, history, sync, sources) with its state, detail and as-of time, *Last checked …*, *Refresh now* (stays open, reports "no new data") and *Data coverage*. States: streaming, recently refreshed, refreshing, delayed, stale, disconnected, partial, unavailable, import only, cached market snapshot, fixed sample.
- **WorkspaceGate** (`components/Workspace.tsx`, `.ws-state`): replaces the page while a portfolio is loading (skeleton), unavailable (Demo without approved market data: explanation, *Open Sample portfolio*, *Try again*) or failed. A refreshing portfolio stays on screen. Scenario Lab routes pass through (scratch and replays need no portfolio). The outlet and detail panels are keyed by workspace.
- **DataStatus refresh failure:** the pill reads *Refresh failed* (warn), the menu says the shown data is from the previous successful check and isn't newly synchronized, and *Refresh now* becomes *Try again*. A toast confirms the outcome of each refresh.
- **MarketDataLabel** (`components/Workspace.tsx`): the market catalog's own label (e.g. “Sample market data”) when the catalog isn't live provider data, nothing when it is. Shown once as a Chip in the Scenario Lab and Historical Replay page header.
- **Scenario card statuses** (`pages/lab/Home.tsx`, `.scn-flags`): the value with a short label (“portfolio value”), and each status (*Incomplete inputs*, *Needs funding*) as its own warn `Chip`, never appended to the value sentence. An unavailable value shows only “Value unavailable”.
- **DataIssues** (`components/Workspace.tsx`, `.data-issues`, `role="status"`, label “Data issues”): renders nothing when data is current. Otherwise short, state-specific items next to the affected figure: an out-of-date source (“Kalshi data from Nov 22”), a missing asset rate (“Partial total: no pUSD to USD rate”), a missing reporting-currency rate (“Shown in USD: no USD to EUR rate”) or a stale rate. Replaces the old as-of and exchange-rate strips; provenance lives in Data status, Data coverage and Settings › Rates in use.
- **Analytics sections** (`pages/analytics/sections.tsx`): `ReturnsCard` (return index or drawdown chart via `LineChart`, plus TWR, max drawdown, MWR and volatility as `MetricValue`: value with *est.* when estimated, or *Unavailable* with its reason), `MonthlyReturns` (`.heat` grid; `.heat-fill` opacity scales with |return|, partial months starred), `AttributionCard` (table with before-fees, fees and realized columns and the realized / unrealized / net footer), `PatternExplorer` (one select for the cohort dimension, a table of cohorts, a *Limited sample size* chip, hindsight footer only for exit type), `TradeAnalysis` (largest results, `.dist-row` return distribution, by market, monthly activity with fee burden). Every row drills down to its trades with the page scope.
- **VenueFilter** (`components/VenueFilter.tsx`): platform `Pills` built from the venues the selected portfolio holds; hidden with one venue; the value is a venue id used by every figure on the page. Venue names, colors and logos come from `data/venues.ts` (`venueName`, `venueColor`, `PlatformBadge` with a neutral initials badge for unregistered venues).
- **Categories:** listed from the data (`orderCategories`); unknown categories keep their label with a stable color from a bounded palette (`categoryColor`); empty is *Uncategorized*.
- **TimeChart** (`components/TimeChart.tsx`, `.tchart`): time-aware line or step chart for dates or full UTC timestamps, with gaps, interval bars, event markers and synchronized inspection (`hover` / `onHover`). Ticks and labels follow the domain's duration (`timeTicks`, `tickFormat`); `xFmt` only overrides label text. The hit area sits under the data, so interval bars get their own clicks; a press that moves more than a few pixels becomes a drag that selects a range (`onSelect`), with pointer capture so leaving the plot doesn't cancel it. Keyboard: arrows inspect, Home / End jump, Shift + arrows then Enter select a range, Enter opens the bar at the inspected instant, Escape clears. Touch: tap inspects, horizontal drag selects. Geometry is clipped to the plot and the readout is clamped inside the chart; the default readout is the observation's date or UTC timestamp (`fmtInstant`).
- **MarketReference** (`components/MarketReference.tsx`, `.mref`): an instrument's reference in its own asset (no currency symbol), best bid and ask with quantities, spread (absolute and %), midpoint labelled indicative, lifecycle. Prices use `fmtContractPrice` at the source's precision (`pricePlaces`, shared by bid, ask and spread; the midpoint gets one more place only when halving needs it). Observed and retrieved times sit in a *Source and timing* disclosure while current (`.mref-src`), and stay visible when stale. Stale shows *Last known price* and *Out of date*; resolved and unavailable say so. Only inside position or market details, fed by `useInstrumentEvidence(instrumentId)`; integration-test fixtures carry a chip.
- **UnderlyingContext** (same file): underlying asset's indicative price, history (TimeChart), sample volatility and, when the contract defines them, threshold, deadline and settlement terms. States when spot isn't the settlement reference and keeps a hypothetical payout apart from a verified one. Never a forecast or a probability.
- **Waterfall** (`components/Waterfall.tsx`): reconciling steps that float from the running total, totals from zero; labels wrap on narrow widths.
- **Performance report** (`pages/analytics/performance.tsx`, `.perf-report`, `.perf-sec`): one container with summary, the dominant main chart, a smaller synchronized drawdown panel (`.perf-sub`), subordinate monthly returns and drawdown periods (`.perf-minor`), and statistics in a collapsed `details` (`.perf-stats`), separated by rules (no nested cards).
- **Trading research** (`pages/analytics/research.tsx`): one card with *Cohorts*, *Trade scatter* (`.sc-pt`; overlapping trades grouped with a count, `.sc-n`) and *Cohort matrix* (`.mx-btn`; sample per metric) views, and one shared *Only include* filter (`.res-filter`) applied before grouping in every view. *Trade results* is one card with tabs for largest results, by market, distribution and activity.
- **Risk visuals** (`pages/risk/visuals.tsx`): `ConcentrationCurve` (`.cc-*`; known positive, partial `.cc-pt.partial`, confirmed zero `.cc-pt.zero`, missing counted), `SettlementRange` (`.sr-metrics` row of Worst / Today / Best above a proportional axis; `current` is the same holdings' marked value plus cash, or null), `ScheduledCurve`.
- **Replay Analyze** (`pages/Replay.tsx`): summary KPIs, *Value over time* (TimeChart with entry, sale and settlement markers; per-asset native charts synchronized when there are several), *Positions and cash flows* (`.an-area`), and *Evidence* as a collapsed supporting section (`.rp-support`). *Compare* draws a shared return chart only when `comparisonGate` passes; otherwise it lists the reasons.
- **Analysis areas** (`.an-area`, `.an-area-h`): a titled `section-stack` grouping related cards in a long report (Scenario Analyze).
- **Section stack** (`.section-stack`, `components.css`): a vertical flex stack with the same gap as `<main>`. Any element that groups independent cards or grids (a page section such as Analytics › Performance or Trade analysis) uses it, so nested cards never touch; no per-card margins. `.grid.top` aligns side-by-side cards to the top when their heights differ.
- **Pattern chart** (`PatternExplorer`): a metric `Seg` (net P&L, return on entry, win rate, trades, fees) over `.pat-bar` rows (signed metrics diverge from a centre line); bars and table rows share one cohort result and open the same scoped trades. *Only include* is a single filter (side, platform or category) applied before grouping.
- **Rankings:** lists start short and always offer the rest (*Show all N markets*, *View all N*), with a sort `Seg` where order matters.
- **Risk analysis blocks** (`pages/Risk.tsx`): concentration basis `Seg` (cost basis or market value) with `.conc-stats` (largest, top 3, top 5, HHI, effective count); *Settlement outcomes* (worst or best path `Tabs`, `.settle-stats` gross payout, settlement P&L, change from current value, with cash; event rows under that same path); `.rel-sum` classification chips with an unclassified pair count; `.timing` resolution windows (overdue and no-date in warn) with a `.timing-stack` proportional bar keyed by `.ts-dot`; a sort `Seg` for exposures; `.contrib` diverging bars for same-path settlement contributions; group amounts show *Unavailable* or *partial* instead of a misleading subtotal.
- **Contextual help** (`lib/help.ts`): `HELP` holds the short definitions used by `InfoTip` on cards and tiles (tap, focus or hover opens it); Help › Methodology lists the same definitions by concept (`METHODOLOGY`), and Help › About lists the product statements (`PRODUCT_POLICIES`). Add an info tip only for a genuinely complex concept.
- **Mode indicators:** the portfolio chip shows the data mode (Sample, Demo) when the portfolio's name doesn't say it (`.chip-mode`); `MarketDataLabel` is a Chip in the Scenario Lab and Historical Replay header (`.head-row`). There are no page footers.
- **Reporting currency** (Settings › General): a select of USD, EUR and GBP (“Euro (EUR)”), the line “Exchange rates are selected automatically.”, and **RatesInUse**: reads the active rate service (`useReporting().fx`) and lists the legs the selected portfolio needs (each held asset to USD, then USD to the reporting currency). Each unusable leg gets its own warning from `rateWarning()` (`.set-warn`): a missing USD to EUR/GBP leg says values are shown in USD, a missing asset leg says totals that include it can't be converted, a stale leg gives its last observation date. Then a collapsed `<details>` *Rates in use* (`.set-adv`, `.fx-legs`, `aria-label="Exchange rates in use"`) listing each leg with rate, the reference's own provider name (`sourceName()`) and date, and the service's label when it isn't live. No source selectors and no provider names in presentation code.
- **EvidenceBadges** (`pages/lab/AddPosition.tsx`, `.ev-badges`): Price / History / Fees / Resolution availability for a discovered market; used in *Add markets* and the replay picker.
- **Rebase preview** (`ScenarioLab.tsx`, `Modal`, `.rebase-list`): differences between a scenario's frozen start and the latest portfolio; *Keep current start*, *Copy with latest portfolio* and *Update starting portfolio*.
- **PeriodControl** (`components/PeriodControl.tsx`, `.period-ctl`, `.custom-range`): presets 1W · 1M · 3M · 6M · YTD · 1Y · All (a preset the history doesn't cover is disabled with a reason) + *Custom* with From/To dates, validated on *Apply* (`role="alert"`). Below 640px the presets become one select.
- **CommandPalette** (`shell.tsx`, `.palette`): combobox + listbox with `aria-activedescendant`; groups (Actions, Pages, Portfolio, Accounts, Positions, Events, Transactions, Scenarios, Help), 5 per group with *Show N more*, ranked (prefix > word > substring; all terms must match label, context or keywords). Results are keyed by stable ids and show context (account, outcome, reference). Empty query shows suggested actions and destinations.
- **NotificationCentre** (`components/Notifications.tsx`, `lib/notifications.ts`): All / Unread (`menuitemradio`), category select, items with category · date · sample/local, unread tint and a per-item *Mark as read*, *Mark all read*, *Notification preferences*. Opening one marks only that one. Read ids persist in `scevia-notif-read`. Empty states for no notifications, all read, and empty category.
- **HelpCentre** (`components/Help.tsx`, Modal + Tabs): Getting started (steps linking into the app), Guides (cards with a destination), Methodology (calculated now / with connected accounts), Shortcuts (platform-aware ⌘/Ctrl), About (feedback → GitHub Issues).
- **SettingsModal** (`components/Settings.tsx`, `lib/settings.tsx`, `.set-row`): tabs General · Analytics · Risk · Scenario Lab · Notifications. Every control takes effect immediately. Footer: *Reset all…* (inline confirmation; preferences only), *Restore {section} defaults*, *Done*. No privacy or data sources here.
- **AccountMenu / PrivacyDialog** (`components/Account.tsx`): guest header, *Data & privacy*, *Sign in* disabled with a reason. The dialog lists data groups (preferences, scenarios, sample records, notification state) with *Clear…* each and *Clear everything…*, each with an inline confirmation; clearing reloads so no view writes the data back.

## Responsive behaviour (`web/src/styles/responsive.css`)
Desktop-first and **fluid**:
- The shell grows with the viewport up to `--layout-content-max` (2560px, an ultrawide cap only).
- Running text keeps `--layout-text-max`.
- From 1680px, gutters and the rail grow; from 2200px, tiles get more room.
- Charts draw at their measured width, and line charts grow a little in height on wide screens.

Smaller screens reflow instead of shrinking. **Page columns follow the width of `<main>`** (`main` is the `page` container), not the viewport, so the rail and page padding are already accounted for:
- **main ≤980px:** three-card rows become 2 + full-width first card; Scenario Build stacks its summary; the Analyze summary stacks its supporting figures under the headline ones.
- **main ≤860px:** `.g-lab` and `.joined` become one column.
- **main ≤760px:** `.g-21`, `.g-12`, `.g-2` become one column.
- **main ≤600px:** three-card rows become one column.
- **Viewport ≤1100px:**
  - the SectionRail becomes a sticky horizontal section bar (children, context cards and counts hidden; Scenario Lab keeps its scenario switcher via `.rail-keep`; page-only extras use `.rail-extra`);
  - the search button becomes icon-only.
- **≤900px:** primary nav moves to its own row; the data chip drops the date.
- **≤640px:**
  - the top bar scrolls away;
  - tiles go two per row;
  - drawers go full width;
  - the profile menu is hidden (its items stay reachable from Settings).
- **Card internals use container queries** (`.card` is an inline-size container), so the same card adapts in a narrow column or full width:
  - allocation stacks;
  - concentration names wrap above their bars;
  - payoff rows restack;
  - comparison grids collapse.
- **Charts** draw at their measured width (`useWidth`), so axis text stays at its real size; dense axes thin their labels.
- **Figures** (`.tile .v`, `.hl-tile .v`, `.cell .v`, `.ministat .v`, `.hero-fig`) never wrap; they get smaller instead.
- **Touch:** charts use `touch-action: pan-y` so the page still scrolls over them.

## Layout and text
- **PageHeader** `.page-head`: caption (scope + period), H1 answering the page's question, actions on the right (max one primary). Don't put KPIs in it.
- **Layout patterns** (`components.css`). Choose one per section by what the panels are; never `align-items: start` everywhere, and no masonry:
  - comparable metrics side by side: `.grid` (equal height is the point, e.g. KPI tiles);
  - side-by-side panels share their top and bottom edges (`.grid`, stretched). The shorter one uses its height on purpose, never an empty band: `.card.fill` centres its body (donut + legend spread evenly) or keeps a list at the top; a dominant chart fills its row (`LineChart fill`, `.hero-chart`); a CTA sits at the bottom (`.start-card > .btn`). `.grid.top` (natural heights) is only for panels that aren't read as a row;
  - two analyses of one subject whose heights differ by data: `.joined.stack` (one container, full-width sections divided by a rule), e.g. Event exposure + Resolution timeline, Settlement range + Outcome matrix; inside a section, similar-height parts go side by side (`.range-pair`, `.ladder-body`, `.rel-body`, timeline list in two columns on a wide card);
  - related sections that read as one report: `.report` with `.report-sec` / `.report-split` and `.report-h` (Scenario Compare, Risk ladder + relationships);
  - a compact strip for status (`.cov-strip`) instead of a column-height card;
  - otherwise one column (`.section-stack`). All grid tracks use `minmax(0, …)`.
- **Card** `.card` + `.card-h` + `.card-b`: the only container. Use for any chart, table, or grouped content. Don't nest cards. Use `.divider` inside.
  A header with a view control (Seg, Tabs) centres the title and control on one line and tightens the space to the body; a view's secondary controls and filters share one toolbar row (`.res-tools`, filter first). Don't repeat in a subtitle what the control already states, and don't stack Tabs under Tabs (use a Seg for the inner choice).
- **NarrativeSummary** `.summary`: 2–3 sentences explaining the numbers, with inline links. Use at the top of Overview and Analytics, and below any complex chart. Don't use it for marketing copy or advice. Partial data → must mention coverage.

## Figures
- **HeroFigure** `.hero-fig`: large value with smaller decimals and a currency, then a DeltaBadge. One per page. Loading → skeleton block of the same size.
- **DeltaBadge** `.delta.gain|loss|flat`: signed money or percent change. Always shows a sign. Don't use it for non-monetary values.
- **MetricTile** `.tile` inside `.tiles`: label + ⓘ, value, footnote. Use 3–6 in a row (Delta / PV "Highlights"). Don't use it for a single number already shown as a HeroFigure.
- **InfoTip** `.itip`: "How calculated" trigger. Required on every derived metric.

## Controls
- **Button** `.btn` `.btn-primary` (white) · `.btn-secondary` · `.btn-ghost` · `.btn-accent` (Scenario actions only). One primary per view. Disabled = 40% opacity and not focusable. Loading = spinner in place of the icon, width kept.
- **IconButton** `.icon-btn`: needs `aria-label`. Hit area ≥ 34px.
- **Segmented** `.seg`: 2–5 mutually exclusive views (period, grouping). Don't use it for navigation between pages.
- **Pills** `.pills`: filter chips (All / Polymarket / Kalshi; categories). Multi-select is allowed. Don't use pills for actions.
- **Tabs** `.tabs`: sub-views inside a card (getquin pattern). Don't use tabs to switch pages.
- **Slider** `.slider`: scenario position sizing. Must show current value, a "current" marker, and min/max. Keyboard: arrows ±100, PageUp/Down ±1,000.
- **Field** `.field`: labelled input. Label always visible. Error text sits below the field in `loss-fg`.

## Data display
- **Event relationships** (Risk `#rel`, event details, matrix chip): show class *and* provenance (verified / note / this scenario only). Copy says “settlement logic, not correlation”. No event-specific controls.
- **Inspectable rows** (`.conc-btn`, `.po-btn`, `.attr-btn`, `.bucket-btn`, `.tl-btn`, `.list-btn`, chart steps `.step`, calendar `.cal-dot`): rows and chart marks that open a detail panel are real buttons (or `role="button"` with Enter/Space), with hover, focus-visible and, when empty, disabled states.
- **Chip** `.chip` (+ `.yes .no .warn .info .accent`): status, side, or relationship labels. Text is required. Don't make chips clickable unless they're filters.
- **PlatformBadge** `PlatformBadge` (`PlatformLogo.tsx`, `.plat.pm|.ks`): the official platform marks (Polymarket icon on its blue; Kalshi “K” in its green on canvas), `role="img"` with the platform name. Colours come from `--color-platform-*`; paths use `currentColor`. Never redraw or recolour the marks.
- **DataTable** `table.dt`: dense rows, sticky header, right-aligned numbers, row hover reveals a row action (e.g. Simulate). Empty → EmptyState in the table body. Partial → a footnote row.
- **PayoffBar** `.payoff`: if-for / if-against two-sided bar for one position or event. Always labelled with the signed amount.
- **ChartFrame** `.chart`: SVG chart with axis labels, direct labels or a legend, and a tooltip. Must have a text alternative (table toggle or summary).
- **Callout** `.callout.info|warn`: a caveat or explanation with an icon. Don't stack more than 2 per card.
- **CoverageMeter** `.coverage`: share of reconciled data per source, with freshness. Required wherever net P&L is shown as exact.
- **InsightCard** `.insight`: pattern headline + plain explanation + sample size + one link. Must show `n =`. Don't use it when n < 5.

## Interactive layer (`web/src/components/`, styles in `web/src/styles/app.css`)
- **Menu** `Menu` (`.menu`): dropdown anchored to a trigger. Trigger gets `aria-expanded`; items must be `role="menuitem"`; arrow keys move, Esc closes and refocuses the trigger. Use for help, notifications, settings, account, "Add position". Don't use for page navigation.
- **Modal** `Modal`: a focused decision with Cancel + one primary action (guardrail, delete scenario, add to scenario, starting-portfolio switch). Traps Tab, focuses the first field (or `data-autofocus`), returns focus on close if that element still exists. Don't use for long lists (use Drawer).
- **Layer stack** (`overlays.tsx`): every Modal, Drawer and the palette register in opening order.
  - Esc closes only the topmost layer, so a child modal never takes its parent drawer with it.
  - Layers underneath are `inert`.
  - Page scroll is locked once and restored when the last layer closes.
  - Use `focusTopLayer()` after replacing a layer's content.
  - Never add a page-level Esc or scroll-lock handler of your own.
- **Drawer** `Drawer`: right-side detail list. Same focus and stack rules as Modal; Esc and scrim click close it. For positions, events, groups of holdings and trades, use the shared detail panels below instead of a page-specific drawer.
- **Detail panels** `DetailProvider` / `useDetails().open(detail)` (`details.tsx`): the one way to **inspect** something without leaving the current module. Position and event panels take the **origin `scope`** (platform filter) and start in it. The event panel offers an explicit Scope switch to All platforms and names holdings outside the scope. Payoffs are shown per outcome (YES / NO), labelled for/against only when the event is held on one side. Kinds: `position` (cost/value/unrealized, payoff, fills, source freshness), `event` (every contract across platforms, sides, quantities, value, committed capital, payoff for/against, relationships, data coverage), `group` (holdings behind a concentration or allocation bucket, with weights), `trades` (closed trades behind a figure; the subtitle states period and platform scope). Panels stack (event → position) with Back. Opening never navigates and never changes scenario state; cross-module actions in the footer are explicit and labelled (“Simulate in Scenario Lab” (hands off exactly the holdings in the panel's scope via `handoffPath`), “Analyze in Risk”). Keyboard openers must `preventDefault()` on Enter, otherwise the keypress activates the panel's Close button.
- **AddToScenarioModal** (Scenario Lab): confirms a hand-off from `handoffPath(ids, from)` (`lib/handoff.ts`).
  - Shows where the request came from and which platforms the holdings are on.
  - The user picks the target scenario (or a new one) and which holdings to include; positions already in that scenario are shown and skipped.
  - Added positions start at the current holding and mark (“No change”).
  - Cancel changes nothing.
  - Each request id is processed once (reload, Back/Forward and StrictMode never repeat it). A new deliberate action always opens the dialog again.
- **Allocation selection** (Overview `.al-btn`, `.seg-detail`, `.filter-bar`): allocation segments are toggle buttons (`aria-pressed`); hover previews are mouse-only (no sticky hover on touch); the donut centre shows the selected segment and its share. If the active Holdings filter belongs to the other grouping, the card says so with “Show by …” and Clear. Percentages name their denominator (share of segment vs. share of open value in scope). Selecting one shows its top positions and filters Holdings; a filter bar states the selection and has Clear. The basis is labelled (open-position market value, cash excluded). The selection is local: portfolio-wide figures never change. If the global platform scope removes the segment, the filter bar says so and all positions are shown.
- **CommandPalette** (⌘K): pages navigate; positions and events open their detail panel on the current page (never a scenario change). Group headings say what selecting does. Arrow keys + Enter.
- **Tabs** `Tabs`: real buttons with `role="tab"`; ←/→ move between tabs.
- **Seg** `Seg`: segmented radio group; optional `disabled(option)` returns a reason (shown as the title) for options that don't apply, e.g. periods the history doesn't cover.
- **Switch** `.switch` (role=switch): a binary assumption (fees on/off). Don't use for view changes (use Segmented).
- **Select** `.select`: native select for long option lists (outcome-matrix events).
- **InfoTip**: "How calculated" popover on hover and focus; Esc closes. Text must match the definitions in `web/src/lib/finance.ts`.
- **InfoModal** (Help menu): the shared definitions list, and Data & privacy, which describes only what the current build does. *Clear saved scenarios & settings* asks for confirmation, removes only `scevia-` keys (`lib/storage.ts`) and reports failure instead of claiming success.
- **useConnect()** (`ConnectSources.tsx`): a contextual shortcut that navigates to Portfolio › Sources (or Coverage). There is no separate data-sources modal.
- **Staleness** `.stale`: warn-coloured source age when data is older than 24h. Pair it with an explanation of what “stale” means for the numbers.
- **AdjustmentRow**: replaced by `PositionRow`. Invalid input shows inline (`role="alert"`); that row is excluded from results and blocks Save. A funding shortfall is a status note (`role="status"`), not an error: the trade stays in the results as if funded.
- **Scenario status** (`lib/scenarios.ts`): `Not saved` / `Saved` / `Unsaved changes`, based on name + adjustments vs. the saved snapshot. Revert restores the snapshot.

## Feedback
- **EmptyState** `.empty`: one sentence + one action (e.g. "Clear filters").
- **Unavailable** `.unavailable`: say plainly when a metric can't be computed (too few trades, no prior period) instead of showing a guess.
- **Skeleton** `.skeleton`: matches final layout dimensions. Show it if loading takes > 300 ms.
- **Toast** `.toast`: confirmations ("Scenario saved"). Auto-dismisses after 4 s. Never used for errors that need action.

## Scenario Lab specific
- **LabHome** (`pages/lab/Home.tsx`, `.lab-home`, `.start-card`, `.scn-card`): the entry. Two start cards (*Modify current portfolio* with an inherited-portfolio preview `.start-facts` and its accounts; *Build from scratch* with optional starting capital per venue), saved-scenario cards (name, start, positions, value at marks, status), optional examples. No charts. Empty: “No scenarios yet”.
- **Scenario views** (`ScenarioLab.tsx`, `.lab-nav`): `Tabs` *Build · Analyze · Compare* under the page head; the Build tab shows a count flag when rows are incomplete. The SectionRail lists the current view's sections plus the scenario switcher (`.rail-keep`). Don't add a second navigation level.
- **AssumptionsBar** (`pages/lab/Setup.tsx`, `.assume-bar`): one line summarizing start, added capital, fees, constraints and price basis, with *Edit assumptions*.
- **AssumptionsDrawer** (`Setup.tsx`, `Drawer`): **FeeSetup** (*Provider estimate* with assumed role Taker/Maker, *Custom* % of notional, *Excluded*; every option changes the calculation), **Constraints** (verified relationships read-only; add/remove hypothetical *can’t both resolve YES* / *always resolve the same way* pairs between events in this scenario; duplicates blocked), **Methodology** (`details.adv`).
- **StartSetup** (`Setup.tsx`, `#setup`): starting portfolio (Seg, asks before changing what held rows mean) and capital per venue (`FundingInput`). Top of Build.
- **PositionsCard / PositionRow** (`pages/lab/Builder.tsx`, `.brow.brow-sel`):
  - **Toolbar:** *Size by* Seg (Shares / $ Amount / % of start, ⓘ explains the conversion) and *Add markets…*.
  - **Columns:** select, instrument (Held / New, reference price, resolution, account or funding scope), current, target in the chosen unit with the converted figure below, trade chip, assumed price with “Use reference …”, notional, est. fee, remove.
  - **Bulk bar** `.bulk-bar` (`role="toolbar"`) when rows are selected: *Use reference prices*, *Set target to 0*, *Reset to current size* (held only), *Remove from scenario*, *Clear selection*; states the remove-vs-exit difference; an `.undo-line` offers Undo.
  - **Layout:** a table above 1000px card width; 600–1000px: position on its own line, figures in one row; below 600px: two-column cards.
  - **States:** incomplete rows say what is missing; invalid rows are tinted with `role="alert"`; shortfall rows carry a status note; inputs keep the user's text while focused and show the committed value otherwise.
- **BuildSummary** (`Builder.tsx`, `#build-summary`, `.bs`): sticky beside the positions on wide screens. Starting cash, purchases, sales, est. fees (+ n unavailable), cash after trades (per venue), funding shortfall `.bs-warn` with *Add … virtual capital on {venue}*, value at marks and its change, settlement range, *Analyze this scenario*.
- **AddPositionModal** (`pages/lab/AddPosition.tsx`, “Add markets”): tabs *Your holdings* (checkboxes per account holding, *Select all*) / *Search markets* (provider, category, open-only, priced-only filters; error with *Try again*; stale responses dropped) / *Paste link*. Outcomes are toggle buttons (`.outcome-btn`, `aria-pressed`). One selection per scenario row across tabs. Footer basket `.addpos-basket` with removable chips and *Add N positions*. Disabled: closed/resolved markets and rows already in the scenario. Label: the catalog's “Sample market data”.
- **Analyze charts** (`pages/lab/charts.tsx`; every chart has an `aria-label` text equivalent and direct labels):
  - **RangeRows**: worst ○ — ● best per row with a tick for value at marks; no midpoint. Compact layout puts the range text above the bar.
  - **Waterfall**: totals and signed steps; the axis may start above zero and then says so (“Axis starts at …”).
  - **StackBars** `.stack-bars`: 100% bars per row; segments are buttons (`aria-pressed`) that filter a table; unavailable / empty states.
  - **PairBars** `.pair-bars`: before (outline) vs. after (solid, gain/loss) per row around zero; row labels can be links.
- **AnalyzeView** (`pages/lab/Analyze.tsx`): `.an-summary` (two primary `.an-big` + four `.an-mini`), Value bridge, Settlement range, Allocation (basis: open positions / incl. cash; by category / platform / event), Event exposure (worst settlement / committed), Resolution timeline (`.tl-months`, `.tl-list`), Outcome matrix, Payoff by event, Positions in detail (filter bar from allocation/exposure selection; *Edit* jumps to the row in Build and focuses it).
- **OutcomeMatrix / Dumbbell** (`pages/lab/Impact.tsx`): events come from the scenario's own start and result. “Not possible” cells name the linked constraints (followed through other events). Two events are needed for the matrix.
- **CompareView** (`pages/lab/Compare.tsx`): scenario picker `.pick-chip` (up to 5, plus the actual portfolio), basis Seg (Absolute / Change from start / % of own start), Settlement range (RangeRows), Capital deployment and Category allocation (StackBars), detailed table (setup rows incl. added capital **by venue** and starting value; each value with its change vs. its own start; “change unavailable”). A callout when setups differ.

- **LabHome three paths** (`.start-grid.three`): *Modify your current portfolio*, *Build from scratch* (capital per venue in its native asset) and *Historical replay*; saved cards say *Current market* or *Historical replay · hindsight*.
- **PriceCheckModal** (`pages/lab/PriceCheck.tsx`, from *Check latest* in the AssumptionsBar): frozen reference vs. latest reference vs. the user's assumed price per row; *Update N reference prices* only when something moved; assumed prices and targets never change.
- **Historical Replay** (`pages/Replay.tsx`, route `/scenario-lab/replay`, `.rp-*`): the same *Build · Analyze · Compare* tabs and assumptions bar.
  - **Build:** a one-line hindsight note `.rp-note`; *Period & virtual funding* (dates, fees, funding buckets `.rp-bucket` per venue and asset with starting capital, simulated cash at the end, *Funding shortfall* + *Add …*, *+ Add virtual funding* menu; no account needed); position rows `.rp-row` (outcome, virtual funding, entry date, execution price, size by shares / amount / % of capital, exit hold or sell on date with price; trading-window errors inline `role="alert"`, unrecorded-close caveat; *Add another position in this market*, remove); *Add markets* modal (period-aware: markets opened after or closed before the period are disabled with the reason; markets already in the replay can be added again; virtual funding for the venue is added automatically).
  - **Analyze:** funding callouts (*Unfunded what-if* with *Add …*; *Funding can't be assessed*); `.rp-kpis` per denomination (ending value and funding status, net gain, return, realized P&L, fees), drawdown or why it's unavailable, indicative USD total; *Reporting rates* (`details`, frozen with the replay); *Value over time* (supported segment only, with where it starts; otherwise `.unavailable`); positions, cash flows (per bucket) and evidence (opening, trading close, resolution, recorded prices) tables.
  - **Compare:** `.pick-chip` picker (up to 4), differences callout with the reasons figures aren't compared, normalized LineChart (index 100) only with complete histories over the same period, and a table (funding, capital, ending value, net investment gain, return, realized P&L, fees, drawdown, evidence) marking non-comparable figures.

## Portfolio workspace (`pages/Portfolio.tsx`)
- **Layout:** a route rail (`/portfolio/:section`, NavLinks styled as the SectionRail) with Accounts · Sources · Transactions · Imports & reconciliation · Data coverage; page head with *Import CSV…* and *Add record…*. A record-management sample callout on Transactions and Imports only.
- **Account cards** `.acct-card`: name (ellipsis), kind chip, venue, sources, last observed, records and range, opening state, whether it's in the sample figures; review/unknown counts; actions *Transactions* (filtered link), *Import…*, *Add record…*, rename.
- **Sources** `.src-row`: sources in use per account (sample connections, CSV batches, manual), and *Add a source* with disabled connections.
- **Transactions:** filters in the URL (`role="search"`), selection scope bar `.sel-scope` (`role="toolbar"`: count and scope, *Select all N matching*, *Clear selection*, primary actions, *More…* resets, *Undo*), paginated `.rec-table`, `ConfirmBulk` preview, `RecordDetail` drawer (original vs. effective values, membership, identity, duplicate candidates as radio choices, explicit resets, correction form with *Fee unknown*).
- **Imports:** review and duplicate counters, import history table (batch id, account, relationship, status, *Records*, *Replace…*), `ImportFlow` (File → Account → Preview → Confirm → Result).
- **Data coverage:** the sample portfolio's per-account coverage table, the availability vocabulary, and the record-management sample's counts.

## Adaptive compositions (this pass)
- **Overview**: the value chart fills the hero row beside Summary (`.ov-hero`, wider chart column on a very wide page). Breakdown `.g-21.ov-break`: Allocation (`.card.fill`, larger donut beside a list with share bars `.al-bar` on a wide card) next to Upcoming resolutions (next four); edges aligned, the two share the width evenly once the page narrows. Holdings full width. Data coverage lives in Portfolio → Data coverage (with each venue's value), not on the dashboard.
- **Lab Home**: the three workflow cards share one structure (icon, title, description, one facts block, action at the bottom).
- **Risk exposure** (`#conc`): one panel. Header carries sort and basis (no subtitle); stats; then `.exp-body` (breakdown `.exp-list` beside the cumulative profile `.exp-profile` `#curve`, stacked under 820px).
- **Downside ladder + relationships**: stacked full-width sections of one `.report`; the ladder chart sits beside its stats (`.ladder-body`).
- **Event relationships** (`#rel`): one compact row per relationship (`details.rel`): name, class chip, provenance and the events (or, for a combined event, its combined outcome) stay visible; legs and explanation open on demand.
- **Analyze summary** `.an-summary`: one container; headline figures (`.an-big`) and supporting figures (`.an-mini`) divided by rules, no card-in-card borders, long amounts wrap.
- **Scenario Compare** `.cmp-report`: selected scenarios and basis, headline value per scenario (`.cmp-keys`), settlement range beside capital deployment, allocation, detailed comparison.
- **Performance minor row**: `.perf-split` only when both the heatmap and at least two drawdown periods have content; otherwise `.perf-stack`.
- **Replay results** `.rp-kpis`: one figure per settlement asset, a combined total only with more than one asset, drawdown only when measurable (`.rp-na` says why otherwise). Value over time: the combined chart when there is more than one asset and it can be drawn; each asset's native history (`.rp-native`, `[data-native]`) whenever that asset can be valued, independently of the combined chart; an asset that can't gets one line, not an empty chart.
