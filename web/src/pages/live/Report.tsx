/* The Fixture's Performance report for a backend portfolio: the four summary tiles, one main chart (Net P&L, Value or
   Return) with realized-by-month bars and a drawdown panel on the same date axis, monthly returns beside drawdown
   periods, trailing returns and period statistics. Every series is the backend's consolidated reporting performance
   (value, tracked results, time-weighted return index and drawdown per point). What is read from those series here is
   presentation only: differences of the backend's cumulative values between two of its own points (net P&L in the
   period, realized per month, the return between month ends of its index) and the start, trough and recovery of the
   backend's drawdown series. Nothing is estimated where a point is missing. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BenchmarkView } from './Benchmarks'
import { TimeChart, type TimeBar } from '../../components/TimeChart'
import { InfoTip } from '../../components/overlays'
import { Button, Chip, Tabs, cx } from '../../components/ui'
import { count } from '../../lib/text'
import { HELP } from '../../lib/help'
import { alignByElapsed, type TimePoint } from '../../lib/timescale'
import type { DirectionalStatistics, EpisodeStatistics, TradingRealized } from '../../data/live/episodes'
import type { ReportingPerformance, ReportingPoint } from '../../data/live/research'
import { day, instant, num, reasonText, carriedNote } from './common'

export interface ReportPoint { t: string; value: number | null; pnl: number | null; realized: number | null; fees: number | null; ret: number | null; dd: number | null }
const sub = (p: ReportingPoint['realized']) => (p.unavailablePositions ? null : num(p.knownSubtotal))
export function reportPoints(rp: ReportingPerformance | null): ReportPoint[] {
  return (rp?.history ?? []).map((p) => {
    const r = sub(p.realized), u = sub(p.unrealized), g = sub(p.grossRealized)
    return { t: p.asOf, value: num(p.completeValue), pnl: r == null || u == null ? null : r + u, realized: r, fees: r == null || g == null ? null : g - r,
      ret: p.eligible && p.twr != null ? num(p.twr) : null, dd: p.eligible && p.drawdown != null ? num(p.drawdown) : null }
  })
}
/** Change over the returned period requires measured opening and closing values. */
export function change(pts: ReportPoint[], key: 'pnl' | 'realized' | 'fees') {
  const opening = pts[0]?.[key], closing = pts.at(-1)?.[key]
  return pts.length > 1 && opening != null && closing != null ? closing - opening : null
}

export interface Episode { peak: string; trough: string; recovered: string | null; depth: number; days: number }
/** Episodes of the backend's drawdown series: from the last point at its peak, through its lowest point, to the first point back at the peak. */
export function episodesOf(pts: ReportPoint[]): Episode[] {
  const out: Episode[] = []
  let peak: string | null = null, cur: Episode | null = null
  let last: string | null = null
  for (const p of pts) {
    if (p.dd == null) {
      if (cur && last) out.push({ ...cur, days: Math.round((Date.parse(last) - Date.parse(cur.peak)) / 86_400_000) })
      cur = null
      peak = null
      continue
    }
    last = p.t
    if (p.dd >= 0) {
      if (cur) { cur.recovered = p.t; cur.days = Math.round((Date.parse(p.t) - Date.parse(cur.peak)) / 86_400_000); out.push(cur); cur = null }
      peak = p.t
    } else if (!cur) cur = { peak: peak ?? p.t, trough: p.t, recovered: null, depth: p.dd, days: 0 }
    else if (p.dd < cur.depth) { cur.depth = p.dd; cur.trough = p.t }
  }
  if (cur) { cur.days = Math.round((Date.parse(last!) - Date.parse(cur.peak)) / 86_400_000); out.push(cur) }
  return out.sort((a, b) => a.depth - b.depth)
}
export function normalizedReturn(open: number | null, close: number | null) {
  if (open === null || close === null || !Number.isFinite(open) || !Number.isFinite(close) || open <= -1 || close < -1) return null
  const value = (1 + close) / (1 + open) - 1
  return Number.isFinite(value) ? value : null
}

