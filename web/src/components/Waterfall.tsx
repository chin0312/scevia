/* A reconciling waterfall: each step floats from the running total, and total steps start at zero. The steps must add
   up to the total they precede (the caller supplies a reconciled decomposition, e.g. attributionBridge). */
import { useWidth } from './charts'
import { niceTicks } from '../lib/timescale'

export interface WaterfallStep { key: string; label: string; value: number; total?: boolean; onClick?: () => void }

export function Waterfall({ label, steps, fmt, yFmt, h = 180 }: { label: string; steps: WaterfallStep[]; fmt: (v: number) => string; yFmt: (v: number) => string; h?: number }) {
  const [wrap, w] = useWidth<HTMLDivElement>(560)
  const P = { l: 56, r: 8, t: 18, b: 40 }
  let run = 0
  const bars = steps.map((s) => { const from = s.total ? 0 : run, to = s.total ? s.value : run + s.value; if (!s.total) run = to; return { ...s, from, to } })
  const vals = bars.flatMap((b) => [b.from, b.to, 0])
  const nt = niceTicks(Math.min(...vals), Math.max(...vals), 4)
  const y = (v: number) => P.t + (1 - (v - nt.lo) / (nt.hi - nt.lo)) * (h - P.t - P.b)
  const slot = (w - P.l - P.r) / Math.max(1, bars.length), bw = Math.min(72, slot * 0.6)
  return (
    <div className="chart waterfall" ref={wrap}>
      <svg role="img" aria-label={`${label}: ${bars.map((b) => `${b.label} ${fmt(b.value)}`).join(', ')}`} viewBox={`0 0 ${w} ${h}`} width="100%">
        <g className="axis">{nt.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={y(t)} y2={y(t)} strokeDasharray={t === 0 ? undefined : '2 4'} /><text x={P.l - 8} y={y(t) + 4} textAnchor="end">{yFmt(t)}</text></g>)}</g>
        {bars.map((b, i) => {
          const cx = P.l + slot * i + slot / 2, top = y(Math.max(b.from, b.to)), bot = y(Math.min(b.from, b.to))
          const cls = b.total ? 'wf-total' : b.value >= 0 ? 'wf-up' : 'wf-down'
          return (
            <g key={b.key} className={b.onClick ? 'hoverable' : undefined} onClick={b.onClick}>
              <rect className={cls} x={cx - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} rx={3} />
              {i < bars.length - 1 && !bars[i + 1].total && <line className="wf-link" x1={cx + bw / 2} x2={cx + slot - bw / 2} y1={y(b.to)} y2={y(b.to)} />}
              <text className="wf-v" x={cx} y={top - 5} textAnchor="middle">{fmt(b.value)}</text>
              <text className="wf-l" x={cx} y={h - P.b + 14} textAnchor="middle">{(slot < 130 ? twoLines(b.label) : [b.label]).map((l, k) => <tspan key={k} x={cx} dy={k ? 12 : 0}>{l}</tspan>)}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Splits a label near its middle space so narrow slots don't overlap. */
function twoLines(s: string): string[] {
  const i = s.indexOf(' ', Math.floor(s.length / 2) - 3)
  return i > 0 ? [s.slice(0, i), s.slice(i + 1)] : [s]
}
