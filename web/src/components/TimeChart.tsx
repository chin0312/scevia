/* Time-aware chart: positions come from observation dates, so irregular or missing observations and series with
   different lengths share one axis. Unavailable values leave a gap. Optional interval bars (e.g. realized P&L per
   month) sit on their actual date span. Inspection is synchronized through `hover` / `onHover` (an observation date),
   and dragging across the plot reports a date range through `onSelect` so the caller can recalculate for it. Arrow
   keys move the inspected date when the chart has focus. */
import { useRef, useState, type ReactNode } from 'react'
import { useWidth } from './charts'
import { nearest, niceTicks, observationDates, pathWithGaps, scaleTime, timeDomain, timeTicks, toMs, valueDomain, type TimePoint } from '../lib/timescale'

export interface TimeSeries { id: string; label: string; color: string; points: TimePoint[]; area?: number; dash?: string; step?: boolean; width?: number }
export interface TimeBar { from: string; to: string; v: number; color: string; label: string; onClick?: () => void }
export interface TimeMarker { t: string; label: string }

export function TimeChart({ label, series, bars = [], markers = [], domain, h = 260, yFmt, xFmt, includeZero = true, hover, onHover, selection, onSelect, readout }: {
  label: string; series: TimeSeries[]; bars?: TimeBar[]; markers?: TimeMarker[]; domain?: [string, string]; h?: number
  yFmt: (v: number) => string; xFmt: (t: string) => string; includeZero?: boolean
  hover?: string | null; onHover?: (t: string | null) => void
  selection?: [string, string] | null; onSelect?: (from: string, to: string) => void
  /** Text for the inspected date (shown in a tooltip). */
  readout?: (t: string) => ReactNode
}) {
  const [wrap, w] = useWidth<HTMLDivElement>(720)
  const P = { l: 56, r: 12, t: 10, b: 24 }
  const pts = series.map((s) => s.points)
  const dom = timeDomain([...pts, ...bars.map((b) => [{ t: b.from, v: 0 }, { t: b.to, v: 0 }])], domain)
  const x = scaleTime(dom, [P.l, w - P.r])
  const vd = valueDomain([...pts.flat().map((p) => p.v), ...bars.map((b) => b.v)], includeZero)
  const nt = niceTicks(vd[0], vd[1], 4)
  const y = (v: number) => P.t + (1 - (v - nt.lo) / (nt.hi - nt.lo)) * (h - P.t - P.b)
  const dates = observationDates(pts.length ? pts : [[]])
  const [localHover, setLocalHover] = useState<string | null>(null)
  const cur = hover !== undefined ? hover : localHover
  const setHover = (t: string | null) => { if (onHover) onHover(t); else setLocalHover(t) }
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const tAt = (clientX: number) => { const r = ref.current!.getBoundingClientRect(); const vx = ((clientX - r.left) / r.width) * w; return dom[0] + ((vx - P.l) / (w - P.l - P.r)) * (dom[1] - dom[0]) }
  const snap = (t: number) => (dates.length ? nearest(dates.map((d) => ({ t: d, v: 0 })), t)!.t : null)
  const onMove = (e: React.PointerEvent) => { const t = tAt(e.clientX); setHover(snap(t)); if (drag) setDrag([drag[0], t]) }
  const onUp = () => {
    if (drag && onSelect) {
      const [a, b] = [Math.min(...drag), Math.max(...drag)]
      const from = snap(a), to = snap(b)
      if (from && to && from !== to && Math.abs(x(b) - x(a)) > 8) onSelect(from, to)
    }
    setDrag(null)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (!dates.length || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    const i = cur ? dates.indexOf(cur) : -1
    setHover(dates[Math.max(0, Math.min(dates.length - 1, i < 0 ? (e.key === 'ArrowLeft' ? dates.length - 1 : 0) : i + (e.key === 'ArrowLeft' ? -1 : 1)))])
  }
  const sel = drag ? [Math.min(...drag), Math.max(...drag)] : selection ? [toMs(selection[0]), toMs(selection[1])] : null
  const tipLeft = cur ? ((x(toMs(cur)) / w) * 100) : 0
  return (
    <div className="chart tchart" ref={wrap}>
      <svg ref={ref} role="img" aria-label={label} tabIndex={0} viewBox={`0 0 ${w} ${h}`} width="100%" style={{ overflow: 'visible' }}
        onPointerMove={onMove} onPointerLeave={() => { setHover(null); setDrag(null) }} onPointerDown={(e) => onSelect && setDrag([tAt(e.clientX), tAt(e.clientX)])} onPointerUp={onUp}
        onKeyDown={onKey} onBlur={() => setHover(null)}>
        <g className="axis">
          {nt.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={y(t)} y2={y(t)} strokeDasharray={t === 0 ? undefined : '2 4'} /><text x={P.l - 8} y={y(t) + 4} textAnchor="end">{yFmt(t)}</text></g>)}
          {timeTicks(dom, w < 480 ? 3 : 5).map((t) => <text key={t} x={x(t)} y={h - 6} textAnchor="middle">{xFmt(new Date(t).toISOString().slice(0, 10))}</text>)}
        </g>
        {sel && <rect className="tsel" x={x(sel[0])} y={P.t} width={Math.max(1, x(sel[1]) - x(sel[0]))} height={h - P.t - P.b} />}
        {bars.map((b) => { const x0 = x(toMs(b.from)), x1 = x(toMs(b.to)), bw = Math.max(2, (x1 - x0) * 0.6)
          return <rect key={`${b.from}${b.label}`} className={b.onClick ? 'tbar hoverable' : 'tbar'} x={x0 + (x1 - x0 - bw) / 2} y={Math.min(y(b.v), y(0))} width={bw} height={Math.max(1, Math.abs(y(b.v) - y(0)))} rx={3}
            style={{ fill: b.color }} aria-label={b.label} onClick={b.onClick} /> })}
        {series.map((s) => { const d = pathWithGaps(s.points, x, y, s.step); return d && (
          <g key={s.id}>
            {s.area != null && s.points.every((p) => p.v != null) && <path d={`${d}V${y(includeZero ? 0 : nt.lo)}H${x(toMs(s.points[0].t))}Z`} style={{ fill: s.color, opacity: s.area }} />}
            <path d={d} fill="none" style={{ stroke: s.color }} strokeWidth={s.width ?? 2} strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />
            {s.points.filter((p) => p.v != null).length === 1 && s.points.filter((p) => p.v != null).map((p) => <circle key={p.t} cx={x(toMs(p.t))} cy={y(p.v as number)} r={3} style={{ fill: s.color }} />)}
          </g>) })}
        {markers.map((m) => <g key={m.t + m.label} className="tmark"><line x1={x(toMs(m.t))} x2={x(toMs(m.t))} y1={P.t} y2={h - P.b} /><circle cx={x(toMs(m.t))} cy={h - P.b} r={3} /><title>{m.label}</title></g>)}
        {cur && <g>
          <line x1={x(toMs(cur))} x2={x(toMs(cur))} y1={P.t} y2={h - P.b} style={{ stroke: 'var(--color-border-strong)' }} strokeDasharray="2 3" />
          {series.map((s) => { const p = s.points.find((q) => q.t === cur); return p && p.v != null ? <circle key={s.id} cx={x(toMs(cur))} cy={y(p.v)} r={4} style={{ fill: 'var(--color-bg-surface)', stroke: s.color }} strokeWidth={2} /> : null })}
        </g>}
        <rect className="hit" x={P.l} y={P.t} width={Math.max(0, w - P.l - P.r)} height={h - P.t - P.b} />
      </svg>
      {cur && readout && <div className="tip" role="status" style={{ left: `${tipLeft}%`, top: 0, transform: `translateX(${tipLeft > 65 ? '-105%' : '8%'})` }}>{readout(cur)}</div>}
    </div>
  )
}
