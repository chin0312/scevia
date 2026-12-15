import { useMemo, useRef, useState } from 'react'
import { MAX_RANGE_DAYS } from '../../data/liveWorkspace'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Delta, PageHead } from '../../components/ui'
import { PeriodControl, isCustom, type PeriodValue } from '../../components/PeriodControl'
import type { Period } from '../../lib/finance'
import { useReporting } from '../../lib/reporting'
import { useSettings } from '../../lib/settings'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { readReportingPerformance } from '../../data/live/research'
import { TradeResearchCard } from './TradeResearch'
import { ReturnsCalendar, TradingStatisticsCard, useTradingSummary } from './Episodes'
import { AllAssetsComposition } from './Composition'
import { periodStart } from './Consolidated'
import { LiveAttribution } from './Attribution'
import { LivePerformanceReport, PerformanceDetails, change, monthsOf, reportPoints, type ReportPoint } from './Report'
import { useBenchmarks } from './Benchmarks'
import { LiveNotices, day, num, reporting, useLive, useRead, useScope } from './common'

const RAIL: RailSection[] = [
  { id: 'performance', label: 'Performance', icon: 'trend' },
  { id: 'composition', label: 'Portfolio composition', icon: 'grid' },
  { id: 'attribution', label: 'Attribution', icon: 'bars' },
  { id: 'research', label: 'Trading research', icon: 'spark' },
]
const iso = (d: string, end = false) => `${d}T${end ? '23:59:59.999' : '00:00:00.000'}Z`

