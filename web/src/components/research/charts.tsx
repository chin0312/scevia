/* Shared research visuals: donut with legend, heatmap, two-set Venn, paired and diverging bars, stacked area.
   Presentation only: every value is computed upstream (finance.ts for the Sample portfolio, the backend otherwise) and
   passed in already labelled. A missing value is `null` and is drawn as unavailable, never as zero. */
import { useRef, useState, type ReactNode } from 'react'
import { Donut, useWidth } from '../charts'
import { cx } from '../ui'
import { colorAt } from './Treemap'

const pct = (v: number) => `${(v * 100).toFixed(1)}%`

/* ---------- Donut with legend ---------- */
export interface LegendSlice { key: string; label: string; value: number; display: string; share: number | null; color?: string }
/** Where a donut sits decides how much of its card it takes. One chart implementation and one set of semantics; each
 *  context only sets the chart size, ring and legend layout.
 *  - featured: Portfolio Composition. The same size as the Overview allocation donut; the legend takes the rest of
 *    the row, with a share bar per group.
 *  - compact: a supporting split (repeated and single exposure). Small and secondary to the figures beside it.
 *  - comparison: one of a pair (portfolio or scenario comparison); sized to its half of the row.
 *  - summary: Overview allocation. */
export type DonutVariant = 'featured' | 'compact' | 'comparison' | 'summary'
export const DONUT_LAYOUT: Record<DonutVariant, { min: number; max: number; share: number; ring: number; stackBelow: number }> = {
  featured: { min: 168, max: 208, share: 0.28, ring: 10, stackBelow: 560 },
  compact: { min: 112, max: 140, share: 0.3, ring: 9, stackBelow: 360 },
  comparison: { min: 136, max: 168, share: 0.34, ring: 9, stackBelow: 460 },
  summary: { min: 160, max: 208, share: 0.4, ring: 10, stackBelow: 420 },
}
export const donutSize = (variant: DonutVariant, width: number) => {
  const l = DONUT_LAYOUT[variant], stacked = width < l.stackBelow
  const size = Math.round(Math.max(l.min, Math.min(l.max, stacked ? width * 0.62 : width * l.share)))
  return { size, thickness: Math.max(10, Math.round(size / l.ring)), stacked }
}
/** Stable colours for groups that appear in more than one chart (both sides of a comparison): the colour follows the
 *  group key in one shared order, never each chart's own ranking. */
export function stableColors(keys: string[]): Map<string, string> {
  return new Map([...new Set(keys)].map((k, i) => [k, colorAt(i)]))
}
/** Donut beside a ranked legend, laid out for its context (`variant`). Hover on either highlights the slice;
    selecting either calls `onSelect` (drill-down). Amounts and percentages sit in aligned columns. */
