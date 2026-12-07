/* Portfolio composition and tracked attribution for a backend portfolio. Every amount and weight is the backend's
   (`allocation.*`, `allocationBases.*`, `trackedAttribution`); this file only chooses which one to show and labels it.
   Dimension × basis combinations the backend doesn't compute are unavailable, never derived here. */
import { useMemo, useState } from 'react'
import { CompositionExplorer, type CompositionViewRow } from '../../components/Composition'
import { Card, CardHeader, Seg, Tabs, cx } from '../../components/ui'
import { Drawer } from '../../components/overlays'
import type { TreeNode } from '../../components/research/Treemap'
import { count } from '../../lib/text'
import { ALLOCATION_DIMENSIONS, TRACKED_METRICS, type AllocationDimension, type Exposure, type InstrumentRow, type Performance, type TrackedGroup, type TrackedMetric } from '../../data/live/contracts'
import { native, num, reasonText, venueName } from './common'

const DIM_LABEL: Record<AllocationDimension, string> = { byEvent: 'Event', byMarket: 'Market', byCategory: 'Category', byVenue: 'Venue', byAccount: 'Account', byInstrument: 'Position' }
type Basis = 'value' | 'cashInclusive' | 'acquisition' | 'count'
const BASIS_LABEL: Record<Basis, string> = { value: 'Marked value', cashInclusive: 'Marked value with cash', acquisition: 'Cost basis', count: 'Position count' }
const HIERARCHIES = [{ id: 'event', label: 'Event, position' }, { id: 'category', label: 'Category, position' }, { id: 'venue', label: 'Venue, account, position' }]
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