const calendarOffset = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
const weekStart = (date: string) => calendarOffset(date, -(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7)

/** Normalize the qualified backend TWR index between each pair of exact calendar boundaries. */
export function monthsOf(pts: ReportPoint[], custom = false, grouping: 'day' | 'week' | 'month' | 'year' = 'month', bounds?: { from: string; through: string }) {
  const buckets = new Map<string, { first: ReportPoint; end: ReportPoint }>()
  for (const point of pts) {
    const date = point.t.slice(0, 10)
    const key = grouping === 'week' ? weekStart(date) : date.slice(0, grouping === 'day' ? 10 : grouping === 'month' ? 7 : 4)
    const existing = buckets.get(key)
    if (existing) existing.end = point
    else buckets.set(key, { first: point, end: point })
  }
  let previous: ReportPoint | null = null
  return [...buckets].map(([periodKey, { first, end }], i) => {
    const before = previous ?? first
    previous = end
    const firstDay = grouping === 'year' ? periodKey + '-01-01' : grouping === 'month' ? periodKey + '-01' : periodKey
    const last = grouping === 'year' ? periodKey + '-12-31' : grouping === 'month'
      ? new Date(Date.UTC(+periodKey.slice(0, 4), +periodKey.slice(5, 7), 0)).toISOString().slice(0, 10)
      : grouping === 'week' ? calendarOffset(firstDay, 6) : firstDay
    const naturalOpen = firstDay + 'T00:00:00.000Z'
    const previousClose = new Date(Date.parse(naturalOpen) - 1).toISOString()
    const calendarEnd = last + 'T23:59:59.999Z'
    const expectedOpen = bounds && bounds.from > previousClose ? bounds.from : previousClose
    const expectedClose = bounds && bounds.through < calendarEnd ? bounds.through : calendarEnd
    const startMatches = before.t === expectedOpen || (expectedOpen === previousClose && before.t === naturalOpen)
    const value = end.t !== before.t && (!bounds || (startMatches && end.t === expectedClose))
      ? normalizedReturn(before.ret, end.ret) : null
    const boundary = end.t.slice(0, 10) < last
    const openingIsClipped = i === 0 && before.t !== naturalOpen
    const period = openingIsClipped || (boundary && custom) ? 'Selected dates' : boundary ? grouping === 'year' ? 'YTD' : 'MTD' : null
    const realized = before.realized == null || end.realized == null ? null : end.realized - before.realized
    return { month: periodKey, periodKey, from: before.t, value, realized, period, through: end.t }
  })
}

const spct = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(d)}%`
const short = (t: string) => day(t, { month: 'short', day: 'numeric', year: 'numeric' })
type View = 'Net P&L' | 'Realized P&L' | 'Value' | 'Return'

/** A headline amount whose currency is a code (USDC) rather than a symbol: the code is set small so the figure fits. */
const tileAmount = (text: string) => { const m = /^(.*\S) ([A-Z]{3,5})$/.exec(text); return m ? <>{m[1]}<small> {m[2]}</small></> : text }

export function LivePerformanceReport({ rp, pts, cutoff, priorTrading, compare, money, smoney, capital, onRange, custom, onReset, onMonth, benchmark, trading, direction, tradingRealized, tradingLoading, performanceLoading, earlierDrawdown }: {
  rp: ReportingPerformance | null; pts: ReportPoint[]; cutoff: string; priorTrading?: TradingRealized | null; compare: boolean
  money: (n: number) => string; smoney: (n: number) => string; capital: number | null
  custom: boolean; onRange: (from: string, to: string) => void; onReset: () => void
  onMonth?: (m: string) => void; earlierDrawdown?: { value: string; through: string } | null; trading?: EpisodeStatistics | null; direction?: DirectionalStatistics | null; tradingRealized?: TradingRealized | null
  /** The period's trading results are still being computed: their tiles show a loading state, never a gap. */
  tradingLoading?: boolean
  /** The period's performance read is still loading: its return tile shows a loading state, never a gap. */
  performanceLoading?: boolean
  /** Benchmark selection and comparison (whole portfolio only); its series join the Return view. */
  benchmark?: BenchmarkView | null
}) {
  const [chosenView, setView] = useState<View | null>(benchmark?.selected ? 'Return' : null)
  const hasReturn = pts.some((p) => p.ret != null), hasValue = pts.some((p) => p.value != null)
  const views = (['Realized P&L', 'Net P&L', 'Value', 'Return'] as View[]).filter((option) => option === 'Net P&L' ? true : option === 'Realized P&L' ? tradingRealized?.amount != null : option === 'Value' ? hasValue : hasReturn)
  const view: View = chosenView && views.includes(chosenView) ? chosenView : tradingRealized?.net != null ? 'Net P&L' : views.find((option) => option !== 'Net P&L') ?? 'Net P&L'
  const [hover, setHover] = useState<string | null>(null)
  // Adding a benchmark opens the Return view, where the comparison is drawn on one normalized scale.
  const benchCount = useRef(benchmark?.selected ?? 0)
  useEffect(() => { const n = benchmark?.selected ?? 0; if (n > benchCount.current) setView('Return'); benchCount.current = n }, [benchmark?.selected])
  const pnl: TimePoint[] = (tradingRealized?.netPoints ?? []).map(({ at, amount }) => ({ t: at, v: num(amount) }))
  const realizedPoints: TimePoint[] = (tradingRealized?.points ?? []).map(({ at, amount }) => ({ t: at, v: num(amount) }))
  const value: TimePoint[] = pts.map((p) => ({ t: p.t, v: p.value }))
  const reportRet: TimePoint[] = pts.map((p) => ({ t: p.t, v: p.ret != null && Number.isFinite(p.ret) && p.ret >= -1 ? p.ret : null }))
  // With a benchmark compared, the Return view draws the comparison's own portfolio series (same interval, schedule,
  // normalization, currency and snapshot as the benchmarks and their table) instead of the report's.
  const compared = view === 'Return' && benchmark?.portfolio ? benchmark.portfolio : null
  const ret: TimePoint[] = compared ?? reportRet
  const dd: TimePoint[] = pts.map((p) => ({ t: p.t, v: p.dd }))
  const netPnl = num(tradingRealized?.net), realized = num(tradingRealized?.amount), priorNet = num(priorTrading?.net)
  const tradingPending = !!tradingLoading && !tradingRealized
  const pendingTile = (label: string) => <div className="hl-tile neutral" aria-busy="true"><div className="l">{label}</div><div className="skeleton" style={{ height: 'var(--space-8)' }} aria-label={`Loading ${label}`} /></div>
  const priorPoints = (priorTrading?.netPoints ?? []).map(({ at, amount }) => ({ t: at, v: num(amount) }))
  const priorLine = compare && view === 'Net P&L' && priorPoints.length > 1 && pnl.length > 1
    ? alignByElapsed(priorPoints, priorPoints[0].t, pnl[0].t) : null
  const episodes = useMemo(() => episodesOf(pts), [pts])
  const bars: TimeBar[] = view === 'Net P&L' || view === 'Realized P&L' ? (tradingRealized?.months ?? []).flatMap(({ month, amount }) => {
    const value = num(amount)
    if (value == null || value === 0) return []
    return [{
      from: `${month}-01`, to: new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10), v: value,
      color: value >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)', label: `${day(`${month}-01T00:00:00Z`, { month: 'long', year: 'numeric' })}: ${smoney(value)} realized${onMonth ? '. Analyze this month' : ''}`,
      onClick: onMonth ? () => onMonth(month) : undefined,
    }]
  }) : []
  const twr = rp?.twr != null ? num(rp?.twr) : null
  const lastRet = pts.findLast((p) => p.ret != null)
  const twrShown = twr ?? (lastRet && lastRet.t !== pts.at(-1)?.t ? lastRet.ret : null)
  const mdd = num(rp?.maximumDrawdown ?? earlierDrawdown?.value)
  const worst = episodes[0]
  const at = (series: TimePoint[], t: string) => series.find((p) => p.t === t)?.v ?? null
  const readout = (t: string) => {
    const r = at(ret, t), d = at(dd, t), v = at(value, t), n = at(pnl, t)
    return (<><div className="t3">{instant(t)}</div>
      <dl className="tip-kv">
        <dt>Value</dt><dd>{v == null ? 'Unavailable' : money(v)}</dd>
        <dt>Net P&amp;L in period</dt><dd>{n == null ? 'Unavailable' : smoney(n)}</dd>
        {view === 'Realized P&L' && <><dt>Realized P&amp;L</dt><dd>{at(realizedPoints, t) == null ? '—' : smoney(at(realizedPoints, t)!)}</dd></>}
        <dt>{compared ? 'Return (comparison)' : 'Return'}</dt><dd>{r == null ? (compared ? 'Not compared' : 'Unavailable') : spct(r, 2)}</dd>
        <dt>Drawdown</dt><dd>{d == null ? 'Unavailable' : spct(d, 2)}</dd>
      </dl>{view === 'Net P&L' && (() => { const point = tradingRealized?.netPoints.find((row) => row.at === t); return point ? carriedNote(point) : null })()}
      {view === 'Return' && benchmark ? benchmark.readout(t) : null}</>)
  }
  const pctFmt = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(Math.abs(v) < 0.01 ? 2 : 0)}%`
  const main = view === 'Realized P&L'
    ? { series: [{ id: 'realized', label: tradingRealized?.missing ? 'Known realized P&L' : 'Cumulative realized P&L', color: 'var(--color-text-primary)', points: realizedPoints, step: true }], yFmt: smoney, zero: true }
    : view === 'Value'
    ? { series: [{ id: 'value', label: 'Portfolio value', color: 'var(--color-gain-fg)', points: value, area: 0.12 }, ...(capital != null ? [{ id: 'cap', label: 'Starting capital', color: 'var(--color-text-tertiary)', points: pts.map((p) => ({ t: p.t, v: capital })), dash: '4 4', step: true, width: 1.4 }] : [])], yFmt: (v: number) => money(v), zero: false }
    : view === 'Net P&L'
      ? { series: [{ id: 'pnl', label: 'Net P&L', color: 'var(--color-text-primary)', points: pnl }, ...(priorLine ? [{ id: 'prior', label: 'Prior period, aligned by elapsed time', color: 'var(--color-text-tertiary)', points: priorLine, dash: '4 4', width: 1.3 }] : [])], yFmt: (v: number) => smoney(v), zero: true }
      : { series: [{ id: 'ret', label: benchmark?.series.length ? 'Portfolio time-weighted return' : 'Time-weighted return', color: 'var(--color-text-primary)', points: ret, width: benchmark?.series.length ? 2.4 : undefined }, ...(benchmark?.series ?? [])], yFmt: pctFmt, zero: true }
  const domain = view === 'Realized P&L' ? realizedPoints : view === 'Net P&L' ? pnl : pts
  const start = domain[0]?.t, end = domain.at(-1)?.t
  const outcomes = direction ?? trading
  const streaks = outcomes?.streaks
  return (
    <div className="card perf-report" id="performance-report">
      <div className="perf-summary perf-summary-live hl hl-5" id="highlights">
        {tradingPending ? pendingTile('Net P&L') : <div className={cx('hl-tile', netPnl == null ? 'neutral' : netPnl >= 0 ? 'good' : 'bad')}>
          <div className="l">Net P&amp;L</div><div className={cx('v', netPnl == null ? 't3' : netPnl >= 0 ? 'gain' : 'loss')}>{netPnl == null ? '—' : tileAmount(smoney(netPnl))}</div>
          <div className="f">{netPnl == null ? 'Needs opening and closing results' : compare && priorNet != null ? `${smoney(netPnl - priorNet)} vs. prior` : tradingRealized?.valuationEvidenceMode === 'retrospective' ? 'After fees, using historical prices' : 'After fees'}</div>
        </div>}
        {performanceLoading && !rp ? pendingTile('Time-weighted return') : <div className="hl-tile neutral">
          <div className="l">Time-weighted return</div><div className={cx('v', twrShown == null ? 't3' : twrShown > 0 ? 'gain' : twrShown < 0 ? 'loss' : null)}>{twrShown == null ? '—' : spct(twrShown, 2)}</div>
          <div className="f">{twr != null ? 'Deposits and withdrawals excluded' : twrShown != null && lastRet ? `Through ${short(lastRet.t)}` : reasonText(rp?.twrUnavailableReason ?? null)}</div>
        </div>}
        {mdd != null && <div className={cx('hl-tile', (mdd ?? 0) < 0 ? 'bad' : 'neutral')}><div className="l">Maximum drawdown</div><div className={cx('v', (mdd ?? 0) < 0 && 'loss', mdd == null && 't3')}>{mdd == null ? 'Unavailable' : spct(mdd, 2)}</div><div className="f">{earlierDrawdown && rp?.maximumDrawdown == null ? `Through ${short(earlierDrawdown.through)}` : worst ? `${short(worst.peak)} to ${short(worst.trough)}, ${worst.recovered ? `recovered ${short(worst.recovered)}` : 'not yet recovered'}` : mdd == null ? 'The return index doesn’t cover the period' : 'No fall below an earlier peak'}</div></div>}
        {tradingPending ? pendingTile('Realized P&L') : <div className="hl-tile neutral"><div className="l">Realized P&amp;L</div>
          <div className={cx('v', realized == null ? 't3' : realized > 0 ? 'gain' : realized < 0 ? 'loss' : undefined)}>{realized == null ? '—' : tileAmount(smoney(realized))}</div>
          <div className="f">{realized == null ? 'No measured result' : tradingRealized?.missing ? 'Some amounts need more evidence' : 'After fees'}</div>
        </div>}
        {tradingRealized?.unrealized != null && <div className="hl-tile neutral"><div className="l">Unrealized P&amp;L</div>
          <div className={cx('v', num(tradingRealized.unrealized)! < 0 ? 'loss' : num(tradingRealized.unrealized)! > 0 ? 'gain' : undefined)}>{tileAmount(smoney(num(tradingRealized.unrealized)!))}</div>
          <div className="f">Open positions on {short(cutoff)}</div>
        </div>}

      </div>

      <div className="perf-sec" id="returns">
        <div className="perf-bar">
          {views.length > 0 && <Tabs label="Performance chart" options={views} value={view} onChange={setView} />}
          <span className="row perf-range">{custom ? <><Chip tone="accent">Selected range</Chip><Button size="sm" variant="ghost" onClick={onReset}>Reset range</Button></> : <small className="t3">Drag across the chart to analyze a range</small>}<InfoTip label="About the return measure" text={HELP.twr} /></span>
        </div>
        {benchmark && view === 'Return' && hasReturn && <div className="perf-bench">{benchmark.control}</div>}
        {start && end && start !== end && views.length > 0 ? <TimeChart label={`${main.series[0].label}, ${short(start)} to ${short(end)}`} series={main.series} bars={bars} includeZero={main.zero}
          domain={[start, end]} yFmt={main.yFmt} hover={hover} onHover={setHover} onSelect={onRange} readout={readout} h={280} />
          : <p className="t3">{view === 'Net P&L' ? 'Net P&L needs market prices and cost basis at both ends of the period.' : 'Trading and valuation history will appear here when available.'}</p>}
        {rp?.history.some((p) => p.marketQuality?.carried || p.marketQuality?.lastObserved) && <p className="t3">
          Some valuations use earlier market prices.
        </p>}
        {start && end && dd.some((p) => p.v != null) && <div className="perf-dd">
          <div className="perf-sub">Drawdown from prior peak <small className="t3">time-weighted</small></div>
          {start && end && dd.some((p) => p.v != null) ? <TimeChart label="Drawdown from prior peak" series={[{ id: 'dd', label: 'Drawdown', color: 'var(--color-loss-fg)', points: dd, area: 0.15 }]}
            domain={[start, end]} yFmt={pctFmt} hover={hover} onHover={setHover} onSelect={onRange} h={96} />
            : <p className="unavailable">The return index doesn’t cover this period.</p>}
        </div>}
        {views.length > 0 && <div className="perf-legend t3">
          {main.series.map((x) => <span key={x.id}><i style={{ background: x.color }} />{x.label}</span>)}
          {bars.length > 0 && <span><i className="sq" style={{ background: 'var(--color-gain-fg)' }} />Realized by month{onMonth ? ' (select to analyze the month)' : ''}</span>}
        </div>}
        {benchmark && view === 'Return' ? benchmark.details : null}
      </div>
      {trading && <div className="perf-sec">
        <dl className="perf-trading" aria-label="Trading highlights">
          <div><dt>Closed positions</dt><dd>{trading.closed}</dd></div>
          <div><dt>Position win rate</dt><dd>{outcomes?.winRate == null ? '—' : new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 }).format(Number(outcomes.winRate))}</dd></div>
          <div><dt>Profit factor</dt><dd>{num(trading.profitFactor)?.toFixed(2) ?? '—'}</dd></div>
          <div><dt>Average win/loss ratio</dt><dd>{num(trading.averageWinLossRatio)?.toFixed(2) ?? '—'}</dd></div>
          <div><dt>Longest win streak</dt><dd>{streaks?.longestWin ?? '—'}</dd></div>
          <div><dt>Longest loss streak</dt><dd>{streaks?.longestLoss ?? '—'}</dd></div>
          <div><dt>Current streak</dt><dd>{!streaks?.current ? '—' : streaks.current.outcome === 'win'
            ? count(streaks.current.count, 'win') : count(streaks.current.count, 'loss', 'losses')}</dd></div>
        </dl>
      </div>}

    </div>
  )
}

