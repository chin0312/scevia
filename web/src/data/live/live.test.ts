/* Backend market discovery and record boundaries (PR #11 routes), against recorded response shapes. No request
   leaves the test: a fake transport answers by route and records what was sent. */
import { describe, expect, it } from 'vitest'
import { backendMarketCatalog, idVenue } from './marketCatalog'
import { clearInstrumentCache, describeInstruments, portfolioInstrumentMarkets } from './instruments'
import { addManualRecord, confirmManualRecord, listAccounts, listRecords, previewManualRecord, readRecord } from './records'
import { liveWorkspaceService } from '../liveWorkspace'

type Route = { status?: number; body: unknown }
function fake(routes: Record<string, Route | ((body: unknown) => Route)>) {
  const sent: { path: string; method: string; body: unknown }[] = []
  const transport = (async (url: string, init?: RequestInit) => {
    const path = url.replace('/scevia-local/v1/', '')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    sent.push({ path, method: init?.method ?? 'GET', body })
    const key = Object.keys(routes).find((k) => path.startsWith(k))
    if (!key) return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 })
    const r = typeof routes[key] === 'function' ? (routes[key] as (b: unknown) => Route)(body) : routes[key] as Route
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  return { transport, sent }
}

const IDENTIFIED = {
  status: 'identified', provider: 'kalshi', marketId: 'mkt-1',
  outcomes: [{ id: 'inst-yes', nativePosition: 'yes', denomination: 'USD', outcome: 'YES' }, { id: 'inst-no', nativePosition: 'no', denomination: 'USD', outcome: 'NO' }],
  metadata: { title: 'Fed cuts in March', lifecycle: 'active', closeTime: '2027-03-20T18:00:00Z' },
}
const REFS = { references: [
  { instrumentId: 'inst-yes', price: '0.41', lastKnownPrice: '0.41', availability: 'available', observedAt: '2026-12-07T10:00:00Z', source: 'kalshi', liquidity: { bestBid: '0.40', bestAsk: '0.42' } },
  { instrumentId: 'inst-no', price: null, lastKnownPrice: '0.60', availability: 'unavailable', observedAt: null, source: 'kalshi' },
] }

