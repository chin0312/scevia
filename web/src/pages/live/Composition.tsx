/* Portfolio composition and tracked attribution for a backend portfolio. Every amount and weight is the backend's
   (`allocation.*`, `allocationBases.*`, `trackedAttribution`); this file only chooses which one to show and labels it.
   Dimension × basis combinations the backend doesn't compute are unavailable, never derived here. */
import { useEffect, useMemo, useState } from 'react'
import { CompositionExplorer, type CompositionViewRow, type HistoryInput } from '../../components/Composition'
import { DIMENSIONS, DIMENSION_LABEL, HORIZONS, PRIMARY_DIMENSIONS, UNDERLYING_LABEL, type Dimension } from '../../lib/classification'
import { readAllocation, type AllocationHistory, type AllocationQuery, type HistoryBasis, type HistoryDimension } from '../../data/live/allocationHistory'
import { useReporting } from '../../lib/reporting'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { Card, CardHeader, Seg, Tabs, cx } from '../../components/ui'
import { LivePositionDetail } from './PositionDetail'
import { readPositionClassification, type PositionClassification } from '../../data/live/positionDetail'
import type { TreeNode } from '../../components/research/Treemap'
import { count } from '../../lib/text'
import { TRACKED_METRICS, type AllocationDimension, type Exposure, type InstrumentRow, type Performance, type TrackedGroup, type TrackedMetric } from '../../data/live/contracts'
import { day, native, num, reasonText, venueName } from './common'

const HIERARCHIES = [{ id: 'category', label: 'Category, position' }, { id: 'region', label: 'Region, event, position' }, { id: 'event', label: 'Event, position' }, { id: 'venue', label: 'Platform, position' }]
const key3 = (i: InstrumentRow) => `${i.venue}|${i.account}|${i.instrument}`

const titleOf = (i: InstrumentRow) => `${i.title ?? 'Unnamed instrument'}${i.outcome ? ` (${i.outcome.toUpperCase()})` : ''}`
/** Which instruments a group of a dimension contains, for drill-down. */
function members(exp: Exposure, dim: AllocationDimension, key: string): InstrumentRow[] {
  return exp.instruments.filter((i) => dim === 'byEvent' ? i.event === key : dim === 'byMarket' ? i.market === key : dim === 'byCategory' ? i.category === key
    : dim === 'byVenue' ? i.venue === key : dim === 'byAccount' ? JSON.stringify([i.venue, i.account]) === key
    : i.instrument === key || JSON.stringify([i.venue, i.account, i.instrument]) === key)
}
function labelOf(exp: Exposure, dim: AllocationDimension, key: string): string {
  const m = members(exp, dim, key)[0]
  if (dim === 'byVenue') return venueName(key)
  if (dim === 'byCategory') return key
  if (dim === 'byAccount') { try { const [v] = JSON.parse(key) as [string]; return `${venueName(v)} account` } catch { return 'Account' } }
  if (!m) return dim === 'byEvent' ? 'Unmapped event' : 'Unmapped'
  return dim === 'byInstrument' ? titleOf(m) : m.title ?? 'Unnamed'
}

type Basis = 'value' | 'gross' | 'cost' | 'count'
const BASES: Basis[] = ['value', 'gross', 'cost', 'count']
const BASIS_LABEL: Record<Basis, string> = { value: 'Market value', gross: 'Gross cost', cost: 'Cost with fees', count: 'Positions' }
const BASIS_QUERY: Record<Basis, HistoryBasis> = { value: 'marked_value', gross: 'gross_acquisition_notional', cost: 'fee_inclusive_basis', count: 'position_count' }
const BASIS_DENOMINATOR: Record<Basis, string> = { value: 'Known marked value of open positions', gross: 'Known gross acquisition cost of open positions', cost: 'Known cost basis, including fees, of open positions', count: 'Open positions' }
const HIST_BASES: { id: HistoryBasis; label: string; note: string }[] = [
  { id: 'marked_value', label: 'Market value', note: 'The backend’s marked value of open positions at each cutoff.' },
  { id: 'gross_acquisition_notional', label: 'Gross cost', note: 'Gross acquisition cost of the positions open at each cutoff, before fees.' },
  { id: 'fee_inclusive_basis', label: 'Cost with fees', note: 'Acquisition cost including fees, of the positions open at each cutoff.' },
  { id: 'position_count', label: 'Positions', note: 'The number of open positions in each group at each cutoff.' },
  { id: 'cash_inclusive', label: 'Value with cash', note: 'Marked value with cash balances as their own group, a separate view from position-only allocation.' },
]
const NEEDS_METADATA = 'needs backend classification'
/** Where each dimension's current groups come from: the exposure response, a one-cutoff allocation snapshot, or nowhere. */
const EXPOSURE_DIM: Partial<Record<Dimension, AllocationDimension>> = { category: 'byCategory', platform: 'byVenue', account: 'byAccount' }
const SNAPSHOT_DIM: Partial<Record<Dimension, HistoryDimension>> = { category: 'byCategory', underlying: 'byUnderlying', region: 'byRegion', platform: 'byVenue', outcome: 'byOutcome',
  subcategory: 'bySubcategory', horizon: 'byResolutionHorizon', settlement: 'bySettlementAsset', contract: 'byContractType', account: 'byAccount' }
