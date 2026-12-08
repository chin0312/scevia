/* Risk visuals that reuse existing results:
   - ConcentrationCurve: exposures sorted largest first and their cumulative share, against an equal-weight line. If
     three events hold most of the exposure, the curve's early rise shows it. Groups without a known value are left
     out and counted; the denominator is the known total.
   - SettlementRange: worst and best feasible settlement value (cash plus gross payout of that joint outcome) on one
     money axis with today's marked value of the same holdings plus cash. All three cover the same holdings: when some
     have no supported settlement rule, today's value covers only the supported ones, and it's unavailable when any of
     those has no mark.
   - ScheduledCurve: cumulative capital committed to events scheduled to resolve by each date. A schedule isn't a
     settlement, redemption or cash date; undated events are counted, never placed. */
import { useLayoutEffect, useRef, useState } from 'react'
import { useWidth } from '../../components/charts'
import { cx } from '../../components/ui'
import { TimeChart } from '../../components/TimeChart'
import { addDays, fmtDate, type EventExposure } from '../../lib/finance'
import { fmt as usd, kfmt, pct } from '../../lib/format'
import { count } from '../../lib/text'
import { niceTicks } from '../../lib/timescale'

interface Group { key: string; name: string; amt: number | null; ids: string[]; missing?: number }

/** Height of a box that stretches to the space its layout gives it (the chart is absolutely placed inside, so it never
 *  feeds back into that height). */
function useBoxHeight(min: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [h, setH] = useState(min)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setH(Math.max(min, Math.round(el.getBoundingClientRect().height)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [min])
  return [ref, h] as const
}

/** Concentration profile. Groups are classified, never coerced:
 *  - known positive: placed on the curve, largest first;
 *  - known zero: a confirmed zero, placed at the flat end of the curve (it adds no share);
 *  - partial: a known subtotal with some holdings unvalued; placed by its known subtotal and drawn hollow;
 *  - missing: no known value at all; counted, not placed.
 *  The denominator is the known total of the placed groups, so the curve always ends at 100% of what is known. */
export function ConcentrationCurve({ groups, noun, onPick, fmt = usd }: { groups: Group[]; noun: string; onPick: (g: Group) => void; fmt?: (v: number) => string }) {
  const [wrap, w] = useWidth<HTMLDivElement>(420)
  const [box, h] = useBoxHeight(190)
  const positive = groups.filter((g): g is Group & { amt: number } => g.amt != null && Number.isFinite(g.amt) && g.amt > 0).sort((a, b) => b.amt - a.amt)
  const zero = groups.filter((g): g is Group & { amt: number } => g.amt === 0)
  const missing = groups.filter((g) => g.amt == null || !Number.isFinite(g.amt)).length
  const partial = positive.filter((g) => (g.missing ?? 0) > 0).length
  const denom = positive.reduce((a, g) => a + g.amt, 0)
  if (!positive.length || denom <= 0) return <p className="unavailable">{groups.length && missing === groups.length ? `No ${noun} has a known value to profile.` : 'No known exposure to profile.'}</p>
  const placed = [...positive, ...zero], n = placed.length
  const P = { l: 40, r: 10, t: 10, b: 30 }
  const cum = placed.reduce<{ g: Group & { amt: number }; share: number }[]>((acc, g) => [...acc, { g, share: ((acc.at(-1)?.share ?? 0) * denom + g.amt) / denom }], [])
  const sx = (i: number) => P.l + (i / n) * (w - P.l - P.r)
  const sy = (v: number) => P.t + (1 - v) * (h - P.t - P.b)
  const path = `M${sx(0)},${sy(0)}` + cum.map((c, i) => `L${sx(i + 1).toFixed(1)},${sy(c.share).toFixed(1)}`).join('')
  const half = cum.findIndex((c) => c.share >= 0.5) + 1
  const status = (g: Group & { amt: number }) => (g.amt === 0 ? 'confirmed zero' : (g.missing ?? 0) > 0 ? `partial, ${count(g.missing ?? 0, 'holding')} without a value` : null)
  return (
    <div className="chart conc-curve" ref={wrap}>
      <div className="cc-box" ref={box}>
      <svg role="img" aria-label={`Concentration profile: the largest ${count(half, noun)} hold half of the known exposure; ${count(positive.length, noun)} with a known value${zero.length ? `, ${zero.length} at zero` : ''}${partial ? `, ${partial} partial` : ''}${missing ? `, ${missing} without a value not included` : ''}`} viewBox={`0 0 ${w} ${h}`} width="100%" height={h}>
        <g className="axis">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={sy(t)} y2={sy(t)} strokeDasharray={t ? '2 4' : undefined} /><text x={P.l - 6} y={sy(t) + 4} textAnchor="end">{pct(t * 100, 0)}</text></g>)}
          <text x={P.l} y={h - 8} textAnchor="start">Largest</text><text x={w - P.r} y={h - 8} textAnchor="end">{count(n, noun)}</text>
        </g>
        <line className="cc-ref" x1={sx(0)} y1={sy(0)} x2={sx(positive.length)} y2={sy(1)} />
        <path d={path} className="cc-line" fill="none" />
        {cum.map((c, i) => { const st = status(c.g); return (
          <circle key={c.g.key} className={cx('cc-pt', c.g.amt === 0 && 'zero', (c.g.missing ?? 0) > 0 && c.g.amt > 0 && 'partial')} cx={sx(i + 1)} cy={sy(c.share)} r={4.5} tabIndex={0} role="button"
            aria-label={`Top ${i + 1}: ${pct(c.share * 100)} of the known exposure, adding ${c.g.name}${st ? ` (${st})` : ''}. Open`}
            onClick={() => onPick(c.g)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(c.g) } }}>
            <title>{`${c.g.name}: ${fmt(c.g.amt)}${st ? ` (${st})` : ''}, cumulative ${pct(c.share * 100)}`}</title>
          </circle>) })}
      </svg>
      </div>
      <div className="perf-legend t3">
        <span><i style={{ background: 'var(--color-accent-fg)' }} />Cumulative share of the known total</span><span><i className="dash" />Equal weights</span>
        {partial > 0 && <span><i className="ring" />{count(partial, noun)} partly valued</span>}
        {zero.length > 0 && <span><i className="ring zero" />{count(zero.length, noun)} at zero</span>}
        {missing > 0 && <span className="stale">{count(missing, noun)} without a known value not included</span>}
      </div>
    </div>
  )
}