describe('backend market catalog', () => {
  it('identifies a market by native id with its exact outcomes; a missing price stays unavailable', async () => {
    const { transport, sent } = fake({ 'market-catalog/resolve': { body: IDENTIFIED }, 'market-references': { body: REFS } })
    const r = await backendMarketCatalog(transport).resolveLink('kxfed-27mar', { provider: 'ks' })
    expect(sent[0]).toMatchObject({ path: 'market-catalog/resolve', method: 'POST', body: { provider: 'kalshi', market: 'KXFED-27MAR' } })
    expect(r.status).toBe('resolved')
    if (r.status !== 'resolved') return
    const m = r.event.markets[0]
    expect(m.marketTitle).toBe('Fed cuts in March')
    expect(m.denomination).toBe('USD')
    expect(m.outcomes.map((o) => [o.outcome, o.refPrice, o.canonicalOutcomeId])).toEqual([['YES', 0.41, 'inst-yes'], ['NO', null, 'inst-no']])
    expect(m.outcomes[1].lastKnownPrice).toBe(0.6)
    expect(m.evidence?.price).toBe('partial')
  })
  it('keeps a JUPUSD settlement asset, and leaves the asset unset when outcomes disagree', async () => {
    const jup = { ...IDENTIFIED, provider: 'jupiter', outcomes: IDENTIFIED.outcomes.map((o) => ({ ...o, denomination: 'JUPUSD' })) }
    let r = await backendMarketCatalog(fake({ 'market-catalog/resolve': { body: jup }, 'market-references': { body: REFS } }).transport).resolveLink('POLY-123', { provider: 'jupiter' })
    expect(r.status === 'resolved' && r.event.markets[0].denomination).toBe('JUPUSD')
    const mixed = { ...IDENTIFIED, outcomes: [IDENTIFIED.outcomes[0], { ...IDENTIFIED.outcomes[1], denomination: 'JUPUSD' }] }
    r = await backendMarketCatalog(fake({ 'market-catalog/resolve': { body: mixed }, 'market-references': { body: REFS } }).transport).resolveLink('KXFED', { provider: 'ks' })
    expect(r.status === 'resolved' && r.event.markets[0].denomination).toBeNull()
  })
  it('keeps every failure distinct', async () => {
    const cases: [unknown, number, string][] = [
      [{ status: 'native_identifier_required', provider: 'jupiter' }, 200, 'native-id-required'],
      [{ status: 'unknown_market', provider: 'kalshi' }, 200, 'not-found'],
      [{ status: 'market_identity_conflict', provider: 'kalshi' }, 200, 'identity-conflict'],
      [{ status: 'provider_disabled', provider: 'kalshi' }, 200, 'access-unavailable'],
      [{ error: { code: 'provider_temporarily_unavailable' } }, 502, 'temporarily-unavailable'],
      [{ error: { code: 'read_only_demo' } }, 403, 'read-only-demo'],
    ]
    for (const [body, status, want] of cases) {
      const { transport } = fake({ 'market-catalog/resolve': { status, body } })
      expect((await backendMarketCatalog(transport).resolveLink('KXFED', { provider: 'ks' })).status).toBe(want)
    }
  })
  it('sends links to the backend parser and asks for a venue when an id names none', async () => {
    const { transport, sent } = fake({ 'market-catalog/resolve': { body: { status: 'native_identifier_required' } } })
    const c = backendMarketCatalog(transport)
    expect((await c.resolveLink('https://jup.ag/prediction/some-market')).status).toBe('venue-required')
    expect(sent[0].body).toEqual({ url: 'https://jup.ag/prediction/some-market' })
    expect((await c.resolveLink('fed-cut')).status).toBe('venue-required')
    expect(sent).toHaveLength(1)
  })
  it('reads venue from unambiguous native id formats only', () => {
    expect(idVenue('0x' + 'a'.repeat(64))).toBe('pm')
    expect(idVenue('#123')).toBe('hyperliquid')
    expect(idVenue('KXFED')).toBeNull()
  })
  it('lists search results as not yet identified, without prices', async () => {
    const { transport, sent } = fake({ 'market-catalog': { body: { pages: [{ provider: 'kalshi', status: 'observed', source: 'kalshi', nextCursor: null, items: [
      { provider: 'kalshi', market: 'KXFED-27MAR', event: 'KXFED', title: 'Fed cuts in March', eventTitle: 'Fed March', lifecycle: 'active', identityStatus: 'requires_exact_resolution', outcomes: ['YES', 'NO'] },
    ] }], coverage: {} } } })
    const events = await backendMarketCatalog(transport).search('fed', { provider: 'ks' })
    expect(sent[0].path).toContain('q=fed')
    expect(sent[0].path).toContain('provider=kalshi')
    const m = events[0]?.markets[0]
    expect(m?.needsIdentification).toBe(true)
    expect(m?.outcomes.every((o) => o.refPrice == null)).toBe(true)
  })
  it('continues one venue with its cursor and source; an unlisted lifecycle stays unknown', async () => {
    const page = (cursor: string | null, items: unknown[]) => ({ body: { pages: [{ provider: 'polymarket', status: 'observed', source: 'predexon', nextCursor: cursor, items }], coverage: 'bounded_provider_pages' } })
    const { transport, sent } = fake({ 'market-catalog': page('c-2', [{ nativeMarket: '0xabc', nativeEvent: 'e1', title: 'Rain in NYC', lifecycle: 'catalog_candidate' }]) })
    const c = backendMarketCatalog(transport)
    const first = await c.searchCoverage!('rain', { provider: 'pm' })
    expect(first.venues[0]).toMatchObject({ provider: 'pm', nextCursor: 'c-2', source: 'predexon' })
    expect(first.events[0].markets[0].status).toBe('unknown')
    await c.searchCoverage!('rain', { provider: 'pm', cursor: 'c-2', source: 'predexon' })
    const q = new URLSearchParams(sent[1].path.split('?')[1])
    expect(Object.fromEntries(q)).toMatchObject({ q: 'rain', provider: 'polymarket', cursor: 'c-2', source: 'predexon' })
    // `auto` can't continue a cursor, so it's never sent with one.
    await c.searchCoverage!('rain', { provider: 'pm', cursor: 'c-3', source: 'auto' })
    expect(new URLSearchParams(sent[2].path.split('?')[1]).has('source')).toBe(false)
  })
})

const RECORD = {
  key: 'rec-1', acquisition: 'manual', inclusion: 'included', originalReason: null, dimensions: {}, duplicateLinkStatus: null, source: { kind: 'import', batchId: 'b-1' },
  adjusted: { type: 'buy', timestamp: '2026-12-01T12:00:00Z', venue: 'kalshi', account: 'acct-1', canonicalInstrumentId: 'inst-yes', asset: 'USD', quantity: '10', price: '0.41', amount: '4.1', fee: null, feeAsset: null },
}

