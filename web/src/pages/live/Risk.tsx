/* Risk for a backend portfolio: concentration, verified settlement, visible liquidity and the resolution schedule from
   the backend's exposure result. Only verified relationships count; there is no hypothetical binary settlement here.
   The visible top bid is indicative depth, not liquidation proceeds, and each instrument's book is shown once.
   The default scope is the whole portfolio: event concentration comes from the backend's allocation in the reporting
   currency (its own conversion and concentration); settlement, liquidity and the schedule are listed per settlement
   asset, because payouts in different assets are never added without a conversion. */
import { LivePositionDetail, positionKey } from './PositionDetail'
import { useMemo, useState, type ReactNode } from 'react'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Callout, Card, CardHeader, PageHead, PlatformBadge, Tile } from '../../components/ui'
import { fmtRatio } from '../../lib/format'
import { count } from '../../lib/text'
import { useReporting } from '../../lib/reporting'
import { BUCKETS, type Exposure, type LiquidityRow, type Ratio } from '../../data/live/contracts'
import { readAllocation, type Concentration } from '../../data/live/allocationHistory'
import type { LiveScope } from '../../data/liveWorkspace'
import { LiveOverlap, type ClosedRef, type ComparablePortfolio } from './Overlap'
import { marketsFromScopes } from '../../data/live/instruments'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { BUCKET_LABEL, LiveNotices, Unavailable, contract, instant, native, num, pricePlaces, reasonText, reporting, useLive, useRead, useScope, useSectionAsset, venueName } from './common'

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
  const { list } = useActiveWorkspace()
  const { currency } = useReporting()
  // Other owned portfolios to compare against: backend Actual and Paper portfolios and the Sample (by its backend id).
  const portfolios = useMemo((): ComparablePortfolio[] => list.flatMap((w) => {
    if (w.archivedAt || w.mode === 'fixture') return []
    const id = w.mode === 'demo' ? w.backendId : w.id
    return id ? [{ id, label: w.name, mode: w.mode }] : []
  }), [list])
  const { all, scope, control, label } = useScope(live)
  const section = useSectionAsset(live, all, scope)
  const shown = all ? live.scopes : scope ? [scope] : []
  const exps = shown.flatMap((sc) => (sc.exposure.ok ? [{ asset: sc.asset, e: sc.exposure.value }] : []))
  const names = useMemo(() => new Map(exps.flatMap(({ e }) => e.instruments.flatMap((i) => (i.event && i.title ? [[i.event, i.title] as const] : [])))), [exps])
  const asOf = live.valuation.asOf
  // The whole portfolio's event concentration in the reporting currency, at the valuation cutoff.
  const usd = useRead(all ? JSON.stringify(['risk-events', live.portfolioId, asOf, currency]) : null,
    () => readAllocation(live.portfolioId, { asset: '', currency, asOf, from: asOf, dimension: 'byEvent', basis: 'marked_value', sampling: 'daily', limit: 1 }))
  const one = !all && scope?.exposure.ok ? scope.exposure.value : null
  const point = usd.value?.items.at(-1) ?? null
  const conc: Concentration | null = all ? point?.concentration ?? null : one?.byEvent.concentration ?? null
  const rows: { id: string; value: string; weight: Ratio | null }[] = all
    ? (point?.rows ?? []).map((r) => ({ id: r.id, value: reporting(num(r.knownValue), currency), weight: r.weight == null ? null : { unit: 'ratio', value: r.weight } }))
    : (one?.byEvent.rows ?? []).map((r) => ({ id: r.id, value: native(r.knownValue, scope!.asset), weight: r.weight }))
  const sorted = [...rows].sort((a, b) => (b.weight?.value ?? 0) - (a.weight?.value ?? 0))
  const top1 = conc?.topShares.find((t) => t.count === 1)
  const unit = all ? currency : scope?.asset ?? ''
  const denominator = all ? (point?.denominator == null ? 'Unavailable' : reporting(num(point.denominator), currency)) : one ? native(one.byEvent.denominator, unit) : 'Unavailable'
  const unmarked = all ? point?.unmarkedPositions ?? null : one?.unmarkedPositions ?? null
  const unmapped = all ? point?.unmappedPositions ?? 0 : one?.byEvent.coverage.unmappedHoldings ?? 0
  const soon = exps.flatMap(({ asset, e }) => { const b = e.timeline?.buckets.find((x) => x.bucket === 'within30Days'); return b ? [{ asset, b }] : [] })
  const concNone = all ? (usd.loading ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading concentration" />
    : usd.error || !point ? <p className="unavailable" role="status">Concentration unavailable. {usd.error ?? reasonText(point?.reason ?? null)} {usd.error && <button type="button" className="link" onClick={usd.retry}>Try again</button>}</p> : null)
    : scope && !one ? <Unavailable r={scope.exposure} what="Exposure" /> : null
  const [deep, setDeep] = useState<{ key: string; asset: string } | null>(null)
  const deepExp = deep ? exps.find((x) => x.asset === deep.asset)?.e ?? null : null
  const overlapExp = section.scope?.exposure.ok ? section.scope.exposure.value : null
  // Positions held earlier in the overlap's asset, with the catalog market the workspace already read.
  const closed = useMemo((): ClosedRef[] => { const m = marketsFromScopes(live.scopes)
    return live.valuation.holdings.flatMap((h) => (h.asset === section.scope?.asset && num(h.quantity) === 0 && m.get(h.instrument) ? [{ instrument: h.instrument, market: m.get(h.instrument)!, venue: h.venue }] : [])) }, [live, section.scope?.asset])

  return (
    <div className="shell">
      <SectionRail title="Risk" sections={RAIL} />
      <main>
        <PageHead anchor={false} title="Portfolio risk" caption={control ? label : undefined} actions={control} />
        <LiveNotices live={live} scope={scope} />
        <div className="tiles anchor" id="summary">
          <Tile label="Largest single event" info={`The backend’s largest event share of known marked value${all ? `, all assets in ${currency}` : ''}.`} value={top1 ? fmtRatio(top1.weight) : 'Unavailable'} foot={top1 && sorted[0] ? names.get(sorted[0].id) ?? 'Unmapped event' : undefined} />
          <Tile label="Effective events" info="1 ÷ HHI of event weights: how many equally sized events the exposure behaves like." value={conc ? Number(conc.effectiveExposures).toFixed(1) : 'Unavailable'} foot={conc ? `HHI ${fmtRatio(conc.hhi, 1)}` : undefined} />
          <Tile label="Marked exposure" info={all ? `Known marked value of open positions, every asset converted to ${currency} by the backend.` : 'Known marked value of open positions in this asset.'} value={denominator} foot={unmarked == null ? (denominator !== 'Unavailable' ? 'Unmarked count unavailable' : undefined) : unmarked ? `${count(unmarked, 'position')} without a mark` : all ? `${count(exps.length, 'settlement asset')}` : undefined} />
          <Tile label="Scheduled within 30 days" info="Known marked value of positions whose catalog date falls within 30 days, per settlement asset. A schedule hint, not a verified resolution time."
            value={!soon.length ? 'Unavailable' : all ? count(soon.reduce((n, x) => n + x.b.positions, 0), 'position') : native(soon[0].b.knownValue, soon[0].asset)}
            foot={!soon.length ? undefined : all ? soon.filter((x) => x.b.positions > 0).map((x) => native(x.b.knownValue, x.asset)).join(' · ') || 'None in any asset' : count(soon[0].b.positions, 'position')} />
        </div>

        <Card id="exposure">
          <CardHeader title="Event concentration" sub={all ? `Known marked value, all assets in ${currency}` : `Known marked value, ${unit}`} info={all ? `Each event’s share of the whole portfolio’s known marked value, every asset converted to ${currency} by the backend. Unmapped and unconverted holdings are excluded and counted.` : 'Each event’s share of the known marked value. Unmapped holdings are excluded and counted.'} />
          <div className="card-b">
            {concNone ?? <>
              {conc && <dl className="conc-stats">
                {conc.topShares.filter((t) => t.count === 1 || t.count < rows.length).map((t) => <div key={t.count}><dt>{t.count === 1 ? 'Largest event' : `Top ${t.count}`}</dt><dd>{fmtRatio(t.weight)}</dd></div>)}
                <div><dt>HHI</dt><dd>{fmtRatio(conc.hhi, 1)}</dd></div>
                <div><dt>Effective events</dt><dd>{Number(conc.effectiveExposures).toFixed(1)}</dd></div>
              </dl>}
              {rows.length === 0 && <p className="unavailable">No known marked exposure to profile.</p>}
              {sorted.map((r) => (
                <div className="conc" key={r.id}>
                  <span className="nm"><span>{names.get(r.id) ?? 'Unmapped event'}</span></span>
                  <div className="cbar"><i style={{ width: `${(r.weight?.value ?? 0) * 100}%` }} /></div>
                  <span className="r">{r.value}</span><span className="r t3">{fmtRatio(r.weight)}</span>
                </div>
              ))}
              {unmapped > 0 && <p className="stale conc-note">{count(unmapped, 'holding')} without event metadata excluded{!all && one ? ` (${native(one.byEvent.coverage.unmappedKnownValue, unit)})` : ''}.</p>}
              {all && (point?.missingConversions ?? 0) > 0 && <p className="stale conc-note">{count(point!.missingConversions!, 'position')} without a {currency} conversion excluded.</p>}
            </>}
          </div>
        </Card>

        {all && section.control && <div className="section-asset row"><span className="t3">Overlap compares one settlement asset, or every asset in {currency}:</span>{section.control}</div>}
        <LiveOverlap exp={overlapExp} asset={section.scope?.asset ?? ''} portfolioId={live.portfolioId} asOf={overlapExp?.asOf ?? asOf} portfolios={portfolios} closed={closed} />

        <Card id="settlement">
          <CardHeader title="Settlement outcomes" sub={all ? 'Per settlement asset; payouts in different assets aren’t added together' : undefined} info="Payouts across every jointly possible outcome, using verified settlement rules only. Hypothetical relationships belong to scenarios and never change this view." />
          <div className="card-b">{shown.map((sc) => <AssetBlock key={sc.asset} sc={sc} titled={all}>{(e) => <Settlement e={e} asset={sc.asset} />}</AssetBlock>)}</div>
        </Card>

        <Card id="liquidity" flush>
          <CardHeader title="Visible liquidity" sub="Top of the order book for each held instrument" info="The visible top bid × the quantity it covers. It’s indicative depth at that moment, not what selling would return: deeper levels, fees and price impact aren’t included." />
          {shown.map((sc) => <AssetBlock key={sc.asset} sc={sc} titled={all} flush>{(e) => <Liquidity e={e} asset={sc.asset} open={(key) => setDeep({ key, asset: sc.asset })} />}</AssetBlock>)}
        </Card>

        <Card id="calendar">
          <CardHeader title="Resolution schedule" sub={`Known marked value by scheduled date${all ? ', per settlement asset' : ''}`} info="Dates come from the event catalog. They’re schedule hints, not verified resolution times." />
          <div className="card-b">{shown.map((sc) => <AssetBlock key={sc.asset} sc={sc} titled={all}>{(e) => <Schedule e={e} asset={sc.asset} />}</AssetBlock>)}</div>
        </Card>
        {deep && deepExp && <LivePositionDetail id={deep.key} exp={deepExp} asset={deep.asset} onClose={() => setDeep(null)} />}
      </main>
    </div>
  )
}