export function PerformanceDetails({ rp, pts, onRange, statistics }: {
  rp: ReportingPerformance; pts: ReportPoint[]; onRange: (from: string, to: string) => void; statistics: ReactNode
}) {
  const episodes = useMemo(() => episodesOf(pts), [pts])
  // Trailing windows: the backend's at the cutoff, else at the latest eligible point (labelled).
  const eligibleEnd = [...rp.history].reverse().find((p) => p.eligible && p.rolling.some((r) => r.value != null))
  const windowName = (days: number) => (days === 365 ? '1Y' : days === 182 ? '6M' : `${days}D`)
  const atCutoff = rp.trailing.some((t) => t.value != null)
  const openingByWindow = new Map(rp.history.at(-1)?.rolling.map((window) => [window.windowDays, window.from]))
  const trailing = (atCutoff ? rp.trailing.map((window) => ({ ...window, from: openingByWindow.get(window.windowDays) ?? null })) : eligibleEnd?.rolling ?? [])
    .flatMap((window) => {
      const value = num(window.value)
      return value == null ? [] : [{ days: window.windowDays, from: window.from, value }]
    })
  return (
    <div className="card perf-report">
      {(episodes.length > 0 || trailing.length > 0) && <section className="perf-sec perf-stats" id="return-history">
      <div className={cx(episodes.length > 0 && trailing.length > 0 && 'perf-split')}>
        {episodes.length > 0 && <div id="drawdowns">
          <h4 className="perf-h">Drawdown periods</h4>
          <div className="dt-wrap"><table className="dt compact"><thead><tr><th scope="col">Peak</th><th scope="col">Trough</th><th scope="col">Recovered</th><th scope="col" className="r">Depth</th><th scope="col" className="r">Days</th></tr></thead>
              <tbody>{episodes.slice(0, 5).map((e) => (
                <tr key={e.peak} className="clickable" tabIndex={0} aria-label={`Drawdown from ${short(e.peak)}: ${spct(e.depth, 2)}. Analyze this period`}
                  onClick={() => onRange(e.peak.slice(0, 10), (e.recovered ?? e.trough).slice(0, 10))} onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); onRange(e.peak.slice(0, 10), (e.recovered ?? e.trough).slice(0, 10)) } }}>
                  <td>{short(e.peak)}</td><td>{short(e.trough)}</td><td>{e.recovered ? short(e.recovered) : <span className="stale">Not yet</span>}</td>
                  <td className="r loss">{spct(e.depth, 2)}</td><td className="r t2">{e.days}</td></tr>))}</tbody></table></div>
        </div>}

      {trailing.length > 0 && <div className="perf-minor" id="trailing">
        <h4 className="perf-h">Trailing returns <small className="t3">time-weighted{!atCutoff && eligibleEnd ? `, through ${short(eligibleEnd.asOf)}` : ''}</small> <InfoTip text="Time-weighted return over each window ending at the cutoff (or, when the cutoff isn’t eligible, at the latest eligible point). Not annualized. A window without an exact eligible starting point is unavailable." /></h4>
        <div className="dt-wrap"><table className="dt compact" aria-label="Trailing returns"><thead><tr><th scope="col">Window</th><th scope="col">From</th><th scope="col" className="r">Return</th></tr></thead>
          <tbody>{trailing.map((t) => <tr key={t.days}><td>{windowName(t.days)}</td><td className="t2">{t.from ? short(t.from) : '—'}</td><td className={cx('r', t.value >= 0 ? 'gain' : 'loss')}>{spct(t.value, 2)}</td></tr>)}</tbody></table></div>
      </div>}
      </div>
      </section>}

      <section className="perf-sec perf-stats anchor" id="metrics">
        <h4 className="perf-h">Performance statistics</h4>
        {statistics}
      </section>
    </div>
  )
}
