import { describe, expect, it } from 'vitest'
import { backendCatalog, identify, readDiscovery } from './catalog'
import { BTC } from './fixtures'

const discovery = { rawCount: 312, supportedCount: 11, excludedByFamily: {}, denomination: 'USDC', lifecycle: 'catalog_candidates', markets: [
  { id: '583790', title: 'BTC-USDC perpetual mark touches 100000 for 3 seconds by 2026-12-31T00:00:00.000Z', underlying: 'BTC', threshold: '100000', deadline: '2026-12-31T00:00:00.000Z', outcomes: [{ id: '#5837900', side: 'yes' }, { id: '#5837901', side: 'no' }] },
  { id: '538921', title: 'HYPE-USDC perpetual mark touches 40 for 3 seconds by 2026-12-31T00:00:00.000Z', underlying: 'HYPE', threshold: '40', deadline: '2026-12-31T00:00:00.000Z', outcomes: [{ id: '#5389210', side: 'yes' }, { id: '#5389211', side: 'no' }] },
] }
const NO_LEG = '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9'
function backend() {
  const t: typeof fetch = async (input, init) => {
    const path = String(input).replace('/scevia-local/v1/', '')
    if (path.startsWith('market-evidence/hyperliquid')) return Response.json(discovery)
    if (path === 'market-evidence' && init?.method === 'POST') return Response.json({ status: 'identified', marketId: BTC.event, quoteAvailability: 'partial',
      metadata: { lifecycle: 'open', closeTime: Date.parse('2026-12-31T00:00:00Z'), underlying: 'BTC', threshold: '100000' },
      outcomes: [{ id: BTC.instrument, nativePosition: '#5837900', denomination: 'USDC', outcome: 'Yes' }, { id: NO_LEG, nativePosition: '#5837901', denomination: 'USDC', outcome: 'No' }] })
    if (path.startsWith('market-references')) return Response.json({ asOf: 'x', revision: 'r', references: [
      { instrumentId: BTC.instrument, price: '0.31991', availability: 'recent_reference', lifecycle: 'open', source: 'hyperliquid_outcome_book', observedAt: '2026-12-06T10:46:52.000Z', lastKnownPrice: null },
      { instrumentId: NO_LEG, price: null, availability: 'stale_reference', lifecycle: 'open', source: 'hyperliquid_outcome_book', observedAt: null, lastKnownPrice: '0.68' }] })
    return Response.json({ error: { code: 'not_found' } }, { status: 404 })
  }
  return t
}

describe('backend market catalog', () => {
  it('keeps capability counts and each market’s own underlying', () => {
    const d = readDiscovery(discovery)
    expect(d).toMatchObject({ candidates: 312, supported: 11, denomination: 'USDC' })
    expect(d.markets.map((m) => m.underlying)).toEqual(['BTC', 'HYPE'])
  })
  it('lists discovered markets without prices until identified', async () => {
    const [ev] = await backendCatalog('hyperliquid', backend()).search('')
    expect(ev.markets[0]).toMatchObject({ provider: 'hyperliquid', identity: 'provider', acquiredVia: ['hyperliquid'], denomination: 'USDC' })
    expect(ev.markets[0].outcomes.map((o) => o.refPrice)).toEqual([null, null])
  })
  it('resolves a native id to canonical outcome UUIDs with nullable prices', async () => {
    const r = await backendCatalog('hyperliquid', backend()).resolveLink('#583790')
    expect(r.status).toBe('resolved')
    if (r.status !== 'resolved') return
    const m = r.event.markets[0]
    expect(m.canonicalId).toBe(BTC.event)
    expect(m.outcomes).toEqual([
      { outcome: 'YES', refPrice: 0.31991, nativeId: '#5837900', canonicalOutcomeId: BTC.instrument },
      { outcome: 'NO', refPrice: null, nativeId: '#5837901', canonicalOutcomeId: NO_LEG }, // stale: no current price, never a guess
    ])
    const id = await identify('hyperliquid', '583790', backend())
    expect('marketId' in id && id.outcomes[1].reference).toMatchObject({ availability: 'stale_reference', lastKnownPrice: 0.68 })
  })
  it('never fetches a pasted link', async () => {
    let fetched = false
    const r = await backendCatalog('hyperliquid', async () => { fetched = true; return Response.json({}) }).resolveLink('https://example.com/market/1')
    expect(r.status).toBe('unsupported')
    expect(fetched).toBe(false)
  })
})
