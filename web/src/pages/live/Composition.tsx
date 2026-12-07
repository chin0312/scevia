/* Portfolio composition and tracked attribution for a backend portfolio. Every amount and weight is the backend's
   (`allocation.*`, `allocationBases.*`, `trackedAttribution`); this file only chooses which one to show and labels it.
   Dimension × basis combinations the backend doesn't compute are unavailable, never derived here. */
import { useMemo, useState } from 'react'
import { CompositionExplorer, type CompositionViewRow } from '../../components/Composition'
import { Card, CardHeader } from '../../components/ui'
import { count } from '../../lib/text'
import { ALLOCATION_DIMENSIONS, TRACKED_METRICS, type AllocationDimension, type Exposure, type InstrumentRow, type Performance, type TrackedMetric } from '../../data/live/contracts'
import { native, reasonText, venueName } from './common'

const DIM_LABEL: Record<AllocationDimension, string> = { byEvent: 'Event', byMarket: 'Market', byCategory: 'Category', byVenue: 'Venue', byAccount: 'Account', byInstrument: 'Position' }
type Basis = 'value' | 'cashInclusive' | 'acquisition'
const BASIS_LABEL: Record<Basis, string> = { value: 'Marked value', cashInclusive: 'Marked value with cash', acquisition: 'Cost basis' }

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
      return { rows: al.rows.map((r) => ({ key: r.id, label: labelOf(exp, dim, r.id), amount: native(r.knownValue, asset), weight: r.weight?.value ?? null, count: members(exp, dim, r.id).length, sub: count(members(exp, dim, r.id).length, 'position') })),
        denominator: `Known marked value of open positions, cash excluded: ${native(al.denominator, asset)}${al.availability === 'known_subset' ? ' (known values only)' : ''}`,
        conc: al.concentration && { largest: al.concentration.topShares.find((t) => t.count === 1)?.weight.value ?? null, hhi: al.concentration.hhi.value, effective: Number(al.concentration.effectiveExposures) },
        note: [exp.unmarkedPositions ? `${count(exp.unmarkedPositions, 'position')} without a mark excluded.` : '', al.coverage.unmappedHoldings ? `${count(al.coverage.unmappedHoldings, 'holding')} without ${DIM_LABEL[dim].toLowerCase()} metadata (${native(al.coverage.unmappedKnownValue, asset)}).` : ''].filter(Boolean).join(' ') || null, unavailable: null }
    }
    if (basis === 'cashInclusive') {
      const c = exp.bases.cashInclusive
      if (dim !== 'byEvent') return { ...none, unavailable: 'The backend computes the cash-inclusive basis by event only.' }
      if (!c || c.availability === 'unavailable') return { ...none, unavailable: reasonText(c?.reason ?? 'unavailable') }
      return { rows: c.rows.map((r) => ({ key: `${r.kind}:${r.id}`, label: r.kind === 'cash' ? 'Cash' : r.kind === 'pending_entitlements' ? 'Pending settlements' : labelOf(exp, 'byEvent', r.id), amount: r.value == null ? null : native(r.value, asset), weight: r.weight?.value ?? null, openable: r.kind === 'open_positions' })),
        denominator: `Marked positions, cash and pending settlements: ${native(c.denominator, asset)}`, conc: null, note: null, unavailable: null }
    }
    const a = exp.bases.acquisition
    if (dim !== 'byInstrument') return { ...none, unavailable: 'The backend computes cost-basis weights per position only.' }
    if (!a || !a.rows.length) return { ...none, unavailable: 'No open position has a known cost basis.' }
    return { rows: a.rows.map((r) => { const m = exp.instruments.find((i) => i.instrument === r.instrument && i.account === r.account); return { key: r.instrument, label: m ? titleOf(m) : 'Unnamed instrument', sub: venueName(r.venue), amount: native(r.basis, asset), weight: r.weight?.value ?? null } }),
      denominator: `Known cost basis of open positions: ${native(a.denominator, asset)}`, conc: null, note: a.unavailable ? `${count(a.unavailable, 'position')} without a known cost basis excluded.` : null, unavailable: null }
  }, [exp, al, dim, basis, asset])
  const drill = exp && open ? (open.includes(':') && basis === 'cashInclusive' ? members(exp, 'byEvent', open.slice(open.indexOf(':') + 1)) : members(exp, dim, open)) : []
  return <>
    <CompositionExplorer sub={exp ? `Open positions, ${asset}` : undefined} loading={!exp}
      dims={ALLOCATION_DIMENSIONS.map((d) => ({ id: d, label: DIM_LABEL[d], unavailable: exp && !exp.allocations[d] ? 'not returned' : null }))} dim={dim} onDim={(d) => { setDim(d as AllocationDimension); setOpen(null) }}
      bases={(['value', 'cashInclusive', 'acquisition'] as Basis[]).map((b) => ({ id: b, label: BASIS_LABEL[b] }))} basis={basis} onBasis={(b) => { setBasis(b as Basis); setOpen(null) }}
      rows={view.rows} denominator={view.denominator} concentration={view.conc} note={view.note}
      unavailable={view.unavailable ? <p className="unavailable">{view.unavailable}</p> : undefined}
      onOpen={(k) => setOpen((o) => (o === k ? null : k))} />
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
export function TrackedAttributionCard({ perf, exp, asset }: { perf: Performance | null; exp: Exposure | null; asset: string }) {
  const rows = perf?.trackedAttribution ?? []
  const t = perf?.trackedHoldings
  const name = (instrument: string) => { const m = exp?.instruments.find((i) => i.instrument === instrument); return m ? titleOf(m) : 'Closed or unnamed position' }
  return (
    <Card id="attribution" flush>
      <CardHeader title="Attribution" sub="Change in each position’s tracked results over the period" info="Opening and ending results of the selected tracked inventory per position, from the backend. A change is unavailable when either end is; it’s never assumed to be zero. Realized results are cumulative from the first selected record." />
      {!perf ? <div className="card-b"><p className="unavailable">Needs the backend’s performance result.</p></div>
        : rows.length === 0 ? <div className="card-b"><p className="unavailable">The backend didn’t return per-position attribution for this period.</p></div> : <>
          {t && <div className="card-b"><dl className="conc-stats">
            {TRACKED_METRICS.map((m) => <div key={m}><dt>{METRIC_LABEL[m]}</dt><dd>{native(t[m].knownSubtotal, asset)}{t[m].unavailablePositions ? <small className="t3" style={{ display: 'block' }}>{count(t[m].unavailablePositions, 'position')} unavailable</small> : null}</dd></div>)}
          </dl></div>}
          <div className="dt-wrap"><table className="dt" aria-label="Attribution by position">
            <thead><tr><th scope="col">Position</th>{TRACKED_METRICS.map((m) => <th key={m} scope="col" className="r">{METRIC_LABEL[m]}</th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr key={`${r.venue}|${r.account}|${r.instrument}`}><td className="mkt">{name(r.instrument)}<small className="t3" style={{ display: 'block' }}>{venueName(r.venue)}</small></td>
              {TRACKED_METRICS.map((m) => <td key={m} className="r">{r.changes[m] == null ? <span className="t3">Unavailable</span> : native(r.changes[m], asset)}</td>)}</tr>)}</tbody>
          </table></div>
        </>}
    </Card>
  )
}
