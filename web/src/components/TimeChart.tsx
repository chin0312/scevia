/* Time-aware chart: positions come from observation instants (dates or full UTC timestamps), so irregular or missing
   observations, minute or hourly data and series with different lengths share one axis. Unavailable values leave a
   gap. Optional interval bars (e.g. realized P&L per month) sit on their actual span and can be clicked.

   Interaction:
   - Pointer: moving inspects the nearest observation (synchronized through `hover` / `onHover`). A press that moves
     more than a few pixels becomes a drag that selects a range (`onSelect`); a press that doesn't is a click, so
     interval bars under the pointer still receive it. The drag keeps the pointer captured, so leaving the plot
     doesn't cancel it; Escape or a cancelled pointer does.
   - Touch: a tap inspects; a horizontal drag selects (vertical movement scrolls the page).
   - Keyboard: arrows move the inspected observation, Home / End jump to the ends, Shift + arrows extend a range that
     Enter applies, Enter on its own opens the interval bar at the inspected instant, Escape clears.
   Geometry is clipped to the plot area and the readout stays inside the chart. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useWidth } from './charts'
import { fmtInstant, nearest, niceTicks, observationDates, pathWithGaps, scaleTime, tickFormat, timeDomain, timeTicks, toMs, valueDomain, type TimePoint } from '../lib/timescale'

export interface TimeSeries { id: string; label: string; color: string; points: TimePoint[]; area?: number; dash?: string; step?: boolean; width?: number }
export interface TimeBar { from: string; to: string; v: number; color: string; label: string; onClick?: () => void }
export interface TimeMarker { t: string; label: string }

const DRAG_PX = 6

export function TimeChart({ label, series, bars = [], markers = [], domain, h = 260, yFmt, xFmt, includeZero = true, hover, onHover, selection, onSelect, readout }: {
  label: string; series: TimeSeries[]; bars?: TimeBar[]; markers?: TimeMarker[]; domain?: [string, string]; h?: number
  yFmt: (v: number) => string
  /** Optional tick label override. By default ticks and labels follow the domain's duration (times, days, months, years). */
  xFmt?: (t: string) => string
  includeZero?: boolean
  hover?: string | null; onHover?: (t: string | null) => void
  selection?: [string, string] | null; onSelect?: (from: string, to: string) => void
  /** Content for the inspected observation (shown in a tooltip). Defaults to its date or timestamp. */
  readout?: (t: string) => ReactNode
}) {
  const [wrap, w] = useWidth<HTMLDivElement>(720)
  const clip = `tc-${useId().replace(/:/g, '')}`
  const pts = series.map((s) => s.points)
  const vd = valueDomain([...pts.flat().map((p) => p.v), ...bars.map((b) => b.v)], includeZero)
  const nt = niceTicks(vd[0], vd[1], 4)
  // The value gutter fits the longest tick label (a currency code such as USDC is wider than a symbol).
  const P = { l: Math.max(56, Math.ceil(Math.max(...nt.ticks.map((t) => yFmt(t).length)) * 6.2) + 14), r: 12, t: 10, b: 24 }
  const dom = timeDomain([...pts, ...bars.map((b) => [{ t: b.from, v: 0 }, { t: b.to, v: 0 }])], domain)
  const x = scaleTime(dom, [P.l, w - P.r])
  const y = (v: number) => P.t + (1 - (v - nt.lo) / (nt.hi - nt.lo)) * (h - P.t - P.b)
  const dates = observationDates(pts.length ? pts : [[]])
  const [localHover, setLocalHover] = useState<string | null>(null)
  const cur = hover !== undefined ? hover : localHover
  const setHover = (t: string | null) => { if (onHover) onHover(t); else setLocalHover(t) }
  // Pointer press state: where it started, and whether it became a drag.
  const press = useRef<{ id: number; x0: number; t0: number; dragging: boolean } | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const [keySel, setKeySel] = useState<[string, string] | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const tAt = (clientX: number) => { const r = ref.current!.getBoundingClientRect(); const vx = ((clientX - r.left) / r.width) * w; return dom[0] + ((Math.max(P.l, Math.min(w - P.r, vx)) - P.l) / (w - P.l - P.r)) * (dom[1] - dom[0]) }
  const snap = (t: number) => (dates.length ? nearest(dates.map((d) => ({ t: d, v: 0 })), t)!.t : null)
  const endDrag = () => { press.current = null; setDrag(null) }

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    const t = tAt(e.clientX)
    setHover(snap(t))
    press.current = { id: e.pointerId, x0: e.clientX, t0: t, dragging: false }
  }
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const t = tAt(e.clientX)
    setHover(snap(t))
    const p = press.current
    if (!p || p.id !== e.pointerId || !onSelect) return
    if (!p.dragging && Math.abs(e.clientX - p.x0) > DRAG_PX) {
      p.dragging = true
      ref.current?.setPointerCapture?.(e.pointerId)
    }
    if (p.dragging) setDrag([p.t0, t])
  }
  const onUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = press.current
    if (p?.dragging && onSelect) {
      const a = Math.min(p.t0, tAt(e.clientX)), b = Math.max(p.t0, tAt(e.clientX))
      const from = snap(a), to = snap(b)
      if (from && to && from !== to) onSelect(from, to)
      suppressClick.current = true
    }
    if (p?.dragging) ref.current?.releasePointerCapture?.(e.pointerId)
    endDrag()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { if (keySel || cur) { e.stopPropagation(); setKeySel(null); setHover(null) } return }
    if (e.key === 'Enter') {
      if (keySel && onSelect && keySel[0] !== keySel[1]) { const [a, b] = [keySel[0], keySel[1]].sort((m, n) => toMs(m) - toMs(n)); onSelect(a, b); setKeySel(null); e.preventDefault(); return }
      const bar = cur ? bars.find((b) => b.onClick && toMs(b.from) <= toMs(cur) && toMs(cur) <= toMs(b.to)) : null
      if (bar) { e.preventDefault(); bar.onClick!() }
      return
    }
    if (!dates.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const i = cur ? dates.indexOf(cur) : -1
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? dates.length - 1
      : i < 0 ? (e.key === 'ArrowLeft' ? dates.length - 1 : 0) : Math.max(0, Math.min(dates.length - 1, i + (e.key === 'ArrowLeft' ? -1 : 1)))
    if (e.shiftKey && onSelect) setKeySel([keySel?.[0] ?? cur ?? dates[next], dates[next]])
    else setKeySel(null)
    setHover(dates[next])
  }
  const ks = keySel ? [toMs(keySel[0]), toMs(keySel[1])].sort((a, b) => a - b) : null
  const sel = drag ? [Math.min(...drag), Math.max(...drag)] : ks ?? (selection ? [toMs(selection[0]), toMs(selection[1])] : null)

  // Ticks follow the domain's duration; the caller may override the label text.
  const tickCount = w < 480 ? 3 : 5
  const allTicks = timeTicks(dom, tickCount)
  const allLabels = xFmt ? allTicks.map((t) => xFmt(new Date(t).toISOString())) : tickFormat(allTicks, dom, tickCount)
  // Drop ticks whose labels would overlap the previous kept one (estimated from label length), never the first.
  const CHAR = 6.2, GAP = 10
  const anchor = (px: number) => (px < P.l + 24 ? 'start' : px > w - P.r - 24 ? 'end' : 'middle')
  const extent = (i: number): [number, number] => { const px = x(allTicks[i]), len = allLabels[i].length * CHAR, a = anchor(px); return a === 'start' ? [px, px + len] : a === 'end' ? [px - len, px] : [px - len / 2, px + len / 2] }
  const keep: number[] = []
  allTicks.forEach((_, i) => { const j = keep.at(-1); if (j === undefined || extent(i)[0] >= extent(j)[1] + GAP) keep.push(i) })
  // Labels are formatted again for the kept ticks, so the year still appears where it changes.
  const ticks = keep.map((i) => allTicks[i]), tickLabels = xFmt ? keep.map((i) => allLabels[i]) : tickFormat(ticks, dom, tickCount)

  // Readout placement: next to the inspected instant, clamped inside the chart.
  const tip = useRef<HTMLDivElement>(null)
  const [tipX, setTipX] = useState(0)
  const curX = cur ? x(toMs(cur)) : 0
  useLayoutEffect(() => {
    if (!cur || !tip.current || !wrap.current) return
    const cw = wrap.current.clientWidth, tw = tip.current.offsetWidth, px = (curX / w) * cw
    const want = px + 12 + tw > cw ? px - 12 - tw : px + 12
    setTipX(Math.max(0, Math.min(cw - tw, want)))
  }, [cur, curX, w, wrap])

  return (
    <div className="chart tchart" ref={wrap}>
      <svg ref={ref} role="img" aria-label={label} tabIndex={0} viewBox={`0 0 ${w} ${h}`} width="100%"
        aria-keyshortcuts={onSelect ? 'ArrowLeft ArrowRight Home End Shift+ArrowLeft Shift+ArrowRight Enter Escape' : 'ArrowLeft ArrowRight Home End Escape'}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={endDrag}
        onPointerLeave={() => { if (!press.current?.dragging) { press.current = null; setHover(null) } }}
        onClickCapture={(e) => { if (suppressClick.current) { suppressClick.current = false; e.stopPropagation() } }}
        onKeyDown={onKey} onBlur={() => { setHover(null); setKeySel(null) }}>
        <defs><clipPath id={clip}><rect x={P.l} y={P.t - 4} width={Math.max(0, w - P.l - P.r)} height={h - P.t - P.b + 8} /></clipPath></defs>
        <g className="axis">
          {nt.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={y(t)} y2={y(t)} strokeDasharray={t === 0 ? undefined : '2 4'} /><text x={P.l - 8} y={y(t) + 4} textAnchor="end">{yFmt(t)}</text></g>)}
          {ticks.map((t, i) => <text key={t} x={x(t)} y={h - 6} textAnchor={anchor(x(t))}>{tickLabels[i]}</text>)}
        </g>
        {/* The hit area sits under the data so interval bars receive their own clicks. */}
        <rect className="hit" x={P.l} y={P.t} width={Math.max(0, w - P.l - P.r)} height={h - P.t - P.b} />
        <g clipPath={`url(#${clip})`}>
          {sel && <rect className="tsel" pointerEvents="none" x={x(sel[0])} y={P.t} width={Math.max(1, x(sel[1]) - x(sel[0]))} height={h - P.t - P.b} />}
          {bars.map((b) => { const x0 = x(toMs(b.from)), x1 = x(toMs(b.to)), bw = Math.max(2, (x1 - x0) * 0.6)
            return <rect key={`${b.from}${b.label}`} className={b.onClick ? 'tbar hoverable' : 'tbar'} x={x0 + (x1 - x0 - bw) / 2} y={Math.min(y(b.v), y(0))} width={bw} height={Math.max(1, Math.abs(y(b.v) - y(0)))} rx={3}
              style={{ fill: b.color }} aria-label={b.label} onClick={b.onClick} /> })}
          {series.map((s) => { const d = pathWithGaps(s.points, x, y, s.step); return d && (
            <g key={s.id} className="tseries">
              {s.area != null && s.points.every((p) => p.v != null) && <path d={`${d}V${y(includeZero ? 0 : nt.lo)}H${x(toMs(s.points[0].t))}Z`} style={{ fill: s.color, opacity: s.area }} />}
              <path d={d} fill="none" style={{ stroke: s.color }} strokeWidth={s.width ?? 2} strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />
              {s.points.filter((p) => p.v != null).length === 1 && s.points.filter((p) => p.v != null).map((p) => <circle key={p.t} cx={x(toMs(p.t))} cy={y(p.v as number)} r={3} style={{ fill: s.color }} />)}
            </g>) })}
          {markers.map((m) => <g key={m.t + m.label} className="tmark" pointerEvents="none"><line x1={x(toMs(m.t))} x2={x(toMs(m.t))} y1={P.t} y2={h - P.b} /><circle cx={x(toMs(m.t))} cy={h - P.b} r={3} /><title>{m.label}</title></g>)}
          {cur && <g pointerEvents="none">
            <line x1={curX} x2={curX} y1={P.t} y2={h - P.b} style={{ stroke: 'var(--color-border-strong)' }} strokeDasharray="2 3" />
            {series.map((s) => { const p = s.points.find((q) => q.t === cur); return p && p.v != null ? <circle key={s.id} cx={curX} cy={y(p.v)} r={4} style={{ fill: 'var(--color-bg-surface)', stroke: s.color }} strokeWidth={2} /> : null })}
          </g>}
        </g>
      </svg>
      {cur && <div ref={tip} className="tip" role="status" style={{ left: tipX, top: 0 }}>
        {readout ? readout(cur) : <div className="t3">{fmtInstant(cur)}</div>}
        {markers.filter((m) => m.t === cur).map((m) => <div key={m.label} className="t3">{m.label}</div>)}
      </div>}
    </div>
  )
}
