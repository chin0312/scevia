/* Analytics for a backend portfolio, reproducing the Fixture's Analytics: page head with the period control and
   comparison, the period summary sentence, the Performance report (summary tiles, Net P&L / Value / Return chart with
   drawdown, monthly returns, drawdown periods, trailing returns, statistics), Portfolio composition, Attribution and
   Trading research. The whole portfolio is the backend's consolidated reporting performance in the reporting
   currency; one settlement asset chosen from several uses that asset's own performance. */
import { useMemo, useRef, useState } from 'react'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Delta, PageHead } from '../../components/ui'
import { PeriodControl, isCustom, type PeriodValue } from '../../components/PeriodControl'
import type { Period } from '../../lib/finance'
import { useReporting } from '../../lib/reporting'
import { useSettings } from '../../lib/settings'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { readReportingPerformance } from '../../data/live/research'
import { TradeResearchCard } from './TradeResearch'
import { TradingStatisticsCard } from './Episodes'
import { AllAssetsComposition } from './Composition'
import { periodCovered, periodStart } from './Consolidated'
import { LiveAttribution } from './Attribution'
import { LivePerformanceReport, change, monthsOf, reportPoints, type ReportPoint } from './Report'
import { useBenchmarks } from './Benchmarks'
import { ALL_ASSETS, LiveNotices, Unavailable, day, native, num, reporting, setScopeChoice, useLive, useRead, useScope } from './common'