export function DonutLegend({ slices, center, onSelect, selected, label, variant = 'featured' }: { slices: LegendSlice[]; center: ReactNode; onSelect?: (k: string) => void; selected?: string | null; label: string; variant?: DonutVariant }) {
  const [hot, setHot] = useState<string | null>(null)
  const [ref, w] = useWidth<HTMLDivElement>(640)
  const { size, thickness, stacked } = donutSize(variant, w)
  const parts = slices.filter((s) => s.value > 0).map((s, i) => ({ key: s.key, value: s.value, color: s.color ?? colorAt(i) }))
  const colorOf = new Map(parts.map((p) => [p.key, p.color]))
  const active = hot ?? selected ?? null
  // A featured legend with many groups uses two columns when the row is wide enough, instead of a long scrolling list.
  const columns = variant === 'featured' && !stacked && slices.length > 8 && w - size > 640 ? 2 : 1
  return (
    <div ref={ref} className={cx('dl', `dl-${variant}`, stacked && 'dl-stack')} role="group" aria-label={label}
      style={stacked ? undefined : { gridTemplateColumns: `${size}px minmax(0, 1fr)` }}>
      <div className="dl-chart" aria-hidden="true"><Donut parts={parts} size={size} thickness={thickness} center={center} active={active} onHover={setHot} onSelect={onSelect} /></div>
      <ul className={cx('dl-legend', columns === 2 && 'dl-cols')}>
        {slices.map((s) => (
          <li key={s.key}>
            <button type="button" className={cx('dl-item', active === s.key && 'hot')} aria-pressed={selected === s.key}
              onPointerEnter={() => setHot(s.key)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(s.key)} onBlur={() => setHot(null)} onClick={() => onSelect?.(s.key)}>
              <i className="dl-sw" style={{ background: colorOf.get(s.key) ?? 'var(--color-border-strong)' }} />
              <span className="dl-l" title={s.label}>{s.label}</span>
              <span className="dl-bar" aria-hidden="true"><b style={{ width: `${Math.max(0, Math.min(1, s.share ?? 0)) * 100}%`, background: colorOf.get(s.key) ?? 'var(--color-border-strong)' }} /></span>
              <span className="tnum dl-v">{s.display}</span>
              <span className="tnum t3 dl-p">{s.share == null ? '—' : pct(s.share)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ---------- Heatmap ---------- */
export interface HeatCell { value: number | null; n: number; display: string; sub?: string
  /** How the cell's sample is read aloud, e.g. "3 resolved trades of 7 trades"; defaults to "n unit". */
  nText?: string }
export interface HeatAxis { key: string; label: string }
/** A genuine two-dimensional heatmap. Colour intensity is |value| / max |value| over qualified cells. Cells below `minN`
 *  are drawn faded and excluded from the scale; empty cells (no observations) say so instead of showing zero. */
export function Heatmap({ rows, cols, cell, scale, minN, onCell, label, rowHead, valueLabel, empty = 'No trades', unit = 'observations', compact }: {
  rows: HeatAxis[]; cols: HeatAxis[]; cell: (r: string, c: string) => HeatCell | null; scale: 'diverging' | 'sequential'; minN: number; empty?: string; unit?: string; compact?: boolean
  onCell?: (r: string, c: string) => void; label: string; rowHead: string; valueLabel: string
}) {
  const all = rows.flatMap((r) => cols.map((c) => cell(r.key, c.key))).filter((x): x is HeatCell => !!x && x.value != null && x.n >= minN)
  const max = Math.max(0, ...all.map((x) => Math.abs(x.value!)))
  const fill = (x: HeatCell) => {
    if (x.value == null || !max) return undefined
    const a = Math.round(15 + 70 * (Math.abs(x.value) / max))
    const base = scale === 'sequential' ? 'var(--color-data-1)' : x.value >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)'
    return `color-mix(in srgb, ${base} ${a}%, transparent)`
  }
  return (
    <div className="hm">
      <div className="dt-wrap"><table className={cx('dt matrix-t hm-t', compact && 'compact')} aria-label={label}>
        <thead><tr><th scope="col">{rowHead}</th>{cols.map((c) => <th key={c.key} scope="col" className="r">{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key}><th scope="row">{r.label}</th>
            {cols.map((c) => {
              const x = cell(r.key, c.key)
              if (!x || x.n === 0) return <td key={c.key} className="mx-cell mx-empty r">{empty}</td>
              const sparse = x.n < minN
              return (
                <td key={c.key} className={cx('mx-cell', sparse && 'sparse')}>
                  <button type="button" className="mx-btn" onClick={() => onCell?.(r.key, c.key)}
                    aria-label={`${r.label}, ${c.label}: ${valueLabel} ${x.display}, ${x.nText ?? `${x.n} ${unit}`}${sparse ? ', below the minimum sample' : ''}. Open`}>
                    {!sparse && <span className="mx-fill" style={{ background: fill(x) }} />}
                    <b>{x.display}</b><small className="t3">{x.sub ?? `${x.n}`}</small>
                  </button>
                </td>
              )
            })}
          </tr>
        ))}</tbody>
      </table></div>
      <div className="hm-key t3" aria-hidden="true">
        {scale === 'diverging' ? <><i className="hm-sw loss" /> Lower <i className="hm-sw gain" /> Higher</> : <><i className="hm-sw seq-lo" /> Lower <i className="hm-sw seq-hi" /> Higher</>}
        {minN > 1 && <span>Faded cells have fewer than {minN} {unit} and are left out of the colour scale.</span>}
      </div>
    </div>
  )
}

/* ---------- Two-set Venn ---------- */
export type VennRegion = 'a' | 'both' | 'b'
/** Fixed geometry: two equal circles, so area never implies a value. Each region is a button; the figures are stated. */
export function Venn({ a, b, values, selected, onSelect, label }: {
  a: string; b: string; values: Record<VennRegion, { count: number | string; detail: string }>; selected?: VennRegion | null; onSelect?: (r: VennRegion) => void; label?: string
}) {
  const W = 360, H = 200, R = 82, ca = 140, cb = 220, cy = 100
  const reg = (r: VennRegion, title: string) => onSelect ? ({
    role: 'button', tabIndex: 0, 'aria-pressed': selected === r, 'aria-label': `${title}: ${values[r].count}, ${values[r].detail}`,
    className: cx('venn-r', selected === r && 'on'), onClick: () => onSelect(r),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r) } },
  }) : {}
  return (
    <div className="venn">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role={label ? 'img' : undefined} aria-label={label}>
        <defs><clipPath id="venn-a"><circle cx={ca} cy={cy} r={R} /></clipPath></defs>
        <circle cx={ca} cy={cy} r={R} {...reg('a', `Only in ${a}`)} style={{ fill: 'color-mix(in srgb, var(--color-data-1) 30%, transparent)' }} />
        <circle cx={cb} cy={cy} r={R} {...reg('b', `Only in ${b}`)} style={{ fill: 'color-mix(in srgb, var(--color-data-2) 30%, transparent)' }} />
        <circle cx={cb} cy={cy} r={R} clipPath="url(#venn-a)" {...reg('both', 'In both')} style={{ fill: 'color-mix(in srgb, var(--color-data-3) 45%, transparent)' }} />
        <text x={ca - 36} y={cy} textAnchor="middle" className="venn-n">{values.a.count}</text>
        <text x={(ca + cb) / 2} y={cy} textAnchor="middle" className="venn-n">{values.both.count}</text>
        <text x={cb + 36} y={cy} textAnchor="middle" className="venn-n">{values.b.count}</text>
        <text x={ca - 36} y={cy + 18} textAnchor="middle" className="venn-s">{label ? 'A unmatched' : 'only A'}</text>
        <text x={(ca + cb) / 2} y={cy + 18} textAnchor="middle" className="venn-s">both</text>
        <text x={cb + 36} y={cy + 18} textAnchor="middle" className="venn-s">{label ? 'B unmatched' : 'only B'}</text>
      </svg>
      <dl className="venn-legend">
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-1)' }} />A: {a}</dt><dd className="t3">{values.a.detail}</dd></div>
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-3)' }} />Both</dt><dd className="t3">{values.both.detail}</dd></div>
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-2)' }} />B: {b}</dt><dd className="t3">{values.b.detail}</dd></div>
      </dl>
    </div>
  )
}

