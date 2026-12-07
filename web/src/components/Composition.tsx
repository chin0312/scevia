/* Portfolio composition workspace, shared by the Sample and backend portfolios. Three views:
   - Breakdown: one dimension at a time (visible tab strip), on a chosen basis, as a donut, zoomable treemap, ranked bars
     or table. Selecting a group opens its positions without changing scope.
   - All positions: searchable, sortable, filterable and groupable table; a row opens the shared position detail.
   - Allocation history: stacked share (or absolute) over time, a selected date, and drift from that date to now.
   The page supplies every amount and weight (finance.ts for Sample, the backend for a backend portfolio); this component
   only lays them out. A missing amount is unavailable, never 0%. */
import { useMemo, useState, type ReactNode } from 'react'
import { Card, CardHeader, Seg, Tabs, cx } from './ui'
import { DonutLegend, PairedBars, StackedArea, type AreaSeries } from './research/charts'
import { Treemap, colorAt, type TreeNode } from './research/Treemap'

export interface CompositionChoice { id: string; label: string; unavailable?: string | null }
export interface CompositionViewRow { key: string; label: string; amount: string | null; weight: number | null; value?: number | null; sub?: string; count?: number; openable?: boolean }
export interface WorkspacePosition {
  id: string; label: string; venue: string; account: string; event: string; category: string; side: string
  quantity: string; cost: number | null; value: number | null; unrealized: number | null; weight: number | null; resolves: string | null
  costText: string; valueText: string; unrealizedText: string
}
export interface HistoryInput { dates: string[]; labels: string[]; series: (AreaSeries & { weights: (number | null)[] })[] }

export interface CompositionProps {
  id?: string; title?: string; sub?: string; loading?: boolean
  dims: CompositionChoice[]; dim: string; onDim: (id: string) => void
  bases: CompositionChoice[]; basis: string; onBasis: (id: string) => void
  rows: CompositionViewRow[] | null
  /** What the weights are a share of, e.g. "Known marked value of open positions, cash excluded: 7.87 USDC". */
  denominator: string | null
  concentration?: { largest: number | null; hhi: number | null; effective: number | null } | null
  note?: ReactNode
  unavailable?: ReactNode
  onOpen?: (key: string) => void
  /** Formats a numeric amount on the current basis (treemap labels and donut centre). */
  fmtAmount: (v: number) => string
  tree?: { hierarchies: CompositionChoice[]; hierarchy: string; onHierarchy: (id: string) => void; root: TreeNode | null; unavailable?: string | null; onLeaf?: (n: TreeNode) => void }
  positions?: { rows: WorkspacePosition[] | null; unavailable?: string | null; onOpen: (id: string) => void; fmt: (v: number) => string }
  history?: { dims: CompositionChoice[]; dim: string; onDim: (id: string) => void; data: HistoryInput | null; unavailable?: string | null; fmt: (v: number) => string; note?: string }
}

const VIEWS = ['Breakdown', 'All positions', 'Allocation history'] as const
type View = (typeof VIEWS)[number]
const CHARTS = ['Donut', 'Treemap', 'Bars', 'Table'] as const
type Chart = (typeof CHARTS)[number]
const pct = (w: number | null) => (w == null ? 'Unavailable' : `${(w * 100).toFixed(1)}%`)

export function CompositionExplorer(p: CompositionProps) {
  const [view, setView] = useState<View>('Breakdown')
  return (
    <Card id={p.id ?? 'composition'}>
      <CardHeader title={p.title ?? 'Portfolio composition'} sub={p.sub} info="Each group’s share of the stated denominator. A position without a known amount is counted and excluded, never valued at zero." />
      <div className="card-b comp">
        <Tabs label="Composition views" options={VIEWS} value={view} onChange={setView} />
        {p.loading ? <div className="skeleton" style={{ height: 160 }} />
          : view === 'Breakdown' ? <Breakdown {...p} />
          : view === 'All positions' ? <AllPositions p={p.positions} />
          : <History h={p.history} />}
      </div>
    </Card>
  )
}

