import { useMemo, useRef, useState } from 'react'
import { PeriodControl, isCustom, type PeriodValue } from '../components/PeriodControl'
import { PerformanceReport } from './analytics/performance'
import { useSettings } from '../lib/settings'
import { useDetails, type GroupBreakdown } from '../components/details'
import { SectionRail, useHashScroll, type RailSection } from '../components/shell'
import { Button, Delta, PageHead } from '../components/ui'
import { PLATFORM_NAME } from '../data/labels'
import { attribution, fmtDate, tradeNet, type PeriodStats } from '../lib/finance'
import { performanceFromSeries, type QualityMetric } from '../lib/analytics'
import { AttributionCard } from './analytics/sections'
import { TradingResearch } from './analytics/research'
import { fmt, pct, sfmt } from '../lib/format'
import type { ClosedTrade } from '../data/types'
import { useFinance } from '../lib/financeContext'
import { DataIssues } from '../components/Workspace'
import { count } from '../lib/text'
import { VenueFilter, useVenueFilter } from '../components/VenueFilter'
import { CompositionExplorer } from '../components/Composition'
import { COMPOSITION_BY, HISTORY_BY, type CompositionBasis, type CompositionBy, type CompositionNode, type HistoryBy, type PlatformFilter, type TreeLevel } from '../lib/finance'
import { DIMENSION_LABEL, PRIMARY_DIMENSIONS } from '../lib/classification'
import type { TreeNode } from '../components/research/Treemap'

const RAIL: RailSection[] = [
  { id: 'performance', label: 'Performance', icon: 'trend', children: [{ id: 'highlights', label: 'Summary' }, { id: 'returns', label: 'P&L, value and return' }, { id: 'drawdowns', label: 'Monthly and drawdowns' }, { id: 'metrics', label: 'Statistics' }] },
  { id: 'composition', label: 'Portfolio composition', icon: 'grid' },
  { id: 'attribution', label: 'Attribution', icon: 'bars' },
  { id: 'patterns', label: 'Trading research', icon: 'spark' },
]
const monthLabel = (m: string) => fmtDate(`${m}-01`, { month: 'short' })

