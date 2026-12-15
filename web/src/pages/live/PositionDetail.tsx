import { allocationPositionKey } from '../../data/live/allocationHistory'
/* Backend position detail on the shared PositionDeepDive. Every figure is the backend's (exposure instruments, tracked
   performance, top-of-book liquidity, market detail: lifecycle, trading window, verified resolution, reviewed
   relationships and the official page); anything it doesn't return is stated as unavailable.
   Identity is account + instrument: `id` is `venue|account|instrument`.
   `LiveDetail` is the drawer stack: a group (several positions) lists its positions and each opens with a Back link. */
import { useEffect, useState } from 'react'
import { Drawer } from '../../components/overlays'
import { Button, Chip, PlatformBadge } from '../../components/ui'
import { EpisodeDrawer } from './Episodes'
import { readStoredReferenceHistory, type Episode } from '../../data/live/episodes'
import { Icon } from '../../components/Icon'
import { LineChart } from '../../components/charts'
import { OfficialLinkAction } from '../../components/OfficialLink'
import { PositionDeepDive, type DeepDiveModel } from '../../components/PositionDeepDive'
import { horizonOf, UNDERLYING_LABEL } from '../../lib/classification'
import { useReporting } from '../../lib/reporting'
import { count } from '../../lib/text'
import { collectHistory, type HistoryPageDto, type HistoryResult } from '../../lib/references'
import type { OfficialLinkState } from '../../lib/officialLink'
import { backendRequest } from '../../data/liveWorkspace'
import { readLiveEvent, readLiveMarket, type EventDetail, type MarketDetail } from '../../data/live/marketDetail'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { colorAt } from '../../components/research/Treemap'
import { contract, day, instant, native, num, pricePlaces, useLive, useRead, venueName } from './common'
import { readLivePositionTransactions, readPositionClassification, type PositionClassification, type PositionTransactions } from '../../data/live/positionDetail'

export const positionKey = (i: InstrumentRow) => `${i.venue}|${i.account}|${i.instrument}`
export const positionTitle = (i: InstrumentRow) => `${i.title ?? 'Unnamed instrument'}${i.outcome ? ` (${i.outcome.toUpperCase()})` : ''}`

export type LiveOpen = { kind: 'position'; id: string } | { kind: 'group'; title: string; sub: string; ids: string[] }

/** Detail drawer stack for backend portfolios. Groups open as a list; a position opened from a group gets Back.
 *  With `scopes`, positions may come from several settlement assets: each opens in its own asset. */
export function LiveDetail({ open, exp, asset, scopes, onClose }: { open: LiveOpen; exp: Exposure; asset: string; scopes?: { asset: string; exp: Exposure }[]; onClose: () => void }) {
  const [stack, setStack] = useState<LiveOpen[]>([open])
  useEffect(() => setStack([open]), [open])
  const top = stack[stack.length - 1]
  const back = stack.length > 1 ? () => setStack((s) => s.slice(0, -1)) : undefined
  const owner = (id: string) => scopes?.find((s) => s.exp.instruments.some((x) => (positionKey(x) === id || allocationPositionKey(x, s.asset) === id))) ?? { asset, exp }
  if (top.kind === 'position') { const o = owner(top.id); return <LivePositionDetail id={top.id} exp={o.exp} asset={o.asset} onClose={onClose} onBack={back} /> }
  return <LiveGroup top={top} rowsOf={(id) => { const o = owner(id); const i = o.exp.instruments.find((x) => positionKey(x) === id || allocationPositionKey(x, o.asset) === id); return i ? { i, asset: o.asset } : null }}
    onClose={onClose} back={back} onPosition={(id) => setStack((s) => [...s, { kind: 'position', id }])} />
}

