/* Overview for a backend portfolio (Sample, Actual or Paper), reproducing the Fixture's Overview: the hero with Value and
   Net P&L charts and periods, the summary since the last visit, the five tiles, the allocation donut with its ranked
   legend and drill-down, upcoming resolutions and the holdings workspace (open positions, recently closed, activity).
   The default scope is the whole portfolio: aggregate figures are the backend's reporting-currency results
   (consolidated reporting performance with tracked holdings per point, allocation history per instrument, resolved
   positions); rows stay in their own settlement asset and are never summed here. */
import { MAX_RANGE_DAYS } from '../../data/liveWorkspace'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { LivePositionDetail } from './PositionDetail'
import { ClosedPositions, useTradingSummary } from './Episodes'
import { BackendRecordDetail, DataSourcesCard, TransactionHistory, useBackendRecords } from '../../components/PortfolioSidebar'
import { LiveHoldingActions } from '../../components/HoldingActions'
import { listAccounts } from '../../data/live/records'
import { allocationPositionKey, readAllocation } from '../../data/live/allocationHistory'
import { readAssetPerformance, readReportingPerformance, readResolved } from '../../data/live/research'
import { scopeCash, committedShare as shareOf, completeAllocation, portfolioValue, venueValue } from './overviewFigures'
import type { InstrumentRow, ValuedHolding } from '../../data/live/contracts'
import type { LiveScope } from '../../data/liveWorkspace'
import { Donut, LineChart } from '../../components/charts'
import { TimeChart } from '../../components/TimeChart'
import { Drawer } from '../../components/overlays'
import { SectionRail, scrollToSection, useHashScroll, type RailSection } from '../../components/shell'
import { Card, CardHeader, Chip, Delta, HeroFigure, Legend, PageHead, Pills, PlatformBadge, Seg, SideChip, Tabs, Tile, cx } from '../../components/ui'
import { PERIODS, type Period } from '../../lib/finance'
import { periodStart } from './Consolidated'
import { fmtRatio } from '../../lib/format'
import { count, joinList } from '../../lib/text'
import { useSettings } from '../../lib/settings'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { LiveNotices, Unavailable, carriedNote, contract, day, heldTitle, instant, marketTitle, native, num, pricePlaces, reporting, useBareEventNames, useLive, useRead, useReportingValuation, useScope, venueName } from './common'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Summary', icon: 'home' },
  { id: 'breakdown', label: 'Allocation & schedule', icon: 'pie', children: [{ id: 'allocation', label: 'Allocation' }, { id: 'upcoming', label: 'Upcoming resolutions' }] },
  { id: 'holdings', label: 'Holdings', icon: 'list' },
]
const COLORS = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
const DAY = 86_400_000
type AllocBy = 'Category' | 'Platform'
type Selection = { by: AllocBy; key: string } | null
type SortKey = 'market' | 'shares' | 'cost' | 'value' | 'upl' | 'days'
/** An open holding with its exposure description (from its own settlement asset's exposure). */
interface Held { h: ValuedHolding; d: InstrumentRow | null; scope: LiveScope }
const isSide = (o: string | null | undefined): o is 'YES' | 'NO' => o === 'YES' || o === 'NO'
/** Round axis ticks for a value range (about five). */
function ticks(lo: number, hi: number) {
  if (!(hi > lo)) { const pad = Math.max(Math.abs(hi) * 0.01, 1); lo -= pad; hi += pad }
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw)!
  const min = Math.floor(lo / step) * step, max = Math.ceil(hi / step) * step, out: number[] = []
  for (let t = min; t <= max + step / 2; t += step) out.push(+t.toFixed(10))
  return { min, max, ticks: out, step }
}
/** A signed native amount, compact (the column names the unit). */
const sgn = (n: number | null, places = 2) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`)

/** A read that waits until `ready`; until then it reports loading (never unavailable). */
function useLater<T>(ready: boolean, key: string | null, read: () => Promise<T>) {
  const r = useRead(ready ? key : null, read)
  return key != null && !ready ? { ...r, loading: true } : r
}

export default function LiveOverview() {
  useHashScroll()
  const live = useLive()
  const { snapshot } = useActiveWorkspace()
  const { settings, update: updateSettings } = useSettings()
  const paper = snapshot.summary.mode === 'paper'
  // Overview reads every figure in the reporting currency (whole portfolio or one platform), so a platform's native
  // value history isn't loaded here; exposure still is.
  const { all, whole, venue, sel: venueSel, scope, scopes, control } = useScope(live, false)
  const rep = useReportingValuation(live)
  const cur = rep.currency
  const v = live.valuation
  const asset = scope?.asset ?? null
  const inScope = useMemo(() => (all ? scopes : scope ? [scope] : []), [all, scopes, scope])
  const start = snapshot.historyStart
  // The whole portfolio and a single platform both report in the reporting currency (backend translations). Only a
  // single-asset portfolio without platforms falls back to its own asset.
  const inReporting = whole || !!venue
  const money = (d: string | number | null | undefined) => { const n = typeof d === 'number' ? d : num(d); return n == null ? '—' : inReporting ? reporting(n, cur) : native(String(n), asset!) }

  const [chosen, setPeriod] = useState<Period>(settings.defaultPeriod)
  const [chartTab, setChartTab] = useState<'Value' | 'Net P&L'>('Value')
  const asOf = v.asOf
  const covers = (p: Period) => p !== 'All' || !!start && start < asOf
  const period: Period = chosen
  const requestedFrom = periodStart(period, asOf, start)
  const allFrom = periodStart('All', asOf, start)
  const knownInception = snapshot.summary.mode === 'demo' || paper
  const from = knownInception && start && requestedFrom && requestedFrom < start ? start : requestedFrom
  const revision = JSON.stringify([snapshot.summary.mode, snapshot.financialRevision, snapshot.marketRevision, v.fxRevision])
  const tradingScope = { portfolioId: live.portfolioId, asOf, asset: null, venue, currency: cur, translation: 'cutoff' as const,
    fxAsOf: asOf, rateEvidenceMode: 'retrospective' as const, revision }
  const tradeInception = start ? new Date(Date.parse(start) - 1).toISOString() : null
  const beginsAtInception = period === 'All' || knownInception && from === start
  const trading = useTradingSummary(tradeInception ? { ...tradingScope, from: tradeInception } : null, beginsAtInception && chartTab === 'Net P&L')
  const periodTrading = useTradingSummary(!beginsAtInception && from && from < asOf ? { ...tradingScope, from } : null, chartTab === 'Net P&L')
  const periodAmounts = (beginsAtInception ? trading : periodTrading).value?.tradingRealized
  // The summary covers the selected period (never a remembered visit): what changed from its start to the cutoff.
  const since = from ?? start ?? v.asOf
  const reportingFrom = (f: string | null) => f && Date.parse(v.asOf) - Date.parse(f) > MAX_RANGE_DAYS * DAY
    ? new Date(Date.parse(v.asOf) - MAX_RANGE_DAYS * DAY).toISOString() : f
  const rpQ = (f: string | null) => (f ? JSON.stringify(['rp', live.portfolioId, v.asOf, f, cur, venue, revision]) : null)
  const consolidated = useRead(rpQ(reportingFrom(from)), () => readReportingPerformance(live.portfolioId, { from: reportingFrom(from)!, asOf: v.asOf, currency: cur, ...venueSel }))
  // The period read draws the hero and chart. Secondary reads (lifetime capital and cash, movers, committed capital,
  // win rate) start once it has settled: the backend computes them on one thread, so starting them together delays
  // the first screen. They show as loading meanwhile, never as unavailable.
  const primarySettled = !consolidated.loading
  const lifetime = useLater(primarySettled, rpQ(reportingFrom(allFrom)), () => readReportingPerformance(live.portfolioId, { from: reportingFrom(allFrom)!, asOf: v.asOf, currency: cur, ...venueSel }))
  const rp = consolidated.value, rpAll = lifetime.value
  const perf = scope?.performance.ok ? scope.performance.value : null

  // Holdings across the scope, each in its own asset, described by its asset's exposure.
  const held: Held[] = useMemo(() => inScope.flatMap((sc) => {
    const exp = sc.exposure.ok ? sc.exposure.value : null
    const described = new Map((exp?.instruments ?? []).map((i) => [i.account + '|' + i.instrument, i]))
    return v.holdings.filter((h) => h.asset === sc.asset && (!sc.venue || h.venue === sc.venue) && (num(h.quantity) ?? 0) > 0).map((h) => ({ h, d: described.get(h.account + '|' + h.instrument) ?? null, scope: sc }))
  }), [inScope, v.holdings])
  const events = useBareEventNames(held.map((x) => ({ title: x.d?.title ?? null, event: x.d?.event ?? null, venue: x.d?.venue ?? null })))
  const title = (d: InstrumentRow | null) => heldTitle(d?.title, d?.event ? events.get(d.event) : null) ?? 'Unnamed market'
  const exposures = inScope.flatMap((sc) => (sc.exposure.ok ? [{ sc, e: sc.exposure.value }] : []))
  const exposureFailures = inScope.filter((sc) => !sc.exposure.ok)
  const staleMarks = held.filter((x) => x.h.markStatus === 'stale' || x.h.mark == null).length


  // Per-instrument marked value (since the last visit) and fee-inclusive basis at the cutoff, from allocation history.
  const scopeQ = inReporting ? { asset: '', currency: cur, ...venueSel } : { asset: asset!, ...venueSel }
  const moveQ = { ...scopeQ, asOf: v.asOf, from: new Date(Date.parse(v.asOf) - 6 * DAY).toISOString(), dimension: 'byPosition' as const, basis: 'marked_value' as const, sampling: 'daily' as const, limit: 31 }
  const moves = useLater(primarySettled, JSON.stringify(['alloc', live.portfolioId, moveQ]), () => readAllocation(live.portfolioId, moveQ))
  const basisQ = { ...scopeQ, asOf: v.asOf, from: new Date(Date.parse(v.asOf) - 6 * DAY).toISOString(), dimension: 'byPosition' as const, basis: 'fee_inclusive_basis' as const, sampling: 'daily' as const, limit: 31 }
  const committed = useLater(primarySettled, JSON.stringify(['alloc', live.portfolioId, basisQ]), () => readAllocation(live.portfolioId, basisQ))
  const nowMarked = moves.value?.items.at(-1) ?? null
  const basisPoint = committed.value?.items.at(-1) ?? null
  const markedOf = (position: ValuedHolding) => nowMarked?.rows.find((r) => r.id === allocationPositionKey(position, position.asset)) ?? null
  const basisOf = (position: Pick<InstrumentRow, 'venue' | 'account' | 'instrument'>, assetCode: string) => num(basisPoint?.rows.find((r) => r.id === allocationPositionKey(position, assetCode))?.knownValue)

  // Allocation (backend allocation history at the cutoff): Category or Platform, marked value.
  const [allocBy, setAllocBy] = useState<AllocBy>(settings.defaultGrouping === 'platform' ? 'Platform' : 'Category')
  const [sel, setSel] = useState<Selection>(null)
  const [hot, setHot] = useState<string | null>(null)
  const allocQ = { ...scopeQ, asOf: v.asOf, from: basisQ.from, basis: 'marked_value' as const, sampling: 'daily' as const, limit: 31 }
  const alloc = useRead(JSON.stringify(['alloc', live.portfolioId, allocQ, allocBy]), () => readAllocation(live.portfolioId, { ...allocQ, dimension: allocBy === 'Category' ? 'byCategory' : 'byVenue' }))
  const point = alloc.value?.items.at(-1) ?? null
  // Shares are only taken of a denominator that covers every open position (no unmarked or unconverted holdings).
  const allocShares = completeAllocation(point)
  const slices = (point?.rows ?? []).filter((r) => r.id !== 'unmapped').sort((a, b) => (num(b.knownValue) ?? 0) - (num(a.knownValue) ?? 0))
    .map((r, i) => ({ key: r.id, label: allocBy === 'Platform' ? venueName(r.id) : r.id, value: num(r.knownValue) ?? 0, raw: r.knownValue, weight: allocShares ? r.weight : null, color: COLORS[i % COLORS.length] }))
  const resolved = useLater(primarySettled, start ? JSON.stringify(['resolved', live.portfolioId, all ? null : asset, venue, v.asOf, start]) : null, () => readResolved(live.portfolioId, { asset: all ? null : asset, ...venueSel, asOf: v.asOf, from: start! }))

  const pts = inReporting
    ? (rp?.history ?? []).flatMap((p) => { const val = num(p.completeValue); return val == null ? [] : [{ t: p.asOf, value: val }] })
    : (perf?.history ?? []).filter((p) => !from || p.asOf >= from).flatMap((p) => { const val = num(p.value); return val == null ? [] : [{ t: p.asOf, value: val }] })
  const pnlPts = (periodAmounts?.netPoints ?? []).map((p) => ({ t: p.at, v: num(p.amount) }))
  const tab = chartTab
  const periodPnl = num(periodAmounts?.net)
  const allTimePnl = num(trading.value?.tradingRealized?.net)
  const scopeForPnl = beginsAtInception ? trading : periodTrading
  const capital = rpAll && rpAll.flowCount === 0 && reportingFrom(allFrom) === allFrom ? num(rpAll.openingValue) : null
  const shown = pts
  const n = shown.length
  const data = shown.map((p) => p.value)
  const series = [...(inReporting && capital != null ? [{ data: shown.map(() => capital), color: 'var(--color-text-tertiary)', dash: '4 4', width: 1.4, step: true }] : []),
    { data, color: 'var(--color-gain-fg)', area: 0.22, width: 2.2 }]
  const scale = n > 1 ? ticks(Math.min(...series.flatMap((x) => x.data)), Math.max(...series.flatMap((x) => x.data))) : null
  const tickIdx = [...new Set([0, Math.round((n - 1) * 0.25), Math.round((n - 1) * 0.5), Math.round((n - 1) * 0.75), n - 1])]
  const yFmt = (x: number) => (Math.abs(scale?.step ?? 1) >= 1000 ? `${x < 0 ? '−' : ''}${(Math.abs(x) / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : x.toLocaleString('en-US', { maximumFractionDigits: scale && scale.step < 1 ? 2 : 0 }))

  // Totals.
  const total = rep.valuation?.reporting.completeValue ?? null
  const known = rep.valuation?.reporting.knownSubtotal ?? null
  const group = asset && live.denominations.ok ? live.denominations.value.groups.find((g) => g.asset === asset) ?? null : null
  const reportingValuation = rep.moved ? null : rep.valuation
  const cashRows = scopeCash(reportingValuation?.cash ?? v.cash, { all, asset, venue })
  const positionAmounts = new Map(reportingValuation?.holdings.map((h) => [allocationPositionKey(h, h.asset), h.reporting]))
  const reportOf = (h: ValuedHolding) => positionAmounts.get(allocationPositionKey(h, h.asset))
  // Current venue valuation sums the tracking endpoint's complete account values
  // within a single denomination. Historical chart marks follow their own policy.
  const nativeTotal = venue ? null : group?.complete ? group.value : null
  // A platform's value: its accounts' complete values in the reporting currency, from the same backend valuation.
  const venueTotal = venue && reportingValuation ? venueValue(cashRows.map((c) => ({ portfolioValue: c.reporting?.portfolioValue ?? null }))) : null
  // Only a complete valuation is the Portfolio Value; a known subtotal stays a labelled qualification.
  const heroValue = venue ? venueTotal : portfolioValue(whole, total, nativeTotal)
  const marked = rpAll?.tracked?.markedValue
  const cashValue = whole ? (rpAll?.endingValue != null && marked?.knownSubtotal != null && !marked.unavailablePositions ? num(rpAll.endingValue)! - num(marked.knownSubtotal)! : null)
    : venue ? (reportingValuation && cashRows.length && cashRows.every((c) => c.reporting?.balance != null) ? cashRows.reduce((a, c) => a + num(c.reporting!.balance)!, 0) : null)
    : cashRows.every((c) => c.balance != null) && cashRows.length ? cashRows.reduce((a, c) => a + num(c.balance)!, 0) : null
  const tradingAmounts = trading.value?.tradingRealized
  const tradingMoney = (value: string | null | undefined) => {
    const n = num(value)
    return n == null ? '—' : (n > 0 ? '+' : '') + reporting(n, cur)
  }
  const committedTotal = completeAllocation(basisPoint) ? num(basisPoint!.denominator) : null
  const committedShare = shareOf(basisPoint, heroValue)
  const missingRefs = (rep.valuation?.reporting.components ?? []).filter((c) => c.availability !== 'identity' && c.availability !== 'available').map((c) => c.asset).filter((a, i, l) => l.indexOf(a) === i)

  const sinceChange = periodPnl
  // Holding-level movers have their own asset and period read.
  const sinceFrom = start && since < start ? start : since
  const sinceKey = JSON.stringify(['since', live.portfolioId, v.asOf, sinceFrom, inScope.map((sc) => sc.asset)])
  const sincePerf = useLater(primarySettled, sinceKey, () => Promise.all(inScope.map((sc) => readAssetPerformance(live.portfolioId, { asset: sc.asset, asOf: v.asOf, from: sinceFrom, accounts: sc.performance.ok ? sc.performance.value.accounts : sc.accounts }).then((p) => p, () => null))))
  const movers = held.flatMap((x) => {
    const p = sincePerf.value?.[inScope.indexOf(x.scope)], row = p?.trackedAttribution.find((r) => r.account === x.h.account && r.instrument === x.h.instrument)
    const u = num(row?.changes.netUnrealized), r = num(row?.changes.netRealized)
    return u == null || r == null ? [] : [{ x, move: u + r }]
  }).filter((m) => m.move !== 0).sort((p, q) => Math.abs(q.move) - Math.abs(p.move))
  const open = exposures.flatMap(({ sc, e }) => e.instruments.filter((i) => i.lifecycle === 'open').map((i) => ({ i, sc })))
  const daysTo = (t: string) => Math.max(0, Math.ceil((Date.parse(t) - Date.parse(v.asOf)) / DAY))
  const dated = open.filter(({ i }) => i.resolvesAt).sort((a, b) => a.i.resolvesAt!.localeCompare(b.i.resolvesAt!))
  const byEvent = [...dated.reduce((m, x) => m.set(x.i.event ?? x.i.instrument, [...(m.get(x.i.event ?? x.i.instrument) ?? []), x]), new Map<string, typeof dated>()).values()]
  const soon = byEvent.filter((g) => daysTo(g[0].i.resolvesAt!) <= 30)
  const costOf = (g: typeof dated) => { const xs = g.map(({ i, sc }) => (inReporting ? basisOf(i, sc.asset) : num(i.tracked?.feeInclusiveBasis ?? i.basis))); return xs.some((x) => x == null) ? null : xs.reduce<number>((a, x) => a + x!, 0) }
  const soonCost = soon.length ? soon.reduce<number | null>((a, g) => (a == null || costOf(g) == null ? null : a + costOf(g)!), 0) : null
  const multiVenue = [...held.reduce((m, x) => (x.d?.event ? m.set(x.d.event, [...(m.get(x.d.event) ?? []), x]) : m), new Map<string, Held[]>()).values()].find((g) => new Set(g.map((x) => x.h.venue)).size > 1)
  const [deep, setDeep] = useState<{ id: string; scope: LiveScope } | null>(null)
  const openHeld = (x: Held) => x.scope.exposure.ok && setDeep({ id: `${x.h.venue}|${x.h.account}|${x.h.instrument}`, scope: x.scope })
  const openRow = (i: InstrumentRow, sc: LiveScope) => setDeep({ id: `${i.venue}|${i.account}|${i.instrument}`, scope: sc })

  // Holdings workspace.
  const [holdTab, setHoldTab] = useState<'Open positions' | 'Resolved' | 'Activity'>('Open positions')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'value', dir: -1 })
  const categories = [...new Set(held.map((x) => x.d?.category).filter((c): c is string => !!c))].sort()
  const matches = (x: Held) => !sel || (sel.by === 'Platform' ? x.h.venue === sel.key : (x.d?.category ?? '').toLowerCase() === sel.key.toLowerCase())
  const weightOf = (x: Held): number | null => completeAllocation(nowMarked) ? markedOf(x.h)?.weight ?? null : null
  const basisNative = (x: Held) => num(x.h.tracked?.feeInclusiveBasis ?? x.h.basis)
  const rows = held.filter(matches).sort((a, b) => {
    const k = sort.key, dir = sort.dir
    if (k === 'market') return dir * title(a.d).localeCompare(title(b.d))
    if (k === 'days') return dir * (a.d?.resolvesAt ?? '9').localeCompare(b.d?.resolvesAt ?? '9')
    // Value and cost sort by the backend's reporting-currency amount (comparable across assets), else natively.
    const val = (x: Held) => (k === 'shares' ? num(x.h.quantity) : k === 'cost' ? num(reportOf(x.h)?.basis) : k === 'value' ? num(reportOf(x.h)?.value) : num(reportOf(x.h)?.unrealized)) ?? -Infinity
    return dir * (val(a) - val(b))
  })
  const payoffOf = (x: Held) => { const p = x.scope.exposure.ok ? x.scope.exposure.value.payouts[x.h.instrument] : undefined, b = basisNative(x)
    return p && b != null ? { lose: num(p.worst)! - b, win: num(p.best)! - b } : null }
  const maxPay = Math.max(1e-9, ...rows.flatMap((x) => { const p = payoffOf(x); return p ? [Math.abs(p.lose), Math.abs(p.win)] : [] }))
  const manualAccounts = useManualAccounts(live.portfolioId)
  const records = useBackendRecords(holdTab === 'Activity' ? live.portfolioId : null, 30, scopes, { venue, currency: cur })
  const [record, setRecord] = useState<string | null>(null)
  const [balances, setBalances] = useState(false)
  const select = (key: string) => setSel((c) => (c?.by === allocBy && c.key === key ? null : { by: allocBy, key }))
  const showInHoldings = () => { setHoldTab('Open positions'); scrollToSection('holdings') }
  const selSlice = sel && sel.by === allocBy ? slices.find((x) => x.key === sel.key) ?? null : null
  const th = (key: SortKey, text: string, right = true) => (
    <th scope="col" className={cx(right && 'r')} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : -1 }))}>{text}{sort.key === key && <span className="arr" aria-hidden="true">{sort.dir === 1 ? '↑' : '↓'}</span>}</button>
    </th>
  )
  const venues = [...new Set(v.cash.map((c) => c.venue))]

  return (
    <div className="shell">
      <SectionRail title="Overview" sections={RAIL}>
        <DataSourcesCard>
          {venues.map((vn) => <div className="row" key={vn}><PlatformBadge p={vn} />{venueName(vn)}<span>{day(v.asOf, { month: 'short', day: 'numeric' })}</span></div>)}
        </DataSourcesCard>
        <TransactionHistory />
      </SectionRail>
      <main>
        <PageHead anchor={false} title="Portfolio overview" caption={[v.valuationClock === 'authorized_capture' ? `Captured valuation, ${day(v.asOf)}` : null, paper && snapshot.summary.paper ? `Paper portfolio, tracked since ${day(snapshot.summary.paper.inceptionAt)}` : null, venue ? `${venueName(venue)}${scopes.length > 1 ? `, ${asset}` : ''}` : null].filter(Boolean).join(', ') || undefined} actions={control} />
        <LiveNotices live={live} scope={scope} />

        <div className="grid g-21 ov-hero anchor" id="summary">
          <div className="card hero-card">
            <div className="card-h">
              <Tabs label="Chart" options={['Value', 'Net P&L'] as const} value={tab} onChange={setChartTab} />
              <Seg label="Period" options={PERIODS} value={period} onChange={setPeriod} disabled={(o) => (covers(o) ? null : 'The portfolio has no recorded inception')} />
            </div>
            <div className="card-b">
              <div className="hero-top">
                <div>
                  <div className="caps">{tab === 'Value' ? 'Portfolio value' : `Net P&L since ${day(from, { month: 'short', year: 'numeric' })}`}</div>
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    {tab === 'Net P&L' ? periodPnl != null ? <HeroFigure value={periodPnl} currency={cur} exact /> : <div className="hero-fig t3" role="status">{scopeForPnl.loading ? '…' : '—'}</div>
                      : heroValue != null ? <HeroFigure value={num(heroValue)!} currency={inReporting ? cur : asset!} exact />
                      : <div className="hero-fig t3" role="status">{rep.loading ? '…' : '—'}</div>}
                    {whole && total == null && !rep.loading && missingRefs.length > 0 && <p className="stale" role="status">No qualified {cur} reference for {joinList(missingRefs)}, so the whole portfolio can’t be valued or its P&amp;L measured in {cur}.{cur !== 'USD' && <> <button type="button" className="link" onClick={() => updateSettings({ reportingCurrency: 'USD' })}>Report in USD</button></>}</p>}
                  </div>
                  <div className="hero-sub">
                    {tab === 'Value' && periodPnl != null && <Delta tone={periodPnl > 0 ? 'gain' : periodPnl < 0 ? 'loss' : 'flat'}>{periodPnl >= 0 ? '▲' : '▼'} {tradingMoney(String(periodPnl))}</Delta>}
                    <span>{periodPnl != null ? `${period} net P&L. ` : ''}{allTimePnl != null ? <>All time {tradingMoney(String(allTimePnl))}{capital != null ? <> on {money(capital)} {paper ? 'virtual capital' : 'starting capital'}</> : ''}.</> : !whole && nativeTotal != null ? `${asset}, valued ${instant(v.asOf)}.` : null}</span>
                  </div>
                  {tab === 'Value' && staleMarks > 0 && !(whole && total == null) && <p className="stale">{count(staleMarks, 'holding')} without a current mark</p>}
                  {whole && total == null && !rep.loading && !missingRefs.length && <p className="stale" role="status">{staleMarks ? `${count(staleMarks, 'holding')} without a current mark, so` : 'Some amounts couldn’t be valued, so'} the complete value isn’t established{known != null ? `. Known subtotal ${money(known)}` : ''}.</p>}
                  {rep.moved && <p className="stale" role="status">The figures changed since this page loaded. Refresh to read them together.</p>}
                </div>
                {tab === 'Value' && inReporting && capital != null && <div style={{ marginTop: 'var(--space-6)' }}><Legend items={[{ label: 'Portfolio value', color: 'var(--color-gain-fg)', kind: 'ln' }, { label: paper ? 'Virtual capital' : 'Starting capital', kind: 'dash' }]} /></div>}
              </div>
              <div className="hero-chart">
                {tab === 'Net P&L' ? pnlPts.filter((point) => point.v !== null).length > 1 ? <TimeChart label="Cumulative net P&L" series={[{ id: 'net', label: 'Net P&L', color: 'var(--color-text-primary)', points: pnlPts }]}
                    h={200} yFmt={(value) => reporting(value, cur)} readout={(at) => { const point = periodAmounts?.netPoints.find((row) => row.at === at); return <><div className="t3">{period === '1D' ? instant(at) : day(at)}</div><b>{tradingMoney(point?.amount)}</b>{point && carriedNote(point)}</> }} />
                  : scopeForPnl.loading ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading net P&L" />
                  : scopeForPnl.error ? <p className="t3">Couldn’t load Net P&amp;L. <button type="button" className="link" onClick={scopeForPnl.retry}>Try again</button></p>
                  : <p className="t3">Net P&amp;L needs prices and cost basis at the period boundaries.</p>
                  : scale ? <LineChart fill label={`Portfolio value, ${period}: from ${money(data[0])} to ${money(data[n - 1])}`}
                    w={820} h={200} min={scale.min} max={scale.max} yTicks={scale.ticks} yFmt={yFmt} series={series}
                    xTicks={tickIdx.map((i) => [i, day(shown[i].t, { month: 'short', day: 'numeric' })] as [number, string])}
                    tooltip={(i) => <><div className="t3">{day(shown[i].t)}</div><b>{money(data[i])}</b></>} />
                  : (inReporting ? consolidated.loading : false) ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading value history" />
                  : inReporting && consolidated.error ? <p className="unavailable" role="status">Couldn’t load value history. {consolidated.error} <button type="button" className="link" onClick={consolidated.retry}>Try again</button></p>
                  : !inReporting && scope && !scope.performance.ok ? <Unavailable r={scope.performance} what="Value history" />
                  : <p className="unavailable">Value history needs at least two valuations in this period.</p>}
              </div>
            </div>
          </div>
          <div className="card ov-summary">
            <CardHeader title="Summary" sub={`Since ${day(since, { month: 'short', day: 'numeric', year: 'numeric' })}, the start of the selected period`} />
            <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
              <p className="summary" style={{ fontSize: 'var(--font-size-md)' }}>
                {sinceChange != null ? <>Net P&amp;L {sinceChange >= 0 ? 'rose' : 'fell'} <b className={sinceChange >= 0 ? 'gain' : 'loss'}>{tradingMoney(String(sinceChange))}</b> since {day(since, { month: 'short', day: 'numeric' })}. </> : <>{count(held.length, 'open position')} across {count(new Set(held.map((x) => x.h.venue)).size, 'platform')}. </>}
                {committedShare != null && <><b>{fmtRatio({ unit: 'ratio', value: committedShare }, 0)}</b> of value is committed to open contracts</>}{soon.length ? <>{committedShare != null ? ', and ' : ''}<b>{count(soon.length, 'event')}</b> resolve{soon.length > 1 ? '' : 's'} within 30 days</> : ''}{committedShare != null || soon.length ? '.' : ''}
              </p>
              <ul className="changes">
                {movers.slice(0, 1).map(({ x, move }) => (
                  <li key={x.h.instrument}><span className="ic" style={{ background: move >= 0 ? 'var(--color-gain-bg)' : 'var(--color-loss-bg)', color: move >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)' }}>{move >= 0 ? '▲' : '▼'}</span>
                    <div><b>{title(x.d)} {x.d?.outcome}</b> {move >= 0 ? 'gained' : 'lost'} {sgn(Math.abs(move)).replace('+', '')} {x.h.asset} after fees{x.h.mark != null ? <>, now at {contract(x.h.mark, Math.min(pricePlaces(x.h.mark), 3), '').trim()}</> : ''}.<br /><button type="button" className="link" onClick={() => openHeld(x)}>View position</button> <Link to="/scenario-lab">Simulate in Scenario Lab →</Link></div></li>
                ))}
                {soon.length > 0 && <li><span className="ic" style={{ background: 'var(--color-warn-bg)', color: 'var(--color-warn-fg)' }}>!</span><div><b>{soonCost != null ? `${money(soonCost)} resolves` : 'Positions resolve'} within 30 days</b> across {count(soon.length, 'event')}{soonCost != null && committedTotal ? `, ${fmtRatio({ unit: 'ratio', value: soonCost / committedTotal }, 0)} of committed capital` : ''}.<br /><button type="button" className="link" onClick={() => scrollToSection('upcoming')}>See upcoming resolutions</button> <Link to="/risk#calendar">Analyze in Risk →</Link></div></li>}
                {multiVenue && <li><span className="ic" style={{ background: 'var(--color-accent-bg)', color: 'var(--color-accent-fg)' }}>⇄</span><div>Same event on <b>{count(new Set(multiVenue.map((x) => x.h.venue)).size, 'platform')}</b>: {title(multiVenue[0].d)}.<br /><button type="button" className="link" onClick={() => openHeld(multiVenue[0])}>View event exposure</button></div></li>}
                {!movers.length && !soon.length && !multiVenue && held.length > 0 && sincePerf.value && <li><span className="ic" style={{ background: 'var(--color-bg-raised)', color: 'var(--color-text-secondary)' }}>✓</span><div>No position moved and nothing resolves within 30 days.<br /><Link to="/risk">See exposure in Risk →</Link></div></li>}
              </ul>
            </div>
          </div>
        </div>

        <div className="tiles">
          <Tile label="Realized P&L" info="Recognized sales and settlements after fees, translated at the portfolio’s reporting cutoff."
            value={trading.loading ? '…' : tradingMoney(tradingAmounts?.amount)} tone={tone(tradingAmounts?.amount)}
            foot={tradingAmounts?.missing ? 'Known trading results' : 'All recorded trades'} />
          <Tile label="Unrealized P&L" info="The marked value of current holdings minus their remaining cost basis, including acquisition fees."
            value={trading.loading ? '…' : tradingMoney(tradingAmounts?.unrealized)} tone={tone(tradingAmounts?.unrealized)}
            foot={`${count(held.length, 'open position')}, after purchase fees`} />
          <Tile label="Capital committed" info="Cost basis of open positions, including purchase fees: what you’d lose if every open contract resolved against you." value={committedTotal != null ? money(committedTotal) : committed.loading ? '…' : '—'}
            foot={committedShare != null ? `${fmtRatio({ unit: 'ratio', value: committedShare }, 0)} of portfolio value` : committed.error ?? undefined} />
          <Tile label={paper ? 'Virtual cash' : 'Cash'} info="Cash across accounts. For the whole portfolio, total value minus the market value of open positions." value={cashValue != null ? money(cashValue) : lifetime.loading ? '…' : '—'}
            foot={<>{cashRows.map((c) => `${venueName(c.venue)} ${c.reporting?.balance == null ? '—' : reporting(num(c.reporting.balance), cur)}`).join(', ')} <button type="button" className="link" onClick={() => setBalances(true)}>By account</button></>} />
          <Tile label="Win rate" info="Resolved positions that settled in your favour ÷ all resolved positions (early exits excluded). Small samples are noisy." value={resolved.value ? (resolved.value.winRate == null ? 'No data' : fmtRatio({ unit: 'ratio', value: resolved.value.winRate }, 0)) : resolved.loading ? '…' : '—'}
            foot={resolved.value ? (resolved.value.eligibleCount ? `${resolved.value.wins} of ${count(resolved.value.eligibleCount, 'resolved trade')}` : 'No resolved trades yet') : resolved.error ?? undefined} />
        </div>

        <div className="grid g-21 ov-break anchor" id="breakdown">
          <Card id="allocation" className="fill">
            <CardHeader title="Allocation" sub="Open positions by market value" right={<Seg label="Group by" options={['Category', 'Platform'] as const} value={allocBy} onChange={setAllocBy} />} />
            <div className="card-b alloc">
              {alloc.loading ? <div className="skeleton" style={{ gridColumn: '1 / -1', height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading allocation" />
                : alloc.error ? <p className="unavailable" style={{ gridColumn: '1 / -1' }} role="status">Couldn’t load allocation. {alloc.error} <button type="button" className="link" onClick={alloc.retry}>Try again</button></p>
                : !slices.length ? <div className="empty" style={{ gridColumn: '1 / -1' }}><p>{held.length ? 'No open position has a current mark.' : 'No open positions.'}</p></div> : <>
                <Donut size={208} thickness={20} parts={slices.map((x) => ({ key: x.key, value: x.value, color: x.color }))} active={hot ?? selSlice?.key ?? null} onHover={setHot} onSelect={select}
                  center={(() => { const c = slices.find((x) => x.key === (hot ?? selSlice?.key)); return <div><b>{c ? money(c.raw) : allocShares ? money(point?.denominator) : count(held.length, 'position')}</b><span className="t3" style={{ fontSize: 'var(--font-size-xs)' }}>{c ? (c.weight == null ? c.label : `${c.label}, ${fmtRatio({ unit: 'ratio', value: c.weight }, 0)}`) : allocShares ? count(held.length, 'position') : 'open'}</span></div> })()} />
                <div role="group" aria-label={`Allocation by ${allocBy.toLowerCase()}. Choose a segment to filter holdings.`}>
                  {slices.map((x) => {
                    const on = sel?.by === allocBy && sel.key === x.key
                    return (
                      <button type="button" key={x.key} aria-pressed={on} className={cx('al-row al-btn', on && 'on')} style={{ opacity: (hot && hot !== x.key) || (sel && sel.by === allocBy && !on) ? 0.5 : 1 }}
                        onPointerEnter={(e) => e.pointerType === 'mouse' && setHot(x.key)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(x.key)} onBlur={() => setHot(null)} onClick={() => select(x.key)}>
                        <i style={{ background: x.color }} /><span>{x.label}</span><span className="al-bar" aria-hidden="true"><b style={{ width: `${(x.weight ?? x.value / Math.max(1e-9, ...slices.map((y) => y.value))) * 100}%`, background: x.color }} /></span><span>{money(x.raw)}</span><span className="t3 r">{x.weight == null ? '' : fmtRatio({ unit: 'ratio', value: x.weight }, 0)}</span>
                      </button>
                    )
                  })}
                  {selSlice && (() => { const inSeg = held.filter(matches); return (
                    <div className="seg-detail">
                      <div className="row"><b>{selSlice.label}</b><span className="t3">{count(inSeg.length, 'position')}</span><span className="spacer" /><button type="button" className="link" onClick={() => setSel(null)}>Clear</button></div>
                      {inSeg.slice(0, 3).map((x) => <button type="button" key={x.h.instrument} className="seg-pos" onClick={() => openHeld(x)}><span>{title(x.d)}</span><span className="t3">{weightOf(x) == null || !selSlice.weight ? '' : fmtRatio({ unit: 'ratio', value: weightOf(x)! / selSlice.weight }, 0)}</span></button>)}
                      <button type="button" className="btn btn-sm" onClick={showInHoldings}>{inSeg.length > 3 ? `Show all ${inSeg.length} in Holdings` : 'Show in Holdings'}</button>
                    </div>) })()}
                  {point && !allocShares && <p className="stale" role="status">{count((point.unmarkedPositions ?? 0) + (point.unavailablePositions ?? 0) + (point.missingConversions ?? 0), 'position')} without a current mark or {cur} conversion {(point.unmarkedPositions ?? 0) + (point.unavailablePositions ?? 0) + (point.missingConversions ?? 0) === 1 ? 'isn’t' : 'aren’t'} included, so shares of the portfolio aren’t shown.</p>}
                  {(point?.unmappedPositions ?? 0) > 0 && <p className="t3">{count(point!.unmappedPositions!, 'position')} without a {allocBy === 'Category' ? 'category' : 'platform'} not shown.</p>}
                </div>
              </>}
            </div>
          </Card>
          <Card id="upcoming" className="fill">
            <CardHeader title="Upcoming resolutions" right={<Link className="btn btn-sm btn-ghost" to="/risk#calendar" title="Open the resolution calendar in Risk">Full calendar →</Link>} />
            <div className="card-b">
              {!exposures.length && exposureFailures[0] ? <Unavailable r={exposureFailures[0].exposure} what="Schedule" />
                : !byEvent.length ? <div className="empty"><p>{held.length ? 'No open position has a scheduled resolution date.' : 'No open positions to resolve.'}</p></div>
                : byEvent.slice(0, 4).map((g) => { const { i, sc } = g[0], c = costOf(g); return (
                  <button type="button" className="tl-row tl-btn" key={i.event ?? i.instrument} onClick={() => openRow(i, sc)} aria-label={`${title(i)}: view position`}>
                    <div className="date"><b>{day(i.resolvesAt, { day: 'numeric' })}</b><span>{day(i.resolvesAt, { month: 'short' })}</span></div>
                    <div className="t">{title(i)} {g.length > 1 && <Chip tone="accent">{count(g.length, 'contract')}</Chip>}<small>{[...new Set(g.map((x) => x.i.outcome ?? '—'))].join(' and ')} on {joinList([...new Set(g.map((x) => venueName(x.i.venue)))])}, in {count(daysTo(i.resolvesAt!), 'day')}</small></div>
                    <span>{c == null ? '—' : inReporting ? money(c) : native(String(c), sc.asset)}</span>
                  </button>) })}
            </div>
          </Card>
        </div>

        <Card id="holdings" flush>
          <div className="card-h">
            <Tabs label="Holdings view" options={['Open positions', 'Resolved', 'Activity'] as const} value={holdTab} onChange={setHoldTab}
              render={(o) => (o === 'Open positions' ? `Open positions (${held.length})` : o === 'Resolved' ? 'Closed positions' : o)} />
            {holdTab === 'Open positions' && categories.length > 1 && <Pills label="Category" options={['All categories', ...categories]} value={sel?.by === 'Category' ? categories.find((c) => c.toLowerCase() === sel.key.toLowerCase()) ?? 'All categories' : 'All categories'}
              onChange={(c) => setSel(c === 'All categories' ? (sel?.by === 'Platform' ? sel : null) : { by: 'Category', key: c })} />}
          </div>
          {holdTab === 'Open positions' && <>
            {sel && <div className="filter-bar" role="status">Showing <b>{sel.by === 'Platform' ? venueName(sel.key) : sel.key}</b>: {rows.length} of {count(held.length, 'position')}<button type="button" className="link" onClick={() => setSel(null)}>Clear filter</button></div>}
            <div className="dt-wrap"><table className="dt">
              <thead><tr>{th('market', 'Market', false)}<th scope="col">Side</th>{th('shares', 'Shares')}<th scope="col" className="r" title="Average entry price (incl. fees) and current market price per share. It’s the market’s price, not a forecast by Scevia.">Entry → Price</th>{th('cost', 'Cost')}{th('value', 'Value')}{th('upl', 'Unrealized')}<th scope="col" className="r" title="Share of open-position market value in the current scope">Weight</th><th scope="col" title="Settlement result after cost if the position resolves against or for you (verified payout rules only)">If against / for you</th>{th('days', 'Resolves', false)}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={11}><div className="empty"><p>{held.length ? 'No open positions match this filter.' : 'No open positions.'}</p>{held.length > 0 && <button type="button" className="link" onClick={() => setSel(null)}>Clear filters</button>}</div></td></tr>}
                {rows.map((x) => {
                  const { h, d } = x, t = h.tracked, amounts = reportOf(h), pnl = amounts?.unrealized ?? null, p = payoffOf(x), w = weightOf(x)
                  const entry = t?.averageFeeInclusiveBasis ?? t?.averageExecutionPrice ?? null, places = pricePlaces(entry, h.mark)
                  const wpx = (n: number) => `${Math.min((Math.abs(n) / maxPay) * 100, 100)}%`
                  return (
                    <tr key={h.account + h.instrument} className="clickable" tabIndex={0} aria-label={`${title(d)}: open details`} onClick={() => openHeld(x)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); openHeld(x) } }}>
                      <td className="mkt"><div className="mk"><PlatformBadge p={h.venue} /><div><b>{title(d)}</b><small>{d?.category ? `${d.category}, ` : ''}{venueName(h.venue)}</small></div></div></td>
                      <td>{isSide(d?.outcome) ? <SideChip side={d.outcome} /> : <Chip>{d?.outcome ?? '—'}</Chip>}</td>
                      <td className="r">{h.quantity}</td>
                      <td className="r"><span className="t3">{entry == null ? '—' : contract(entry, places, '').trim()}</span> → {h.mark == null ? <span className="t3">No price</span> : contract(h.mark, places, '').trim()}{h.markStatus === 'stale' && <small className="stale" style={{ display: 'block' }}>as of {day(h.markAt, { month: 'short', day: 'numeric' })}</small>}</td>
                      <td className="r t2">{amounts?.basis == null ? '—' : reporting(num(amounts.basis), cur)}</td>
                      <td className="r">{amounts?.value == null ? '—' : reporting(num(amounts.value), cur)}</td>
                      <td className={cx('r', (num(pnl) ?? 0) < 0 ? 'loss' : (num(pnl) ?? 0) > 0 ? 'gain' : undefined)}>{pnl == null ? '—' : tradingMoney(pnl)}</td>
                      <td className="r t2">{w == null ? '—' : fmtRatio({ unit: 'ratio', value: w })}</td>
                      <td>{p ? <div className="row">
                        <span className="loss" style={{ width: 52, textAlign: 'right', fontSize: 'var(--font-size-xs)' }}>{sgn(p.lose)}</span>
                        <div className="payoff" aria-hidden="true"><div className="n"><i style={{ width: wpx(p.lose) }} /></div><div className="z" /><div className="p"><i style={{ width: wpx(p.win) }} /></div></div>
                        <span className="gain" style={{ fontSize: 'var(--font-size-xs)' }}>{sgn(p.win)}</span>
                      </div> : <span className="t3" title="No reviewed settlement rule for this market" aria-label="No reviewed settlement rule">—</span>}</td>
                      <td className="t2 nowrap">{d?.resolvesAt ? day(d.resolvesAt, Date.parse(d.resolvesAt) - Date.parse(v.asOf) > 300 * DAY ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" }) : <span className="t3">No date</span>}</td>
                      <td className="r"><span className="row-act" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><LiveHoldingActions manual={manualAccounts.has(h.account)} h={{ account: h.account, instrument: h.instrument, venue: h.venue, asset: h.asset, title: d?.title ?? null, market: d?.market ?? null, event: d?.event ?? null, outcome: d?.outcome ?? null, resolvesAt: d?.resolvesAt ?? null }} /></span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table></div>
            <div className="foot"><span>{`Amounts in ${cur}.`}</span><span>Sorted by {sort.key === 'upl' ? 'unrealized' : sort.key === 'days' ? 'resolution' : sort.key} {sort.dir === 1 ? '↑' : '↓'}</span></div>
          </>}
          {holdTab === 'Resolved' && <ClosedPositions title={false} sc={{ portfolioId: live.portfolioId, asOf: v.asOf, asset: all ? null : asset, currency: cur, venue,
            from: new Date((start ? Date.parse(start) : Date.parse(v.asOf) - 366 * DAY) - 1).toISOString() }} />}
          {holdTab === 'Activity' && (
            <div className="card-b" style={{ paddingTop: 0 }}>
              {records.state === 'ready' ? (records.items.length === 0 ? <div className="empty"><p>No transactions yet.</p></div> : records.items.slice(0, 8).map((r) => (
                <button type="button" className="list-row list-btn" key={r.key} onClick={() => setRecord(r.key)}>
                  <PlatformBadge p={r.values.venue} /><span>{r.values.type === 'buy' ? 'Bought' : r.values.type === 'sell' ? 'Sold' : r.values.type.replaceAll('_', ' ')} {r.values.quantity != null ? `${r.values.quantity} ` : ''}{marketTitle(records.titles.get(r.values.instrument ?? '')?.title) ?? (r.values.instrument ? 'Unnamed market' : venueName(r.values.venue))}{r.reporting?.amount != null ? `, ${reporting(Math.abs(r.reporting.amount), cur)}` : r.values.amount != null && !r.reporting ? `, ${native(String(r.values.amount), r.values.asset)}` : ''}</span><span className="r t3">{day(r.values.timestamp, { month: 'short', day: 'numeric' })}</span>
                </button>
              ))) : records.state === 'error' ? <p className="unavailable" role="status">Couldn’t load activity. {records.error} <button type="button" className="link" onClick={records.reload}>Try again</button></p>
                : <div aria-busy="true" aria-label="Loading activity">{[0, 1, 2].map((i) => <div key={i} className="skeleton tx-skel" />)}</div>}
              {record && records.state === 'ready' && (() => { const r = records.items.find((x) => x.key === record); return r ? <BackendRecordDetail r={r} title={records.titles.get(r.values.instrument ?? '')?.title ?? null} onClose={() => setRecord(null)} /> : null })()}
            </div>
          )}
          {deep && deep.scope.exposure.ok && <LivePositionDetail id={deep.id} exp={deep.scope.exposure.value} asset={deep.scope.asset} onClose={() => setDeep(null)} />}
        </Card>
        <TransactionHistory className="tx-narrow" />
      </main>

      {balances && (
        <Drawer title={paper ? 'Virtual cash by account' : 'Cash by account'} sub={`Valued ${instant(v.asOf)}`} onClose={() => setBalances(false)}>
          <div className="dt-wrap"><table className="dt">
            <thead><tr><th scope="col">Account</th><th scope="col" className="r">Cash</th><th scope="col" className="r">Account value</th></tr></thead>
            <tbody>{cashRows.map((c) => (
                <tr key={c.venue + c.account + c.asset}>
                  <td className="mkt"><div className="mk"><PlatformBadge p={c.venue} /><div><b>{venueName(c.venue)}</b><small>{c.asset}{c.openingInventoryAt ? `, since ${day(c.openingInventoryAt)}` : ''}</small></div></div></td>
                  <td className="r">{c.reporting?.balance == null ? '—' : reporting(num(c.reporting.balance), cur)}</td>
                  <td className="r">{c.reporting?.portfolioValue == null ? '—' : reporting(num(c.reporting.portfolioValue), cur)}</td>
                </tr>
            ))}</tbody>
          </table></div>
          <p className="t3">{(rep.valuation?.reporting.components ?? []).filter((x) => x.rate && x.availability !== 'identity').map((x) => `1 ${x.asset} = ${x.rate} ${cur}`).join(', ') || `All amounts are in ${cur}.`}</p>
        </Drawer>
      )}
    </div>
  )
}

const tone = (d: string | null | undefined) => { const n = num(d); return n == null ? undefined : n < 0 ? 'loss' as const : 'gain' as const }

/** The portfolio's imported/manual account ids (manual records are allowed there; connected ones are reviewed). */
function useManualAccounts(portfolioId: string): Set<string> {
  const [ids, setIds] = useState<{ id: string; set: Set<string> } | null>(null)
  useEffect(() => {
    let on = true
    listAccounts(portfolioId).then((a) => on && setIds({ id: portfolioId, set: new Set(a.filter((x) => x.manual).map((x) => x.id)) }), () => undefined)
    return () => { on = false }
  }, [portfolioId])
  return ids?.id === portfolioId ? ids.set : EMPTY
}
const EMPTY = new Set<string>()