export default function Analytics() {
  const { ACCOUNTS, CASH_FLOWS, HISTORY_START, periodAvailable, periodRange, periodStats, series, TODAY } = useFinance()
  const [compBy, setCompBy] = useState<CompositionBy>('category')
  const [compBasis, setCompBasis] = useState<CompositionBasis>('value')
  useHashScroll()
  const vf = useVenueFilter(ACCOUNTS)
  const plat = vf.label
  const [chosen, setPeriod] = useState<PeriodValue>(useSettings().settings.defaultPeriod)
  const period: PeriodValue = typeof chosen === 'string' && !periodAvailable(chosen) ? 'All' : chosen
  // The last preset, so a range picked on a chart can be reset to it.
  const lastPreset = useRef<PeriodValue>(typeof period === 'string' ? period : 'All')
  if (typeof period === 'string') lastPreset.current = period
  const [compareOn, setCompareOn] = useState(true)
  const details = useDetails()

  const f = vf.f
  const range = periodRange(period)
  const stats = useMemo(() => periodStats(f, periodRange(period)), [f, period])
  const pts = useMemo(() => series(f, range.start, range.end), [f, range.start, range.end])
  const priorPts = useMemo(() => (range.prior ? series(f, range.prior.start, range.prior.end) : null), [f, range.prior?.start, range.prior?.end])
  const perf = useMemo(() => performanceFromSeries(pts), [pts])
  const priorPerf = useMemo(() => (range.prior ? performanceFromSeries(series(f, range.prior.start, range.prior.end)) : null), [f, range.prior?.start, range.prior?.end])
  const prior = useMemo(() => { const p = periodRange(period).prior; return p ? periodStats(f, p) : null }, [f, period])
  const compare = compareOn && prior !== null
  const attr = attribution(stats.trades, 'category')
  const top = attr[0], worst = [...attr].sort((a, b) => a.net - b.net)[0]
  const gains = attr.filter((a) => a.net > 0).reduce((s, a) => s + a.net, 0)
  const worstMonth = [...stats.months].sort((a, b) => a.realized - b.realized)[0]
  const scope = f === 'all' ? 'all platforms' : plat
  const fmtOpt = (v: number | null, f: (x: number) => string) => (v == null ? '—' : f(v))

  const metrics: [string, (s: PeriodStats) => string, ((a: PeriodStats, b: PeriodStats) => { text: string; good: boolean } | null) | null][] = [
    ['Net P&L (after fees)', (s) => sfmt(s.netPnl), (a, b) => ({ text: sfmt(a.netPnl - b.netPnl), good: a.netPnl >= b.netPnl })],
    ['Realized P&L (closed trades)', (s) => sfmt(s.realized), (a, b) => ({ text: sfmt(a.realized - b.realized), good: a.realized >= b.realized })],
    ['Fees paid', (s) => fmt(s.fees, 2), (a, b) => ({ text: sfmt(a.fees - b.fees, 2), good: a.fees <= b.fees })],
    ['Closed trades', (s) => String(s.trades.length), null],
    ['Resolved win rate', (s) => (s.winRate == null ? 'No data' : `${pct(s.winRate * 100, 0)} (${count(s.resolved, 'resolved trade')})`), (a, b) => (a.winRate == null || b.winRate == null ? null : { text: `${((a.winRate - b.winRate) * 100).toFixed(0)} pts`, good: a.winRate >= b.winRate })],
    ['Average win / loss', (s) => `${fmtOpt(s.avgWin, (v) => fmt(v))} / ${fmtOpt(s.avgLoss, (v) => fmt(v))}`, null],
    ['Profit factor', (s) => fmtOpt(s.profitFactor, (v) => v.toFixed(2)), null],
    ['P&L drawdown (weekly)', (s) => (s.drawdown ? sfmt(-s.drawdown.amount) : 'none'), (a, b) => ({ text: sfmt((b.drawdown?.amount ?? 0) - (a.drawdown?.amount ?? 0)), good: (a.drawdown?.amount ?? 0) <= (b.drawdown?.amount ?? 0) })],
    ['Best month (realized)', (s) => { const m = [...s.months].sort((x, y) => y.realized - x.realized)[0]; return m ? `${monthLabel(m.month)} ${sfmt(m.realized)}` : '—' }, null],
    ['Worst month (realized)', (s) => { const m = [...s.months].sort((x, y) => x.realized - y.realized)[0]; return m ? `${monthLabel(m.month)} ${sfmt(m.realized)}` : '—' }, null],
  ]
  // Drill-downs keep the page's period and platform scope and say so in the panel subtitle.
  const openTrades = (title: string, trades: ClosedTrade[]) => details.open({ kind: 'trades', title, sub: `${range.label}, ${scope}, worst first`, trades: [...trades].sort((a, b) => tradeNet(a) - tradeNet(b)) })
  const openOne = (t: ClosedTrade) => details.open({ kind: 'trades', title: t.market, sub: `Closed on ${PLATFORM_NAME[t.platform]}, ${fmtDate(t.closed, { month: 'short', day: 'numeric', year: 'numeric' })}`, trades: [t] })
  const openMonth = (m: string) => openTrades(`Trades closed in ${fmtDate(`${m}-01`, { month: 'long', year: 'numeric' })}`, stats.trades.filter((t) => t.closed.startsWith(m)))

  return (
    <div className="shell">
      <SectionRail title="Analytics" sections={RAIL}>
      </SectionRail>
      <main>
        <PageHead caption={f === 'all' ? range.label : `${range.label}, ${scope}`} title="Portfolio performance"
          actions={<>
            <VenueFilter venues={vf.venues} f={f} setF={vf.setF} />
            <Button icon="compare" variant={compare ? undefined : 'ghost'} disabled={!prior} title={prior ? undefined : 'Your history doesn’t cover a full prior period'} onClick={() => setCompareOn((c) => !c)}>{!prior ? 'No prior period' : compare ? 'Comparing to prior' : 'Compare to prior'}</Button>
          </>} />

        <div className="period-row"><PeriodControl value={period} onChange={setPeriod} />
          <span className="t3 history-from">History from {fmtDate(HISTORY_START, { month: 'short', day: 'numeric', year: 'numeric' })}</span><DataIssues denominations={ACCOUNTS.map((a) => a.denomination)} /></div>
        <p className="summary">
          Over this period you made <b className={stats.netPnl >= 0 ? 'gain' : 'loss'}>{sfmt(stats.netPnl, 2)}</b> net{compare && prior ? <>, <b>{sfmt(stats.netPnl - prior.netPnl)}</b> vs. the prior period</> : ''}: <b>{sfmt(stats.realized)}</b> realized on {count(stats.trades.length, 'trade')} closed in the period, and <b>{sfmt(stats.unrealizedChange)}</b> change in unrealized P&amp;L{stats.openFillFees ? <> (after <b>{fmt(stats.openFillFees, 2)}</b> fees on new purchases)</> : ''}.
          {top && top.net > 0 && <> <a href="#attribution">{top.key}</a> made {gains > 0 ? pct((top.net / gains) * 100, 0) : '—'} of realized gains.</>}
          {worst && worst.net < 0 && <> The weakest group was <a href="#attribution">{worst.key}</a> ({sfmt(worst.net)}).</>}
          {worstMonth && worstMonth.realized < 0 && <> Worst month: {monthLabel(worstMonth.month)} ({sfmt(worstMonth.realized)}).</>}
        </p>

        <section className="anchor section-stack" id="performance" aria-label="Performance">
          <PerformanceReport pts={pts} priorPts={priorPts} perf={perf} stats={stats} prior={prior} compare={compare} range={range}
            flows={CASH_FLOWS.filter((c) => f === 'all' || c.platform === f)} custom={isCustom(period)}
            onRange={(from, to) => setPeriod({ start: from < HISTORY_START ? HISTORY_START : from, end: to })} onReset={() => setPeriod(lastPreset.current)} onMonth={openMonth}
            statistics={<div className="dt-wrap"><table className="dt cmp">
            <thead><tr><th scope="col">Metric</th><th scope="col" className="r">This period</th>{compare && <><th scope="col" className="r">Prior period</th><th scope="col" className="r">Change</th></>}</tr></thead>
            <tbody>{([['Time-weighted return', perf.twr, priorPerf?.twr], ['Maximum drawdown (sampled)', perf.maximumDrawdown, priorPerf?.maximumDrawdown]] as const).map(([k, cur, pri]) => {
              const show = (m: QualityMetric | undefined) => (m == null ? '—' : m.value == null ? 'Unavailable' : `${m.value >= 0 ? '+' : '−'}${pct(Math.abs(m.value) * 100)}${m.quality === 'estimate' ? ' est.' : ''}`)
              // Percentage-point change only when both periods are calculated on the same basis.
              const d = cur.value != null && pri?.value != null && cur.quality === pri.quality ? (cur.value - pri.value) * 100 : null
              return <tr key={k}><td>{k}</td><td className="r">{show(cur)}</td>{compare && prior && <><td className="r t3">{show(pri)}</td><td className="r">{d == null ? <span className="t3">—</span> : <Delta tone={d >= 0 ? 'gain' : 'loss'}>{`${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} pts`}</Delta>}</td></>}</tr>
            })}
            {metrics.map(([k, val, diff]) => {
              const d = compare && prior && diff ? diff(stats, prior) : null
              return <tr key={k}><td>{k}</td><td className="r">{val(stats)}</td>{compare && prior && <><td className="r t3">{val(prior)}</td><td className="r">{d ? <Delta tone={d.good ? 'gain' : 'loss'}>{d.text}</Delta> : <span className="t3">—</span>}</td></>}</tr>
            })}</tbody>
          </table></div>} />
        </section>

        <section className="anchor" aria-label="Portfolio composition">
          <SampleComposition f={vf.f} by={compBy} basis={compBasis} setBy={setCompBy} setBasis={setCompBasis} asOf={TODAY} scope={f === 'all' ? 'all platforms' : plat} />
        </section>

        <AttributionCard stats={stats} open={openTrades} initial={useSettings().settings.defaultGrouping === 'platform' ? 'Platform' : 'Category'} />
        <section className="anchor section-stack" id="research" aria-label="Trading research">
          <TradingResearch trades={stats.trades} open={openTrades} openOne={openOne} scope={f === 'all' ? range.label : `${range.label}, ${scope}`} />
        </section>
      </main>

    </div>
  )
}