function Breakdown(p: CompositionProps) {
  const [chart, setChart] = useState<Chart>('Donut')
  const basis = p.bases.find((b) => b.id === p.basis)
  const dim = p.dims.find((d) => d.id === p.dim)
  const isTree = chart === 'Treemap'
  const byLabel = (list: CompositionChoice[], label: string) => list.find((x) => x.label === label)!.id
  return <>
    <div className="comp-bar">
      {isTree && p.tree
        ? <Seg label="Hierarchy" options={p.tree.hierarchies.map((h) => h.label)} value={p.tree.hierarchies.find((h) => h.id === p.tree!.hierarchy)?.label ?? p.tree.hierarchies[0].label} onChange={(l) => p.tree!.onHierarchy(byLabel(p.tree!.hierarchies, l))} />
        : <Tabs label="Group by" options={p.dims.map((d) => d.label)} value={dim?.label ?? p.dims[0].label} onChange={(l) => p.onDim(byLabel(p.dims, l))} />}
    </div>
    <div className="comp-bar">
      <Seg label="Basis" options={p.bases.map((b) => b.label)} value={basis?.label ?? p.bases[0].label} onChange={(l) => p.onBasis(byLabel(p.bases, l))} />
      <Seg label="Chart" options={CHARTS.filter((c) => c !== 'Treemap' || p.tree)} value={chart} onChange={setChart} />
    </div>
    {isTree && p.tree ? (p.tree.unavailable || !p.tree.root ? <p className="unavailable">{p.tree.unavailable ?? 'No hierarchy to show.'}</p>
      : <Treemap root={p.tree.root} fmt={p.fmtAmount} onLeaf={p.tree.onLeaf} label="Composition treemap" />)
      : basis?.unavailable ? <p className="unavailable">{basis.label} is unavailable: {basis.unavailable}</p>
      : dim?.unavailable ? <p className="unavailable">{dim.label} is unavailable: {dim.unavailable}</p>
      : p.unavailable ? p.unavailable
      : !p.rows || p.rows.length === 0 ? <p className="unavailable">No open positions to group.</p>
      : <>
        {p.denominator && <p className="t3 comp-denom">{p.denominator}</p>}
        {p.concentration && <dl className="conc-stats">
          <div><dt>Largest group</dt><dd>{pct(p.concentration.largest)}</dd></div>
          <div><dt>HHI</dt><dd>{pct(p.concentration.hhi)}</dd></div>
          <div><dt>Effective groups</dt><dd>{p.concentration.effective == null ? 'Unavailable' : p.concentration.effective.toFixed(1)}</dd></div>
        </dl>}
        {chart === 'Donut' ? <DonutLegend label={`Composition by ${dim?.label.toLowerCase()}`} slices={p.rows.map((r) => ({ key: r.key, label: r.label, value: r.value ?? 0, display: r.amount ?? 'Unavailable', share: r.weight }))}
            center={<><b>{p.rows.length}</b><small className="t3">{p.rows.length === 1 ? 'group' : 'groups'}</small></>}
            onSelect={(k) => { const r = p.rows!.find((x) => x.key === k); if (r?.openable !== false) p.onOpen?.(k) }} />
          : chart === 'Bars' ? <Bars rows={p.rows} onOpen={p.onOpen} />
          : <GroupTable rows={p.rows} dim={dim?.label ?? 'Group'} onOpen={p.onOpen} />}
        {p.note && <div className="stale conc-note">{p.note}</div>}
      </>}
  </>
}

function Bars({ rows, onOpen }: { rows: CompositionViewRow[]; onOpen?: (k: string) => void }) {
  return (
    <div role="list" aria-label="Composition">
      {rows.map((r) => {
        const body = <>
          <span className="nm"><span title={r.label}>{r.label}{r.sub && <small className="t3" style={{ display: 'block' }}>{r.sub}</small>}</span></span>
          <div className="cbar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, r.weight ?? 0)) * 100}%` }} /></div>
          <span className="r tnum">{r.amount ?? <span className="t3">Unavailable</span>}</span><span className="r t3 tnum">{pct(r.weight)}</span>
        </>
        return onOpen && r.openable !== false
          ? <div role="listitem" key={r.key}><button type="button" className="conc conc-btn" onClick={() => onOpen(r.key)} aria-label={`${r.label}: ${pct(r.weight)}${r.count ? `, ${r.count} ${r.count === 1 ? 'position' : 'positions'}` : ''}. Show positions`}>{body}</button></div>
          : <div role="listitem" className="conc" key={r.key}>{body}</div>
      })}
    </div>
  )
}

