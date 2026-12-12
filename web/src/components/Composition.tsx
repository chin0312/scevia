/* Portfolio composition workspace, shared by the Sample and backend portfolios. It answers what the portfolio holds and
   how the investment is distributed; concentration statistics (HHI, effective groups, top-N) belong to Risk.
   - Breakdown: one classification dimension at a time on market value or cost basis, as a donut, a zoomable treemap or
     ranked bars. Event, market and position identities are treemap levels and drill-down targets, not breakdown tabs.
     Selecting a group opens its positions without changing scope.
   - Allocation history: stacked share (or amount) over time, a selected date, and drift from that date to now.
   The page supplies every amount and weight (finance.ts for Sample, the backend for a backend portfolio); this component
   only lays them out. A missing amount is unavailable, never 0%. */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Card, CardHeader, Seg, Tabs, cx } from './ui'
import { DonutLegend, PairedBars, StackedArea, type AreaSeries } from './research/charts'
import { Treemap, colorAt, type TreeNode } from './research/Treemap'

export interface CompositionChoice { id: string; label: string; unavailable?: string | null }
export interface CompositionViewRow { key: string; label: string; amount: string | null; weight: number | null; value?: number | null; sub?: string; count?: number; openable?: boolean }
/** One series per group; `partial[i]` marks a date whose source covers known values only. */
export interface HistoryInput { dates: string[]; labels: string[]; series: (AreaSeries & { weights: (number | null)[] })[]; partial?: boolean[] }

export interface CompositionProps {
  id?: string; title?: string; sub?: string; loading?: boolean
  /** Every dimension, in order; `primary` lists the ids shown in the strip, the rest go to the More menu. */
  dims: CompositionChoice[]; primary: string[]; dim: string; onDim: (id: string) => void
  bases: CompositionChoice[]; basis: string; onBasis: (id: string) => void
  rows: CompositionViewRow[] | null
  /** What the weights are a share of, e.g. "Known marked value of open positions: 7.87 USDC". */
  denominator: string | null
  /** Donut centre, e.g. the denominator total. */
  center?: ReactNode
  note?: ReactNode
  onViewChange?: (view: View) => void
  onChartChange?: (chart: Chart) => void
  unavailable?: ReactNode
  onOpen?: (key: string) => void
  /** Formats a numeric amount on the current basis (treemap labels). */
  fmtAmount: (v: number) => string
  /** Treemap on the selected basis; `unavailable` says why it can't be drawn on that basis (never switched silently). */
  tree?: { hierarchies: CompositionChoice[]; hierarchy: string; onHierarchy: (id: string) => void; root: TreeNode | null; unavailable?: string | null; onLeaf?: (n: TreeNode) => void }
  history?: { dims: CompositionChoice[]; dim: string; onDim: (id: string) => void; data: HistoryInput | null; loading?: boolean; unavailable?: string | null; fmt: (v: number) => string; note?: ReactNode; controls?: ReactNode }
}

const VIEWS = ['Breakdown', 'Allocation history'] as const
type View = (typeof VIEWS)[number]
const CHARTS = ['Donut', 'Treemap', 'Bars'] as const
type Chart = (typeof CHARTS)[number]
const pct = (w: number | null) => (w == null ? 'Unavailable' : `${(w * 100).toFixed(1)}%`)

export function CompositionExplorer(p: CompositionProps) {
  const [view, setView] = useState<View>('Breakdown')
  return (
    <Card id={p.id ?? 'composition'}>
      <CardHeader title={p.title ?? 'Portfolio composition'} sub={p.sub} info="Each group’s share of the stated denominator. A position without a known amount is counted and excluded, never valued at zero. Cash isn’t part of composition." />
      <div className="card-b comp">
        <Tabs label="Composition views" options={VIEWS} value={view} onChange={(next) => { setView(next); p.onViewChange?.(next); if (next === 'Breakdown') p.onChartChange?.('Donut') }} />
        {p.loading ? <div className="skeleton" style={{ height: 160 }} />
          : view === 'Breakdown' ? <Breakdown {...p} />
          : <History h={p.history} />}
      </div>
    </Card>
  )
}

/** Every dimension in one strip across the card, primary ones first; no menu. An unavailable dimension stays in place,
 *  disabled, with its reason as the tooltip. Arrow keys move between the available tabs. */