/** One settlement asset's part of a per-asset section, titled in the whole-portfolio view. */
function AssetBlock({ sc, titled, flush, children }: { sc: LiveScope; titled: boolean; flush?: boolean; children: (e: Exposure) => ReactNode }) {
  const body = sc.exposure.ok ? children(sc.exposure.value) : <Unavailable r={sc.exposure} what="Exposure" />
  return <section className="asset-block" aria-label={titled ? sc.asset : undefined}>
    {titled && <h4 className={flush ? 'perf-h card-b' : 'perf-h'}>{sc.asset}</h4>}
    {flush && !sc.exposure.ok ? <div className="card-b">{body}</div> : body}
  </section>
}

function Settlement({ e, asset }: { e: Exposure; asset: string }) {
  const s = e.settlement
  if (!s) return <p className="unavailable">The backend didn’t return settlement outcomes for {asset}.</p>
  return <>
    {s.status === 'exact' ? (
      <dl className="conc-stats settle-stats">
        <div><dt>Worst payout</dt><dd>{native(s.worstPayout, asset)}</dd></div>
        <div><dt>Best payout</dt><dd>{native(s.bestPayout, asset)}</dd></div>
        <div><dt>Downside</dt><dd>{native(s.downside, asset)}</dd></div>
        <div><dt>Possible outcomes</dt><dd>{s.feasibleCount}</dd></div>
      </dl>
    ) : <>
      <p className="unavailable" role="status">Verified settlement range unavailable. {reasonText(s.reason)}</p>
      {s.subset && <p className="t2">For the {s.unsupported ? 'supported holdings only' : 'supported subset'}: worst {native(s.subset.worstPayout, asset)}, best {native(s.subset.bestPayout, asset)}.</p>}
    </>}
    {s.status === 'exact' && <dl className="conc-stats settle-stats" aria-label={`Settlement after cost basis, ${asset}`}>
      {([['gross', 'Before fees (execution cost)'], ['feeInclusive', 'After fees (fee-inclusive basis)']] as const).map(([k, l]) => { const b = e.settlementAfterBasis[k]
        return <div key={k}><dt>{l}</dt><dd>{b ? <>{native(b.worst, asset)} to {native(b.best, asset)}<small className="t3" style={{ display: 'block' }}>basis {native(b.basis, asset)}</small></> : <span className="t3">Unavailable</span>}</dd></div> })}
    </dl>}
    {s.unsupported > 0 && <p className="unavailable">{count(s.unsupported, 'market')} without a verified settlement rule.</p>}
  </>
}

