/* Market reference and underlying-asset context, shown inside market or position details only.

   MarketReference: the instrument's reference price in its own asset, best bid and ask with their quantities, the
   spread (absolute and as a percentage), the midpoint (labelled indicative), lifecycle, and when the reference was
   observed and retrieved. A stale reference shows its last known price as such, a resolved market has no current
   reference, and a missing one says so. Prices keep the source's precision (pricePlaces). Nothing here is a forecast
   or a probability; that is stated once, in the underlying context's methodology tip.

   UnderlyingContext: the underlying asset's indicative price, its recent history and sample volatility, and, when the
   contract defines them, its settlement terms. When spot isn't the settlement reference that is stated, and a payout
   stated as a hypothetical assumption is never presented as verified. */
import { Chip } from './ui'
import { InfoTip } from './overlays'
import { TimeChart } from './TimeChart'
import { fmtContractPrice, fmtNative, int, pct, qty } from '../lib/format'
import { fmtInstant } from '../lib/timescale'
import type { ReferenceView } from '../lib/references'
import { conditionText, type UnderlyingView } from '../lib/underlying'

const ACQUISITION: Record<string, string> = { stream: 'streamed', poll: 'polled', archive: 'from the archive' }
const shares = (v: number | null) => (v == null ? null : qty(v))

export function MarketReference({ r, fixture }: { r: ReferenceView; fixture?: boolean }) {
  const l = r.liquidity
  // Prices at the source's precision; the midpoint gets one more place only when halving needs it.
  const priceIn = (v: number | null, places = r.places) => (v == null ? 'Unavailable' : fmtContractPrice(v, places, r.asset))
  const clock = <>{r.observedAt && <>Observed {fmtInstant(r.observedAt)}</>}{r.observedAt && r.retrievedAt && ', '}{r.retrievedAt && <>retrieved {fmtInstant(r.retrievedAt)}</>}{r.acquisition && ACQUISITION[r.acquisition] ? `, ${ACQUISITION[r.acquisition]}` : ''}.</>
  const midPlaces = l?.mid != null && Math.abs(l.mid * 10 ** r.places - Math.round(l.mid * 10 ** r.places)) > 1e-6 ? r.places + 1 : r.places
  return (
    <section className="mref" aria-label="Market reference">
      <h5 className="caps mref-h">Market reference {r.lifecycle && <Chip>{r.lifecycle === 'open' ? 'Open' : r.lifecycle === 'resolved' ? 'Resolved' : r.lifecycle === 'closed' ? 'Closed' : r.lifecycle}</Chip>}{fixture && <Chip tone="warn">Integration-test fixture</Chip>}</h5>
      {r.state === 'terminal' ? <p className="t3">The market has resolved, so there’s no current reference price.</p>
        : r.state === 'unavailable' ? <p className="unavailable">No reference price is available for this market.</p>
          : (<>
            <div className="mref-grid">
              <div><span className="t3">{r.state === 'stale' ? 'Last known price' : 'Reference price'}</span><b className={r.state === 'stale' ? 'stale' : undefined}>{priceIn(r.state === 'stale' ? r.lastKnown : r.price)}</b>{r.state === 'stale' && <span className="stale">Out of date, not a current price</span>}</div>
              {l && <>
                <div><span className="t3">Best bid</span><b>{priceIn(l.bid)}</b>{shares(l.bidQty) && <span className="t3">{shares(l.bidQty)} shares</span>}</div>
                <div><span className="t3">Best ask</span><b>{priceIn(l.ask)}</b>{shares(l.askQty) && <span className="t3">{shares(l.askQty)} shares</span>}</div>
                <div><span className="t3">Spread</span><b>{l.spread == null ? 'Unavailable' : fmtContractPrice(l.spread, r.places)}</b>{l.spreadRatio != null && <span className="t3">{pct(l.spreadRatio * 100, 1)} of the price</span>}</div>
                <div><span className="t3">Midpoint <small>(indicative)</small></span><b>{priceIn(l.mid, midPlaces)}</b></div>
              </>}
            </div>
            {!l && <p className="t3">No order book is available for this reference.</p>}
          </>)}
      {/* Provenance: open on demand while the reference is current; a stale reference shows when it was observed. */}
      {(r.observedAt || r.retrievedAt) && (r.state === 'stale' ? <p className="t3 mref-clock">{clock}</p>
        : <details className="mref-src"><summary className="t3">Source and timing</summary><p className="t3 mref-clock">{clock}</p></details>)}
    </section>
  )
}

export function UnderlyingContext({ u, fixture }: { u: UnderlyingView; fixture?: boolean }) {
  const c = u.contract
  const money = (v: number) => fmtNative(v, u.currency, 2)
  return (
    <section className="mref" aria-label="Underlying asset context">
      <h5 className="caps mref-h">Underlying: {u.asset} <Chip>Indicative</Chip><InfoTip text="Market context for the underlying asset. It isn’t a forecast or the probability of the contract’s outcome, and it is only a settlement reference when the contract terms below say so." />{fixture && <Chip tone="warn">Integration-test fixture</Chip>}</h5>
      <div className="mref-grid">
        <div><span className="t3">{u.mode === 'historical' ? `Price as of ${fmtInstant(u.asOf)}` : 'Recent price'}</span><b>{u.quote ? money(u.quote.price) : 'No recent quote'}</b>{u.quote && <span className="t3">Observed {fmtInstant(u.quote.observedAt)}</span>}</div>
        <div><span className="t3">Volatility <small>(annualized, sample)</small></span><b>{u.volatility ? pct(u.volatility.annualized * 100, 1) : 'Unavailable'}</b>{u.volatility && <span className="t3">From {u.volatility.days} daily returns</span>}</div>
        {c && <div><span className="t3">Threshold</span><b>{c.threshold == null ? 'Unavailable' : money(c.threshold)}</b>{c.deadline && <span className="t3">By {fmtInstant(c.deadline)}</span>}</div>}
      </div>
      {u.history.length > 1 && <TimeChart label={`${u.asset} indicative price, ${u.coverage.observations} observations`} h={120}
        series={[{ id: 'spot', label: `${u.asset} price`, color: 'var(--color-text-secondary)', points: u.history.map((p) => ({ t: p.t, v: p.v })) }]}
        includeZero={false} yFmt={(v) => int(v)} readout={(t) => { const p = u.history.find((x) => x.t === t); return <><div className="t3">{fmtInstant(t)}</div><b>{p ? money(p.v) : 'Unavailable'}</b></> }} />}
      {c && <p className="t3">
        Settles on the {c.settlementReference} if it {conditionText(c.condition)}{c.deadline ? ` by ${fmtInstant(c.deadline)}` : ''}.{!c.spotUsedForSettlement && ` The ${u.asset} price shown here isn’t used for settlement.`}{' '}
        {c.verifiedPayout ? 'The payout is verified.' : c.hypotheticalPayout ? `The payout per unit (in ${c.hypotheticalPayout.asset}) is a hypothetical assumption, not a verified payout.` : 'No verified payout is available.'}
      </p>}
    </section>
  )
}