describe('backend records', () => {
  it('reads a record; an unreported fee stays unknown, never 0', () => {
    const r = readRecord(RECORD)
    expect(r.values.fee).toBeNull()
    expect(r.values.quantity).toBe(10)
    expect(r.original).toEqual(r.values)
    expect(r.batchId).toBe('b-1')
  })
  it('pages and filters on the server, bounded to 100 per page', async () => {
    const { transport, sent } = fake({ 'portfolios/p%201/accounting/records': { body: { offset: 25, limit: 25, total: 26, items: [RECORD] } } })
    const page = await listRecords('p 1', { offset: 25, limit: 500, search: ' fed ', type: 'buy', inclusion: 'unresolved' }, transport)
    const q = new URLSearchParams(sent[0].path.split('?')[1])
    expect(Object.fromEntries(q)).toEqual({ offset: '25', limit: '100', search: 'fed', type: 'buy', inclusion: 'unresolved' })
    expect(page.total).toBe(26)
  })
  it('keeps the client id of a manual record so a retry is the same record', async () => {
    const { transport, sent } = fake({ 'portfolios/p/accounting/manual-records': { body: { key: 'rec-9', batchId: 'b-9' } } })
    const req = { accountId: 'a', clientId: '9d4a1b0e-0000-4000-8000-000000000000', instrumentId: 'inst-yes', event: { type: 'buy' as const, timestamp: '2026-12-01T12:00:00Z', asset: 'USD', quantity: '10', price: '0.41' } }
    await addManualRecord('p', req, transport)
    await addManualRecord('p', req, transport)
    expect(sent.map((x) => (x.body as { clientId: string }).clientId)).toEqual([req.clientId, req.clientId])
    expect((sent[0].body as { event: object }).event).not.toHaveProperty('fee')
  })
  it('marks only imported accounts as open to manual records', async () => {
    const { transport } = fake({ 'portfolios/p/sources': { body: { items: [
      { id: 'a1', providerCode: 'kalshi', label: 'Main', kind: 'authenticated_account' },
      { id: 'a2', providerCode: 'kalshi', label: 'Manual', kind: 'file_import' },
    ] } } })
    expect((await listAccounts('p', transport)).map((a) => [a.id, a.manual])).toEqual([['a1', false], ['a2', true]])
  })
})

describe('portfolio creation', () => {
  it('creates an actual portfolio by name and rejects a malformed answer', async () => {
    const ok = fake({ portfolios: { body: { id: 'p-new', name: 'Research' } } })
    expect(await liveWorkspaceService(ok.transport).create!('Research')).toMatchObject({ id: 'p-new', name: 'Research', mode: 'actual' })
    expect(ok.sent[0]).toMatchObject({ path: 'portfolios', method: 'POST', body: { name: 'Research' } })
    const bad = fake({ portfolios: { body: { id: 7 } } })
    await expect(liveWorkspaceService(bad.transport).create!('x')).rejects.toThrow()
  })
})