const COMP_BASIS: { id: CompositionBasis; label: string; denom: string }[] = [
  { id: 'value', label: 'Market value', denom: 'Market value of open positions (shares × latest mark)' },
  { id: 'gross', label: 'Gross cost', denom: 'Gross cost of open positions (shares × execution price, before fees)' },
  { id: 'cost', label: 'Cost with fees', denom: 'Capital committed to open positions, including purchase fees' },
  { id: 'count', label: 'Positions', denom: 'Number of open positions' },
]
const HIERARCHIES: { id: string; label: string; levels: TreeLevel[] }[] = [
  { id: 'cat', label: 'Category, event, position', levels: ['category', 'event', 'position'] },
  { id: 'geo', label: 'Region, event, position', levels: ['region', 'event', 'position'] },
  { id: 'venue', label: 'Platform, account, position', levels: ['platform', 'account', 'position'] },
]
const HIST_DIM: Record<HistoryBy, string> = { category: 'Category', platform: 'Platform', outcome: 'Outcome', account: 'Account', underlying: 'Underlying' }
const toTree = (n: CompositionNode): TreeNode => ({ key: n.key, label: n.label, value: n.value, leafId: n.children ? undefined : n.ids[0], sub: n.missing ? `${count(n.missing, 'position')} without a value excluded` : undefined, children: n.children?.map(toTree) })