function Liquidity({ e, asset, open }: { e: Exposure; asset: string; open: (key: string) => void }) {
  // One book per instrument: the backend reports a row per holding; the depth is shared.
  const books = new Map<string, LiquidityRow[]>()
  for (const r of e.liquidity?.rows ?? []) books.set(r.instrument, [...(books.get(r.instrument) ?? []), r])
  const inst = new Map(e.instruments.map((i) => [i.instrument, i]))
  if (!e.liquidity) return <div className="card-b"><p className="unavailable">The backend didn’t return liquidity for {asset}.</p></div>
  if (!books.size) return <div className="card-b"><p className="unavailable">No order books observed for {asset} holdings.</p></div>
  return <>
    <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Instrument</th><th scope="col" className="r">Best bid</th><th scope="col" className="r">Best ask</th><th scope="col" className="r">Spread</th><th scope="col" className="r">Held</th><th scope="col" className="r">Covered at top bid</th><th scope="col" className="r">Indicative top-bid value</th><th scope="col">Observed</th></tr></thead>
      <tbody>{[...books].map(([id, rows]) => {
        const b = rows[0], i = inst.get(id), places = pricePlaces(b.bestBid, b.bestAsk, b.absoluteSpread)
        // Identity is account + instrument: a row opens a position only when one account holds it.
        const hs = e.instruments.filter((x) => x.instrument === id)
        return (
          <tr key={id}>
            <td className="mkt"><div className="mk">{i && <PlatformBadge p={i.venue} />}<div>{hs.length === 1 ? <button type="button" className="link mk-title" onClick={() => open(positionKey(hs[0]))}><b>{i?.title ?? 'Unmapped instrument'}</b></button> : <b>{i?.title ?? 'Unmapped instrument'}</b>}<small>{i ? `${i.outcome ?? 'Outcome unavailable'}, ${venueName(i.venue)}` : ''}</small></div></div></td>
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
    <div className="foot"><span>{e.liquidity.measured == null || e.liquidity.open == null ? 'Instrument coverage unavailable' : `${e.liquidity.measured} of ${count(e.liquidity.open, 'open instrument')} with an observed book`}</span><span>Indicative, not liquidation proceeds</span></div>
  </>
}

function Schedule({ e, asset }: { e: Exposure; asset: string }) {
  const tl = e.timeline
  if (!tl) return <p className="unavailable">The backend didn’t return the resolution schedule for {asset}.</p>
  return <>
    {BUCKETS.map((k) => tl.buckets.find((b) => b.bucket === k)).filter((b) => b && b.positions > 0).map((b) => (
      <div className="list-row" key={b!.bucket}><span>{BUCKET_LABEL[b!.bucket]}</span><span className="t3">{count(b!.positions, 'position')}{b!.unavailableMarks ? `, ${b!.unavailableMarks} unmarked` : ''}</span><span className="r">{native(b!.knownValue, asset)}</span></div>
    ))}
    {!tl.buckets.some((b) => b.positions > 0) && <p className="unavailable">No open positions with a scheduled date.</p>}
    {tl.undated == null ? <p className="t3">Count of positions without a scheduled date unavailable.</p> : tl.undated > 0 && <p className="t3">{count(tl.undated, 'position')} without a scheduled date.</p>}
    {e.pendingEntitlements == null ? <p className="t3">Pending payouts unavailable.</p> : e.pendingEntitlements > 0 && <Callout>{count(e.pendingEntitlements, 'resolved position')} awaiting payout.</Callout>}
  </>
}

/** The same overlap levels as the Sample portfolio, from the backend's instruments. Each holding's backend value is
 *  listed as is; no level is summed here, and none is added to another. Relationships the backend hasn't reviewed
 *  and venue comparison by event weight aren't returned yet, so those levels say what they need. */
