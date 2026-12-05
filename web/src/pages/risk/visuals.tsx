/* Risk visuals that reuse existing results:
   - ConcentrationCurve: exposures sorted largest first and their cumulative share, against an equal-weight line. If
     three events hold most of the exposure, the curve's early rise shows it. Groups without a known value are left
     out and counted; the denominator is the known total.
   - SettlementRange: worst and best feasible settlement value (cash plus gross payout of that joint outcome) on one
     money axis with today's marked value. Same basis for all three points.
   - ScheduledCurve: cumulative capital committed to events scheduled to resolve by each date. A schedule isn't a
     settlement, redemption or cash date; undated events are counted, never placed. */
import { useWidth } from '../../components/charts'
import { TimeChart } from '../../components/TimeChart'
import { addDays, fmtDate, type EventExposure } from '../../lib/finance'
import { fmt, kfmt, pct } from '../../lib/format'
import { count } from '../../lib/text'
import { niceTicks } from '../../lib/timescale'

interface Group { key: string; name: string; amt: number | null; ids: string[] }

export function ConcentrationCurve({ groups, denom, noun, onPick }: { groups: Group[]; denom: number; noun: string; onPick: (g: Group) => void }) {
  const [wrap, w] = useWidth<HTMLDivElement>(420)
  const known = groups.filter((g): g is Group & { amt: number } => g.amt != null && g.amt > 0).sort((a, b) => b.amt - a.amt)
  const missing = groups.length - known.length
  if (!known.length || denom <= 0) return <p className="unavailable">No known exposure to profile.</p>
  const h = 190, P = { l: 40, r: 10, t: 10, b: 30 }, n = known.length
  let run = 0
  const cum = known.map((g) => { run += g.amt; return { g, share: run / denom } })
  const sx = (i: number) => P.l + (i / n) * (w - P.l - P.r)
  const sy = (v: number) => P.t + (1 - v) * (h - P.t - P.b)
  const path = `M${sx(0)},${sy(0)}` + cum.map((c, i) => `L${sx(i + 1).toFixed(1)},${sy(c.share).toFixed(1)}`).join('')
  const half = cum.findIndex((c) => c.share >= 0.5) + 1
  return (
    <div className="chart conc-curve" ref={wrap}>
      <svg role="img" aria-label={`Concentration profile: the largest ${count(half, noun)} hold half of the known exposure; ${count(n, noun)} in total`} viewBox={`0 0 ${w} ${h}`} width="100%">
        <g className="axis">
          {[0, 0.5, 1].map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={sy(t)} y2={sy(t)} strokeDasharray={t ? '2 4' : undefined} /><text x={P.l - 6} y={sy(t) + 4} textAnchor="end">{pct(t * 100, 0)}</text></g>)}
          <text x={P.l} y={h - 8} textAnchor="start">Largest</text><text x={w - P.r} y={h - 8} textAnchor="end">{count(n, noun)}</text>
        </g>
        <line className="cc-ref" x1={sx(0)} y1={sy(0)} x2={sx(n)} y2={sy(1)} />
        <path d={path} className="cc-line" fill="none" />
        {cum.map((c, i) => (
          <circle key={c.g.key} className="cc-pt" cx={sx(i + 1)} cy={sy(c.share)} r={4.5} tabIndex={0} role="button"
            aria-label={`Top ${i + 1}: ${pct(c.share * 100)} of the known exposure, adding ${c.g.name}. Open`}
            onClick={() => onPick(c.g)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(c.g) } }}>
            <title>{`${c.g.name}: ${fmt(c.g.amt)}, cumulative ${pct(c.share * 100)}`}</title>
          </circle>))}
      </svg>
      <div className="perf-legend t3"><span><i style={{ background: 'var(--color-accent-fg)' }} />Cumulative share</span><span><i className="dash" />Equal weights</span>{missing > 0 && <span className="stale">{count(missing, noun)} without a known value not included</span>}</div>
    </div>
  )
}

export function SettlementRange({ worst, best, current, path, partial }: { worst: number; best: number; current: number; path: string; partial: boolean }) {
  const [wrap, w] = useWidth<HTMLDivElement>(600)
  const h = 74, P = { l: 12, r: 12 }
  const nt = niceTicks(Math.min(worst, current), Math.max(best, current), 4)
  const sx = (v: number) => P.l + ((v - nt.lo) / (nt.hi - nt.lo)) * (w - P.l - P.r)
  const mark = (v: number, cls: string, label: string, below = false) => (
    <g className={cls}><line x1={sx(v)} x2={sx(v)} y1={22} y2={44} /><text x={sx(v)} y={below ? 60 : 14} textAnchor={sx(v) < 70 ? 'start' : sx(v) > w - 70 ? 'end' : 'middle'}>{label} {kfmt(v)}</text></g>)
  return (
    <div className="chart settle-range" ref={wrap}>
      <svg role="img" aria-label={`Feasible settlement value with cash${partial ? ', supported holdings only' : ''}: worst ${fmt(worst)}, best ${fmt(best)}, current marked value ${fmt(current)}. Showing the ${path.toLowerCase()} path`} viewBox={`0 0 ${w} ${h}`} width="100%">
        <rect className="sr-band" x={sx(worst)} y={28} width={Math.max(2, sx(best) - sx(worst))} height={10} rx={5} />
        {mark(worst, path === 'Worst case' ? 'sr-sel' : 'sr-end', 'Worst')}
        {mark(best, path === 'Best case' ? 'sr-sel' : 'sr-end', 'Best')}
        {mark(current, 'sr-now', 'Today', true)}
      </svg>
    </div>
  )
}

export function ScheduledCurve({ exps, today }: { exps: EventExposure[]; today: string }) {
  const dated = exps.filter((e) => e.resolves).sort((a, b) => a.resolves.localeCompare(b.resolves))
  const undated = exps.length - dated.length
  const total = exps.reduce((a, e) => a + e.cost, 0)
  if (!dated.length || total <= 0) return null
  const overdue = dated.filter((e) => e.resolves < today).reduce((a, e) => a + e.cost, 0)
  const pts = [{ t: today, v: overdue }]
  let run = overdue
  for (const e of dated.filter((x) => x.resolves >= today)) { run += e.cost; const last = pts[pts.length - 1]; if (last.t === e.resolves) last.v = run; else pts.push({ t: e.resolves, v: run }) }
  const end = pts[pts.length - 1].t
  return (
    <div className="sched-curve">
      <TimeChart label={`Capital committed to events scheduled to resolve by each date: ${pct((run / total) * 100, 0)} by ${fmtDate(end)}`} h={150}
        series={[{ id: 'cum', label: 'Scheduled by date', color: 'var(--color-accent-fg)', points: pts, step: true, area: 0.1 }]}
        domain={[today, end > today ? end : addDays(today, 30)]} yFmt={kfmt} xFmt={(t) => fmtDate(t, { month: 'short', day: 'numeric' })}
        readout={(t) => { const p = pts.find((x) => x.t === t)!; return <><div className="t3">By {fmtDate(t, { month: 'short', day: 'numeric', year: 'numeric' })}</div><b>{fmt(p.v)}</b> <span className="t3">{pct((p.v / total) * 100, 0)} of committed</span></> }} />
      {(overdue > 0 || undated > 0) && <p className="t3 conc-note">{[overdue > 0 && `${fmt(overdue)} overdue, counted from today`, undated > 0 && `${count(undated, 'event')} without a date not shown`].filter(Boolean).join('. ')}</p>}
    </div>
  )
}