export function DimensionStrip({ dims, primary, value, onChange, label = 'Group by' }: { dims: CompositionChoice[]; primary: string[]; value: string; onChange: (id: string) => void; label?: string }) {
  const ordered = [...dims.filter((d) => primary.includes(d.id)), ...dims.filter((d) => !primary.includes(d.id))]
  const live = ordered.filter((d) => !d.unavailable)
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const i = live.findIndex((d) => d.id === id), n = live[(i + (e.key === 'ArrowRight' ? 1 : -1) + live.length) % live.length]
    onChange(n.id)
    ;(e.currentTarget.parentElement?.querySelector(`[data-dim="${n.id}"]`) as HTMLElement | null)?.focus()
  }
  return (
    <div className="dim-strip">
      <span className="ctl-label t3">{label}</span>
      <div className="tabs dim-tabs" role="tablist" aria-label={label}>
        {ordered.map((d) => (
          <button type="button" key={d.id} data-dim={d.id} role="tab" aria-selected={d.id === value} tabIndex={d.id === value ? 0 : -1}
            className={cx(d.id === value && 'on')} disabled={!!d.unavailable} title={d.unavailable ?? undefined}
            onClick={() => onChange(d.id)} onKeyDown={(e) => onKey(e, d.id)}>{d.label}</button>
        ))}
      </div>
    </div>
  )
}

function Breakdown(p: CompositionProps) {
  const [chart, setChart] = useState<Chart>('Donut')
  const basis = p.bases.find((b) => b.id === p.basis)
  const dim = p.dims.find((d) => d.id === p.dim)
  const isTree = chart === 'Treemap' && p.tree
  const byLabel = (list: CompositionChoice[], label: string) => list.find((x) => x.label === label)!.id
  return <>
    <div className="comp-bar">
      {isTree
        ? <Seg label="Hierarchy" options={p.tree!.hierarchies.map((h) => h.label)} value={p.tree!.hierarchies.find((h) => h.id === p.tree!.hierarchy)?.label ?? p.tree!.hierarchies[0].label} onChange={(l) => p.tree!.onHierarchy(byLabel(p.tree!.hierarchies, l))} />
        : <DimensionStrip dims={p.dims} primary={p.primary} value={p.dim} onChange={p.onDim} />}
    </div>
    <div className="comp-bar comp-bar-split">
      <div className="ctl"><span className="ctl-label t3">Measure</span><Seg label="Basis" options={p.bases.map((b) => b.label)} value={basis?.label ?? p.bases[0].label} onChange={(l) => p.onBasis(byLabel(p.bases, l))} /></div>
      <div className="ctl"><span className="ctl-label t3">Chart</span><Seg label="Chart" options={CHARTS.filter((c) => c !== 'Treemap' || p.tree)} value={chart} onChange={(next) => { setChart(next); p.onChartChange?.(next) }} /></div>
    </div>
    {isTree ? (p.tree!.unavailable || !p.tree!.root ? <p className="unavailable">{p.tree!.unavailable ?? 'No hierarchy to show.'}</p>
      : <Treemap root={p.tree!.root} fmt={p.fmtAmount} onLeaf={p.tree!.onLeaf} label="Composition treemap" />)
      : basis?.unavailable ? <p className="unavailable">{basis.label} is unavailable: {basis.unavailable}</p>
      : dim?.unavailable ? <p className="unavailable">{dim.label} is unavailable: {dim.unavailable}</p>
      : p.unavailable ? p.unavailable
      : !p.rows ? <div className="skeleton" style={{ height: 160 }} />
      : p.rows.length === 0 ? <p className="unavailable">No open positions to group.</p>
      : <>
        {p.denominator && <p className="t3 comp-denom">{p.denominator}</p>}
        {chart === 'Donut' ? <DonutLegend label={`Composition by ${dim?.label.toLowerCase()}`} slices={p.rows.map((r) => ({ key: r.key, label: r.label, value: r.value ?? 0, display: r.amount ?? 'Unavailable', share: r.weight }))}
            center={p.center ?? <><b>{p.rows.length}</b><small className="t3">{p.rows.length === 1 ? 'group' : 'groups'}</small></>}
            onSelect={(k) => { const r = p.rows!.find((x) => x.key === k); if (r?.openable !== false) p.onOpen?.(k) }} />
          : <RankedBars rows={p.rows} onOpen={p.onOpen} label={`Composition by ${dim?.label.toLowerCase()}`} />}
        {p.note && <div className="stale conc-note">{p.note}</div>}
      </>}
  </>
}