export function LiveComposition({ exp, asset }: { exp: Exposure | null; asset: string }) {
  const [dim, setDim] = useState<AllocationDimension>('byEvent')
  const [basis, setBasis] = useState<Basis>('value')
  const [open, setOpen] = useState<string | null>(null)
  const al = exp?.allocations[dim]
  const view = useMemo((): { rows: CompositionViewRow[] | null; denominator: string | null; unavailable: string | null; conc: { largest: number | null; hhi: number | null; effective: number | null } | null; note: string | null } => {
    const none = { rows: null, denominator: null, conc: null, note: null }
    if (!exp) return { ...none, unavailable: null }
    if (basis === 'value') {
      if (!al) return { ...none, unavailable: `The backend didn’t return a ${DIM_LABEL[dim].toLowerCase()} allocation.` }
      if (al.availability === 'unavailable') return { ...none, unavailable: 'No known marked value to allocate.' }
      return { rows: al.rows.map((r) => ({ key: r.id, label: labelOf(exp, dim, r.id), amount: native(r.knownValue, asset), value: num(r.knownValue), weight: r.weight?.value ?? null, count: members(exp, dim, r.id).length, sub: count(members(exp, dim, r.id).length, 'position') })),
        denominator: `Known marked value of open positions, cash excluded: ${native(al.denominator, asset)}${al.availability === 'known_subset' ? ' (known values only)' : ''}`,
        conc: al.concentration && { largest: al.concentration.topShares.find((t) => t.count === 1)?.weight.value ?? null, hhi: al.concentration.hhi.value, effective: Number(al.concentration.effectiveExposures) },
        note: [exp.unmarkedPositions == null ? 'Unmarked position count unavailable.' : exp.unmarkedPositions ? `${count(exp.unmarkedPositions, 'position')} without a mark excluded.` : '', al.coverage.unmappedHoldings ? `${count(al.coverage.unmappedHoldings, 'holding')} without ${DIM_LABEL[dim].toLowerCase()} metadata (${native(al.coverage.unmappedKnownValue, asset)}).` : ''].filter(Boolean).join(' ') || null, unavailable: null }
    }
    if (basis === 'cashInclusive') {
      const c = exp.bases.cashInclusive
      if (dim !== 'byEvent') return { ...none, unavailable: 'The backend computes the cash-inclusive basis by event only.' }
      if (!c || c.availability === 'unavailable') return { ...none, unavailable: reasonText(c?.reason ?? 'unavailable') }
      return { rows: c.rows.map((r) => ({ key: `${r.kind}:${r.id}`, label: r.kind === 'cash' ? 'Cash' : r.kind === 'pending_entitlements' ? 'Pending settlements' : labelOf(exp, 'byEvent', r.id), amount: r.value == null ? null : native(r.value, asset), value: num(r.value), weight: r.weight?.value ?? null, openable: r.kind === 'open_positions' })),
        denominator: `Marked positions, cash and pending settlements: ${native(c.denominator, asset)}`, conc: null, note: null, unavailable: null }
    }
    if (basis === 'count') return { ...none, unavailable: 'Position counts per group are shown in the Bars and Table views on marked value; the backend doesn’t return a count basis with weights.' }
    const a = exp.bases.acquisition
    if (dim !== 'byInstrument') return { ...none, unavailable: 'The backend computes cost-basis weights per position only.' }
    if (!a || !a.rows.length) return { ...none, unavailable: 'No open position has a known cost basis.' }
    return { rows: a.rows.map((r) => { const m = exp.instruments.find((i) => i.instrument === r.instrument && i.account === r.account); return { key: r.instrument, label: m ? titleOf(m) : 'Unnamed instrument', sub: venueName(r.venue), amount: native(r.basis, asset), value: num(r.basis), weight: r.weight?.value ?? null } }),
      denominator: `Known cost basis of open positions: ${native(a.denominator, asset)}`, conc: null, note: a.unavailable ? `${count(a.unavailable, 'position')} without a known cost basis excluded.` : null, unavailable: null }
  }, [exp, al, dim, basis, asset])
  const [hier, setHier] = useState('event')
  const [deep, setDeep] = useState<string | null>(null)
  // Treemap levels are the backend's own allocation rows; leaves are the backend's per-position marked values.
  const root = useMemo((): TreeNode | null => {
    if (!exp) return null
    const leaf = (i: InstrumentRow): TreeNode => ({ key: key3(i), label: titleOf(i), value: num(i.knownMarketValue) ?? 0, leafId: key3(i), sub: i.knownMarketValue == null ? 'No known mark' : undefined })
    const level = (dim: AllocationDimension, children: (id: string) => TreeNode[]): TreeNode[] | null => {
      const a = exp.allocations[dim]; if (!a || a.availability === 'unavailable') return null
      return a.rows.map((r) => ({ key: `${dim}:${r.id}`, label: labelOf(exp, dim, r.id), value: num(r.knownValue) ?? 0, children: children(r.id) }))
    }
    const kids = hier === 'event' ? level('byEvent', (id) => members(exp, 'byEvent', id).map(leaf))
      : hier === 'category' ? level('byCategory', (id) => members(exp, 'byCategory', id).map(leaf))
      : level('byVenue', (v) => (exp.allocations.byAccount?.rows ?? []).filter((r) => { try { return (JSON.parse(r.id) as string[])[0] === v } catch { return false } })
          .map((r) => ({ key: `byAccount:${r.id}`, label: labelOf(exp, 'byAccount', r.id), value: num(r.knownValue) ?? 0, children: members(exp, 'byAccount', r.id).map(leaf) })))
    const a = exp.allocations.byEvent
    return kids && { key: 'root', label: 'All positions', value: num(a?.denominator) ?? 0, children: kids }
  }, [exp, hier])
  const denom = num(exp?.allocations.byInstrument?.denominator ?? exp?.allocations.byEvent?.denominator)
  const weightOf = (i: InstrumentRow) => exp?.allocations.byInstrument?.rows.find((r) => r.id === i.instrument || r.id === JSON.stringify([i.venue, i.account, i.instrument]))?.weight?.value ?? null
  const deepRow = exp?.instruments.find((i) => key3(i) === deep)
  const drill = exp && open ? (open.includes(':') && basis === 'cashInclusive' ? members(exp, 'byEvent', open.slice(open.indexOf(':') + 1)) : members(exp, dim, open)) : []
  return <>
    <CompositionExplorer sub={exp ? `Open positions, ${asset}` : undefined} loading={!exp}
      dims={ALLOCATION_DIMENSIONS.map((d) => ({ id: d, label: DIM_LABEL[d], unavailable: exp && !exp.allocations[d] ? 'not returned' : null }))} dim={dim} onDim={(d) => { setDim(d as AllocationDimension); setOpen(null) }}
      bases={(['value', 'cashInclusive', 'acquisition'] as Basis[]).map((b) => ({ id: b, label: BASIS_LABEL[b] }))} basis={basis} onBasis={(b) => { setBasis(b as Basis); setOpen(null) }}
      rows={view.rows} denominator={view.denominator} concentration={view.conc} note={view.note}
      unavailable={view.unavailable ? <p className="unavailable">{view.unavailable}</p> : undefined}
      onOpen={(k) => setOpen((o) => (o === k ? null : k))}
      fmtAmount={(v) => native(String(v), asset)}
      tree={{ hierarchies: HIERARCHIES, hierarchy: hier, onHierarchy: setHier, root, onLeaf: (n) => n.leafId && setDeep(n.leafId),
        unavailable: exp && !root ? 'The backend didn’t return the allocation this hierarchy needs.' : null }}
      positions={{ fmt: (v) => native(String(v), asset), onOpen: setDeep, unavailable: null,
        rows: exp ? exp.instruments.filter((i) => i.lifecycle !== 'closed').map((i) => { const u = i.tracked?.netUnrealized ?? null
          return { id: key3(i), label: titleOf(i), venue: venueName(i.venue), account: `${venueName(i.venue)} account`, event: i.event ? labelOf(exp, 'byEvent', i.event) : 'Unmapped event', category: i.category ?? 'Uncategorized', side: i.outcome?.toUpperCase() ?? '—',
            quantity: i.quantity, cost: num(i.basis), value: num(i.knownMarketValue), unrealized: num(u), weight: weightOf(i), resolves: i.resolvesAt ? i.resolvesAt.slice(0, 10) : null,
            costText: native(i.basis, asset), valueText: native(i.knownMarketValue, asset), unrealizedText: native(u, asset) } }) : null }}
      history={{ dims: [{ id: 'byEvent', label: 'Event' }, { id: 'byCategory', label: 'Category' }, { id: 'byVenue', label: 'Venue' }], dim: 'byEvent', onDim: () => {}, fmt: (v) => native(String(v), asset), data: null,
        unavailable: 'The backend doesn’t return allocation at past dates yet. It needs allocation rows at each performance history point (or an allocation-history route) on the same basis and cutoff.' }} />
    {deepRow && exp && <LivePositionDrawer i={deepRow} exp={exp} asset={asset} weight={weightOf(deepRow)} denom={denom} onClose={() => setDeep(null)} />}
    {exp && open && <Card id="composition-positions" flush>
      <CardHeader title="Positions in this group" sub={`${count(drill.length, 'position')}, ${BASIS_LABEL[basis].toLowerCase()}`} right={<button type="button" className="link" onClick={() => setOpen(null)}>Close</button>} />
      <div className="dt-wrap"><table className="dt" aria-label="Positions in this group">
        <thead><tr><th scope="col">Position</th><th scope="col">Venue</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r">Marked value</th></tr></thead>
        <tbody>{drill.map((i) => <tr key={`${i.account}|${i.instrument}`}><td className="mkt">{titleOf(i)}</td><td>{venueName(i.venue)}</td><td className="r tnum">{i.quantity}</td><td className="r">{native(i.basis, asset)}</td><td className="r">{native(i.knownMarketValue, asset)}</td></tr>)}</tbody>
      </table></div>
    </Card>}
  </>
}