/** A group of backend holdings. When every holding is on one event, the header carries the event's official page. */
function LiveGroup({ top, rowsOf, onClose, back, onPosition }: { top: Extract<LiveOpen, { kind: 'group' }>; rowsOf: (id: string) => { i: InstrumentRow; asset: string } | null; onClose: () => void; back?: () => void; onPosition: (id: string) => void }) {
  const rows = top.ids.map(rowsOf).filter((x): x is { i: InstrumentRow; asset: string } => !!x)
  const assets = [...new Set(rows.map((r) => r.asset))]
  const events = [...new Set(rows.map((r) => r.i.event))]
  const eventId = events.length === 1 ? events[0] : null
  const [event, setEvent] = useState<EventDetail | 'error' | null>(null)
  useEffect(() => {
    let live = true
    setEvent(null)
    if (eventId) readLiveEvent(eventId).then((e) => live && setEvent(e), () => live && setEvent('error'))
    return () => { live = false }
  }, [eventId])
  return (
    <Drawer title={top.title} sub={top.sub} onClose={onClose} size="research" actions={eventId ? <OfficialLinkAction state={linkState(event, 'event')} /> : undefined}>
      {back && <BackLink onBack={back} />}
      {rows.length === 0 ? <div className="empty"><p>These positions are no longer in the portfolio.</p></div>
        : <ul className="plain-list group-list">{rows.map(({ i, asset }) => (
          <li key={allocationPositionKey(i, asset)}><button type="button" className="list-row list-btn" onClick={() => onPosition(allocationPositionKey(i, asset))}>
            <span><b>{positionTitle(i)}</b><small className="t3" style={{ display: 'block' }}>{venueName(i.venue)}, {i.quantity} contracts</small></span>
            <span className="r tnum">{native(i.knownMarketValue, asset)}</span>
          </button></li>))}</ul>}
      <p className="t3 dd-note">{count(rows.length, 'position')}. Amounts are known market values{assets.length === 1 ? ` in ${assets[0]}` : ', each in its own settlement asset'}.</p>
    </Drawer>
  )
}

const humanize = (v: string) => (/[_-]/.test(v) || v === v.toLowerCase() ? (v.charAt(0).toUpperCase() + v.slice(1)).replaceAll(/[_-]/g, ' ') : v)
const cls = (c: PositionClassification | 'error' | null, k: keyof PositionClassification) => (c && c !== 'error' && c[k] ? humanize(c[k]!) : null)
const BackLink = ({ onBack }: { onBack: () => void }) => <button type="button" className="link back-link" onClick={onBack}><Icon name="arrowRight" size={12} className="flip" /> Back</button>

/** Loads the backend's market and event detail for an instrument row. Failures leave the parts unavailable. */
export function useMarketContext(i: { market?: string | null; event?: string | null } | undefined) {
  const [market, setMarket] = useState<MarketDetail | 'error' | null>(null)
  const [event, setEvent] = useState<EventDetail | 'error' | null>(null)
  useEffect(() => {
    let live = true
    setMarket(null); setEvent(null)
    if (i?.market) readLiveMarket(i.market).then((m) => live && setMarket(m), () => live && setMarket('error')); else setMarket('error')
    if (i?.event) readLiveEvent(i.event).then((e) => live && setEvent(e), () => live && setEvent('error')); else setEvent('error')
    return () => { live = false }
  }, [i?.market, i?.event])
  return { market, event }
}
/** The backend's classification of the position (subcategory, region, underlying, contract type). Failures leave it unavailable. */
function useClassification(portfolioId: string, i: InstrumentRow | undefined, asOf: string) {
  const [c, setC] = useState<PositionClassification | 'error' | null>(null)
  useEffect(() => {
    let live = true
    setC(null)
    if (i) readPositionClassification(portfolioId, i.instrument, i.account, asOf).then((x) => live && setC(x ?? 'error'), () => live && setC('error')); else setC('error')
    return () => { live = false }
  }, [portfolioId, i?.instrument, i?.account, asOf])
  return c
}
/** The position's own ledger transactions from the backend's canonical position detail (account + instrument),
 *  paginated on the backend. With `episode`, only that entry-to-exit cycle's transactions. With `lifecycle`, the
 *  position's episodes (earlier closed cycles and the open one) are listed above. Results are keyed by every scope
 *  input, so a previous position's rows never show while the next one loads. */