export default function LiveAnalytics() {
  useHashScroll()
  const live = useLive()
  const { snapshot } = useActiveWorkspace()
  const { settings } = useSettings()
  const { venue, control } = useScope(live, false, false)
  const revision = JSON.stringify([snapshot.summary.mode, snapshot.financialRevision, snapshot.marketRevision, live.valuation.fxRevision])
  const { currency } = useReporting()
  const asset = null
  const asOf = live.valuation.asOf
  const start = snapshot.historyStart
  const today = asOf.slice(0, 10), first = start ? start.slice(0, 10) : today

  const [period, setPeriod] = useState<PeriodValue>(settings.defaultPeriod)
  const mode = snapshot.summary.mode
  const knownInception = mode === 'demo' || mode === 'paper'
  const available = (p: Period) => p !== 'All' || (!!start && start < asOf)
  const lastPreset = useRef<Period>('All')
  if (typeof period === 'string') lastPreset.current = period
  const range = useMemo(() => {
    if (isCustom(period)) { const from = iso(period.start) < (start ?? '') ? start! : iso(period.start); const to = period.end >= today ? asOf : iso(period.end, true); return { from, to } }
    const from = periodStart(period, asOf, start)
    const earliest = new Date(Date.parse(asOf) - MAX_RANGE_DAYS * 86_400_000).toISOString()
    const bounded = from && from < earliest ? earliest : from
    return { from: knownInception && start && bounded && bounded < start ? start : bounded, to: asOf }
  }, [period, asOf, start, today, knownInception])
  const span = range.from ? Date.parse(range.to) - Date.parse(range.from) : 0
  const prior = range.from && start && Date.parse(range.from) - span >= Date.parse(start) ? { from: new Date(Date.parse(range.from) - span).toISOString(), to: range.from } : null
  const [compareOn, setCompareOn] = useState(true)
  const compare = compareOn && !!prior

  const hasPeriod = !!range.from && range.from < range.to
  const sc = hasPeriod ? { portfolioId: live.portfolioId, from: range.from!, asOf: range.to, asset, currency, venue, revision, translation: 'cutoff' as const, fxAsOf: asOf, rateEvidenceMode: 'retrospective' as const } : null
  const beginsAtInception = knownInception && !isCustom(period) && range.from === start
  const tradingScope = sc && start && (period === 'All' || beginsAtInception)
    ? { ...sc, from: new Date(Date.parse(start) - 1).toISOString() } : sc
  const summary = useTradingSummary(tradingScope, true)
  const priorTrading = useTradingSummary(compare && prior && sc ? { ...sc, from: prior.from, asOf: prior.to } : null, true)
  const params = (from: string, asOf: string) => ({ from, asOf, currency, ...(venue ? { venue } : {}) })
  const rpKey = (from: string, to: string) => JSON.stringify(['rp', live.portfolioId, params(from, to), revision])
  const readPerformance = (from: string, to: string) => readReportingPerformance(live.portfolioId, params(from, to), fetch, revision)
  const r = useRead(hasPeriod ? rpKey(range.from!, range.to) : null, () => readPerformance(range.from!, range.to))
  const rPrior = useRead(compare && prior ? rpKey(prior.from, prior.to) : null, () => readPerformance(prior!.from, prior!.to))
  const lastEligible = r.value?.history.findLast((point) => point.eligible && point.twr != null)
  const drawdownThrough = r.value && r.value.maximumDrawdown == null && lastEligible && lastEligible.asOf < range.to ? lastEligible.asOf : null
  const earlier = useRead(drawdownThrough ? rpKey(range.from!, drawdownThrough) : null, () => readPerformance(range.from!, drawdownThrough!))
  const drawdowns = new Map(reportPoints(earlier.value).map((point) => [point.t, point.dd]))
  const pts: ReportPoint[] = reportPoints(r.value).map((point) => ({ ...point, dd: point.dd ?? drawdowns.get(point.t) ?? null }))
  const calendarBounds = range.from ? { from: range.from, through: range.to } : undefined
  const months = monthsOf(pts, isCustom(period), 'month', calendarBounds)
  const calendarReturns = {
    day: monthsOf(pts, isCustom(period), 'day', calendarBounds).map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
    week: monthsOf(pts, isCustom(period), 'week', calendarBounds).map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
    month: months.map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
    year: monthsOf(pts, isCustom(period), 'year', calendarBounds).map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
  }
  const priorPts = compare && rPrior.value ? reportPoints(rPrior.value) : null
  const money = (n: number) => reporting(n, currency)
  const smoney = (n: number) => `${n > 0 ? '+' : ''}${money(n)}`
  const capital = r.value && r.value.flowCount === 0 && range.from === start ? num(r.value.openingValue) : null

  // Benchmarks follow the report's period and currency; the selection survives a change of period.
  const benchmark = useBenchmarks({ portfolioId: live.portfolioId, from: range.from, to: range.to, currency, venue: venue ?? null, revision,
    onRange: (f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t }) })
  const tradingAmounts = summary.value?.tradingRealized
  const priorAmounts = priorTrading.value?.tradingRealized
  const netPnl = num(tradingAmounts?.net)
  const realized = !tradingAmounts?.missing ? num(tradingAmounts?.amount) : null
  const fees = change(pts, 'fees')
  const unrealized = num(tradingAmounts?.unrealizedChange)
  const priorNet = num(priorAmounts?.net)
  const priorRealized = !priorAmounts?.missing ? num(priorAmounts?.amount) : null
  const years = isCustom(period) || range.from?.slice(0, 4) !== range.to.slice(0, 4)
  const dateLabel = (at: string | null) => day(at, years ? { month: 'short', day: 'numeric', year: 'numeric' } : undefined)
  const label = `${dateLabel(range.from)} – ${dateLabel(range.to)}`
  const sections = RAIL.filter((section) => hasPeriod || !['attribution', 'research'].includes(section.id)).map((section) =>
    section.id === 'performance' && hasPeriod ? { ...section, children: [
      ...(r.value ? [{ id: 'returns', label: 'Performance chart' }] : []),
      { id: 'pnl-calendar', label: 'P&L and returns' },
      ...(r.value ? [{ id: 'metrics', label: 'Performance statistics' }] : []),
      { id: 'trading-detail', label: 'Trading statistics' },
      { id: 'closed-positions', label: 'Closed positions' },
    ] } : section)
  const stat = (k: string, cur: string, pri: string | null, d: { text: string; good: boolean } | null) => <tr key={k}><td>{k}</td><td className="r">{cur}</td>{compare && <><td className="r t3">{pri ?? '—'}</td><td className="r">{d ? <Delta tone={d.good ? 'gain' : 'loss'}>{d.text}</Delta> : <span className="t3">—</span>}</td></>}</tr>
  const pctv = (v: number | null) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%`)
  const twrOf = (x: typeof r.value) => (x?.twr != null ? num(x.twr) : null), mddOf = (x: typeof r.value) => (x?.maximumDrawdown != null ? num(x.maximumDrawdown) : null)
  const valuationSubtotal = r.value?.endingValue == null ? num(r.value?.endingKnownSubtotal) : null
  const pf = priorPts
  const statistics = (
    <div className="dt-wrap"><table className="dt cmp">
      <thead><tr><th scope="col">Metric</th><th scope="col" className="r">This period</th>{compare && <><th scope="col" className="r">Prior period</th><th scope="col" className="r">Change</th></>}</tr></thead>
      <tbody>
        {stat('Time-weighted return', pctv(twrOf(r.value)), compare ? pctv(twrOf(rPrior.value)) : null, null)}
        {stat('Maximum drawdown', pctv(mddOf(r.value)), compare ? pctv(mddOf(rPrior.value)) : null, null)}
        {netPnl != null && stat('Net P&L (after fees)', smoney(netPnl), priorNet == null ? null : smoney(priorNet), priorNet != null ? { text: smoney(netPnl - priorNet), good: netPnl >= priorNet } : null)}
        {realized != null && stat('Realized P&L', smoney(realized), priorRealized == null ? null : smoney(priorRealized), priorRealized == null ? null : { text: smoney(realized - priorRealized), good: realized >= priorRealized })}
        {valuationSubtotal != null && stat('Portfolio value covered by prices and FX', money(valuationSubtotal), null, null)}
        {unrealized != null && stat('Change in unrealized P&L', smoney(unrealized), null, null)}
        {fees != null && stat('Realized costs', fees == null ? 'Unavailable' : money(fees), pf && change(pf, 'fees') != null ? money(change(pf, 'fees')!) : null, null)}
      </tbody>
    </table></div>)

  return (
    <div className="shell">
      <SectionRail title="Analytics" sections={sections} />
      <main>
        <PageHead caption={period === 'All' && start && range.from && range.from > start ? 'All recorded trades' : range.from ? label : undefined} title="Portfolio performance"
          actions={<>{control}<Button icon="compare" variant={compare ? undefined : 'ghost'} disabled={!prior} title={prior ? undefined : 'Your history doesn’t cover a full prior period'} onClick={() => setCompareOn((c) => !c)}>{!prior ? 'No prior period' : compare ? 'Comparing to prior' : 'Compare to prior'}</Button></>} />
        <LiveNotices live={live} />
        <div className="period-row"><PeriodControl value={period} onChange={setPeriod} bounds={{ start: first, end: today, available, allLabel: undefined }} />
          {start && <span className="t3 history-from">{period === 'All' && range.from && range.from > start ? 'Trading statistics use all recorded history. Valuation reports cover up to ten years.' : `History from ${day(start, { month: 'short', day: 'numeric', year: 'numeric' })}`}</span>}</div>
        <section className="anchor section-stack" id="performance" aria-label="Performance">
          {!range.from || range.from >= range.to ? <p className="summary">Portfolio and trading reports appear when there is activity across a period you can review.</p>
            : r.loading && !summary.value ? <div className="card"><div className="card-b"><div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading performance" /></div></div>
            : r.error && !summary.value ? <div className="card"><div className="card-b"><p className="unavailable" role="status">Performance unavailable. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p></div></div>
            : (r.value || summary.value) && <LivePerformanceReport cutoff={range.to} rp={r.value} earlierDrawdown={earlier.value?.maximumDrawdown != null && drawdownThrough ? { value: earlier.value.maximumDrawdown, through: drawdownThrough } : null} trading={summary.value?.reporting?.statistics} direction={summary.value?.direction} tradingRealized={summary.value?.tradingRealized} tradingLoading={summary.loading} performanceLoading={r.loading}
                pts={pts} priorTrading={priorAmounts} compare={compare} money={money} smoney={smoney} capital={capital}
                custom={isCustom(period)} onRange={(f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t })} onReset={() => setPeriod(lastPreset.current)}
                onMonth={(m) => setPeriod({ start: `${m}-01` < first ? first : `${m}-01`, end: (() => { const e = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10); return e > today ? today : e })() })}
                benchmark={benchmark} />}
          {summary.value && r.error && <p className="t3">Portfolio valuations couldn’t be loaded. <button type="button" className="link" onClick={r.retry}>Try again</button></p>}
          {sc && <ReturnsCalendar sc={tradingScope ?? sc} returns={calendarReturns} net={tradingAmounts?.netCalendar} historyFrom={period === 'All' ? start : null} />}
          {r.value && <PerformanceDetails rp={r.value} pts={pts} statistics={statistics}
            onRange={(f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t })} />}
          {tradingScope && <TradingStatisticsCard sc={tradingScope} summary={summary} />}
        </section>

        <section className="anchor" aria-label="Portfolio composition">
          <AllAssetsComposition scopes={live.scopes.flatMap((sc) => (sc.exposure.ok ? [{ asset: sc.asset, exp: sc.exposure.value }] : []))} portfolioId={live.portfolioId} asOf={asOf} from={range.from} through={range.to} currency={currency} venue={venue} revision={revision} />
        </section>

        {range.from && Date.parse(range.from) < Date.parse(range.to) && <LiveAttribution portfolioId={live.portfolioId} trading={tradingAmounts} asOf={range.to} from={range.from} currency={currency} asset={asset} venue={venue} smoney={smoney} revision={revision} fxAsOf={asOf} initial={settings.defaultGrouping === 'platform' ? 'Platform' : 'Category'} />}
        {range.from && Date.parse(range.from) < Date.parse(range.to) && <TradeResearchCard revision={revision} fxAsOf={asOf} portfolioId={live.portfolioId} asset={asset} venue={venue} currency={currency} asOf={range.to} from={range.from} />}
      </main>
    </div>
  )
}