/* ---------- Weighted-overlap Venn (proportional) ---------- */
/** Shared area of two equal circles of radius 1 at centre distance `d`, as a share of one circle's area. */
export function lensShare(d: number): number {
  if (d >= 2) return 0
  if (d <= 0) return 1
  return (2 * Math.acos(d / 2) - (d / 2) * Math.sqrt(4 - d * d)) / Math.PI
}
/** Centre distance (in radii, 0..2) at which the shared area equals `ratio` of either circle. Bisection: the lens
 *  share falls monotonically with distance. Rounding just outside 0..1 is clamped. */
export function overlapDistance(ratio: number): number {
  const t = Math.min(1, Math.max(0, ratio))
  if (t <= 0) return 2
  if (t >= 1) return 0
  let lo = 0, hi = 2
  for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (lensShare(mid) > t) lo = mid; else hi = mid }
  return (lo + hi) / 2
}
/** Two equal circles, one per independently normalized selection, whose shared area is the backend's weighted overlap
 *  (Σ min(weight in A, weight in B)). At 0% the circles are apart, at 100% they coincide. Figures sit outside the circles
 *  so they never collide; names are in the legend. Takes only a known ratio: an unavailable overlap is never drawn. */
export function WeightedVenn({ a, b, ratio, fmt }: { a: string; b: string; ratio: number; fmt: (v: number) => string }) {
  const W = 360, H = 232, R = 66, GAP = 14, cy = 118
  const t = Math.min(1, Math.max(0, ratio))
  const d = t <= 0 ? 2 * R + GAP : overlapDistance(t) * R
  const ca = W / 2 - d / 2, cb = W / 2 + d / 2
  const unmatched = fmt(1 - t)
  return (
    <div className="venn">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role="img"
        aria-label={`Weighted overlap: ${fmt(t)} of each selection is shared. ${unmatched} of A and ${unmatched} of B are unmatched.`}>
        <defs><clipPath id="wvenn-a"><circle cx={ca} cy={cy} r={R} /></clipPath></defs>
        <circle cx={ca} cy={cy} r={R} className="venn-c" style={{ fill: 'color-mix(in srgb, var(--color-data-1) 30%, transparent)' }} />
        <circle cx={cb} cy={cy} r={R} className="venn-c" style={{ fill: 'color-mix(in srgb, var(--color-data-2) 30%, transparent)' }} />
        {t > 0 && <circle cx={cb} cy={cy} r={R} clipPath="url(#wvenn-a)" className="venn-c" style={{ fill: 'color-mix(in srgb, var(--color-data-3) 55%, transparent)' }} />}
        <text x={W / 2} y={22} textAnchor="middle" className="venn-n">{fmt(t)} shared</text>
        <text x={4} y={H - 22} className="venn-k">A</text>
        <text x={4} y={H - 6} className="venn-s">{unmatched} unmatched</text>
        <text x={W - 4} y={H - 22} textAnchor="end" className="venn-k">B</text>
        <text x={W - 4} y={H - 6} textAnchor="end" className="venn-s">{unmatched} unmatched</text>
      </svg>
      <dl className="venn-legend">
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-1)' }} />A: {a}</dt><dd className="t3">{unmatched} unmatched</dd></div>
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-3)' }} />Shared</dt><dd className="t3">{fmt(t)} of each</dd></div>
        <div><dt><i className="dl-sw" style={{ background: 'var(--color-data-2)' }} />B: {b}</dt><dd className="t3">{unmatched} unmatched</dd></div>
      </dl>
    </div>
  )
}