const LEDGER_PAGE = 25
export function PositionLedger({ portfolioId, instrument, account, asset, venue, asOf, episode, lifecycle }: { portfolioId: string; instrument: string; account: string; asset: string; venue: string; asOf: string; episode?: string
  /** The position's market identity, given to its cycles (the ledger read carries none). */
  lifecycle?: Pick<Episode, 'title' | 'outcome' | 'market' | 'category'> }) {
  const [page, setPage] = useState(0)
  const { currency } = useReporting()
  const scope = JSON.stringify([portfolioId, instrument, account, asset, venue, asOf, currency, episode ?? null])
  useEffect(() => setPage(0), [scope])
  const key = scope + '#' + page
  const [st, setSt] = useState<{ key: string; v: PositionTransactions | 'error' } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    readLivePositionTransactions(portfolioId, instrument, account, fetch, asOf, { offset: page * LEDGER_PAGE, limit: LEDGER_PAGE, episode: episode ?? null, asset, venue, currency })
      .then((r) => live && setSt({ key, v: r }), () => live && setSt({ key, v: 'error' }))
    return () => { live = false }
  }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  const cur = st && st.key === key ? st.v : null
  if (cur === null) return <div className="skeleton" style={{ height: 96 }} aria-busy="true" aria-label="Loading transactions" />
  if (cur === 'error') return <p className="unavailable">This position’s transactions couldn’t be read. <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Try again</button></p>
  const pages = Math.max(1, Math.ceil(cur.total / LEDGER_PAGE))
  return <>
    {lifecycle && cur.episodes.length > 0 && <PositionCycles episodes={cur.episodes.map((e) => ({ ...e, ...lifecycle }))} asset={cur.reporting?.currency ?? asset} asOf={asOf} reporting={!!cur.reporting} />}
    {!cur.items.length ? <p className="t3 dd-note">No recorded transactions for this position.</p> : <>
      <div className="dt-wrap"><table className="dt compact" aria-label="Position transactions">
        <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Price</th><th scope="col" className="r">Amount</th><th scope="col" className="r">Fee</th></tr></thead>
        <tbody>{cur.items.map((x) => <tr key={x.key} className={x.inclusion !== 'included' ? 't3' : undefined}>
          <td>{x.timestamp ? instant(x.timestamp) : 'Unavailable'}</td>
          <td>{x.type ? x.type.replaceAll('_', ' ') : 'Unknown'}{x.hypothetical ? <small className="t3"> hypothetical</small> : null}{x.inclusion !== 'included' ? <small className="t3"> {x.inclusion.replaceAll('_', ' ')}, not in results{x.association === 'same_event_not_in_results' ? ' (same event as a posted record)' : ''}</small> : null}</td>
          <td className="r num">{x.quantity ?? '—'}</td><td className="r num">{cur.reporting ? x.reporting?.price ?? '—' : x.price ?? '—'}</td>
          <td className="r num">{cur.reporting ? native(x.reporting?.amount, cur.reporting.currency) : x.amount == null ? '—' : native(x.amount, x.asset ?? asset)}</td>
          <td className="r num">{x.fee == null ? <span aria-label="Fee not recorded">—</span> : cur.reporting ? native(x.reporting?.fee, cur.reporting.currency) : native(x.fee, x.feeAsset ?? x.asset ?? asset)}</td></tr>)}</tbody>
      </table></div>
      <div className="foot"><span className="t3">{count(cur.total, 'transaction')}{episode ? ' in this position cycle, by ledger event' : ''}, reconstructed {instant(cur.asOf)}.{episode && cur.unassociated?.total ? ` ${count(cur.unassociated.total, 'other record')} of this position ${cur.unassociated.total === 1 ? 'belongs' : 'belong'} to no posted event.` : ''}{cur.mode === 'sample' ? ' Sample executions are hypothetical, at recorded reference prices.' : ''}</span>
        {pages > 1 && <span className="row"><Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button><span className="t3 tnum">{page + 1} / {pages}</span><Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</Button></span>}</div>
    </>}
  </>
}

