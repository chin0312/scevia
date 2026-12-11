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
import { count } from '../../lib/text'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { readReportingPerformance, readResolved, readTradeResearch } from '../../data/live/research'
import { TradeResearchCard } from './TradeResearch'
import { RealizedCalendarCard, TradingStatisticsCard } from './Episodes'
import { AllAssetsComposition } from './Composition'
import { periodCovered, periodStart } from './Consolidated'
import { LiveAttribution } from './Attribution'
import { LivePerformanceReport, change, reportPoints, type ReportPoint } from './Report'
import { useBenchmarks } from './Benchmarks'
import { ALL_ASSETS, LiveNotices, Unavailable, day, native, num, reporting, setScopeChoice, useLive, useRead, useScope } from './common'

const RAIL: RailSection[] = [
  { id: 'performance', label: 'Performance', icon: 'trend', children: [{ id: 'highlights', label: 'Summary' }, { id: 'returns', label: 'P&L, value and return' }, { id: 'drawdowns', label: 'Monthly and drawdowns' }, { id: 'metrics', label: 'Statistics' }] },
  { id: 'composition', label: 'Portfolio composition', icon: 'grid' },
  { id: 'attribution', label: 'Attribution', icon: 'bars' },
  { id: 'patterns', label: 'Trading', icon: 'spark', children: [{ id: 'trading-stats', label: 'Statistics' }, { id: 'pnl-calendar', label: 'Daily realized P&L' }, { id: 'research', label: 'Research' }] },
]
const iso = (d: string, end = false) => `${d}T${end ? '23:59:59.999' : '00:00:00.000'}Z`