function GroupTable({ rows, dim, onOpen }: { rows: CompositionViewRow[]; dim: string; onOpen?: (k: string) => void }) {
  return (
    <div className="dt-wrap"><table className="dt" aria-label={`Composition by ${dim.toLowerCase()}`}>
      <thead><tr><th scope="col">{dim}</th><th scope="col" className="r">Positions</th><th scope="col" className="r">Amount</th><th scope="col" className="r">Weight</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key}>
        <td className="mkt">{onOpen && r.openable !== false ? <button type="button" className="link" onClick={() => onOpen(r.key)}>{r.label}</button> : r.label}</td>
        <td className="r tnum">{r.count ?? '—'}</td><td className="r tnum">{r.amount ?? <span className="t3">Unavailable</span>}</td><td className="r tnum">{pct(r.weight)}</td>
      </tr>)}</tbody>
    </table></div>
  )
}

/* ---------- All positions ---------- */
type ColKey = 'venue' | 'account' | 'event' | 'category' | 'side' | 'quantity' | 'cost' | 'value' | 'unrealized' | 'weight' | 'resolves'
const COLS: { key: ColKey; label: string; num?: boolean }[] = [
  { key: 'venue', label: 'Venue' }, { key: 'account', label: 'Account' }, { key: 'event', label: 'Event' }, { key: 'category', label: 'Category' }, { key: 'side', label: 'Side' },
  { key: 'quantity', label: 'Quantity', num: true }, { key: 'cost', label: 'Cost basis', num: true }, { key: 'value', label: 'Market value', num: true },
  { key: 'unrealized', label: 'Unrealized', num: true }, { key: 'weight', label: 'Weight', num: true }, { key: 'resolves', label: 'Resolves' },
]
const DEFAULT_COLS: ColKey[] = ['venue', 'event', 'side', 'cost', 'value', 'unrealized', 'weight']
const GROUPS = ['None', 'Event', 'Category', 'Venue', 'Account'] as const
type Group = (typeof GROUPS)[number]