/** Worst and best feasible settlement value against today's marked value of the same holdings. The figures sit in a
 *  row above a proportional axis, so labels never collide (identical, very large or negative values included).
 *  `current` is null when today's value of those same holdings isn't known; it is then shown as unavailable rather
 *  than compared with a different scope. */
export function SettlementRange({ worst, best, current, path, partial, fmt = usd, axis = kfmt }: { worst: number; best: number; current: number | null; path: string; partial: boolean; fmt?: (v: number) => string; axis?: (v: number) => string }) {
  const [wrap, w] = useWidth<HTMLDivElement>(600)
  const h = 46, P = { l: 12, r: 12 }
  const vals = [worst, best, ...(current == null ? [] : [current])]
  const nt = niceTicks(Math.min(...vals), Math.max(...vals), w < 480 ? 3 : 5)
  const sx = (v: number) => P.l + ((v - nt.lo) / (nt.hi - nt.lo)) * (w - P.l - P.r)
  const scope = partial ? 'supported holdings and cash' : 'holdings and cash'
  return (
    <div className="settle-range">
      <dl className="sr-metrics" aria-label={`Settlement value of ${scope}`}>
        <div className={cx('sr-m', path === 'Worst case' && 'sel')}><dt><i className="sr-key worst" />Worst</dt><dd>{fmt(worst)}</dd></div>
        <div className="sr-m"><dt><i className="sr-key now" />Today{partial ? ', same holdings' : ''}</dt><dd className={current == null ? 't3' : undefined}>{current == null ? 'Unavailable' : fmt(current)}</dd></div>
        <div className={cx('sr-m', path === 'Best case' && 'sel')}><dt><i className="sr-key best" />Best</dt><dd>{fmt(best)}</dd></div>
      </dl>
      <div className="chart" ref={wrap}>
        <svg role="img" aria-label={`Feasible settlement value of ${scope}: worst ${fmt(worst)}, best ${fmt(best)}, ${current == null ? 'today’s value of the same holdings unavailable' : `today’s marked value of the same holdings ${fmt(current)}`}. Showing the ${path.toLowerCase()} path`} viewBox={`0 0 ${w} ${h}`} width="100%">
          <g className="axis">{nt.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={sx(t)} x2={sx(t)} y1={4} y2={26} /><text x={sx(t)} y={h - 4} textAnchor={sx(t) < 30 ? 'start' : sx(t) > w - 30 ? 'end' : 'middle'}>{axis(t)}</text></g>)}</g>
          <rect className="sr-band" x={sx(worst)} y={10} width={Math.max(2, sx(best) - sx(worst))} height={10} rx={5} />
          <line className={path === 'Worst case' ? 'sr-sel' : 'sr-end'} x1={sx(worst)} x2={sx(worst)} y1={4} y2={26} />
          <line className={path === 'Best case' ? 'sr-sel' : 'sr-end'} x1={sx(best)} x2={sx(best)} y1={4} y2={26} />
          {current != null && <circle className="sr-now" cx={sx(current)} cy={15} r={5} />}
        </svg>
      </div>
    </div>
  )
}

export function ScheduledCurve({ exps, today, fmt = usd, axis = kfmt }: { exps: Pick<EventExposure, 'resolves' | 'cost'>[]; today: string; fmt?: (v: number) => string; axis?: (v: number) => string }) {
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
        domain={[today, end > today ? end : addDays(today, 30)]} yFmt={axis}
        readout={(t) => { const p = pts.find((x) => x.t === t)!; return <><div className="t3">By {fmtDate(t, { month: 'short', day: 'numeric', year: 'numeric' })}</div><b>{fmt(p.v)}</b> <span className="t3">{pct((p.v / total) * 100, 0)} of committed</span></> }} />
      {(overdue > 0 || undated > 0) && <p className="t3 conc-note">{[overdue > 0 && `${fmt(overdue)} overdue, counted from today`, undated > 0 && `${count(undated, 'event')} without a date not shown`].filter(Boolean).join('. ')}</p>}
    </div>
  )
}