/** Earlier and current entry-to-exit cycles of one account + instrument; each opens its own detail. */
function PositionCycles({ episodes, asset, asOf, reporting }: { episodes: Episode[]; asset: string; asOf: string; reporting: boolean }) {
  const { portfolioId } = useLive()
  const [open, setOpen] = useState<Episode | null>(null)
  const result = (e: Episode) => reporting ? e.reporting?.netRealized ?? null : e.netRealized
  return <>
    <h5 className="caps">Position cycles</h5>
    <ul className="plain-list">{[...episodes].reverse().map((e) => <li key={e.id}><button type="button" className="list-row list-btn" onClick={() => setOpen(e)}>
      <span>{e.status === 'open' ? `Open since ${day(e.openedAt)}` : `${day(e.openedAt, { month: 'short', day: 'numeric' })} – ${day(e.closedAt)}`}<small className="t3" style={{ display: 'block' }}>{e.entries} entries, {e.exits} exits{e.status === 'open' ? `, ${e.quantity} contracts` : ''}</small></span>
      <span className={`r tnum ${(num(result(e)) ?? 0) > 0 ? 'gain' : (num(result(e)) ?? 0) < 0 ? 'loss' : ''}`}>{result(e) == null ? 'Result unavailable' : `${(num(result(e)) ?? 0) > 0 ? '+' : ''}${native(result(e), asset)}`}<small className="t3" style={{ display: 'block' }}>{e.status === 'open' ? 'realized so far' : 'net realized'}</small></span>
    </button></li>)}</ul>
    {open && <EpisodeDrawer portfolioId={portfolioId} episode={open} asOf={asOf} onClose={() => setOpen(null)} />}
  </>
}

const linkState = (d: MarketDetail | EventDetail | 'error' | null, what: string): OfficialLinkState | null =>
  d === null ? null : d === 'error' ? { status: 'missing', reason: `The ${what} details aren’t available.` } : d.official

/** The verified official pages for a market: the market's own page, then its event's; the venue's home page only when
 *  neither exists. A Jupiter market's separately mapped upstream page follows, labelled as upstream. Nothing is built
 *  from a title; links come from the backend's navigation and pass `officialLink` validation. */
export function OfficialActions({ market, event }: { market: MarketDetail | 'error' | null; event: EventDetail | null }) {
  const ms = linkState(market, 'market'), eventLink = event && event.official.status === 'available' && event.official.link.kind === 'event' ? event.official : null
  const marketDirect = ms?.status === 'available' && ms.link.kind === 'market'
  const md = market && market !== 'error' ? market : null
  const up = md?.upstream, upLink = up?.market ?? up?.event ?? null
  return <>{(marketDirect || !eventLink) && <OfficialLinkAction state={ms} />}{eventLink && <OfficialLinkAction state={eventLink} />}{upLink && <OfficialLinkAction state={upLink} />}</>
}

/** Recorded reference history for one instrument over the 30 days before the cutoff. Observations only: nothing is
 *  filled between them, and missing hourly closes are counted. */
