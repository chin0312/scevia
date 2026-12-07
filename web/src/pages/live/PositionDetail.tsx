/* Backend position detail on the shared PositionDeepDive. Every figure is the backend's (exposure instruments, tracked
   performance, top-of-book liquidity, catalog schedule hints); anything it doesn't return is stated as unavailable.
   Identity is account + instrument: `id` is `venue|account|instrument`. */
import { Drawer } from '../../components/overlays'
import { Chip, PlatformBadge } from '../../components/ui'
import { PositionDeepDive, type DeepDiveModel } from '../../components/PositionDeepDive'
import { horizonOf } from '../../lib/classification'
import { count } from '../../lib/text'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { contract, instant, native, num, pricePlaces, venueName } from './common'

export const positionKey = (i: InstrumentRow) => `${i.venue}|${i.account}|${i.instrument}`
export const positionTitle = (i: InstrumentRow) => `${i.title ?? 'Unnamed instrument'}${i.outcome ? ` (${i.outcome.toUpperCase()})` : ''}`

export function LivePositionDetail({ id, exp, asset, onClose }: { id: string; exp: Exposure; asset: string; onClose: () => void }) {
  const i = exp.instruments.find((x) => positionKey(x) === id)
  if (!i) return <Drawer title="Position" onClose={onClose}><div className="empty"><p>This position is no longer in the portfolio.</p></div></Drawer>
  const t = i.tracked
  const same = i.event ? exp.instruments.filter((x) => x.event === i.event && positionKey(x) !== id) : []
  const weight = exp.allocations.byInstrument?.rows.find((r) => r.id === i.instrument || r.id === JSON.stringify([i.venue, i.account, i.instrument]))?.weight?.value ?? null
  const book = exp.liquidity?.rows.find((r) => r.instrument === i.instrument)
  const places = book ? pricePlaces(book.bestBid, book.bestAsk, book.absoluteSpread) : 2
  const signed = (d: string | null | undefined) => { const n = num(d); return n == null ? undefined : n > 0 ? 'gain' as const : n < 0 ? 'loss' as const : undefined }
  const horizon = horizonOf(i.resolvesAt, exp.asOf)
  const m: DeepDiveModel = {
    header: <><PlatformBadge p={i.venue} />{i.outcome && <Chip>{i.outcome.toUpperCase()}</Chip>}<Chip>{i.quantity} contracts</Chip><span className="spacer" />
      <span className="t3">{i.markAt ? `Marked ${instant(i.markAt)}` : 'No mark'}{i.markStatus === 'stale' ? ' (stale)' : ''}</span></>,
    summary: { facts: [
      { label: 'Cost basis', value: native(i.basis, asset) },
      { label: `Marked value${i.mark ? ` at ${i.mark}` : ''}`, value: native(i.knownMarketValue, asset) },
      { label: 'Unrealized, after fees', value: native(t?.netUnrealized, asset), tone: signed(t?.netUnrealized) },
      { label: 'Weight of known marked value', value: weight == null ? 'Unavailable' : `${(weight * 100).toFixed(1)}%` },
    ] },
    performance: !t ? 'The backend didn’t return tracked performance for this position.' : { facts: [
      { label: 'Unrealized, before fees', value: native(t.grossUnrealized, asset), tone: signed(t.grossUnrealized) },
      { label: 'Unrealized, after fees', value: native(t.netUnrealized, asset), tone: signed(t.netUnrealized) },
      { label: 'Realized, before fees', value: native(t.grossRealized, asset), tone: signed(t.grossRealized) },
      { label: 'Realized, after fees', value: native(t.netRealized, asset), tone: signed(t.netRealized) },
      { label: 'Average execution price', value: t.averageExecutionPrice ?? 'Unavailable' },
      { label: 'Acquisition fees', value: native(t.acquisitionFees, asset) },
    ], body: <p className="t3 dd-note">Tracked results of the selected inventory on this account and instrument. Unknown fees leave the after-fee figures unavailable.</p> },
    transactions: { body: <p className="t3 dd-note">This position’s records are in Portfolio, Transactions, filtered to its account.</p> },
    market: { facts: [
      { label: 'Mark', value: i.mark ?? 'Unavailable', foot: i.markStatus === 'stale' ? 'stale reference' : undefined },
      { label: 'Marked at', value: i.markAt ? instant(i.markAt) : 'Unavailable' },
      { label: 'Outcome', value: i.outcome?.toUpperCase() ?? 'Unavailable' },
      { label: 'Lifecycle', value: i.lifecycle },
    ] },
    exposure: { facts: [
      { label: 'Category', value: i.category ?? 'Unclassified' },
      { label: 'Platform', value: venueName(i.venue) },
    ], body: same.length === 0 ? <p className="t3 dd-note">No other position on this event.</p> : <>
      <p className="t3 dd-note">{count(same.length, 'other position')} on the same event:</p>
      <ul className="plain-list">{same.map((x) => <li key={positionKey(x)}>{positionTitle(x)}, {venueName(x.venue)}: {native(x.knownMarketValue, asset)}</li>)}</ul></> },
    settlement: { facts: [
      { label: 'Scheduled resolution', value: i.resolvesAt ? instant(i.resolvesAt) : 'Unavailable', foot: i.resolvesAt ? `${horizon.label.toLowerCase()}, a catalog hint` : undefined },
      { label: 'Best bid / ask', value: book ? `${contract(book.bestBid, places, asset)} / ${book.bestAsk ? contract(book.bestAsk, places, asset) : 'no ask'}` : 'No observed book' },
      { label: 'Covered at top bid', value: book ? `${book.visibleBidQuantity} of ${book.quantity}` : 'Unavailable', foot: book ? 'indicative, not liquidation proceeds' : undefined },
    ], body: <p className="t3 dd-note">Payouts across outcomes, from verified settlement rules, are in Portfolio risk.</p> },
  }
  return <Drawer title={positionTitle(i)} sub={`${venueName(i.venue)}${i.category ? `, ${i.category}` : ''}`} onClose={onClose}><PositionDeepDive m={m} /></Drawer>
}