export default function LiveAnalytics() {
  useHashScroll()
  const live = useLive()
  const { snapshot } = useActiveWorkspace()
  const { settings } = useSettings()
  const { whole, venue, sel, scope, control } = useScope(live)
  const { currency } = useReporting()
  const asset = whole ? null : scope!.asset
  const asOf = live.valuation.asOf
  const start = snapshot.historyStart
  const today = asOf.slice(0, 10), first = start ? start.slice(0, 10) : today

  // Period: a preset or a custom range (whole UTC days), always inside the portfolio's history and at most a year.
  const [chosen, setPeriod] = useState<PeriodValue>(settings.defaultPeriod)
  const available = (p: Period) => periodCovered(p, asOf, start)
  const period: PeriodValue = typeof chosen === 'string' && !available(chosen) ? 'All' : chosen
  const lastPreset = useRef<Period>('All')
  if (typeof period === 'string') lastPreset.current = period
  const range = useMemo(() => {
    if (isCustom(period)) { const from = iso(period.start) < (start ?? '') ? start! : iso(period.start); const to = period.end >= today ? asOf : iso(period.end, true); return { from, to } }
    return { from: periodStart(period, asOf, start), to: asOf }
  }, [period, asOf, start, today])
  const span = range.from ? Date.parse(range.to) - Date.parse(range.from) : 0
  const prior = range.from && start && Date.parse(range.from) - span >= Date.parse(start) ? { from: new Date(Date.parse(range.from) - span).toISOString(), to: range.from } : null
  const [compareOn, setCompareOn] = useState(true)
  const compare = compareOn && !!prior

  const rpKey = (f: string | null, t: string) => (whole && f ? JSON.stringify(['rp', live.portfolioId, t, f, currency]) : null)
  const r = useRead(rpKey(range.from, range.to), () => readReportingPerformance(live.portfolioId, { from: range.from!, asOf: range.to, currency }))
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
  const priorPts = compare && rPrior.value ? reportPoints(rPrior.value) : null
  const money = (n: number) => (whole ? reporting(n, currency) : native(String(n), asset!))
  const smoney = (n: number) => `${n > 0 ? '+' : ''}${money(n)}`
  const capital = r.value && r.value.flowCount === 0 && range.from === start ? num(r.value.openingValue) : null

  const resolved = useRead(range.from ? JSON.stringify(['resolved', live.portfolioId, asset, venue, range.to, range.from]) : null, () => readResolved(live.portfolioId, { asset, ...sel, asOf: range.to, from: range.from! }))
  const resolvedPrior = useRead(compare && prior ? JSON.stringify(['resolved', live.portfolioId, asset, venue, prior.to, prior.from]) : null, () => readResolved(live.portfolioId, { asset, ...sel, asOf: prior!.to, from: prior!.from }))
  const winRate = (x: typeof resolved.value) => (x ? (x.winRate == null ? 'No data' : `${Math.round(x.winRate * 100)}%`) : '—')
  const tq = { asset, currency: asset ? null : currency, ...sel, asOf: range.to, from: range.from ?? asOf, groupBy: 'category' as const, offset: 0, limit: 1 }
  const byCategory = useRead(range.from ? JSON.stringify(['attr', live.portfolioId, tq]) : null, () => readTradeResearch(live.portfolioId, tq))
  const tqPrior = { ...tq, asOf: prior?.to ?? asOf, from: prior?.from ?? asOf }
  const exitsPrior = useRead(compare && prior ? JSON.stringify(['attr', live.portfolioId, tqPrior]) : null, () => readTradeResearch(live.portfolioId, tqPrior))

  // Benchmarks follow the report's period and currency; the selection survives a change of period.
  const benchmark = useBenchmarks({ portfolioId: live.portfolioId, from: range.from, to: range.to, currency, whole,
    onRange: (f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t }), onWhole: () => setScopeChoice(live.portfolioId, ALL_ASSETS) })
  const netPnl = change(pts, 'pnl'), realized = change(pts, 'realized'), fees = change(pts, 'fees')
  const unrealized = netPnl != null && realized != null ? netPnl - realized : null
  const priorNet = priorPts ? change(priorPts, 'pnl') : null
  const groups = (byCategory.value?.groups ?? []).map((g) => ({ key: g.id ?? 'Uncategorized', net: num(g.knownNetRealized) })).filter((g) => g.net != null) as { key: string; net: number }[]
  const top = [...groups].sort((a, b) => b.net - a.net)[0], worst = [...groups].sort((a, b) => a.net - b.net)[0]
  const gains = groups.filter((g) => g.net > 0).reduce((a, g) => a + g.net, 0)
  const label = isCustom(period) ? `${day(range.from, { month: 'short', day: 'numeric', year: 'numeric' })} – ${day(range.to, { month: 'short', day: 'numeric', year: 'numeric' })}` : `${day(range.from)} – ${day(range.to)}`

  const stat = (k: string, cur: string, pri: string | null, d: { text: string; good: boolean } | null) => <tr key={k}><td>{k}</td><td className="r">{cur}</td>{compare && <><td className="r t3">{pri ?? '—'}</td><td className="r">{d ? <Delta tone={d.good ? 'gain' : 'loss'}>{d.text}</Delta> : <span className="t3">—</span>}</td></>}</tr>
  const pctv = (v: number | null) => (v == null ? 'Unavailable' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%`)
  const twrOf = (x: typeof r.value) => (x?.twr != null ? num(x.twr) : null), mddOf = (x: typeof r.value) => (x?.maximumDrawdown != null ? num(x.maximumDrawdown) : null)
  const pf = priorPts
  const statistics = (
    <div className="dt-wrap"><table className="dt cmp">
      <thead><tr><th scope="col">Metric</th><th scope="col" className="r">This period</th>{compare && <><th scope="col" className="r">Prior period</th><th scope="col" className="r">Change</th></>}</tr></thead>
      <tbody>
        {whole && stat('Time-weighted return', pctv(twrOf(r.value)), compare ? pctv(twrOf(rPrior.value)) : null, null)}
        {whole && stat('Maximum drawdown', pctv(mddOf(r.value)), compare ? pctv(mddOf(rPrior.value)) : null, null)}
        {stat('Net P&L (after fees)', netPnl == null ? 'Unavailable' : smoney(netPnl), pf && change(pf, 'pnl') != null ? smoney(change(pf, 'pnl')!) : null, netPnl != null && priorNet != null ? { text: smoney(netPnl - priorNet), good: netPnl >= priorNet } : null)}
        {stat('Realized P&L (closed positions)', realized == null ? 'Unavailable' : smoney(realized), pf && change(pf, 'realized') != null ? smoney(change(pf, 'realized')!) : null, realized != null && pf && change(pf, 'realized') != null ? { text: smoney(realized - change(pf, 'realized')!), good: realized >= change(pf, 'realized')! } : null)}
        {stat('Fees on closed positions', fees == null ? 'Unavailable' : money(fees), pf && change(pf, 'fees') != null ? money(change(pf, 'fees')!) : null, null)}
        {stat('Exits', byCategory.value ? String(byCategory.value.sampleCount) : '—', exitsPrior.value ? String(exitsPrior.value.sampleCount) : null, null)}
        {stat('Resolved win rate', resolved.value ? `${winRate(resolved.value)}${resolved.value.eligibleCount ? ` (${count(resolved.value.eligibleCount, 'resolved position')})` : ''}` : '—', resolvedPrior.value ? winRate(resolvedPrior.value) : null, null)}
      </tbody>
    </table></div>)

  return (
    <div className="shell">
      <SectionRail title="Analytics" sections={RAIL} />
      <main>
        <PageHead caption={label} title="Portfolio performance"
          actions={<>{control}<Button icon="compare" variant={compare ? undefined : 'ghost'} disabled={!prior || !whole} title={prior ? undefined : 'Your history doesn’t cover a full prior period'} onClick={() => setCompareOn((c) => !c)}>{!prior || !whole ? 'No prior period' : compare ? 'Comparing to prior' : 'Compare to prior'}</Button></>} />
        <LiveNotices live={live} scope={whole ? undefined : scope} />
        <div className="period-row"><PeriodControl value={period} onChange={setPeriod} bounds={{ start: first, end: today, available }} />
          <span className="t3 history-from">History from {day(start, { month: 'short', day: 'numeric', year: 'numeric' })}</span></div>
        {whole && netPnl != null && <p className="summary">
          Over this period you made <b className={netPnl >= 0 ? 'gain' : 'loss'}>{smoney(netPnl)}</b> net{compare && priorNet != null ? <>, <b>{smoney(netPnl - priorNet)}</b> vs. the prior period</> : ''}{realized != null && unrealized != null ? <>: <b>{smoney(realized)}</b> realized{byCategory.value ? ` on ${count(byCategory.value.sampleCount, 'exit')}` : ''} in the period, and <b>{smoney(unrealized)}</b> change in unrealized P&amp;L</> : ''}.
          {top && top.net > 0 && <> <a href="#attribution">{top.key}</a> made {gains > 0 ? `${Math.round((top.net / gains) * 100)}%` : '—'} of realized gains.</>}
          {worst && worst.net < 0 && <> The weakest group was <a href="#attribution">{worst.key}</a> ({smoney(worst.net)}).</>}
        </p>}

        <section className="anchor section-stack" id="performance" aria-label="Performance">
          {whole && r.loading ? <div className="card"><div className="card-b"><div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading performance" /></div></div>
            : whole && r.error ? <div className="card"><div className="card-b"><p className="unavailable" role="status">Performance unavailable. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p></div></div>
            : !whole && !perf ? <div className="card"><div className="card-b">{scope && <Unavailable r={scope.performance} what="Performance" />}</div></div>
            : <LivePerformanceReport rp={whole ? (r.value!.maximumDrawdown == null && rThrough.value?.maximumDrawdown != null ? { ...r.value!, maximumDrawdown: rThrough.value.maximumDrawdown } : r.value!) : { currency: asset!, twr: perf!.twr.value ? String(perf!.twr.value.value) : null, twrUnavailableReason: perf!.twr.reason, openingValue: perf!.opening.value, endingValue: perf!.ending.value, endingKnownSubtotal: null, endingEligible: true, endingReason: null, maximumDrawdown: perf!.maximumDrawdown.value ? String(perf!.maximumDrawdown.value.value) : null, native: [], history: [], flowCount: 1, episodes: [], trailing: perf!.trailing.map((t) => ({ windowDays: t.days, value: t.value == null ? null : String(t.value), coverage: t.coverage })), tracked: null }}
                pts={pts} priorPts={priorPts} compare={compare} money={money} smoney={smoney} capital={capital}
                winRate={{ value: resolved.value ? winRate(resolved.value) : resolved.loading ? '…' : 'Unavailable', foot: resolved.value ? `${count(resolved.value.eligibleCount, 'resolved position')}${resolved.value.eligibleCount < 30 ? '. Limited sample size' : ''}` : '' }}
                custom={isCustom(period)} onRange={(f, t) => setPeriod({ start: f < first ? first : f, end: t > today ? today : t })} onReset={() => setPeriod(lastPreset.current)}
                onMonth={(m) => setPeriod({ start: `${m}-01` < first ? first : `${m}-01`, end: (() => { const e = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10); return e > today ? today : e })() })}
                statistics={statistics} benchmark={benchmark} />}
        </section>

        <section className="anchor" aria-label="Portfolio composition">
          <AllAssetsComposition scopes={live.scopes.flatMap((sc) => (sc.exposure.ok ? [{ asset: sc.asset, exp: sc.exposure.value }] : []))} portfolioId={live.portfolioId} asOf={asOf} from={start} currency={currency} venue={venue} />
        </section>

        {range.from && <LiveAttribution portfolioId={live.portfolioId} pts={pts} asOf={range.to} from={range.from} currency={currency} asset={asset} venue={venue} smoney={smoney} initial={settings.defaultGrouping === 'platform' ? 'Platform' : 'Category'} />}
        <section className="anchor section-stack" id="patterns" aria-label="Trading research">
          {(range.from ?? start) && <TradingStatisticsCard sc={{ portfolioId: live.portfolioId, from: range.from ?? start!, asOf: range.to, asset, currency, venue }} />}
          <RealizedCalendarCard sc={{ portfolioId: live.portfolioId, from: range.from ?? start ?? asOf, asOf: range.to, asset, currency, venue }} first={start} />
          <TradeResearchCard portfolioId={live.portfolioId} asset={asset} venue={venue} currency={currency} asOf={range.to} from={range.from} />
        </section>
      </main>
    </div>
  )
}