function SampleComposition({ f, by, basis, setBy, setBasis, asOf, scope }: { f: PlatformFilter; by: CompositionBy; basis: CompositionBasis; setBy: (b: CompositionBy) => void; setBasis: (b: CompositionBasis) => void; asOf: string; scope: string }) {
  const details = useDetails()
  const { compositionOf, hierarchyOf, allocationHistory, ACCOUNTS } = useFinance()
  const [hier, setHier] = useState('cat')
  const [histBy, setHistBy] = useState<HistoryBy>('category')
  const c = useMemo(() => compositionOf(f, by, basis), [compositionOf, f, by, basis])
  const b = COMP_BASIS.find((x) => x.id === basis)!
  // A count is a number of positions, never money.
  const amt = (v: number) => (basis === 'count' ? count(v, 'position') : fmt(v))
  // Treemap on the same basis as the other charts; switching chart never changes the basis.
  const root = useMemo(() => toTree(hierarchyOf(f, HIERARCHIES.find((h) => h.id === hier)!.levels, basis)), [hierarchyOf, f, hier, basis])
  // Region drill-down: the region's events on the same basis (Region → Event → Position; there is no country level).
  const eventBreakdown = (region: string): GroupBreakdown | undefined => {
    const node = hierarchyOf(f, ['region', 'event'], basis).children?.find((n) => n.key === `root/${region}`)
    if (!node?.children) return undefined
    const total = node.children.reduce((s, n) => s + n.value, 0)
    return { label: 'Event', rows: node.children.map((n) => ({ key: n.key, label: n.label, amount: fmt(n.value), share: total ? n.value / total : null, count: n.ids.length })) }
  }
  const hist = useMemo(() => allocationHistory(f, histBy), [allocationHistory, f, histBy])
  // Account is a separate dimension only where it differs from platform (more than one account on a platform).
  const multiAccount = new Set(ACCOUNTS.map((a) => a.venue)).size < ACCOUNTS.length
  return <CompositionExplorer sub={`Open positions on ${fmtDate(asOf, { month: 'short', day: 'numeric', year: 'numeric' })}, ${scope}`}
    dims={COMPOSITION_BY.map((d) => ({ id: d, label: DIMENSION_LABEL[d], unavailable: d === 'account' && !multiAccount ? 'one account per platform' : null }))} primary={[...PRIMARY_DIMENSIONS]} dim={by} onDim={(d) => setBy(d as CompositionBy)}
    bases={COMP_BASIS} basis={basis} onBasis={(x) => setBasis(x as CompositionBasis)}
    rows={c.rows.map((r) => ({ key: r.key, label: r.label, value: r.amount, amount: r.amount == null ? null : amt(r.amount), weight: r.weight, count: r.ids.length, openable: r.ids.length > 0 }))}
    denominator={c.denominator == null ? null : `${b.denom}: ${amt(c.denominator)}${c.complete ? '' : ' (known values only)'}`}
    center={c.denominator == null ? undefined : <><b>{basis === 'count' ? c.denominator : fmt(c.denominator)}</b><small className="t3">{b.label.toLowerCase()}</small></>}
    note={c.missing ? `${count(c.missing, 'position')} without a value excluded.` : undefined}
    fmtAmount={amt}
    onOpen={(key) => { const r = c.rows.find((x) => x.key === key); if (r && r.ids.length) details.open({ kind: 'group', title: r.label, sub: `${DIMENSION_LABEL[by]}, ${b.label.toLowerCase()}, ${scope}`, ids: r.ids, breakdown: by === 'region' ? eventBreakdown(key) : undefined }) }}
    tree={{ hierarchies: HIERARCHIES, hierarchy: hier, onHierarchy: setHier, root, onLeaf: (n) => n.leafId && details.open({ kind: 'position', id: n.leafId, scope: f }) }}
    history={{ dims: HISTORY_BY.map((d) => ({ id: d, label: HIST_DIM[d], unavailable: d === 'account' && !multiAccount ? 'one account per platform' : null })), dim: histBy, onDim: (d) => setHistBy(d as HistoryBy), fmt,
      data: { dates: hist.dates, labels: hist.dates.map((d) => fmtDate(d, { month: 'short', day: 'numeric' })), series: hist.series },
      note: histBy === 'underlying' ? 'Weekly marked value for holdings with recorded subjects, including closed trades with exact market links. Shares use the covered subtotal.' : 'Market value at each weekly mark for the positions held on that date, including positions since closed.' }} />
}
