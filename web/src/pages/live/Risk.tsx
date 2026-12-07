/* Risk for a backend portfolio: concentration, verified settlement, visible liquidity and the resolution schedule from
   the backend's exposure result. Only verified relationships count; there is no hypothetical binary settlement here.
   The visible top bid is indicative depth, not liquidation proceeds, and each instrument's book is shown once. */
import { useState } from 'react'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Callout, Card, CardHeader, Chip, PageHead, PlatformBadge, Tile } from '../../components/ui'
import { fmtRatio } from '../../lib/format'
import { count } from '../../lib/text'
import { BUCKETS, type Exposure, type InstrumentRow, type LiquidityRow } from '../../data/live/contracts'
import { AttributeTable, MultiPicker, OverlapExplorer, OverlapLevels, type OverlapLevel } from '../risk/overlap'
import { BUCKET_LABEL, LiveNotices, Unavailable, contract, instant, native, pricePlaces, reasonText, useAsset, useEventNames, useLive, venueName } from './common'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Exposure summary', icon: 'home' },
  { id: 'exposure', label: 'Concentration', icon: 'bars' },
  { id: 'overlap', label: 'Overlap and relationships', icon: 'compare' },
  { id: 'settlement', label: 'Settlement outcomes', icon: 'table' },
  { id: 'liquidity', label: 'Visible liquidity', icon: 'trend' },
  { id: 'calendar', label: 'Resolution schedule', icon: 'cal' },
]