describe('instrument descriptions', () => {
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333'
  it('names each outcome from its market, resolving each market once; an unknown one stays unnamed', async () => {
    clearInstrumentCache()
    const { transport, sent } = fake({
      'market-references': { body: { references: [{ instrumentId: A, provider: 'kalshi', nativeMarket: 'KXFED', lifecycle: 'open' }, { instrumentId: B, provider: 'kalshi', nativeMarket: 'KXFED', lifecycle: 'open' }] } },
      'market-catalog/resolve': { body: { status: 'identified', marketId: 'm', metadata: { title: 'Fed cuts in March' }, outcomes: [{ id: A, outcome: 'YES' }, { id: B, outcome: 'NO' }] } },
    })
    const got = await describeInstruments([A, B, C, 'not-a-uuid'], transport)
    expect(got.get(A)).toMatchObject({ title: 'Fed cuts in March', outcome: 'YES', venue: 'kalshi' })
    expect(got.get(B)).toMatchObject({ title: 'Fed cuts in March', outcome: 'NO' })
    expect(got.get(C)).toMatchObject({ title: null, outcome: null })
    expect(got.has('not-a-uuid')).toBe(false)
    expect(sent.filter((x) => x.path === 'market-catalog/resolve')).toHaveLength(1)
    await describeInstruments([A], transport)
    expect(sent).toHaveLength(2) // cached
  })
  it('describes a captured instrument without a reference through the portfolio that holds it', async () => {
    clearInstrumentCache()
    const M = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555', ACC = '66666666-6666-4666-8666-666666666666'
    const { transport, sent } = fake({
      'market-references': { body: { references: [{ instrumentId: A, availability: 'unavailable' }, { instrumentId: C, availability: 'unavailable' }] } },
      'portfolios/p/accounting/instrument-catalog': { body: { items: [{ instrumentId: A, marketId: M, eventId: E }] } },
      [`markets/${M}`]: { body: { market: { id: M, providerCode: 'hyperliquid', title: 'BTC touches 55000' }, event: { id: E }, identity: { kind: 'sample_capture', nativeId: 'simulation:x' },
        outcomes: [{ id: A, outcomeType: 'yes' }, { id: B, outcomeType: 'no' }] } },
    })
    const got = await describeInstruments([A, C], transport, { portfolioId: 'p', accountOf: (id) => (id === A ? ACC : null) })
    expect(got.get(A)).toMatchObject({ title: 'BTC touches 55000', outcome: 'YES', venue: 'hyperliquid' })
    expect(got.get(C)).toMatchObject({ title: null }) // no holding account: stays unnamed, never guessed
    // One catalog read for the instruments with a holding account; C (no account) is not looked up.
    const catalogReads = sent.filter((x) => x.path.startsWith('portfolios/p/accounting/instrument-catalog'))
    expect(catalogReads).toHaveLength(1)
    expect(catalogReads[0].path).toContain(`instruments=${A}`)
    expect(catalogReads[0].path).not.toContain(C)
    // Without the portfolio, the same instrument stays unnamed (no lookup through a portfolio it wasn't given).
    expect((await describeInstruments([A], transport)).get(A)?.title).toBeNull()
    // A market the workspace already read is used directly: no catalog request.
    clearInstrumentCache()
    const before = sent.length
    const got2 = await describeInstruments([B], transport, { portfolioId: 'p', accountOf: () => ACC, marketOf: (id) => (id === B ? M : null) })
    expect(got2.get(B)).toMatchObject({ title: 'BTC touches 55000', outcome: 'NO' })
    expect(sent.slice(before).some((x) => x.path.includes('instrument-catalog'))).toBe(false)
  })

  it('resolves instruments held earlier through the portfolio catalog when the workspace read no attribution', async () => {
    clearInstrumentCache()
    const M = '44444444-4444-4444-8444-444444444444', K = '77777777-7777-4777-8777-777777777777'
    const { transport, sent } = fake({ 'portfolios/p/accounting/instrument-catalog': { body: { items: [{ instrumentId: A, marketId: M }] } } })
    const got = await portfolioInstrumentMarkets('p', [A, B, C], new Map([[B, K]]), '2026-12-15T00:00:00Z', transport)
    // B comes from what the workspace read; A from the catalog; C has no catalog market and is left out (never guessed).
    expect([...got]).toEqual([[B, K], [A, M]])
    const reads = sent.filter((x) => x.path.startsWith('portfolios/p/accounting/instrument-catalog'))
    expect(reads).toHaveLength(1)
    expect(reads[0].path).not.toContain(B)
  })
})

describe('manual record preview and confirm', () => {
  it('declares execution amount and fees separately, previews the backend effect, and confirms with its revision', async () => {
    // 200 contracts bought at 0.40 (execution amount 80), marked at 0.55: value 110, gross unrealized 30, gross return 37.5%.
    const holding = { venue: 'kalshi', account: 'acc', asset: 'USD', instrument: 'inst-yes', quantity: '200', basis: '81.2', mark: '0.55', marketValue: '110',
      trackedPerformance: { acquisitionNotional: '80', acquisitionFees: '1.2', grossUnrealized: '30', netUnrealized: '28.8', grossReturn: '0.375', netReturn: '0.35467' } }
    const { transport, sent } = fake({
      'portfolios/p/accounting/manual-records/preview': { body: { revision: 'r'.repeat(64), asOf: '2026-12-07T10:00:00Z', observation: {}, before: { cash: [], holdings: [] }, after: { cash: [], holdings: [holding] }, discrepancies: [] } },
      'portfolios/p/accounting/manual-records/confirm': { body: { key: 'import:b:2', batchId: 'b' } },
    })
    const req = { accountId: 'acc', clientId: 'c1', instrumentId: 'inst-yes', event: { type: 'opening_position' as const, timestamp: '2026-12-01T00:00:00Z', asset: 'USD', quantity: '200', openingAcquisitionNotional: '80', openingAcquisitionFees: '1.2' } }
    const pv = await previewManualRecord('p', req, transport)
    expect(pv.after.holdings[0]).toMatchObject({ grossBasis: '80', marketValue: '110', grossUnrealized: '30', grossReturn: '0.375', basis: '81.2' })
    await confirmManualRecord('p', { ...req, revision: pv.revision }, transport)
    expect(sent[1].body).toEqual({ ...req, revision: 'r'.repeat(64) })
    // The execution amount is never derived from a total: no `amount` is sent when the parts are declared.
    expect((sent[0].body as { event: Record<string, unknown> }).event.amount).toBeUndefined()
  })
})