function MarketHistory({ instrument, asOf, stored }: { instrument: string; asOf: string; stored?: { portfolioId: string; instrument: string; account: string; asset: string; venue: string } }) {
  const history = useRead(JSON.stringify(['position-reference-history', instrument, asOf, stored ?? null]), () => {
    const through = asOf, from = new Date(Date.parse(asOf) - 30 * 86_400_000).toISOString()
    if (!stored) return collectHistory({ instrumentId: instrument, from, through },
      (body) => backendRequest('market-references/history', body) as Promise<HistoryPageDto>, 4)
    return readStoredReferenceHistory(stored.portfolioId, { asOf, instrument: stored.instrument, account: stored.account, asset: stored.asset, venue: stored.venue }).then((x) => {
      const obs = x.observations.map((o) => ({ t: o.at, price: o.price, observedAt: o.at, retrievedAt: o.retrievedAt ?? o.at, method: o.method }))
      return { instrumentId: x.instrumentId ?? instrument, requested: x.window, observations: obs, opening: null,
        observed: { from: obs[0]?.t ?? null, through: obs.at(-1)?.t ?? null }, queried: null, missingHourlyCloses: [], partial: x.truncated, incomplete: false,
        coverage: obs.length ? 'observations_only' : 'unavailable' } satisfies HistoryResult
    })
  })
  const h = history.value
  if (!h) return history.loading ? <div className="skeleton" style={{ height: 120 }} aria-busy="true" />
    : <p className="t3">Couldn’t load reference history. <button type="button" className="link" onClick={history.retry}>Try again</button></p>
  if (!h.observations.length) return <p className="t3">No recorded reference observations in the 30 days before the cutoff.</p>
  const data = h.observations.map((o) => o.price)
  const lo = Math.min(...data), hi = Math.max(...data), pad = Math.max(0.01, (hi - lo) * 0.15)
  const ticks = [0, Math.floor((data.length - 1) / 2), data.length - 1].filter((v, k, a) => a.indexOf(v) === k)
  return <>
    <LineChart label="Recorded reference observations" h={140} series={[{ data, color: colorAt(0) }]} min={Math.max(0, lo - pad)} max={Math.min(1, hi + pad)}
      yTicks={[Math.max(0, lo - pad), Math.min(1, hi + pad)]} yFmt={(v) => v.toFixed(2)} xTicks={ticks.map((k) => [k, day(h.observations[k].t, { month: 'short', day: 'numeric' })])}
      tooltip={(k) => <><b>{h.observations[k].price}</b> <span className="t3">{instant(h.observations[k].observedAt)}, {h.observations[k].method.replaceAll('_', ' ')}</span></>} />
    <p className="t3 dd-note">{count(h.observations.length, 'recorded observation')} from {instant(h.observed.from)} to {instant(h.observed.through)}. Lines join recorded observations; nothing is filled in.{h.missingHourlyCloses.length ? ` ${count(h.missingHourlyCloses.length, 'hourly close')} missing.` : ''}{h.partial || h.incomplete ? ' Partial coverage.' : ''}</p>
  </>
}

