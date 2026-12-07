/* The Performance report: one research area instead of separate Highlights, P&L, Returns, Monthly and Comparison cards.
   A compact summary, one main chart (value, net P&L or return) and a drawdown panel on the same date axis with
   synchronized inspection, then monthly returns, drawdown episodes and period statistics. Dragging across a chart, or
   picking a month or an episode, sets the page's period, so every figure on the page is recalculated for that range;
   nothing is only highlighted. All series come from one read model (`series`, `performanceFromSeries`). */
import { useMemo, useState, type ReactNode } from 'react'
import { TimeChart, type TimeBar, type TimeMarker } from '../../components/TimeChart'
import { InfoTip } from '../../components/overlays'
import { Button, Chip, Tabs, cx } from '../../components/ui'
import { drawdownEpisodes, rollingReturns, rollingStats, trailingReturns, type PerformanceReadModel } from '../../lib/analytics'
import { addDays, fmtDate, type PeriodStats, type SeriesPoint } from '../../lib/finance'
import { fmt, kfmt, pct, sfmt } from '../../lib/format'
import { HELP } from '../../lib/help'
import { count } from '../../lib/text'
import { alignByElapsed, fmtInstant, type TimePoint } from '../../lib/timescale'
import { MetricValue } from './sections'

const spct = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v) * 100, d)}`
const short = (t: string) => fmtDate(t, { month: 'short', day: 'numeric' })
type View = 'Value' | 'Net P&L' | 'Return'

export function PerformanceReport({ pts, priorPts, perf, stats, prior, compare, flows, range, custom, onRange, onReset, onMonth, statistics }: {
  pts: SeriesPoint[]; priorPts: SeriesPoint[] | null; perf: PerformanceReadModel; stats: PeriodStats; prior: PeriodStats | null; compare: boolean
  flows: { date: string; amount: number }[]; range: { start: string; end: string; prior: { start: string; end: string } | null }
  custom: boolean; onRange: (from: string, to: string) => void; onReset: () => void; onMonth: (m: string) => void
  statistics: ReactNode
}) {
  const [view, setView] = useState<View>('Net P&L')
  const [hover, setHover] = useState<string | null>(null)
  const base = pts[0]?.netPnl ?? 0
  const pnl: TimePoint[] = pts.map((p) => ({ t: p.date, v: p.netPnl - base }))
  const value: TimePoint[] = pts.map((p) => ({ t: p.date, v: p.value }))
  const deposits: TimePoint[] = pts.map((p) => ({ t: p.date, v: p.deposits }))
  const ret: TimePoint[] = perf.index.map((p) => ({ t: p.date, v: p.index == null ? null : p.index - 1 }))
  const dd: TimePoint[] = perf.index.map((p) => ({ t: p.date, v: p.drawdown }))
  // The prior period is placed on this period's dates by elapsed time (labelled as such), never on its own dates.
  const priorLine = compare && priorPts && range.prior && view === 'Net P&L'
    ? alignByElapsed(priorPts.map((p) => ({ t: p.date, v: p.netPnl - (priorPts[0]?.netPnl ?? 0) })), range.prior.start, range.start) : null
  const bars: TimeBar[] = view === 'Net P&L' ? stats.months.map((m) => ({
    from: `${m.month}-01`, to: addDays(`${m.month}-01`, 31).slice(0, 7) + '-01', v: m.realized,
    color: m.realized >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)', label: `${fmtDate(`${m.month}-01`, { month: 'long', year: 'numeric' })}: ${sfmt(m.realized)} realized. View trades`,
    onClick: () => onMonth(m.month),
  })) : []
  const markers: TimeMarker[] = flows.filter((f) => f.date > range.start && f.date <= range.end).map((f) => ({ t: f.date, label: `${f.amount >= 0 ? 'Deposit' : 'Withdrawal'} ${fmt(Math.abs(f.amount))}` }))
  const episodes = useMemo(() => drawdownEpisodes(perf.index), [perf])
  const trailing = useMemo(() => trailingReturns(perf.index), [perf])
  const rolling = useMemo(() => rollingReturns(perf.index, 4), [perf])
  const rs = useMemo(() => rollingStats(rolling), [rolling])
  const at = (series: TimePoint[], t: string) => series.find((p) => p.t === t)?.v ?? null
  const readout = (t: string) => {
    const flow = markers.filter((m) => m.t <= t && m.t > (pts[pts.findIndex((p) => p.date === t) - 1]?.date ?? '')).map((m) => m.label)
    const r = at(ret, t), d = at(dd, t)
    return (<><div className="t3">{fmtInstant(t)}</div>
      <dl className="tip-kv">
        <dt>Value</dt><dd>{at(value, t) == null ? 'Unavailable' : fmt(at(value, t) as number)}</dd>
        <dt>Net P&amp;L in period</dt><dd>{at(pnl, t) == null ? 'Unavailable' : sfmt(at(pnl, t) as number)}</dd>
        <dt>Return (est.)</dt><dd>{r == null ? 'Unavailable' : spct(r)}</dd>
        <dt>Drawdown (est.)</dt><dd>{d == null ? 'Unavailable' : d < 0 ? spct(d) : 'None'}</dd>
      </dl>{flow.map((f) => <div key={f} className="t3">{f}</div>)}</>)
  }
  const main = view === 'Value'
    ? { series: [{ id: 'value', label: 'Portfolio value', color: 'var(--color-gain-fg)', points: value, area: 0.12 }, { id: 'dep', label: 'Net deposits', color: 'var(--color-text-tertiary)', points: deposits, dash: '4 4', step: true, width: 1.4 }], yFmt: kfmt, zero: false }
    : view === 'Net P&L'
      ? { series: [{ id: 'pnl', label: 'Cumulative net P&L', color: 'var(--color-text-primary)', points: pnl }, ...(priorLine ? [{ id: 'prior', label: 'Prior period, aligned by elapsed time', color: 'var(--color-text-tertiary)', points: priorLine, dash: '4 4', width: 1.3 }] : [])], yFmt: kfmt, zero: true }
      : { series: [{ id: 'ret', label: 'Flow-adjusted return (est.)', color: 'var(--color-text-primary)', points: ret }], yFmt: (v: number) => spct(v, 0), zero: true }
  const hasReturn = ret.some((p) => p.v != null)
  return (
    <div className="card perf-report" id="performance-report">
      <div className="perf-summary hl hl-4" id="highlights">
        <div className={cx('hl-tile', stats.netPnl >= 0 ? 'good' : 'bad')}><div className="l">Net P&amp;L</div><div className={cx('v', stats.netPnl >= 0 ? 'gain' : 'loss')}>{sfmt(stats.netPnl)}</div><div className="f">{compare && prior ? `${stats.netPnl >= prior.netPnl ? '▲' : '▼'} ${sfmt(stats.netPnl - prior.netPnl)} vs. prior` : `${sfmt(stats.realized)} realized`}</div></div>
        <div className="hl-tile neutral"><div className="l">Time-weighted return</div><div className={cx('v', (perf.twr.value ?? 0) > 0 && 'gain', (perf.twr.value ?? 0) < 0 && 'loss')}><MetricValue m={perf.twr} f={(v) => spct(v)} /></div><div className="f">{perf.twr.value == null ? perf.twr.reason : 'Deposits and withdrawals excluded'}</div></div>
        <div className={cx('hl-tile', (perf.maximumDrawdown.value ?? 0) < 0 ? 'bad' : 'neutral')}><div className="l">Maximum drawdown <small className="t3">sampled</small></div><div className={cx('v', (perf.maximumDrawdown.value ?? 0) < 0 && 'loss')}><MetricValue m={perf.maximumDrawdown} f={(v) => (v < 0 ? `−${pct(Math.abs(v) * 100)}` : 'None')} /></div><div className="f">{perf.drawdownDetail ? `${fmtDate(perf.drawdownDetail.peakDate)} to ${fmtDate(perf.drawdownDetail.troughDate)}, ${perf.drawdownDetail.recoveredOn ? `recovered ${fmtDate(perf.drawdownDetail.recoveredOn)}` : 'not yet recovered'}` : perf.maximumDrawdown.value == null ? perf.maximumDrawdown.reason : 'No fall below an earlier peak'}</div></div>
        <div className="hl-tile neutral"><div className="l">Resolved win rate</div><div className="v">{stats.winRate == null ? 'No data' : pct(stats.winRate * 100, 0)}</div><div className="f">{count(stats.resolved, 'resolved trade')}{stats.resolved < 30 ? '. Limited sample size' : ''}</div></div>
      </div>

      <div className="perf-sec" id="returns">
        <div className="perf-bar">
          <Tabs label="Performance chart" options={(hasReturn ? ['Net P&L', 'Value', 'Return'] : ['Net P&L', 'Value']) as View[]} value={view} onChange={setView} />
          <span className="row perf-range">{custom ? <><Chip tone="accent">Selected range</Chip><Button size="sm" variant="ghost" onClick={onReset}>Reset range</Button></> : <small className="t3">Drag across the chart to analyze a range</small>}<InfoTip label="About the return measure" text={HELP.twr} /></span>
        </div>
        <TimeChart label={`${main.series[0].label}, ${short(range.start)} to ${short(range.end)}`} series={main.series} bars={bars} markers={markers} includeZero={main.zero}
          domain={[pts[0]?.date ?? range.start, range.end]} yFmt={main.yFmt} hover={hover} onHover={setHover} onSelect={onRange} readout={readout} h={280} />
        <div className="perf-dd">
          <div className="perf-sub">Drawdown from prior peak <small className="t3">flow-adjusted, sampled</small></div>
          {dd.some((p) => p.v != null) ? <TimeChart label="Drawdown from prior peak" series={[{ id: 'dd', label: 'Drawdown', color: 'var(--color-loss-fg)', points: dd, area: 0.15 }]}
            domain={[pts[0]?.date ?? range.start, range.end]} yFmt={(v) => spct(v, 0)} hover={hover} onHover={setHover} onSelect={onRange} h={96} />
            : <p className="unavailable">{perf.maximumDrawdown.reason ?? 'Unavailable'}</p>}
        </div>
        <div className="perf-legend t3">
          {main.series.map((s) => <span key={s.id}><i style={{ background: s.color }} />{s.label}</span>)}
          {bars.length > 0 && <span><i className="sq" style={{ background: 'var(--color-gain-fg)' }} />Realized by month (select to view trades)</span>}
          {markers.length > 0 && <span><i className="mk" />Deposits and withdrawals</span>}
        </div>
        {[perf.annualizedMwr, perf.annualizedVolatility].some((m) => m.value == null) && <p className="t3 ret-na">Not available for this data: annualized money-weighted return, annualized volatility <InfoTip label="Why these are unavailable" text={`Annualized money-weighted return: ${perf.annualizedMwr.reason}. Annualized volatility: ${perf.annualizedVolatility.reason}`} /></p>}
      </div>

      {/* Side by side only when both have enough to show; one short list stacks under the heatmap instead of leaving
          an empty half. */}
      <div className={cx('perf-sec perf-minor', episodes.length >= 2 && perf.monthly.length > 0 ? 'perf-split' : 'perf-stack')}>
        <div id="monthly">
          <h4 className="perf-h">Monthly returns <small className="t3">approximate</small> <InfoTip text={HELP.monthly} /></h4>
          <MonthlyHeat perf={perf} onPick={(m) => onRange(`${m}-01` < pts[0]?.date ? pts[0].date : `${m}-01`, (() => { const e = addDays(addDays(`${m}-01`, 31).slice(0, 7) + '-01', -1); return e > range.end ? range.end : e })())} />
        </div>
        <div id="drawdowns">
          <h4 className="perf-h">Drawdown periods <small className="t3">sampled</small></h4>
          {episodes.length === 0 ? <p className="t3">{perf.maximumDrawdown.value == null ? perf.maximumDrawdown.reason : 'No fall below an earlier peak in this period.'}</p> : (
            <div className="dt-wrap"><table className="dt compact"><thead><tr><th scope="col">Peak</th><th scope="col">Trough</th><th scope="col">Recovered</th><th scope="col" className="r">Depth</th><th scope="col" className="r">Days</th></tr></thead>
              <tbody>{episodes.slice(0, 5).map((e) => (
                <tr key={e.peakDate} className="clickable" tabIndex={0} aria-label={`Drawdown from ${fmtDate(e.peakDate)}: ${spct(e.depth)}. Analyze this period`}
                  onClick={() => onRange(e.peakDate, e.recoveredOn ?? range.end)} onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); onRange(e.peakDate, e.recoveredOn ?? range.end) } }}>
                  <td>{short(e.peakDate)}</td><td>{short(e.troughDate)}</td><td>{e.recoveredOn ? short(e.recoveredOn) : <span className="stale">Not yet</span>}</td>
                  <td className="r loss">{spct(e.depth)}</td><td className="r t2">{e.days}</td></tr>))}</tbody></table></div>)}
        </div>
      </div>

      <div className="perf-sec" id="trailing">
        <h4 className="perf-h">Trailing and rolling returns <small className="t3">sampled, flow-adjusted</small> <InfoTip text="Return of the flow-adjusted index from the sampled valuation on or before each window start to the end of the period. Not annualized. A window longer than the period’s history is unavailable." /></h4>
        <div className="dt-wrap"><table className="dt compact" aria-label="Trailing returns"><thead><tr><th scope="col">Window</th><th scope="col">From</th><th scope="col" className="r">Return</th></tr></thead>
          <tbody>{trailing.map((t) => <tr key={t.window}><td>{t.window}</td><td className="t2">{t.from ? short(t.from) : '—'}</td><td className={cx('r', t.value != null && (t.value >= 0 ? 'gain' : 'loss'))}>{t.value == null ? <span className="t3" title={t.reason ?? undefined}>Unavailable</span> : spct(t.value, 1)}</td></tr>)}</tbody></table></div>
        {rolling.length > 0 && <>
          <h5 className="caps">Rolling 4-interval return</h5>
          <dl className="conc-stats" aria-label="Rolling return statistics">
            {([['Latest', rs.latest], ['Average', rs.average], ['High', rs.high], ['Low', rs.low]] as const).map(([l, v]) => <div key={l}><dt>{l}</dt><dd className={cx(v != null && (v >= 0 ? 'gain' : 'loss'))}>{v == null ? 'Unavailable' : spct(v, 1)}</dd></div>)}
            <div><dt>Windows</dt><dd>{rs.count}{rs.unavailable ? <small className="t3" style={{ display: 'block' }}>{rs.unavailable} broken</small> : null}</dd></div>
          </dl></>}
      </div>

      <details className="perf-sec perf-stats" id="metrics">
        <summary className="perf-h">Statistics{compare && prior ? <small className="t3"> this period and the prior period</small> : !range.prior ? <small className="t3"> no earlier period to compare with</small> : null}</summary>
        {statistics}
      </details>
    </div>
  )
}

function MonthlyHeat({ perf, onPick }: { perf: PerformanceReadModel; onPick: (m: string) => void }) {
  const ms = perf.monthly
  const maxAbs = Math.max(0.0001, ...ms.map((m) => Math.abs(m.value ?? 0)))
  const multiYear = new Set(ms.map((m) => m.period.slice(0, 4))).size > 1
  const mLabel = (p: string) => fmtDate(`${p}-01`, multiYear ? { month: 'short', year: '2-digit' } : { month: 'short' })
  if (!ms.length) return <p className="unavailable">Needs at least two valuations in the period.</p>
  return (<>
    <div className="heat" role="list" aria-label="Monthly returns">
      {ms.map((m) => (
        <button type="button" key={m.period} role="listitem" className={cx('heat-c', m.value == null ? 'na' : m.value >= 0 ? 'gain' : 'loss')} onClick={() => onPick(m.period)}
          aria-label={`${fmtDate(`${m.period}-01`, { month: 'long', year: 'numeric' })}: ${m.value == null ? 'unavailable' : spct(m.value)}${m.partial ? ', partial month' : ''}. Analyze this month`}>
          {m.value != null && <i className="heat-fill" style={{ opacity: 0.35 + 0.65 * Math.min(1, Math.abs(m.value) / maxAbs) }} />}<span className="t3">{mLabel(m.period)}{m.partial ? '*' : ''}</span><b>{m.value == null ? '—' : spct(m.value)}</b>
        </button>))}
    </div>
    {ms.some((m) => m.partial) && <small className="t3">* Partial month</small>}
  </>)
}