const HIST_DIMS: Dimension[] = ['category', 'underlying', 'region', 'platform', 'outcome', 'subcategory', 'contract', 'horizon', 'account']
/** Dimensions whose membership comes from the backend's per-position classification (position detail), not exposure. */
const CLASSIFIED: Partial<Record<Dimension, keyof PositionClassification>> = { underlying: 'underlying', region: 'region', subcategory: 'subcategory', contract: 'contractType', horizon: 'resolutionHorizon' }
/** A backend classification id as people read it (`monetary_policy` → Monetary policy); horizons use the Risk bucket names. */
export const classLabel = (d: Dimension, id: string) => id === 'unmapped' || id === 'Unclassified' || id === 'unknown' && d !== 'horizon' ? 'Unclassified'
  : d === 'underlying' ? UNDERLYING_LABEL[id] ?? id.replaceAll('_', ' ')
  : d === 'horizon' ? HORIZONS.find(([k]) => k === id)?.[1] ?? id : d === 'subcategory' || d === 'contract' ? (id.charAt(0).toUpperCase() + id.slice(1)).replaceAll('_', ' ') : id

function useAllocation(portfolioId: string, q: AllocationQuery | null) {
  const key = q && JSON.stringify([portfolioId, q])
  const [st, setSt] = useState<{ key: string; v: AllocationHistory | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!q || !key) return
    let on = true
    readAllocation(portfolioId, q).then((v) => on && setSt({ key, v, error: null }), (e) => on && setSt({ key, v: null, error: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return !key ? null : st && st.key === key ? st : { key, v: null, error: null, loading: true as const }
}

export function LiveComposition({ exp, asset, portfolioId, asOf, from }: { exp: Exposure | null; asset: string; portfolioId: string; asOf: string; from: string | null }) {
  const [dim, setDim] = useState<Dimension>('category')
  const [basis, setBasis] = useState<Basis>('value')
  const [open, setOpen] = useState<string | null>(null)
  const [hier, setHier] = useState('category')
  const [histDim, setHistDim] = useState<Dimension>('category')
  const [deep, setDeep] = useState<string | null>(null)
  const fromExposure = basis === 'value' && EXPOSURE_DIM[dim] ? exp?.allocations[EXPOSURE_DIM[dim]!] : undefined
  const snapDim = !fromExposure && dim !== 'horizon' ? SNAPSHOT_DIM[dim] : undefined
  const snap = useAllocation(portfolioId, exp && snapDim ? { asset, asOf, from: asOf, dimension: snapDim, basis: basis === 'cost' ? 'fee_inclusive_basis' : 'marked_value', sampling: 'daily', limit: 1 } : null)
  const { currency: reporting } = useReporting()
  const [hBasis, setHBasis] = useState<HistoryBasis>('marked_value')
  const [hUnit, setHUnit] = useState<'native' | 'reporting'>('native')
  // Position counts have no currency; the backend refuses a reporting currency with them.
  const inReporting = hUnit === 'reporting' && hBasis !== 'position_count'
  const hist = useAllocation(portfolioId, exp && from ? { asset, ...(inReporting ? { currency: reporting } : {}), asOf, from, dimension: SNAPSHOT_DIM[histDim]!, basis: hBasis } : null)
  const hFmt = (v: number) => (hBasis === 'position_count' ? count(v, 'position') : inReporting ? native(String(v), reporting) : native(String(v), asset))
  const labelFor = (d: Dimension, id: string) => !exp ? id : id === 'unmapped' ? 'Unclassified' : d === 'platform' ? venueName(id) : d === 'account' ? labelOf(exp, 'byAccount', id) : d === 'outcome' ? id.toUpperCase() : classLabel(d, id)
  const membersOf = (d: Dimension, id: string): InstrumentRow[] | null => !exp ? null
    : d === 'category' ? exp.instruments.filter((i) => i.category === id) : d === 'platform' ? members(exp, 'byVenue', id) : d === 'account' ? members(exp, 'byAccount', id)
    : d === 'outcome' ? exp.instruments.filter((i) => i.outcome === id) : d === 'settlement' ? exp.instruments
    : d === 'horizon' ? (() => { const b = exp.timeline?.buckets.find((x) => x.bucket === id); return b ? exp.instruments.filter((i) => b.instrumentIds.includes(i.instrument)) : [] })() : null
  const view = useMemo((): { rows: CompositionViewRow[] | null; denominator: string | null; unavailable: string | null; note: string | null } => {
    const none = { rows: null, denominator: null, note: null }
    if (!exp) return { ...none, unavailable: null }
    const rowOf = (id: string, value: string | null, weight: number | null): CompositionViewRow => { const m = id === 'unmapped' ? null : membersOf(dim, id)
      return { key: id, label: labelFor(dim, id), amount: value == null ? null : native(value, asset), value: num(value), weight, count: m?.length, openable: !!m?.length } }
    if (fromExposure) {
      if (fromExposure.availability === 'unavailable') return { ...none, unavailable: 'No known marked value to allocate.' }
      return { rows: fromExposure.rows.map((r) => rowOf(r.id, r.knownValue, r.weight?.value ?? null)),
        denominator: `Known marked value of open positions: ${native(fromExposure.denominator, asset)}${fromExposure.availability === 'known_subset' ? ' (known values only)' : ''}`,
        note: [exp.unmarkedPositions == null ? 'Unmarked position count unavailable.' : exp.unmarkedPositions ? `${count(exp.unmarkedPositions, 'position')} without a mark excluded.` : '', fromExposure.coverage.unmappedHoldings ? `${count(fromExposure.coverage.unmappedHoldings, 'holding')} without ${DIMENSION_LABEL[dim].toLowerCase()} metadata (${native(fromExposure.coverage.unmappedKnownValue, asset)}).` : ''].filter(Boolean).join(' ') || null, unavailable: null }
    }
    if (dim === 'horizon') {
      if (basis === 'cost') return { ...none, unavailable: 'The backend groups the resolution schedule by marked value only.' }
      if (!exp.timeline) return { ...none, unavailable: 'The backend didn’t return the resolution schedule.' }
      const bs = exp.timeline.buckets.filter((b) => b.positions > 0), total = bs.reduce((a, b) => a + (num(b.knownValue) ?? 0), 0)
      // The buckets are the backend's; their shares are of the bucketed total, shown only when every bucket is marked.
      const marked = bs.every((b) => !b.unavailableMarks)
      return { rows: HORIZONS.flatMap(([k, l]) => { const b = bs.find((x) => x.bucket === k); return b ? [{ key: k, label: l, amount: native(b.knownValue, asset), value: num(b.knownValue), weight: marked && total > 0 ? (num(b.knownValue) ?? 0) / total : null, count: b.positions, openable: true }] : [] }),
        denominator: 'Known marked value by scheduled date (event catalog hints, not verified resolution times)', note: marked ? null : 'Some positions are unmarked, so shares aren’t shown.', unavailable: null }
    }
    if (!snapDim) return { ...none, unavailable: `${DIMENSION_LABEL[dim]} ${NEEDS_METADATA}.` }
    if (!snap || ('loading' in snap)) return { ...none, unavailable: null }
    if (snap.error) return { ...none, unavailable: `${DIMENSION_LABEL[dim]} couldn’t be loaded. ${snap.error}` }
    const it = snap.v!.items[0]
    if (!it || it.availability === 'unavailable') return { ...none, unavailable: reasonText(it?.reason ?? 'unavailable') }
    const counts = [it.unmarkedPositions ? `${count(it.unmarkedPositions, 'position')} without a mark` : '', it.unavailablePositions ? `${count(it.unavailablePositions, 'position')} without a ${basis === 'cost' ? 'known cost basis' : 'value'}` : '', it.unmappedPositions ? `${count(it.unmappedPositions, 'position')} unclassified` : ''].filter(Boolean)
    return { rows: it.rows.map((r) => rowOf(r.id, r.knownValue, r.weight)),
      denominator: `${basis === 'cost' ? 'Known cost basis, including fees,' : 'Known marked value'} of open positions: ${native(it.denominator, asset)}${it.availability === 'known_subset' ? ' (known values only)' : ''}`,
      note: counts.length ? `${counts.join(', ')}.` : null, unavailable: null }
  }, [exp, fromExposure, snapDim, snap, dim, basis, asset]) // eslint-disable-line react-hooks/exhaustive-deps
  // Treemap levels are the backend's own allocation rows; leaves are its per-position marked values. Marked value only.
  const root = useMemo((): TreeNode | null => {
    if (!exp) return null
    const leaf = (i: InstrumentRow): TreeNode => ({ key: key3(i), label: titleOf(i), value: num(i.knownMarketValue) ?? 0, leafId: key3(i), sub: i.knownMarketValue == null ? 'No known mark' : undefined })
    const level = (d: AllocationDimension, children: (id: string) => TreeNode[]): TreeNode[] | null => {
      const a = exp.allocations[d]; if (!a || a.availability === 'unavailable') return null
      return a.rows.map((r) => ({ key: `${d}:${r.id}`, label: labelOf(exp, d, r.id), value: num(r.knownValue) ?? 0, children: children(r.id) }))
    }
    const kids = hier === 'category' ? level('byCategory', (c) => level('byEvent', (e) => members(exp, 'byEvent', e).map(leaf))?.filter((n) => members(exp, 'byEvent', n.key.slice(8)).some((i) => i.category === c)) ?? members(exp, 'byCategory', c).map(leaf))
      : hier === 'event' ? level('byEvent', (id) => members(exp, 'byEvent', id).map(leaf))
      : level('byVenue', (v) => (exp.allocations.byAccount?.rows ?? []).filter((r) => { try { return (JSON.parse(r.id) as string[])[0] === v } catch { return false } })
          .map((r) => ({ key: `byAccount:${r.id}`, label: labelOf(exp, 'byAccount', r.id), value: num(r.knownValue) ?? 0, children: members(exp, 'byAccount', r.id).map(leaf) })))
    return kids && { key: 'root', label: 'All positions', value: num(exp.allocations.byEvent?.denominator) ?? 0, children: kids }
  }, [exp, hier])
  const historyData = useMemo((): HistoryInput | null => {
    const h = hist && !('loading' in hist) ? hist.v : null
    if (!h || !h.items.length) return null
    const ids = [...new Set(h.items.flatMap((it) => it.rows.map((r) => r.id)))]
    // A group absent from a complete or known-subset item is a confirmed zero within that item's scope; an unavailable
    // item is a gap for every group.
    return { dates: h.items.map((it) => it.asOf), labels: h.items.map((it) => day(it.asOf, { month: 'short', day: 'numeric' })), partial: h.items.map((it) => it.availability === 'known_subset'),
      series: ids.map((id) => ({ key: id, label: labelFor(histDim, id),
        values: h.items.map((it) => it.availability === 'unavailable' ? null : num(it.rows.find((r) => r.id === id)?.knownValue ?? '0')),
        weights: h.items.map((it) => it.availability === 'unavailable' ? null : it.rows.find((r) => r.id === id)?.weight ?? 0) })) }
  }, [hist, histDim]) // eslint-disable-line react-hooks/exhaustive-deps
  const historyCoverage = useMemo(() => {
    const h = hist && !('loading' in hist) ? hist.v : null
    if (!h) return ''
    const sum = (k: 'unmarkedPositions' | 'unmappedPositions' | 'missingConversions') => Math.max(0, ...h.items.map((it) => it[k] ?? 0))
    const parts = [sum('unmarkedPositions') ? `up to ${count(sum('unmarkedPositions'), 'unmarked position')}` : '', sum('unmappedPositions') ? `up to ${count(sum('unmappedPositions'), 'unclassified position')}` : '', sum('missingConversions') ? `up to ${count(sum('missingConversions'), 'missing conversion')}` : ''].filter(Boolean)
    return parts.length ? `Coverage: ${parts.join(', ')} at a cutoff, excluded there.` : ''
  }, [hist])
  const drill = exp && open ? membersOf(dim, open) ?? [] : []
  return <>
    <CompositionExplorer sub={exp ? `Open positions, ${asset}` : undefined} loading={!exp}
      dims={DIMENSIONS.filter((d) => EXPOSURE_DIM[d] || SNAPSHOT_DIM[d] || d === 'horizon').map((d) => ({ id: d, label: DIMENSION_LABEL[d], unavailable: null }))} primary={[...PRIMARY_DIMENSIONS]}
      dim={dim} onDim={(d) => { setDim(d as Dimension); setOpen(null) }}
      bases={(['value', 'cost'] as Basis[]).map((b) => ({ id: b, label: BASIS_LABEL[b] }))} basis={basis} onBasis={(b) => { setBasis(b as Basis); setOpen(null) }}
      rows={view.rows} denominator={view.denominator} note={view.note}
      center={view.rows?.length ? <><b>{native(String(view.rows.reduce((a, r) => a + (r.value ?? 0), 0)), asset)}</b><small className="t3">{BASIS_LABEL[basis].toLowerCase()}</small></> : undefined}
      unavailable={view.unavailable ? <p className="unavailable">{view.unavailable}</p> : undefined}
      onOpen={(k) => setOpen((o) => (o === k ? null : k))}
      fmtAmount={(v) => native(String(v), asset)}
      tree={{ hierarchies: HIERARCHIES, hierarchy: hier, onHierarchy: setHier, root: basis === 'value' ? root : null, onLeaf: (n) => n.leafId && setDeep(n.leafId),
        unavailable: basis === 'cost' ? 'The treemap uses the backend’s marked values; cost basis is shown in the donut and bars.' : exp && !root ? 'The backend didn’t return the allocation this hierarchy needs.' : null }}
      history={{ dims: HIST_DIMS.map((d) => ({ id: d, label: DIMENSION_LABEL[d] })), dim: histDim, onDim: (d) => setHistDim(d as Dimension), fmt: hFmt, data: historyData,
        controls: <>
          <Seg label="History basis" options={HIST_BASES.map((b) => b.id)} value={hBasis} onChange={setHBasis} render={(o) => HIST_BASES.find((b) => b.id === o)!.label} />
          <Seg label="History currency" options={['native', 'reporting'] as const} value={hBasis === 'position_count' ? 'native' : hUnit} onChange={setHUnit} disabled={(o) => (o === 'reporting' && hBasis === 'position_count' ? 'Position counts have no currency' : null)} render={(o) => (o === 'native' ? `${asset} only` : `All assets in ${reporting}`)} />
        </>,
        loading: !!hist && 'loading' in hist, unavailable: !from ? 'Allocation history needs an eligible period opening.' : hist?.error ? `Allocation history couldn’t be loaded. ${hist.error}` : null,
        note: <>{HIST_BASES.find((b) => b.id === hBasis)!.note} Each cutoff uses the positions held then and the classification known then. Shares are the backend’s, of its stated denominator; they aren’t rescaled to 100%.{historyCoverage ? ` ${historyCoverage}` : ''}</> }} />
    {deep && exp && <LivePositionDetail id={deep} exp={exp} asset={asset} onClose={() => setDeep(null)} />}
    {exp && open && <Card id="composition-positions" flush>
      <CardHeader title={`Positions in ${view.rows?.find((r) => r.key === open)?.label ?? 'this group'}`} sub={`${count(drill.length, 'position')}, ${BASIS_LABEL[basis].toLowerCase()}`} right={<button type="button" className="link" onClick={() => setOpen(null)}>Close</button>} />
      <div className="dt-wrap"><table className="dt" aria-label="Positions in this group">
        <thead><tr><th scope="col">Position</th><th scope="col">Platform</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r">Marked value</th></tr></thead>
        <tbody>{drill.map((i) => <tr key={`${i.account}|${i.instrument}`}><td className="mkt"><button type="button" className="link" onClick={() => setDeep(key3(i))}>{titleOf(i)}</button></td><td>{venueName(i.venue)}</td><td className="r tnum">{i.quantity}</td><td className="r">{native(i.basis, asset)}</td><td className="r">{native(i.knownMarketValue, asset)}</td></tr>)}</tbody>
      </table></div>
    </Card>}
  </>
}

const METRIC_LABEL: Record<TrackedMetric, string> = { grossUnrealized: 'Unrealized, before fees', netUnrealized: 'Unrealized, after fees', grossRealized: 'Realized, before fees', netRealized: 'Realized, after fees' }
/** Per-position change in tracked results between the period opening and ending, as the backend reports it. */
const ATTR_DIMS = ['Position', 'Event', 'Market', 'Category', 'Platform', 'Account'] as const
type AttrDim = (typeof ATTR_DIMS)[number]
const ATTR_GROUP: Record<Exclude<AttrDim, 'Position'>, TrackedGroup> = { Event: 'byEvent', Market: 'byMarket', Category: 'byCategory', Platform: 'byVenue', Account: 'byAccount' }
const OPENING: Record<string, string> = { no_selected_inventory_at_opening: 'Opened in period', unavailable: 'Opening unavailable' }
interface AttrRow { key: string; label: string; sub: string | null; value: number | null; text: string; counts: string | null }

/** Tracked attribution: ranked signed bars and a table, per position or grouped by the backend. The frontend never sums
    positions into groups; a group's subtotal, eligible and unavailable counts are the backend's. */
export function TrackedAttributionCard({ perf, exp, asset }: { perf: Performance | null; exp: Exposure | null; asset: string }) {
  const [dim, setDim] = useState<AttrDim>('Position')
  const [metric, setMetric] = useState<TrackedMetric>('netUnrealized')
  const rows = perf?.trackedAttribution ?? []
  const t = perf?.trackedHoldings
  const name = (instrument: string) => { const m = exp?.instruments.find((i) => i.instrument === instrument); return m ? titleOf(m) : 'Closed or unnamed position' }
  const view = useMemo((): AttrRow[] | null => {
    if (dim === 'Position') return rows.map((r) => { const d = r.changes[metric]
      return { key: `${r.venue}|${r.account}|${r.instrument}`, label: name(r.instrument), sub: [venueName(r.venue), r.openingStatus ? OPENING[r.openingStatus] : null].filter(Boolean).join(', '), value: num(d), text: d == null ? 'Unavailable' : native(d, asset), counts: null } })
    const g = perf?.trackedGroups?.[ATTR_GROUP[dim]]
    if (!g) return null
    return g.map((r, i) => { const x = r.changes[metric]; const id = r.id
      const label = id == null ? 'Unmapped' : exp ? labelOf(exp, ATTR_GROUP[dim], id) : dim === 'Platform' ? venueName(id) : dim === 'Category' ? id : `${dim} ${i + 1}`
      return { key: id ?? `null-${i}`, label, sub: null, value: num(x?.knownSubtotal), text: x?.knownSubtotal == null ? 'Unavailable' : native(x.knownSubtotal, asset),
        counts: x ? `${count(x.eligiblePositions, 'position')}${x.unavailablePositions ? `, ${x.unavailablePositions} unavailable` : ''}` : 'Not returned' } })
  }, [dim, metric, rows, perf, exp, asset]) // eslint-disable-line react-hooks/exhaustive-deps
  const ranked = view ? [...view].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity)) : null
  const max = Math.max(1e-9, ...(ranked ?? []).map((r) => Math.abs(r.value ?? 0)))
  const missing = ranked?.filter((r) => r.value == null).length ?? 0
  return (
    <Card id="attribution">
      <CardHeader title="Attribution" sub="Change in tracked results over the period" info="Opening and ending results of the selected tracked inventory, from the backend. A change is unavailable when either end is; it’s never assumed to be zero. Group subtotals and their position counts are the backend’s. Realized results are cumulative from the first selected record." />
      <div className="card-b">
        {!perf ? <p className="unavailable">Needs the backend’s performance result.</p>
          : rows.length === 0 && !perf.trackedGroups ? <p className="unavailable">The backend didn’t return attribution for this period.</p> : <>
          {t && <dl className="conc-stats">
            {TRACKED_METRICS.map((m) => { const x = t[m]; return <div key={m}><dt>{METRIC_LABEL[m]}</dt><dd>{x ? native(x.knownSubtotal, asset) : 'Unavailable'}{x?.unavailablePositions ? <small className="t3" style={{ display: 'block' }}>{count(x.unavailablePositions, 'position')} unavailable</small> : null}</dd></div> })}
          </dl>}
          <div className="attr-ctl">
            <Tabs label="Attribute by" options={ATTR_DIMS} value={dim} onChange={setDim} />
            <Seg label="Attribution metric" options={TRACKED_METRICS.map((m) => METRIC_LABEL[m])} value={METRIC_LABEL[metric]} onChange={(l) => setMetric(TRACKED_METRICS.find((m) => METRIC_LABEL[m] === l)!)} />
          </div>
          {!ranked ? <p className="unavailable">The backend didn’t group attribution by {dim.toLowerCase()}.</p>
            : ranked.length === 0 ? <p className="unavailable">No {dim.toLowerCase()} rows for this period.</p> : <>
            <ul className="ab-list" aria-label={`${METRIC_LABEL[metric]} by ${dim.toLowerCase()}, ranked`}>
              {ranked.filter((r) => r.value != null).slice(0, 12).map((r) => <li key={r.key} className="ab-row">
                <span className="ab-l" title={r.label}>{r.label}</span>
                <span className="ab-track"><span className="ab-neg">{r.value! < 0 && <i style={{ width: `${(-r.value! / max) * 100}%` }} />}</span><span className="ab-pos">{r.value! > 0 && <i style={{ width: `${(r.value! / max) * 100}%` }} />}</span></span>
                <span className={cx('ab-v tnum', r.value! > 0 ? 'gain' : r.value! < 0 ? 'loss' : undefined)}>{r.text}</span>
              </li>)}
            </ul>
            {missing > 0 && <p className="t3">{count(missing, dim === 'Position' ? 'position' : 'group')} unavailable, not ranked.</p>}
            <div className="dt-wrap"><table className="dt" aria-label={`Attribution by ${dim.toLowerCase()}`}>
              <thead><tr><th scope="col">{dim}</th><th scope="col" className="r">{METRIC_LABEL[metric]}</th>{dim !== 'Position' && <th scope="col" className="r">Positions</th>}</tr></thead>
              <tbody>{ranked.map((r) => <tr key={r.key}><td className="mkt">{r.label}{r.sub && <small className="t3" style={{ display: 'block' }}>{r.sub}</small>}</td>
                <td className={cx('r', r.value != null && (r.value > 0 ? 'gain' : r.value < 0 ? 'loss' : undefined))}>{r.value == null ? <span className="t3">Unavailable</span> : r.text}</td>
                {dim !== 'Position' && <td className="r t3">{r.counts}</td>}</tr>)}</tbody>
            </table></div>
          </>}
        </>}
      </div>
    </Card>
  )
}

/** Composition of the whole portfolio in the reporting currency. Every amount and weight is the backend's allocation
 *  history at the valuation cutoff with `currency` (its own FX references); exposure rows only label positions and
 *  list them on drill-down in their own asset. Nothing is summed or converted here. */
/** Composition of open positions in the reporting currency: the whole portfolio, or one platform (`venue`). Amounts,
 *  weights and denominators are the backend's allocation history at the cutoff; position counts are dimensionless and
 *  span settlement assets without conversion. */
export function AllAssetsComposition({ scopes, portfolioId, asOf, from, currency, venue }: { scopes: { asset: string; exp: Exposure }[]; portfolioId: string; asOf: string; from: string | null; currency: string; venue?: string | null }) {
  const [dim, setDim] = useState<Dimension>('category')
  const [basis, setBasis] = useState<Basis>('value')
  const [open, setOpen] = useState<string | null>(null)
  const [hier, setHier] = useState('category')
  const [histDim, setHistDim] = useState<Dimension>('category')
  const [hBasis, setHBasis] = useState<HistoryBasis>('marked_value')
  const [deep, setDeep] = useState<{ id: string; asset: string } | null>(null)
  const instruments = useMemo(() => scopes.flatMap(({ asset, exp }) => exp.instruments.filter((i) => i.lifecycle === 'open' && (!venue || i.venue === venue)).map((i) => ({ i, asset }))), [scopes, venue])
  const sel = venue ? { venue } : {}
  const snapDim = SNAPSHOT_DIM[dim]
  const snapBasis = BASIS_QUERY[basis]
  const counted = (b: HistoryBasis) => b === 'position_count'
  const base = { asset: '', asOf, from: asOf, sampling: 'daily' as const, limit: 1, ...sel }
  const snap = useAllocation(portfolioId, snapDim ? { ...base, ...(counted(snapBasis) ? {} : { currency }), dimension: snapDim, basis: snapBasis } : null)
  const treeDim: HistoryDimension = hier === 'venue' ? 'byVenue' : hier === 'event' ? 'byEvent' : hier === 'region' ? 'byRegion' : 'byCategory'
  const parents = useAllocation(portfolioId, basis === 'value' ? { ...base, currency, dimension: treeDim, basis: 'marked_value' } : null)
  const leaves = useAllocation(portfolioId, basis === 'value' ? { ...base, currency, dimension: 'byPosition' as HistoryDimension, basis: 'marked_value' } : null)
  const hist = useAllocation(portfolioId, from ? { asset: '', ...(counted(hBasis) ? {} : { currency }), asOf, from, dimension: SNAPSHOT_DIM[histDim]!, basis: hBasis, ...sel } : null)
  // Classification of each open position (backend position detail at the cutoff), read only when a classified
  // dimension or the Region hierarchy needs membership.
  const needClass = !!CLASSIFIED[dim] || hier === 'region'
  const classKey = needClass ? JSON.stringify([portfolioId, asOf, instruments.map((x) => key3(x.i))]) : null
  const [classes, setClasses] = useState<{ key: string; m: Map<string, PositionClassification | null> } | null>(null)
  useEffect(() => {
    if (!classKey) return
    let on = true
    Promise.all(instruments.map((x) => readPositionClassification(portfolioId, x.i.instrument, x.i.account, asOf).then((c) => [key3(x.i), c] as const, () => [key3(x.i), null] as const)))
      .then((xs) => on && setClasses({ key: classKey, m: new Map(xs) }))
    return () => { on = false }
  }, [classKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const classOf = (i: InstrumentRow) => (classes && classes.key === classKey ? classes.m.get(key3(i)) ?? null : undefined)
  const money = (v: string | number | null | undefined) => (v == null ? 'Unavailable' : native(String(v), currency))
  const amount = (v: string | number | null | undefined) => (counted(snapBasis) ? (v == null ? 'Unavailable' : count(Number(v), 'position')) : money(v))
  const positionOf = (key: string) => { try { const [v, account, instrument] = JSON.parse(key) as string[]; return instruments.find((x) => x.i.venue === v && x.i.account === account && x.i.instrument === instrument) ?? null } catch { return null } }
  const membersOf = (d: Dimension, id: string) => instruments.filter(({ i, asset }) => {
    const field = CLASSIFIED[d]
    if (field) { const c = classOf(i); const v = c?.[field] ?? null; return c !== undefined && (v ?? (d === 'region' ? 'Unclassified' : 'unmapped')) === id }
    return d === 'category' ? (i.category ?? 'unmapped') === id : d === 'platform' ? i.venue === id : d === 'outcome' ? i.outcome?.toLowerCase() === id.toLowerCase()
      : d === 'settlement' ? asset === id : d === 'account' ? JSON.stringify([i.venue, i.account]) === id : false })
  const labelFor = (d: Dimension, id: string) => d === 'platform' ? venueName(id) : d === 'outcome' ? id.toUpperCase()
    : d === 'account' ? (() => { try { return `${venueName((JSON.parse(id) as string[])[0])} account` } catch { return 'Account' } })() : classLabel(d, id)
  const view = useMemo((): { rows: CompositionViewRow[] | null; denominator: string | null; unavailable: string | null; note: string | null } => {
    const none = { rows: null, denominator: null, note: null }
    if (!snapDim) return { ...none, unavailable: `${DIMENSION_LABEL[dim]} ${NEEDS_METADATA}.` }
    if (!snap || 'loading' in snap) return { ...none, unavailable: null }
    if (snap.error) return { ...none, unavailable: `${DIMENSION_LABEL[dim]} couldn’t be loaded. ${snap.error}` }
    const it = snap.v!.items.at(-1)
    if (!it || it.availability === 'unavailable') return { ...none, unavailable: reasonText(it?.reason ?? 'unavailable') }
    const counts = [it.unmarkedPositions ? `${count(it.unmarkedPositions, 'position')} without a mark` : '', it.unavailablePositions ? `${count(it.unavailablePositions, 'position')} without a ${basis === 'value' ? 'value' : 'known cost'}` : '',
      it.missingConversions ? `${count(it.missingConversions, 'position')} without a ${currency} reference` : ''].filter(Boolean)
    return { rows: it.rows.map((r) => { const m = membersOf(dim, r.id); return { key: r.id, label: labelFor(dim, r.id), amount: amount(r.knownValue), value: num(r.knownValue), weight: r.weight, count: m.length || undefined, openable: m.length > 0 } })
      .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity)),
      denominator: `${BASIS_DENOMINATOR[basis]}${counted(snapBasis) ? '' : ` in ${currency}`}: ${amount(it.denominator)}${it.availability === 'known_subset' ? ' (known values only)' : ''}`,
      note: [counts.length ? `${counts.join(', ')}; excluded.` : '', it.unmappedPositions ? `${count(it.unmappedPositions, 'position')} without a reviewed ${DIMENSION_LABEL[dim].toLowerCase()}, kept in Unclassified.` : ''].filter(Boolean).join(' ') || null, unavailable: null }
  }, [snap, dim, basis, snapDim, currency, instruments, classes]) // eslint-disable-line react-hooks/exhaustive-deps
  const root = useMemo((): TreeNode | null => {
    const p = parents && !('loading' in parents) ? parents.v?.items.at(-1) : null, l = leaves && !('loading' in leaves) ? leaves.v?.items.at(-1) : null
    if (!p || !l || p.availability === 'unavailable' || l.availability === 'unavailable') return null
    if (hier === 'region' && !(classes && classes.key === classKey)) return null
    const group = (x: { i: InstrumentRow }) => (hier === 'venue' ? x.i.venue : hier === 'event' ? x.i.event : hier === 'region' ? classOf(x.i)?.region ?? 'Unclassified' : x.i.category) ?? 'unmapped'
    const leafOf = (leaf: { id: string; knownValue: string | null }) => { const x = positionOf(leaf.id); return x ? { x, node: { key: leaf.id, label: titleOf(x.i), value: num(leaf.knownValue) ?? 0, leafId: leaf.id } } : null }
    const kids = p.rows.map((r) => {
      const mine = l.rows.flatMap((leaf) => { const y = leafOf(leaf); return y && group(y.x) === r.id ? [y] : [] })
      // Region: Region → Event → Position (no country level).
      const children = hier === 'region'
        ? [...mine.reduce((m, y) => m.set(y.x.i.event ?? y.x.i.instrument, [...(m.get(y.x.i.event ?? y.x.i.instrument) ?? []), y]), new Map<string, typeof mine>()).entries()]
          .map(([ev, ys]) => ({ key: `e:${r.id}:${ev}`, label: ys[0].x.i.title ?? 'Unnamed event', value: ys.reduce((a, y) => a + y.node.value, 0), children: ys.map((y) => y.node) }))
        : mine.map((y) => y.node)
      return { key: `g:${r.id}`, label: hier === 'venue' ? venueName(r.id) : hier === 'event' ? instruments.find((x) => x.i.event === r.id)?.i.title ?? 'Unmapped event' : classLabel(hier === 'region' ? 'region' : 'category', r.id), value: num(r.knownValue) ?? 0, children }
    })
    return { key: 'root', label: 'Open positions', value: num(p.denominator) ?? 0, children: kids }
  }, [parents, leaves, hier, instruments, classes]) // eslint-disable-line react-hooks/exhaustive-deps
  const historyData = useMemo((): HistoryInput | null => {
    const h = hist && !('loading' in hist) ? hist.v : null
    if (!h || !h.items.length) return null
    const ids = [...new Set(h.items.flatMap((it) => it.rows.map((r) => r.id)))]
    return { dates: h.items.map((it) => it.asOf), labels: h.items.map((it) => day(it.asOf, { month: 'short', day: 'numeric' })), partial: h.items.map((it) => it.availability === 'known_subset'),
      series: ids.map((id) => ({ key: id, label: labelFor(histDim, id),
        values: h.items.map((it) => it.availability === 'unavailable' ? null : num(it.rows.find((r) => r.id === id)?.knownValue ?? '0')),
        weights: h.items.map((it) => it.availability === 'unavailable' ? null : it.rows.find((r) => r.id === id)?.weight ?? 0) })) }
  }, [hist, histDim]) // eslint-disable-line react-hooks/exhaustive-deps
  const drill = open ? membersOf(dim, open) : []
  const openLeaf = (key: string) => { const x = positionOf(key); if (x) setDeep({ id: key3(x.i), asset: x.asset }) }
  const deepExp = deep ? scopes.find((s) => s.asset === deep.asset)?.exp ?? null : null
  return <>
    <CompositionExplorer sub={`Open positions${venue ? `, ${venueName(venue)}` : ''}, ${counted(snapBasis) ? 'counted across settlement assets' : `in ${currency}`}`}
      dims={DIMENSIONS.filter((d) => SNAPSHOT_DIM[d]).map((d) => ({ id: d, label: DIMENSION_LABEL[d], unavailable: null }))} primary={[...PRIMARY_DIMENSIONS]}
      dim={dim} onDim={(d) => { setDim(d as Dimension); setOpen(null) }}
      bases={BASES.map((b) => ({ id: b, label: BASIS_LABEL[b] }))} basis={basis} onBasis={(b) => { setBasis(b as Basis); setOpen(null) }}
      rows={view.rows} denominator={view.denominator} note={view.note}
      center={view.rows?.length ? <><b>{amount(view.rows.reduce((a, r) => a + (r.value ?? 0), 0))}</b><small className="t3">{BASIS_LABEL[basis].toLowerCase()}</small></> : undefined}
      unavailable={view.unavailable ? <p className="unavailable">{view.unavailable}</p> : undefined}
      onOpen={(k) => setOpen((o) => (o === k ? null : k))}
      fmtAmount={(v) => amount(v)}
      tree={{ hierarchies: HIERARCHIES, hierarchy: hier, onHierarchy: setHier, root: basis === 'value' ? root : null, onLeaf: (n) => n.leafId && openLeaf(n.leafId),
        unavailable: basis !== 'value' ? 'The treemap sizes positions by the backend’s marked value; other bases are shown in the donut and bars.' : !root && parents && !('loading' in parents) && leaves && !('loading' in leaves) && !(hier === 'region' && !(classes && classes.key === classKey)) ? 'The backend didn’t return the allocation this hierarchy needs.' : null }}
      history={{ dims: HIST_DIMS.map((d) => ({ id: d, label: DIMENSION_LABEL[d] })), dim: histDim, onDim: (d) => setHistDim(d as Dimension), fmt: (v) => (counted(hBasis) ? count(v, 'position') : money(v)), data: historyData,
        controls: <Seg label="History basis" options={HIST_BASES.filter((b) => b.id !== 'cash_inclusive').map((b) => b.id)} value={hBasis} onChange={setHBasis} render={(o) => HIST_BASES.find((b) => b.id === o)!.label} />,
        loading: !!hist && 'loading' in hist, unavailable: !from ? 'Allocation history needs an eligible period opening.' : hist?.error ? `Allocation history couldn’t be loaded. ${hist.error}` : null,
        note: <>{HIST_BASES.find((b) => b.id === hBasis)!.note} {counted(hBasis) ? '' : `Converted by the backend into ${currency} at each cutoff. `}Each cutoff uses the positions held then and the classification known then.</> }} />
    {deep && deepExp && <LivePositionDetail id={deep.id} exp={deepExp} asset={deep.asset} onClose={() => setDeep(null)} />}
    {open && <Card id="composition-positions" flush>
      <CardHeader title={`Positions in ${view.rows?.find((r) => r.key === open)?.label ?? 'this group'}`} sub={`${count(drill.length, 'position')}, each in its own settlement asset`} right={<button type="button" className="link" onClick={() => setOpen(null)}>Close</button>} />
      <div className="dt-wrap"><table className="dt" aria-label="Positions in this group">
        <thead><tr><th scope="col">Position</th><th scope="col">Platform</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Marked value</th></tr></thead>
        <tbody>{drill.map(({ i, asset }) => <tr key={`${i.account}|${i.instrument}`}><td className="mkt"><button type="button" className="link" onClick={() => setDeep({ id: key3(i), asset })}>{titleOf(i)}</button></td><td>{venueName(i.venue)}</td><td className="r tnum">{i.quantity}</td><td className="r tnum">{native(i.knownMarketValue, asset)}</td></tr>)}</tbody>
      </table></div>
    </Card>}
  </>
}