/** Ranked bars: group, amount, share and position count in one row; a row opens the group's positions. */
export function RankedBars({ rows, onOpen, label }: { rows: CompositionViewRow[]; onOpen?: (k: string) => void; label: string }) {
  return (
    <div role="list" aria-label={label} className="comp-bars">
      {rows.map((r) => {
        const n = r.count == null ? null : `${r.count} ${r.count === 1 ? 'position' : 'positions'}`
        const body = <>
          <span className="nm"><span title={r.label}>{r.label}{(r.sub ?? n) && <small className="t3" style={{ display: 'block' }}>{r.sub ?? n}</small>}</span></span>
          <div className="cbar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, r.weight ?? 0)) * 100}%` }} /></div>
          <span className="r tnum">{r.amount ?? <span className="t3">Unavailable</span>}</span><span className="r t3 tnum">{pct(r.weight)}</span>
        </>
        return onOpen && r.openable !== false
          ? <div role="listitem" key={r.key}><button type="button" className="conc conc-btn" onClick={() => onOpen(r.key)} aria-label={`${r.label}: ${r.amount ?? 'unavailable'}, ${pct(r.weight)}${n ? `, ${n}` : ''}. Show positions`}>{body}</button></div>
          : <div role="listitem" className="conc" key={r.key}>{body}</div>
      })}
    </div>
  )
}

/* ---------- Allocation history ---------- */
function History({ h }: { h: CompositionProps['history'] }) {
  const [abs, setAbs] = useState<'Share' | 'Amount'>('Share')
  const n = h?.data?.dates.length ?? 0
  const [picked, setPicked] = useState<number | null>(null)
  if (!h) return <p className="unavailable">Allocation history isn’t available for this portfolio.</p>
  const dim = h.dims.find((d) => d.id === h.dim)
  const at = Math.min(picked ?? Math.max(0, n - 13), Math.max(0, n - 1))
  return <>
    <div className="comp-bar">
      <Tabs label="History by" options={h.dims.filter((d) => !d.unavailable).map((d) => d.label)} value={dim?.label ?? h.dims[0].label} onChange={(l) => { const d = h.dims.find((x) => x.label === l)!; h.onDim(d.id) }} />
      <Seg label="Scale" options={['Share', 'Amount'] as const} value={abs} onChange={setAbs} />
    </div>
    {h.controls && <div className="comp-bar">{h.controls}</div>}
    {h.loading ? <div className="skeleton" style={{ height: 240 }} /> : h.unavailable ? <p className="unavailable">{h.unavailable}</p> : dim?.unavailable ? <p className="unavailable">{dim.label} is unavailable: {dim.unavailable}</p> : !h.data || n === 0 ? <p className="unavailable">No history to show.</p> : <>
      <StackedArea dates={h.data.labels} series={h.data.series} percent={abs === 'Share'} picked={at} onPick={setPicked} fmt={h.fmt} partial={h.data.partial} label="Allocation history. Use the arrow keys to choose a date" />
      {h.data.partial?.some(Boolean) && <p className="t3 comp-denom"><i className="dl-sw sa-partial-sw" aria-hidden="true" />{h.data.partial.filter(Boolean).length} of {n} dates cover known values only (a position was unmarked, unmapped or unconverted); their shares are of the known subset.</p>}
      <div className="sa-legend">{h.data.series.map((s, i) => <span key={s.key}><i className="dl-sw" style={{ background: s.color ?? colorAt(i) }} />{s.label}</span>)}</div>
      <h4 className="comp-h">{h.data.labels[at]} compared with {h.data.labels[n - 1]}</h4>
      <div className="comp-hist">
        <PairedBars mode="paired" a={h.data.labels[at]} b={h.data.labels[n - 1]} rows={h.data.series.map((s) => ({ key: s.key, label: s.label, a: s.weights[at], b: s.weights[n - 1] }))} />
        <div><p className="t3 comp-denom">Drift in share, now minus {h.data.labels[at]}</p>
          <PairedBars mode="diverging" a={h.data.labels[at]} b={h.data.labels[n - 1]} rows={h.data.series.map((s) => ({ key: s.key, label: s.label, a: s.weights[at], b: s.weights[n - 1] }))} /></div>
      </div>
      {h.note && <p className="t3 comp-denom">{h.note}</p>}
    </>}
  </>
}
