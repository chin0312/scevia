/* Market discovery for a backend portfolio, through the backend market catalog (data/live/catalog.ts). Discovery is
   inspection only: it never changes a portfolio or a scenario. Prices are the market's, not a forecast by Scevia. */
import { useMemo, useState } from 'react'
import { backendCatalog, identify, type DiscoveredMarket, type Discovery, type IdentifiedMarket } from '../../data/live/catalog'
import { failureKind, FAILURE_TEXT } from '../../data/liveWorkspace'
import { Button, Card, CardHeader, Chip } from '../../components/ui'
import { count } from '../../lib/text'
import { contract, instant, pricePlaces } from './common'

export function MarketDiscovery() {
  const catalog = useMemo(() => backendCatalog('hyperliquid'), [])
  const [d, setD] = useState<Discovery | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [why, setWhy] = useState('')
  const [sel, setSel] = useState<{ m: DiscoveredMarket; id: IdentifiedMarket | null; state: 'loading' | 'ready' | 'unavailable' } | null>(null)
  async function browse() {
    setStatus('loading'); setSel(null)
    try { setD(await catalog.discover()); setStatus('ready') } catch (e) { setWhy(FAILURE_TEXT[failureKind(e)]); setStatus('failed') }
  }
  async function view(m: DiscoveredMarket) {
    setSel({ m, id: null, state: 'loading' })
    try { const r = await identify('hyperliquid', m.id); setSel({ m, id: 'marketId' in r ? r : null, state: 'marketId' in r ? 'ready' : 'unavailable' }) }
    catch { setSel({ m, id: null, state: 'unavailable' }) }
  }
  const asset = d?.denomination ?? 'USDC'
  return (
    <Card id="discovery">
      <CardHeader title="Market discovery" sub="Hyperliquid outcome markets the market service supports" right={<Button size="sm" disabled={status === 'loading'} onClick={() => { void browse() }}>{status === 'loading' ? 'Loading…' : 'Browse markets'}</Button>} />
      <div className="card-b">
        {status === 'failed' && <p className="unavailable" role="status">Markets are unavailable. {why}</p>}
        {status === 'ready' && d && <p className="t3">{d.supported != null && d.candidates != null ? `${d.supported} of ${count(d.candidates, 'provider market')} supported; ` : ''}{count(d.markets.length, 'open market')} listed.</p>}
        {status === 'ready' && d && !d.markets.length && <p className="unavailable">No supported markets are open.</p>}
        {d?.markets.map((m) => (
          <div className="list-row" key={m.id}>
            <span><b>{m.title}</b><small className="t3" style={{ display: 'block' }}><span className="mono">#{m.id}</span>{m.underlying ? `, references ${m.underlying}` : ''}{m.deadline ? `, deadline ${instant(m.deadline)}` : ''}</small></span>
            <Button size="sm" disabled={sel?.m.id === m.id && sel.state === 'loading'} onClick={() => { void view(m) }}>View prices</Button>
          </div>
        ))}
        {sel && sel.state !== 'loading' && (
          <div className="seg-detail" role="status">
            {sel.state === 'unavailable' || !sel.id ? <p className="unavailable">This market couldn’t be identified by the market service.</p> : <>
              <div className="row"><b>{sel.m.title}</b>{sel.id.lifecycle && <Chip>{sel.id.lifecycle}</Chip>}</div>
              {sel.id.outcomes.map((o) => {
                const r = o.reference, places = pricePlaces(r?.price, r?.lastKnownPrice)
                return <div className="row" key={o.id}><span>{o.outcome ?? 'Outcome'}</span><span className="spacer" />
                  <span>{r?.price != null ? contract(String(r.price), places, o.denomination ?? asset) : <span className="t3">{r?.lastKnownPrice != null ? `Stale, last ${contract(String(r.lastKnownPrice), places, o.denomination ?? asset)}` : 'No current price'}</span>}</span>
                  <span className="t3">{r?.observedAt ? instant(r.observedAt) : ''}</span></div>
              })}
              <p className="t3">Prices are the market’s current references, not a forecast by Scevia.</p>
            </>}
          </div>
        )}
      </div>
    </Card>
  )
}