export default function LiveRisk() {
  useHashScroll()
  const live = useLive()
  const { scope, control } = useAsset(live)
  const asset = scope?.asset ?? ''
  const exp = scope?.exposure.ok ? scope.exposure.value : null
  const names = useEventNames(exp)
  const byEvent = exp?.byEvent
  const conc = byEvent?.concentration
  const top1 = conc?.topShares.find((t) => t.count === 1)
  const largest = byEvent ? [...byEvent.rows].sort((a, b) => (b.weight?.value ?? 0) - (a.weight?.value ?? 0))[0] : undefined
  const soon = exp?.timeline?.buckets.find((b) => b.bucket === 'within30Days')
  // One book per instrument: the backend reports a row per holding; the depth is shared.
  const books = new Map<string, LiquidityRow[]>()
  for (const r of exp?.liquidity?.rows ?? []) books.set(r.instrument, [...(books.get(r.instrument) ?? []), r])
  const inst = new Map((exp?.instruments ?? []).map((i) => [i.instrument, i]))
  const s = exp?.settlement
  const none = scope && !exp ? <Unavailable r={scope.exposure} what="Exposure" /> : null

  return (
    <div className="shell">
      <SectionRail title="Risk" sections={RAIL} />
      <main>
        <PageHead title="Portfolio risk" caption={control ? asset : undefined} actions={control} />
        <LiveNotices live={live} scope={scope} />
        <div className="tiles anchor" id="summary">
          <Tile label="Largest single event" info="The backend’s largest event share of known marked value." value={top1 ? fmtRatio(top1.weight) : 'Unavailable'} foot={top1 && largest ? names.get(largest.id) ?? 'Unmapped event' : undefined} />
          <Tile label="Effective events" info="1 ÷ HHI of event weights: how many equally sized events the exposure behaves like." value={conc ? Number(conc.effectiveExposures).toFixed(1) : 'Unavailable'} foot={conc ? `HHI ${fmtRatio(conc.hhi, 1)}` : undefined} />
          <Tile label="Marked exposure" info="Known marked value of open positions in this asset." value={exp ? native(byEvent!.denominator, asset) : 'Unavailable'} foot={exp?.unmarkedPositions == null ? (exp ? 'Unmarked count unavailable' : undefined) : exp.unmarkedPositions ? `${count(exp.unmarkedPositions, 'position')} without a mark` : undefined} />
          <Tile label="Scheduled within 30 days" info="Known marked value of positions whose catalog date falls within 30 days. A schedule hint, not a verified resolution time." value={soon ? native(soon.knownValue, asset) : 'Unavailable'} foot={soon ? count(soon.positions, 'position') : undefined} />
        </div>

        <Card id="exposure">
          <CardHeader title="Event concentration" sub={`Known marked value, ${asset}`} info="Each event’s share of the known marked value. Unmapped holdings are excluded and counted." />
          <div className="card-b">
            {none ?? (byEvent && <>
              {conc && <dl className="conc-stats">
                {conc.topShares.filter((t) => t.count === 1 || t.count < byEvent.rows.length).map((t) => <div key={t.count}><dt>{t.count === 1 ? 'Largest event' : `Top ${t.count}`}</dt><dd>{fmtRatio(t.weight)}</dd></div>)}
                <div><dt>HHI</dt><dd>{fmtRatio(conc.hhi, 1)}</dd></div>
                <div><dt>Effective events</dt><dd>{Number(conc.effectiveExposures).toFixed(1)}</dd></div>
              </dl>}
              {byEvent.rows.length === 0 && <p className="unavailable">No known marked exposure to profile.</p>}
              {byEvent.rows.map((r) => (
                <div className="conc" key={r.id}>
                  <span className="nm"><span>{names.get(r.id) ?? 'Unmapped event'}</span></span>
                  <div className="cbar"><i style={{ width: `${(r.weight?.value ?? 0) * 100}%` }} /></div>
                  <span className="r">{native(r.knownValue, asset)}</span><span className="r t3">{fmtRatio(r.weight)}</span>
                </div>
              ))}
              {byEvent.coverage.unmappedHoldings > 0 && <p className="stale conc-note">{count(byEvent.coverage.unmappedHoldings, 'holding')} without event metadata excluded ({native(byEvent.coverage.unmappedKnownValue, asset)}).</p>}
            </>)}
          </div>
        </Card>

        <LiveOverlap exp={exp} asset={asset} />

        <Card id="settlement">
          <CardHeader title="Settlement outcomes" info="Payouts across every jointly possible outcome, using verified settlement rules only. Hypothetical relationships belong to scenarios and never change this view." />
          <div className="card-b">
            {none ?? (s && (s.status === 'exact' ? (
              <dl className="conc-stats settle-stats">
                <div><dt>Worst payout</dt><dd>{native(s.worstPayout, asset)}</dd></div>
                <div><dt>Best payout</dt><dd>{native(s.bestPayout, asset)}</dd></div>
                <div><dt>Downside</dt><dd>{native(s.downside, asset)}</dd></div>
                <div><dt>Possible outcomes</dt><dd>{s.feasibleCount}</dd></div>
              </dl>
            ) : <>
              <p className="unavailable" role="status">Verified settlement range unavailable. {reasonText(s.reason)}</p>
              {s.subset && <p className="t2">For the {s.unsupported ? 'supported holdings only' : 'supported subset'}: worst {native(s.subset.worstPayout, asset)}, best {native(s.subset.bestPayout, asset)}.</p>}
            </>))}
            {s?.status === 'exact' && exp && <dl className="conc-stats settle-stats" aria-label="Settlement after cost basis">
              {([['gross', 'Before fees (execution cost)'], ['feeInclusive', 'After fees (fee-inclusive basis)']] as const).map(([k, l]) => { const b = exp.settlementAfterBasis[k]
                return <div key={k}><dt>{l}</dt><dd>{b ? <>{native(b.worst, asset)} to {native(b.best, asset)}<small className="t3" style={{ display: 'block' }}>basis {native(b.basis, asset)}</small></> : <span className="t3">Unavailable</span>}</dd></div> })}
            </dl>}
            {s && s.unsupported > 0 && <p className="unavailable">{count(s.unsupported, 'market')} without a verified settlement rule.</p>}
          </div>
        </Card>

        <Card id="liquidity" flush>
          <CardHeader title="Visible liquidity" sub="Top of the order book for each held instrument" info="The visible top bid × the quantity it covers. It’s indicative depth at that moment, not what selling would return: deeper levels, fees and price impact aren’t included." />
          {none ? <div className="card-b">{none}</div> : exp && !exp.liquidity ? <div className="card-b"><p className="unavailable">The backend didn’t return liquidity for this asset.</p></div> : !books.size ? <div className="card-b"><p className="unavailable">No order books observed for {asset} holdings.</p></div> : <>
            <div className="dt-wrap"><table className="dt">
              <thead><tr><th scope="col">Instrument</th><th scope="col" className="r">Best bid</th><th scope="col" className="r">Best ask</th><th scope="col" className="r">Spread</th><th scope="col" className="r">Held</th><th scope="col" className="r">Covered at top bid</th><th scope="col" className="r">Indicative top-bid value</th><th scope="col">Observed</th></tr></thead>
              <tbody>{[...books].map(([id, rows]) => {
                const b = rows[0], i = inst.get(id), places = pricePlaces(b.bestBid, b.bestAsk, b.absoluteSpread)
                return (
                  <tr key={id}>
                    <td className="mkt"><div className="mk">{i && <PlatformBadge p={i.venue} />}<div><b>{i?.title ?? 'Unmapped instrument'}</b><small>{i ? `${i.outcome ?? 'Outcome unavailable'}, ${venueName(i.venue)}` : ''}</small></div></div></td>
                    <td className="r">{contract(b.bestBid, places, asset)}</td>
                    <td className="r">{b.bestAsk ? contract(b.bestAsk, places, asset) : <span className="t3">No ask</span>}</td>
                    <td className="r t2">{b.absoluteSpread ? <>{contract(b.absoluteSpread, places, asset)}<small style={{ display: 'block' }}>{fmtRatio(b.relativeSpread, 2)}</small></> : '—'}</td>
                    <td className="r">{rows.map((r) => r.quantity).join(' + ')}</td>
                    <td className="r">{rows.map((r) => r.visibleBidQuantity).join(' + ')}{rows.some((r) => Number(r.unpricedBeyondTopBid) > 0) && <small className="stale" style={{ display: 'block' }}>{rows.map((r) => r.unpricedBeyondTopBid).join(' + ')} beyond top bid</small>}</td>
                    <td className="r">{rows.length === 1 ? native(b.visibleBidValue, asset) : rows.map((r) => native(r.visibleBidValue, asset)).join(' + ')}</td>
                    <td className="t2">{instant(b.observedAt)}</td>
                  </tr>
                )
              })}</tbody>
            </table></div>
            <div className="foot"><span>{exp && (!exp.liquidity ? 'The backend didn’t return liquidity for this asset.' : exp.liquidity.measured == null || exp.liquidity.open == null ? 'Instrument coverage unavailable' : `${exp.liquidity.measured} of ${count(exp.liquidity.open, 'open instrument')} with an observed book`)}</span><span>Indicative, not liquidation proceeds</span></div>
          </>}
        </Card>

        <Card id="calendar">
          <CardHeader title="Resolution schedule" sub="Known marked value by scheduled date" info="Dates come from the event catalog. They’re schedule hints, not verified resolution times." />
          <div className="card-b">
            {none ?? (exp && !exp.timeline && <p className="unavailable">The backend didn’t return the resolution schedule for this asset.</p>)}
            {!none && exp?.timeline && (() => { const tl = exp.timeline; return <>
              {BUCKETS.map((k) => tl.buckets.find((b) => b.bucket === k)).filter((b) => b && b.positions > 0).map((b) => (
                <div className="list-row" key={b!.bucket}><span>{BUCKET_LABEL[b!.bucket]}</span><span className="t3">{count(b!.positions, 'position')}{b!.unavailableMarks ? `, ${b!.unavailableMarks} unmarked` : ''}</span><span className="r">{native(b!.knownValue, asset)}</span></div>
              ))}
              {!tl.buckets.some((b) => b.positions > 0) && <p className="unavailable">No open positions with a scheduled date.</p>}
              {tl.undated == null ? <p className="t3">Count of positions without a scheduled date unavailable.</p> : tl.undated > 0 && <p className="t3">{count(tl.undated, 'position')} without a scheduled date.</p>}
              {exp.pendingEntitlements == null ? <p className="t3">Pending payouts unavailable.</p> : exp.pendingEntitlements > 0 && <Callout>{count(exp.pendingEntitlements, 'resolved position')} awaiting payout.</Callout>}
            </> })()}
          </div>
        </Card>
      </main>
    </div>
  )
}