/* ---------- Paired and diverging bars ---------- */
export interface PairRow { key: string; label: string; a: number | null; b: number | null }
/** `paired`: A and B weights side by side on a shared 0..max axis. `diverging`: B − A around zero. Unavailable sides
 *  are marked, and the difference is unavailable when either side is. */
export function PairedBars({ rows, mode, a, b, onRow, fmt = pct }: { rows: PairRow[]; mode: 'paired' | 'diverging'; a: string; b: string; onRow?: (k: string) => void; fmt?: (v: number) => string }) {
  const max = Math.max(1e-9, ...rows.flatMap((r) => mode === 'paired' ? [r.a ?? 0, r.b ?? 0] : [r.a != null && r.b != null ? Math.abs(r.b - r.a) : 0]))
  return (
    <div className="pb" role="list" aria-label={mode === 'paired' ? `${a} and ${b} side by side` : `Difference, ${b} minus ${a}`}>
      {mode === 'paired' && <div className="pb-key t3" aria-hidden="true"><span><i className="dl-sw" style={{ background: 'var(--color-data-1)' }} />{a}</span><span><i className="dl-sw" style={{ background: 'var(--color-data-2)' }} />{b}</span></div>}
      {rows.map((r) => {
        const d = r.a != null && r.b != null ? r.b - r.a : null
        const body = mode === 'paired' ? <>
          <span className="pb-l">{r.label}</span>
          <span className="pb-bars">
            <span className="pb-bar"><i style={{ width: `${((r.a ?? 0) / max) * 100}%`, background: 'var(--color-data-1)' }} /><small className="tnum">{r.a == null ? 'Unavailable' : fmt(r.a)}</small></span>
            <span className="pb-bar"><i style={{ width: `${((r.b ?? 0) / max) * 100}%`, background: 'var(--color-data-2)' }} /><small className="tnum">{r.b == null ? 'Unavailable' : fmt(r.b)}</small></span>
          </span>
        </> : <>
          <span className="pb-l">{r.label}</span>
          <span className="pb-div">
            <span className="pb-half neg">{d != null && d < 0 && <i style={{ width: `${(-d / max) * 100}%` }} />}</span>
            <span className="pb-half pos">{d != null && d > 0 && <i style={{ width: `${(d / max) * 100}%` }} />}</span>
          </span>
          <small className="tnum pb-v">{d == null ? 'Unavailable' : `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmt(Math.abs(d)).replace(/^-/, '')}`}</small>
        </>
        return <div role="listitem" key={r.key}>{onRow ? <button type="button" className={cx('pb-row', mode)} onClick={() => onRow(r.key)}>{body}</button> : <div className={cx('pb-row', mode)}>{body}</div>}</div>
      })}
    </div>
  )
}

/* ---------- Stacked area (allocation history) ---------- */
/** `weights`, when given, are the source's own shares of its stated denominator: the percent view draws them as they
 *  are (a sum under 100% means something outside these groups, such as cash or unmapped positions, holds the rest). */
export interface AreaSeries { key: string; label: string; values: (number | null)[]; weights?: (number | null)[]; color?: string }
/** Stacked allocation over time. A value of 0 is a confirmed zero; null is a missing observation. A date where any group
 *  is missing is a gap, never zero-filled and renormalised. `partial` marks dates whose source covers known values only
 *  (they're drawn on the known subset and flagged below the axis). */