function AllPositions({ p }: { p: CompositionProps['positions'] }) {
  const [q, setQ] = useState('')
  const [venue, setVenue] = useState('All venues')
  const [group, setGroup] = useState<Group>('None')
  const [sort, setSort] = useState<{ key: ColKey | 'label'; dir: 1 | -1 }>({ key: 'value', dir: -1 })
  const [cols, setCols] = useState<ColKey[]>(DEFAULT_COLS)
  const [showCols, setShowCols] = useState(false)
  const rows = p?.rows ?? null
  const venues = useMemo(() => ['All venues', ...new Set((rows ?? []).map((r) => r.venue))], [rows])
  const shown = useMemo(() => {
    if (!rows) return []
    const needle = q.trim().toLowerCase()
    const cellOf = (r: WorkspacePosition, k: ColKey | 'label'): string | number | null => k === 'label' ? r.label : k === 'quantity' ? Number(r.quantity) : (r as unknown as Record<string, string | number | null>)[k]
    return rows.filter((r) => (venue === 'All venues' || r.venue === venue) && (!needle || [r.label, r.event, r.category, r.venue, r.account].some((s) => s.toLowerCase().includes(needle))))
      .sort((a, b) => {
        const x = cellOf(a, sort.key), y = cellOf(b, sort.key)
        if (x == null && y == null) return 0
        if (x == null) return 1 // unavailable always sorts last
        if (y == null) return -1
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir
      })
  }, [rows, q, venue, sort])
  if (!p) return <p className="unavailable">The position list isn’t available for this portfolio.</p>
  if (p.unavailable) return <p className="unavailable">{p.unavailable}</p>
  if (!rows) return <div className="skeleton" style={{ height: 160 }} />
  const groupKey = (r: WorkspacePosition) => group === 'Event' ? r.event : group === 'Category' ? r.category : group === 'Venue' ? r.venue : group === 'Account' ? r.account : ''
  const sections = group === 'None' ? [['', shown] as const] : [...shown.reduce((m, r) => m.set(groupKey(r), [...(m.get(groupKey(r)) ?? []), r]), new Map<string, WorkspacePosition[]>()).entries()]
  const visible = COLS.filter((c) => cols.includes(c.key))
  const th = (key: ColKey | 'label', label: string, num?: boolean) => (
    <th key={key} scope="col" className={cx(num && 'r')} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : num ? -1 : 1 }))}>{label}{sort.key === key && <span aria-hidden="true">{sort.dir === 1 ? ' ↑' : ' ↓'}</span>}</button>
    </th>)
  const cell = (r: WorkspacePosition, k: ColKey) => {
    switch (k) {
      case 'cost': return r.costText
      case 'value': return r.valueText
      case 'unrealized': return r.unrealized == null ? <span className="t3">Unavailable</span> : <span className={r.unrealized > 0 ? 'gain' : r.unrealized < 0 ? 'loss' : undefined}>{r.unrealizedText}</span>
      case 'weight': return pct(r.weight)
      case 'resolves': return r.resolves ?? '—'
      default: return r[k]
    }
  }
  return <>
    <div className="comp-bar pos-tools">
      <input className="text-input" type="search" maxLength={100} placeholder="Search positions" aria-label="Search positions" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className="select" aria-label="Venue" value={venue} onChange={(e) => setVenue(e.target.value)}>{venues.map((v) => <option key={v}>{v}</option>)}</select>
      <select className="select" aria-label="Group positions by" value={group} onChange={(e) => setGroup(e.target.value as Group)}>{GROUPS.map((g) => <option key={g} value={g}>{g === 'None' ? 'No grouping' : `Group by ${g.toLowerCase()}`}</option>)}</select>
      <button type="button" className="btn btn-sm" aria-expanded={showCols} aria-controls="pos-cols" onClick={() => setShowCols((s) => !s)}>Columns</button>
    </div>
    {showCols && <fieldset id="pos-cols" className="pos-cols"><legend className="sr-only">Visible columns</legend>
      {COLS.map((c) => <label key={c.key} className="chk"><input type="checkbox" checked={cols.includes(c.key)} onChange={(e) => setCols((s) => e.target.checked ? COLS.map((x) => x.key).filter((k) => k === c.key || s.includes(k)) : s.filter((k) => k !== c.key))} /> {c.label}</label>)}
    </fieldset>}
    <p className="t3 comp-denom" aria-live="polite">{shown.length === rows.length ? `${rows.length} ${rows.length === 1 ? 'position' : 'positions'}` : `${shown.length} of ${rows.length} positions`}</p>
    {shown.length === 0 ? <p className="unavailable">No positions match these filters.</p> :
      <div className="dt-wrap"><table className="dt pos-table" aria-label="All positions">
        <thead><tr>{th('label', 'Position')}{visible.map((c) => th(c.key, c.label, c.num))}</tr></thead>
        {sections.map(([g, rs]) => <tbody key={g || 'all'}>
          {group !== 'None' && <tr className="grp-row"><th scope="rowgroup" colSpan={visible.length + 1}>{g} <span className="t3">({rs.length})</span></th></tr>}
          {rs.map((r) => <tr key={r.id}>
            <td className="mkt"><button type="button" className="link" onClick={() => p.onOpen(r.id)}>{r.label}</button></td>
            {visible.map((c) => <td key={c.key} className={cx(c.num && 'r tnum')}>{cell(r, c.key)}</td>)}
          </tr>)}
        </tbody>)}
      </table></div>}
  </>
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
      <Tabs label="History by" options={h.dims.map((d) => d.label)} value={dim?.label ?? h.dims[0].label} onChange={(l) => { const d = h.dims.find((x) => x.label === l)!; h.onDim(d.id) }} />
      <Seg label="Scale" options={['Share', 'Amount'] as const} value={abs} onChange={setAbs} />
    </div>
    {h.unavailable ? <p className="unavailable">{h.unavailable}</p> : dim?.unavailable ? <p className="unavailable">{dim.label} is unavailable: {dim.unavailable}</p> : !h.data || n === 0 ? <p className="unavailable">No history to show.</p> : <>
      <StackedArea dates={h.data.labels} series={h.data.series} percent={abs === 'Share'} picked={at} onPick={setPicked} fmt={h.fmt} label="Allocation history. Use the arrow keys to choose a date" />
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