const METRIC_LABEL: Record<TrackedMetric, string> = { grossUnrealized: 'Unrealized, before fees', netUnrealized: 'Unrealized, after fees', grossRealized: 'Realized, before fees', netRealized: 'Realized, after fees' }
/** Per-position change in tracked results between the period opening and ending, as the backend reports it. */
const ATTR_DIMS = ['Position', 'Event', 'Market', 'Category', 'Venue', 'Account'] as const
type AttrDim = (typeof ATTR_DIMS)[number]
const ATTR_GROUP: Record<Exclude<AttrDim, 'Position'>, TrackedGroup> = { Event: 'byEvent', Market: 'byMarket', Category: 'byCategory', Venue: 'byVenue', Account: 'byAccount' }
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
      const label = id == null ? 'Unmapped' : exp ? labelOf(exp, ATTR_GROUP[dim], id) : dim === 'Venue' ? venueName(id) : dim === 'Category' ? id : `${dim} ${i + 1}`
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

const DEEP_TABS = ['Summary', 'Performance', 'Market and underlying', 'Exposure and relationships', 'Liquidity and settlement'] as const
/** Backend position detail. Every figure is the backend's; anything it doesn't return is stated as unavailable. */
function LivePositionDrawer({ i, exp, asset, weight, onClose }: { i: InstrumentRow; exp: Exposure; asset: string; weight: number | null; denom: number | null; onClose: () => void }) {
  const [tab, setTab] = useState<(typeof DEEP_TABS)[number]>('Summary')
  const t = i.tracked
  const same = i.event ? exp.instruments.filter((x) => x.event === i.event && key3(x) !== key3(i)) : []
  const row = (l: string, v: string) => <div key={l}><span className="t3">{l}</span><b>{v}</b></div>
  return (
    <Drawer title={titleOf(i)} sub={`${venueName(i.venue)}${i.category ? `, ${i.category}` : ''}`} onClose={onClose}>
      <Tabs label="Position details" options={DEEP_TABS} value={tab} onChange={setTab} />
      {tab === 'Summary' && <div className="cov-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
        {row('Quantity', i.quantity)}{row('Cost basis', native(i.basis, asset))}{row('Marked value', native(i.knownMarketValue, asset))}
        {row('Weight of known marked value', weight == null ? 'Unavailable' : `${(weight * 100).toFixed(1)}%`)}
      </div>}
      {tab === 'Performance' && (!t ? <p className="unavailable">The backend didn’t return tracked performance for this position.</p> : <div className="cov-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
        {row('Unrealized, before fees', native(t.grossUnrealized, asset))}{row('Unrealized, after fees', native(t.netUnrealized, asset))}
        {row('Realized, before fees', native(t.grossRealized, asset))}{row('Realized, after fees', native(t.netRealized, asset))}
        {row('Average execution price', t.averageExecutionPrice ?? 'Unavailable')}{row('Acquisition fees', native(t.acquisitionFees, asset))}
      </div>)}
      {tab === 'Market and underlying' && <div className="cov-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
        {row('Mark', i.mark ?? 'Unavailable')}{row('Marked at', i.markAt ? i.markAt.replace('T', ' ').slice(0, 16) : 'Unavailable')}{row('Mark status', i.markStatus)}{row('Outcome', i.outcome?.toUpperCase() ?? 'Unavailable')}
      </div>}
      {tab === 'Exposure and relationships' && (same.length === 0 ? <p className="t3">No other position on this event.</p> : <>
        <p className="t3">{count(same.length, 'other position')} on the same event:</p>
        <ul className="plain-list">{same.map((x) => <li key={key3(x)}>{titleOf(x)}, {venueName(x.venue)}: {native(x.knownMarketValue, asset)}</li>)}</ul></>)}
      {tab === 'Liquidity and settlement' && <div className="cov-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
        {row('Resolves', i.resolvesAt ? i.resolvesAt.slice(0, 10) : 'Unavailable')}{row('Lifecycle', i.lifecycle)}
      </div>}
      {tab === 'Liquidity and settlement' && <p className="t3">Settlement payouts by outcome are in Portfolio risk, Settlement range. Order-book depth is in Portfolio risk, Liquidity.</p>}
      <p className="t3">Transactions for this position are in Portfolio, Transactions.</p>
    </Drawer>
  )
}