/** The same overlap levels as the Sample portfolio, from the backend's instruments. Each holding's backend value is
 *  listed as is; no level is summed here, and none is added to another. Relationships the backend hasn't reviewed
 *  and venue comparison by event weight aren't returned yet, so those levels say what they need. */
function liveOverlap(exp: Exposure, asset: string): OverlapLevel[] {
  const name = (i: InstrumentRow) => `${i.title ?? 'Unnamed instrument'}${i.outcome ? ` (${i.outcome.toUpperCase()})` : ''}`
  const vals = (g: InstrumentRow[]) => g.map((i) => native(i.knownMarketValue, asset)).join(', ')
  const byInst = new Map<string, InstrumentRow[]>(), byEvent = new Map<string, InstrumentRow[]>()
  for (const i of exp.instruments) {
    byInst.set(i.instrument, [...(byInst.get(i.instrument) ?? []), i])
    if (i.event) byEvent.set(i.event, [...(byEvent.get(i.event) ?? []), i])
  }
  const exact = [...byInst.values()].filter((g) => new Set(g.map((i) => `${i.venue}|${i.account}`)).size > 1)
  const events = [...byEvent.entries()].filter(([, g]) => new Set(g.map((i) => i.instrument)).size > 1)
  return [
    { id: 'exact', title: 'Same instrument in several accounts', help: 'The same canonical instrument held in two or more accounts. Identity is account + instrument.', empty: 'No instrument is held in more than one account.',
      rows: exact.map((g) => ({ key: g[0].instrument, label: name(g[0]), detail: `${count(g.length, 'account')}: ${vals(g)}` })) },
    { id: 'event', title: 'Several positions on one event', help: 'Two or more instruments that settle on the same event.', empty: 'Every event has a single position.',
      rows: events.map(([id, g]) => ({ key: id, label: g[0].title ?? 'Event', detail: <>{count(new Set(g.map((i) => i.instrument)).size, 'instrument')}{new Set(g.map((i) => i.outcome)).size > 1 && <>, <Chip tone="warn">opposing outcomes</Chip></>}: {vals(g)}</> })) },
    { id: 'verified', title: 'Verified relationships', help: 'Settlement rules reviewed independently by the backend.', empty: '', rows: [],
      unavailable: exp.settlement.status === 'exact' ? null : `No verified settlement rule covers these holdings (${count(exp.settlement.unsupported, 'market')} unsupported).` },
    { id: 'thematic', title: 'Thematic (category)', help: 'Share of known marked value by category, from the backend. A shared theme isn’t a settlement link.', empty: 'No category metadata.',
      rows: (exp.allocations.byCategory?.rows ?? []).map((r) => ({ key: r.id, label: r.id, detail: native(r.knownValue, asset), amount: r.weight ? `${(r.weight.value * 100).toFixed(1)}%` : 'Unavailable' })) },
  ]
}