const RAIL: RailSection[] = [
  { id: 'performance', label: 'Performance', icon: 'trend' },
  { id: 'patterns', label: 'Trading performance', icon: 'spark', children: [{ id: 'trading-stats', label: 'Summary' }, { id: 'pnl-calendar', label: 'P&L and returns' }, { id: 'monthly', label: 'Monthly returns' }, { id: 'trading-detail', label: 'Trading statistics' }, { id: 'closed-positions', label: 'Closed positions' }] },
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
  const { whole, venue, scope, control } = useScope(live)
  const { currency } = useReporting()
  const asset = whole ? null : scope!.asset
  const asOf = live.valuation.asOf
  const start = snapshot.historyStart
  const today = asOf.slice(0, 10), first = start ? start.slice(0, 10) : today

  // Period: a preset or a custom range (whole UTC days), always inside the portfolio's history and at most a year.
  const [chosen, setPeriod] = useState<PeriodValue>(settings.defaultPeriod)
  const available = (p: Period) => p === 'All' ? !!start && start < asOf : periodCovered(p, asOf, start)
  const period: PeriodValue = typeof chosen === 'string' && !available(chosen) ? 'All' : chosen
  const lastPreset = useRef<Period>('All')
  if (typeof period === 'string') lastPreset.current = period
  const range = useMemo(() => {
    if (isCustom(period)) { const from = iso(period.start) < (start ?? '') ? start! : iso(period.start); const to = period.end >= today ? asOf : iso(period.end, true); return { from, to } }
    const from = periodStart(period, asOf, start)
    const earliest = new Date(Date.parse(asOf) - 365 * 86_400_000).toISOString()
    return { from: from && from < earliest ? earliest : from, to: asOf }
  }, [period, asOf, start, today])
  const span = range.from ? Date.parse(range.to) - Date.parse(range.from) : 0
  const prior = range.from && start && Date.parse(range.from) - span >= Date.parse(start) ? { from: new Date(Date.parse(range.from) - span).toISOString(), to: range.from } : null
  const [compareOn, setCompareOn] = useState(true)
  const compare = compareOn && !!prior

  const rpKey = (f: string | null, t: string) => (whole && f ? JSON.stringify(['rp', live.portfolioId, t, f, currency]) : null)
  const r = useRead(range.from && range.from < range.to ? rpKey(range.from, range.to) : null, () => readReportingPerformance(live.portfolioId, { from: range.from!, asOf: range.to, currency }))
  const rPrior = useRead(compare && prior ? rpKey(prior.from, prior.to) : null, () => readReportingPerformance(live.portfolioId, { from: prior!.from, asOf: prior!.to, currency }))
  // One asset: that asset's own performance, windowed to the period (value, return index and drawdown; no tracked series per point).
  const perf = !whole && scope?.performance.ok ? scope.performance.value : null
  // When the cutoff itself isn't eligible the backend withholds the drawdown series; it is then the backend's own
  // result through the latest eligible point of the same period.
  const lastEligible = [...(r.value?.history ?? [])].reverse().find((p) => p.eligible && p.twr != null)
  const through = whole && r.value && r.value.maximumDrawdown == null && lastEligible && lastEligible.asOf !== range.to ? lastEligible.asOf : null
  const rThrough = useRead(through ? rpKey(range.from, through) : null, () => readReportingPerformance(live.portfolioId, { from: range.from!, asOf: through!, currency }))
  const ddAt = new Map((rThrough.value?.history ?? []).map((p) => [p.asOf, p.eligible && p.drawdown != null ? num(p.drawdown) : null]))
  const pts: ReportPoint[] = whole ? reportPoints(r.value).map((p) => (p.dd == null && ddAt.has(p.t) ? { ...p, dd: ddAt.get(p.t)! } : p))
    : (perf?.history ?? []).filter((p) => !range.from || (p.asOf >= range.from && p.asOf <= range.to)).map((p) => ({ t: p.asOf, value: num(p.value), pnl: null, realized: null, fees: null, ret: p.returnIndex != null ? num(p.returnIndex)! - 1 : null, dd: p.drawdown?.value ?? null }))
  const calendarBounds = range.from ? { from: range.from, through: range.to } : undefined
  const months = monthsOf(pts, isCustom(period), 'month', calendarBounds)
  const calendarReturns = {
    month: months.map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
    year: monthsOf(pts, isCustom(period), 'year', calendarBounds).map(({ periodKey, value, from, through }) => ({ period: periodKey, value, from, through })),
  }
  const priorPts = compare && rPrior.value ? reportPoints(rPrior.value) : null
  const money = (n: number) => (whole ? reporting(n, currency) : native(String(n), asset!))
  const smoney = (n: number) => `${n > 0 ? '+' : ''}${money(n)}`
  const capital = r.value && r.value.flowCount === 0 && range.from === start ? num(r.value.openingValue) : null

  // Benchmarks follow the report's period and currency; the selection survives a change of period.
  const benchmark = useBenchmarks({ portfolioId: live.portfolioId, from: range.from, to: range.to, currency, whole,
    onRange: (f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t }), onWhole: () => setScopeChoice(live.portfolioId, ALL_ASSETS) })
  const netPnl = change(pts, 'pnl'), realized = change(pts, 'realized'), fees = change(pts, 'fees')
  const unrealized = netPnl != null && realized != null ? netPnl - realized : null
  const priorNet = priorPts ? change(priorPts, 'pnl') : null
  const label = isCustom(period) ? `${day(range.from, { month: 'short', day: 'numeric', year: 'numeric' })} – ${day(range.to, { month: 'short', day: 'numeric', year: 'numeric' })}` : `${day(range.from)} – ${day(range.to)}`

  const hasPeriod = !!range.from && Date.parse(range.from) < Date.parse(range.to)
  const sections = RAIL.filter((section) => hasPeriod || !['patterns', 'attribution', 'research'].includes(section.id)).map((section) =>
    section.id === 'performance' && (r.value || perf) ? { ...section, children: [
      { id: 'returns', label: 'Performance chart' },
      ...(pts.some((point) => (point.dd ?? 0) < 0) ? [{ id: 'drawdowns', label: 'Drawdowns' }] : []),
      { id: 'metrics', label: 'Performance statistics' },
    ] } : section)
  const stat = (k: string, cur: string, pri: string | null, d: { text: string; good: boolean } | null) => <tr key={k}><td>{k}</td><td className="r">{cur}</td>{compare && <><td className="r t3">{pri ?? '—'}</td><td className="r">{d ? <Delta tone={d.good ? 'gain' : 'loss'}>{d.text}</Delta> : <span className="t3">—</span>}</td></>}</tr>
  const pctv = (v: number | null) => (v == null ? 'Unavailable' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%`)
  const twrOf = (x: typeof r.value) => (x?.twr != null ? num(x.twr) : null), mddOf = (x: typeof r.value) => (x?.maximumDrawdown != null ? num(x.maximumDrawdown) : null)
  const pf = priorPts
  const statistics = (
    <div className="dt-wrap"><table className="dt cmp">
      <thead><tr><th scope="col">Metric</th><th scope="col" className="r">This period</th>{compare && <><th scope="col" className="r">Prior period</th><th scope="col" className="r">Change</th></>}</tr></thead>
      <tbody>
        {whole && twrOf(r.value) != null && stat('Time-weighted return', pctv(twrOf(r.value)), compare ? pctv(twrOf(rPrior.value)) : null, null)}
        {whole && mddOf(r.value) != null && stat('Maximum drawdown', pctv(mddOf(r.value)), compare ? pctv(mddOf(rPrior.value)) : null, null)}
        {netPnl != null && stat('Net P&L (after fees)', netPnl == null ? 'Unavailable' : smoney(netPnl), pf && change(pf, 'pnl') != null ? smoney(change(pf, 'pnl')!) : null, netPnl != null && priorNet != null ? { text: smoney(netPnl - priorNet), good: netPnl >= priorNet } : null)}
        {realized != null && stat('Realized P&L', realized == null ? 'Unavailable' : smoney(realized), pf && change(pf, 'realized') != null ? smoney(change(pf, 'realized')!) : null, realized != null && pf && change(pf, 'realized') != null ? { text: smoney(realized - change(pf, 'realized')!), good: realized >= change(pf, 'realized')! } : null)}
        {fees != null && stat('Realized costs', fees == null ? 'Unavailable' : money(fees), pf && change(pf, 'fees') != null ? money(change(pf, 'fees')!) : null, null)}
      </tbody>
    </table></div>)

  return (
    <div className="shell">
      <SectionRail title="Analytics" sections={sections} />
      <main>
        <PageHead caption={range.from ? label : undefined} title="Portfolio performance"
          actions={<>{control}<Button icon="compare" variant={compare ? undefined : 'ghost'} disabled={!prior || !whole} title={prior ? undefined : 'Your history doesn’t cover a full prior period'} onClick={() => setCompareOn((c) => !c)}>{!prior || !whole ? 'No prior period' : compare ? 'Comparing to prior' : 'Compare to prior'}</Button></>} />
        <LiveNotices live={live} scope={whole ? undefined : scope} />
        <div className="period-row"><PeriodControl value={period} onChange={setPeriod} bounds={{ start: first, end: today, available }} />
          {start && <span className="t3 history-from">{period === 'All' && range.from && range.from > start ? 'Older years are available in the calendar’s annual view.' : `History from ${day(start, { month: 'short', day: 'numeric', year: 'numeric' })}`}</span>}</div>
        {whole && netPnl != null && <p className="summary">
          Over this period you made <b className={netPnl >= 0 ? 'gain' : 'loss'}>{smoney(netPnl)}</b> net{compare && priorNet != null ? <>, <b>{smoney(netPnl - priorNet)}</b> vs. the prior period</> : ''}{realized != null && unrealized != null ? <>: <b>{smoney(realized)}</b> realized in the period, and <b>{smoney(unrealized)}</b> change in unrealized P&amp;L</> : ''}.
        </p>}

        <section className="anchor section-stack" id="performance" aria-label="Performance">
          {!range.from || range.from >= range.to ? <p className="summary">Portfolio and trading reports appear when there is activity across a period you can review.</p>
            : whole && r.loading ? <div className="card"><div className="card-b"><div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading performance" /></div></div>
            : whole && r.error ? <div className="card"><div className="card-b"><p className="unavailable" role="status">Performance unavailable. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p></div></div>
            : !whole && !perf ? <div className="card"><div className="card-b">{scope && <Unavailable r={scope.performance} what="Performance" />}</div></div>
            : <LivePerformanceReport rp={whole ? (r.value!.maximumDrawdown == null && rThrough.value?.maximumDrawdown != null ? { ...r.value!, maximumDrawdown: rThrough.value.maximumDrawdown } : r.value!) : { currency: asset!, twr: perf!.twr.value ? String(perf!.twr.value.value) : null, twrUnavailableReason: perf!.twr.reason, openingValue: perf!.opening.value, endingValue: perf!.ending.value, endingKnownSubtotal: null, endingEligible: true, endingReason: null, maximumDrawdown: perf!.maximumDrawdown.value ? String(perf!.maximumDrawdown.value.value) : null, native: [], history: [], flowCount: 1, episodes: [], trailing: perf!.trailing.map((t) => ({ windowDays: t.days, value: t.value == null ? null : String(t.value), coverage: t.coverage })), tracked: null }}
                pts={pts} priorPts={priorPts} compare={compare} money={money} smoney={smoney} capital={capital}
                custom={isCustom(period)} onRange={(f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t })} onReset={() => setPeriod(lastPreset.current)}
                onMonth={(m) => setPeriod({ start: `${m}-01` < first ? first : `${m}-01`, end: (() => { const e = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10); return e > today ? today : e })() })}
                months={months} statistics={statistics} benchmark={benchmark} />}
        </section>

        {range.from && Date.parse(range.from) < Date.parse(range.to) && <TradingStatisticsCard returns={calendarReturns} performanceReady={whole ? !r.loading : !!scope} historyFrom={period === 'All' ? start : null}
          sc={{ portfolioId: live.portfolioId, from: range.from, asOf: range.to, asset, currency, venue, revision: JSON.stringify([snapshot.financialRevision, snapshot.marketRevision]) }} />}

        <section className="anchor" aria-label="Portfolio composition">
          <AllAssetsComposition scopes={live.scopes.flatMap((sc) => (sc.exposure.ok ? [{ asset: sc.asset, exp: sc.exposure.value }] : []))} portfolioId={live.portfolioId} asOf={asOf} from={start} currency={currency} venue={venue} />
        </section>

        {range.from && Date.parse(range.from) < Date.parse(range.to) && <LiveAttribution portfolioId={live.portfolioId} pts={pts} asOf={range.to} from={range.from} currency={currency} asset={asset} venue={venue} smoney={smoney} initial={settings.defaultGrouping === 'platform' ? 'Platform' : 'Category'} />}
        {range.from && Date.parse(range.from) < Date.parse(range.to) && <TradeResearchCard portfolioId={live.portfolioId} asset={asset} venue={venue} currency={currency} asOf={range.to} from={range.from} />}
      </main>
    </div>
  )
}