export function LivePositionDetail({ id, exp, asset, onClose, onBack }: { id: string; exp: Exposure; asset: string; onClose: () => void; onBack?: () => void }) {
  const i = exp.instruments.find((x) => positionKey(x) === id || allocationPositionKey(x, asset) === id)
  const { market, event } = useMarketContext(i)
  const { portfolioId, readOnlyDemo } = useLive()
  const cl = useClassification(portfolioId, i, exp.asOf)
  const { currency } = useReporting()
  const reportingDetail = useRead(i ? JSON.stringify(['holding-reporting', portfolioId, i.account, i.instrument, asset, exp.asOf, currency]) : null,
    () => readLivePositionTransactions(portfolioId, i!.instrument, i!.account, fetch, exp.asOf, { asset, venue: i!.venue, limit: 1, currency }))
  const values = reportingDetail.value?.reporting?.holding
  const money = (key: string) => native(values?.[key], currency)
  if (!i) return <Drawer title="Position" onClose={onClose}><div className="empty"><p>This position is no longer in the portfolio.</p></div></Drawer>
  const t = i.tracked
  const same = i.event ? exp.instruments.filter((x) => x.event === i.event && positionKey(x) !== positionKey(i)) : []
  const weight = exp.allocations.byInstrument?.rows.find((r) => r.id === i.instrument || r.id === JSON.stringify([i.venue, i.account, i.instrument]))?.weight?.value ?? null
  const book = exp.liquidity?.rows.find((r) => r.instrument === i.instrument)
  const places = book ? pricePlaces(book.bestBid, book.bestAsk, book.absoluteSpread) : 2
  const signed = (d: string | null | undefined) => { const n = num(d); return n == null ? undefined : n > 0 ? 'gain' as const : n < 0 ? 'loss' as const : undefined }
  const horizon = horizonOf(i.resolvesAt, exp.asOf)
  const md = market && market !== 'error' ? market : null
  const positionSubject = cl && cl !== 'error' ? cl.underlyingSubject ?? cl.underlying : null
  const subject = positionSubject && positionSubject !== 'none' ? positionSubject : null
  const subjectLabel = (key: string | null | undefined) => key ? UNDERLYING_LABEL[key] ?? humanize(key) : 'Subject not established'
  const ed = event && event !== 'error' ? event : null
  const sample = md?.identity.kind === 'sample_capture'
  const when = (x: { value: string | null; status: string }) => (x.value ? instant(x.value) : x.status === 'conflicting' ? 'Conflicting evidence' : 'Unavailable')
  const m: DeepDiveModel = {
    header: <><PlatformBadge p={i.venue} />{i.outcome && <Chip>{i.outcome.toUpperCase()}</Chip>}<Chip>{i.quantity} contracts</Chip>{sample && <Chip tone="info">Sample capture</Chip>}<span className="spacer" />
      <span className="t3">{i.markAt ? `Marked ${instant(i.markAt)}` : 'No mark'}{i.markStatus === 'stale' ? ' (stale)' : ''}</span></>,
    summary: { facts: [
      { label: 'Cost basis', value: money('basis') },
      { label: `Marked value${i.mark ? ` at ${i.mark}` : ''}`, value: money('marketValue') },
      { label: 'Unrealized, after fees', value: money('netUnrealized'), tone: signed(t?.netUnrealized) },
      ...(weight == null ? [] : [{ label: 'Share of positions with marks', value: `${(weight * 100).toFixed(1)}%` }]),
      { label: 'Lifecycle', value: md?.lifecycle ?? i.lifecycle },
      ...(i.resolvesAt ? [{ label: 'Scheduled resolution', value: day(i.resolvesAt), foot: horizon.label }] : []),
    ] },
    performance: !t ? 'Performance isn’t available for this position.' : { facts: [
      { label: 'Unrealized, before fees', value: money('grossUnrealized'), tone: signed(t.grossUnrealized) },
      { label: 'Unrealized, after fees', value: money('netUnrealized'), tone: signed(t.netUnrealized) },
      { label: 'Realized, before fees', value: money('grossRealized'), tone: signed(t.grossRealized) },
      { label: 'Realized, after fees', value: money('netRealized'), tone: signed(t.netRealized) },
      { label: 'Average execution price', value: t.averageExecutionPrice ?? 'Unavailable' },
      { label: 'Acquisition fees', value: money('acquisitionFees') },
    ], body: <p className="t3 dd-note">Tracked results of the selected inventory on this account and instrument. Unknown fees leave the after-fee figures unavailable.</p> },
    transactions: { body: <PositionLedger portfolioId={portfolioId} instrument={i.instrument} account={i.account} asset={asset} venue={i.venue} asOf={exp.asOf} lifecycle={{ title: i.title, outcome: i.outcome, market: i.market, category: i.category }} /> },
    market: { facts: [
      { label: 'Mark', value: i.mark ?? 'Unavailable', foot: i.markStatus === 'stale' ? 'stale reference' : undefined },
      { label: 'Marked at', value: i.markAt ? instant(i.markAt) : 'Unavailable' },
      ...(md?.opensAt.value ? [{ label: 'Trading opens', value: when(md.opensAt) }] : []),
      ...(md?.closesAt.value ? [{ label: 'Trading closes', value: when(md.closesAt) }] : []),
      ...(md?.expectedResolutionAt ? [{ label: 'Expected resolution', value: instant(md.expectedResolutionAt) }] : []),
      { label: 'Verified resolution', value: md?.resolution ? `Resolved${md.resolution.knownAt ? ` ${instant(md.resolution.knownAt)}` : ''}` : 'None verified', foot: md?.resolution ? 'independently verified evidence' : 'closing alone establishes no payout' },
      { label: 'Native identity', value: md ? <span className="mono">{md.identity.nativeId}</span> : 'Unavailable' },
      { label: 'Underlying', value: market === null ? 'Loading' : subjectLabel(md?.underlyingSubject ?? subject) },
      { label: 'Event', value: ed?.name ?? md?.event.name ?? 'Unavailable' },
    ], body: <>
      <h5 className="caps">Reference history</h5>
      {/* History is recorded on catalog instruments: a Sample capture's outcome reads its canonical instrument's history. */}
      {market === null ? <div className="skeleton" style={{ height: 120 }} aria-busy="true" />
        : (() => { const id = !md ? null : md.identity.kind === 'canonical' ? i.instrument : md.outcomes.find((o) => o.id === i.instrument)?.canonicalInstrumentId ?? null
          return id ? <MarketHistory key={JSON.stringify([portfolioId, exp.asOf, id, i.account, i.venue, asset])} instrument={id} asOf={exp.asOf} stored={readOnlyDemo ? { portfolioId, instrument: i.instrument, account: i.account, asset, venue: i.venue } : undefined} /> : <p className="unavailable">This holding has no catalog instrument with recorded reference history.</p> })()}
      {(md?.settlementRules || md?.event.resolutionRules) && <details className="ov-evidence"><summary>Contract settlement rules</summary><p className="t2 dd-rules">{md.settlementRules ?? md.event.resolutionRules}</p></details>}
      {ed && <div className="row dd-event"><span className="t3">Event page</span><OfficialLinkAction state={ed.official} /></div>}
    </> },
    exposure: { facts: [
      { label: 'Category', value: i.category ?? 'Unclassified', foot: cls(cl, 'subcategory') ?? undefined },
      { label: 'Platform', value: venueName(i.venue) },
      { label: 'Region', value: cls(cl, 'region') ?? (cl === null ? 'Loading' : 'Unclassified') },
      { label: 'Underlying', value: cl === null ? 'Loading' : subjectLabel(subject) },
      { label: 'Contract type', value: cls(cl, 'contractType') ?? (cl === null ? 'Loading' : 'Unclassified') },
    ], body: <>
      {same.length === 0 ? <p className="t3 dd-note">No other position on this event.</p> : <>
        <p className="t3 dd-note">{count(same.length, 'other position')} on the same event:</p>
        <ul className="plain-list">{same.map((x) => <li key={positionKey(x)}>{positionTitle(x)}, {venueName(x.venue)}: {native(x.knownMarketValue, asset)}</li>)}</ul></>}
      <p className="t3 dd-note">{md?.relationships.length ? `${count(md.relationships.length, 'reviewed relationship')} on this event: ${md.relationships.map((r) => r.cls.replaceAll('_', ' ')).join(', ')}.` : 'No reviewed relationship on this event. A missing relationship isn’t independence.'}</p>
    </> },
    settlement: { facts: [
      { label: 'Best bid / ask', value: book ? `${contract(book.bestBid, places, asset)} / ${book.bestAsk ? contract(book.bestAsk, places, asset) : 'no ask'}` : 'No observed book' },
      { label: 'Covered at top bid', value: book ? `${book.visibleBidQuantity} of ${book.quantity}` : 'Unavailable', foot: book ? 'indicative, not liquidation proceeds' : undefined },
      { label: 'Book observed', value: book?.observedAt ? instant(book.observedAt) : 'Unavailable' },
    ], body: <p className="t3 dd-note">Payouts across outcomes, from verified settlement rules, are in Portfolio risk.</p> },
  }
  return (
    <Drawer title={positionTitle(i)} sub={`${md?.event.name && md.event.name !== i.title ? `${md.event.name}, ` : ''}${venueName(i.venue)}${i.category ? `, ${i.category}` : ''}`} onClose={onClose} size="research"
      actions={<OfficialActions market={market} event={ed ?? null} />}>
      {onBack && <BackLink onBack={onBack} />}
      <PositionDeepDive m={m} />
    </Drawer>
  )
}