/** Backend overlap explorer. Within-portfolio levels and event or market comparisons use the backend's instrument rows
 *  and allocation values as they are; views that need data the backend doesn't return say what they need. */
function LiveOverlap({ exp, asset }: { exp: Exposure | null; asset: string }) {
  const [evs, setEvs] = useState<string[]>([])
  const [mks, setMks] = useState<string[]>([])
  if (!exp) return <OverlapExplorer sub={`Open positions, ${asset}`} render={() => <p className="unavailable">Needs the backend’s exposure result.</p>} />
  const events = [...new Map(exp.instruments.filter((i) => i.event).map((i) => [i.event!, { key: i.event!, label: i.title ?? 'Event' }])).values()]
  const markets = [...new Map(exp.instruments.filter((i) => i.market).map((i) => [i.market!, { key: i.market!, label: i.title ?? 'Market', sub: venueName(i.venue) }])).values()]
  const rowOf = (dim: 'byEvent' | 'byMarket', id: string) => exp.allocations[dim]?.rows.find((r) => r.id === id)
  const same = (xs: unknown[]) => xs.length > 1 && xs.every((x) => JSON.stringify(x) === JSON.stringify(xs[0]))
  const attrs = (ids: string[], key: 'event' | 'market') => ids.map((id) => { const g = exp.instruments.filter((i) => i[key] === id)
    return { id, label: g[0]?.title ?? 'Unnamed', category: g[0]?.category ?? null, resolves: g[0]?.resolvesAt?.slice(0, 10) ?? null, venues: [...new Set(g.map((i) => venueName(i.venue)))].sort(), outcomes: [...new Set(g.map((i) => i.outcome?.toUpperCase() ?? '—'))].sort(), n: g.length, event: g[0]?.event ?? null } })
  const compare = (ids: string[], key: 'event' | 'market', dim: 'byEvent' | 'byMarket', what: string) => {
    const a = attrs(ids, key)
    return a.length < 2 ? <p className="unavailable">Choose at least two {what}.</p> : <AttributeTable label={`${what[0].toUpperCase()}${what.slice(1, -1)} comparison`} cols={a.map((r) => ({ key: r.id, label: r.label }))} rows={[
      { label: 'Category', shared: same(a.map((r) => r.category)), values: a.map((r) => r.category ?? 'Unavailable') },
      { label: 'Resolves', shared: same(a.map((r) => r.resolves)), values: a.map((r) => r.resolves ?? 'Unavailable') },
      { label: 'Venues', shared: same(a.map((r) => r.venues)), values: a.map((r) => r.venues.join(', ')) },
      ...(key === 'market' ? [{ label: 'Event', shared: same(a.map((r) => r.event)), values: a.map((r) => (r.event ? attrs([r.event], 'event')[0].label : 'Unmapped')) }] : []),
      { label: 'Outcomes held', shared: same(a.map((r) => r.outcomes)), values: a.map((r) => r.outcomes.join(' and ')) },
      { label: 'Positions', shared: false, values: a.map((r) => r.n) },
      { label: 'Known marked value', shared: false, values: a.map((r) => native(rowOf(dim, r.id)?.knownValue ?? null, asset)) },
      { label: 'Weight', shared: false, values: a.map((r) => { const w = rowOf(dim, r.id)?.weight; return w ? `${(w.value * 100).toFixed(1)}%` : 'Unavailable' }) },
    ]} />
  }
  return <OverlapExplorer sub={`Open positions, ${asset}, by the backend’s known marked value`} render={(v) =>
    v === 'Within portfolio' ? <OverlapLevels levels={liveOverlap(exp, asset)} />
    : v === 'Compare events' ? <div className="ov-compare"><MultiPicker label="Events" items={events} chosen={evs} onChange={setEvs} /><div>{compare(evs, 'event', 'byEvent', 'events')}</div></div>
    : v === 'Compare markets' ? <div className="ov-compare"><MultiPicker label="Markets" items={markets} chosen={mks} onChange={setMks} /><div>{compare(mks, 'market', 'byMarket', 'markets')}</div></div>
    : v === 'Compare portfolios' ? <p className="unavailable">Comparing accounts, venues or portfolios needs event weights per account on one basis and cutoff. The backend returns allocation per account, but not each account’s event composition.</p>
    : v === 'Relationships' ? <p className="unavailable">{exp.settlement.status === 'exact' ? 'The backend’s reviewed settlement rules cover these holdings; it doesn’t return the relationships between events as a list yet.' : `No verified settlement rule covers these holdings (${count(exp.settlement.unsupported, 'market')} unsupported). Relationships between events aren’t returned yet.`}</p>
    : <p className="unavailable">Correlation needs per-instrument mark histories at common timestamps, with no carry-forward, and their coverage. The backend doesn’t return them yet.</p>} />
}