export function StackedArea({ dates, series, percent, picked, onPick, fmt, label, partial }: {
  dates: string[]; series: AreaSeries[]; percent: boolean; picked: number; onPick: (i: number) => void; fmt: (v: number) => string; label: string; partial?: boolean[]
}) {
  const [ref, w] = useWidth<HTMLDivElement>(720)
  const svg = useRef<SVGSVGElement>(null)
  const H = 240, P = { l: 52, r: 12, t: 10, b: 24 }, n = dates.length
  const totals = dates.map((_, i) => { const v = series.map((s) => s.values[i]); return v.some((x) => x == null) ? null : v.reduce<number>((a, x) => a + x!, 0) })
  const own = percent && series.length > 0 && series.every((s) => s.weights)
  const val = (s: AreaSeries, i: number) => { const t = totals[i]; if (t == null) return null; const v = s.values[i]!; return percent ? (own ? s.weights![i] ?? null : t > 0 ? v / t : null) : v }
  const top = percent ? 1 : Math.max(1e-9, ...totals.map((t) => t ?? 0))
  const x = (i: number) => P.l + (n <= 1 ? 0 : (i / (n - 1)) * (w - P.l - P.r))
  const y = (v: number) => P.t + (1 - v / top) * (H - P.t - P.b)
  const cum = dates.map((_, i) => { let acc = 0; return series.map((s) => { const v = val(s, i); if (v == null) return null; acc += v; return acc }) })
  const area = (k: number) => {
    const segs: string[] = []; let up: string[] = [], down: string[] = []
    const flush = () => { if (up.length) segs.push(`M${up.join('L')}L${down.reverse().join('L')}Z`); up = []; down = [] }
    for (let i = 0; i < n; i++) {
      const hi = cum[i][k], lo = k ? cum[i][k - 1] : 0
      if (hi == null || lo == null) { flush(); continue }
      up.push(`${x(i).toFixed(1)},${y(hi).toFixed(1)}`); down.push(`${x(i).toFixed(1)},${y(lo).toFixed(1)}`)
    }
    flush(); return segs.join('')
  }
  const ticks = percent ? [0, 0.25, 0.5, 0.75, 1] : [0, top / 2, top]
  const pickAt = (e: React.MouseEvent) => { const r = svg.current!.getBoundingClientRect(); const vx = ((e.clientX - r.left) / r.width) * w; onPick(Math.max(0, Math.min(n - 1, Math.round(((vx - P.l) / (w - P.l - P.r)) * (n - 1))))) }
  const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 90))))
  // End labels sit inside the plot (first starts at it, last ends at it) so neither is clipped; a label equal to the
  // previous shown one (two cutoffs on the same day) isn't repeated.
  const xTicks = dates.map((_, i) => i).filter((i) => i % step === 0 || i === n - 1)
    .filter((i, k, all) => k === 0 || dates[i] !== dates[all[k - 1]])
  return (
    <div className="sa" ref={ref}>
      <svg ref={svg} viewBox={`0 0 ${w} ${H}`} width="100%" role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={picked} aria-valuetext={dates[picked]}
        onClick={pickAt} onKeyDown={(e) => { if (e.key === 'ArrowLeft') onPick(Math.max(0, picked - 1)); else if (e.key === 'ArrowRight') onPick(Math.min(n - 1, picked + 1)); else return; e.preventDefault() }}>
        <g className="axis">
          {ticks.map((t) => <g key={t}><line className="grid-l" x1={P.l} x2={w - P.r} y1={y(t)} y2={y(t)} strokeDasharray="2 4" /><text x={P.l - 8} y={y(t) + 4} textAnchor="end">{percent ? `${Math.round(t * 100)}%` : fmt(t)}</text></g>)}
          {xTicks.map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'}>{dates[i]}</text>)}
        </g>
        {series.map((s, k) => <path key={s.key} d={area(k)} style={{ fill: s.color ?? colorAt(k), fillOpacity: 0.75 }} />)}
        {partial?.map((p, i) => p && <rect key={i} className="sa-partial" x={x(i) - 3} y={H - P.b + 1} width={6} height={4} />)}
        <line x1={x(picked)} x2={x(picked)} y1={P.t} y2={H - P.b} style={{ stroke: 'var(--color-text-primary)' }} strokeWidth={1.5} />
      </svg>
    </div>
  )
}
