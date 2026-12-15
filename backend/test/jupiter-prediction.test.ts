import { describe, expect, it, vi } from 'vitest'
import { complementaryBook, JupiterPredictionService, normalizeJupiterMarket } from '../src/providers/jupiter/prediction.js'
import { liveReferenceExpired, liveReferenceWindowMs } from '../src/tracking/freshness.js'

const at = new Date('2026-12-06T00:00:00Z')
const signal = new AbortController().signal
const polymarketRow = { marketId: 'POLY-1339768', eventId: 'POLY-E1', provider: 'polymarket', title: 'BTC touches 40k', status: 'open',
  openTime: at.getTime() / 1000 - 3600, closeTime: at.getTime() / 1000 + 86_400, outcomes: ['Yes', 'No'], clobTokenIds: ['11', '22'],
  conditionId: '0x' + 'a'.repeat(64), pricing: { sellYesPriceUsd: 540000, buyYesPriceUsd: 550000, sellNoPriceUsd: 450000, buyNoPriceUsd: 460000 } }

describe('general Jupiter Prediction markets', () => {
  it('creates a distinct JUPUSD instrument and keeps the exact upstream identity only as a relationship', () => {
    const market = normalizeJupiterMarket(polymarketRow, at)
    expect(market).toMatchObject({ marketId: 'POLY-1339768', lifecycle: 'open', settlementAsset: 'JUPUSD', quoteUnit: 'micro_usd',
      outcomes: [{ id: 'POLY-1339768:yes' }, { id: 'POLY-1339768:no' }],
      upstream: { venue: 'polymarket', nativeMarket: '0x' + 'a'.repeat(64), gammaMarket: '1339768', identity: 'exact_condition_and_clob_tokens',
        nativeOutcomes: { yes: '11', no: '22' } },
      quotes: [{ side: 'yes', bid: '0.54', ask: '0.55' }, { side: 'no', bid: '0.45', ask: '0.46' }] })
    // Non-binary or partial upstream mappings are never treated as exact.
    expect(normalizeJupiterMarket({ ...polymarketRow, clobTokenIds: ['11'] }, at).upstream).toMatchObject({ identity: 'condition_only', nativeOutcomes: null })
    expect(normalizeJupiterMarket({ ...polymarketRow, provider: 'kalshi', marketId: 'KXBTC-1' }, at).upstream)
      .toMatchObject({ venue: 'kalshi', identity: 'exact_ticker' })
  })

  it('keeps Forecast rounds out, and withholds quotes outside the open window or when crossed', () => {
    expect(() => normalizeJupiterMarket({ ...polymarketRow, provider: 'bisonfi' }, at)).toThrow('jupiter_forecast_family')
    expect(normalizeJupiterMarket({ ...polymarketRow, closeTime: at.getTime() / 1000 - 1 }, at)).toMatchObject({ lifecycle: 'closed', quotes: [] })
    expect(normalizeJupiterMarket({ ...polymarketRow, result: 'yes' }, at)).toMatchObject({ lifecycle: 'resolved', result: 'yes' })
    const crossed = normalizeJupiterMarket({ ...polymarketRow, pricing: { sellYesPriceUsd: 600000, buyYesPriceUsd: 550000 } }, at)
    expect(crossed.quotes[0]).toEqual({ side: 'yes', bid: null, ask: null })
  })

  it('derives each ask from the opposite best bid and drops one-sided books', () => {
    const [yes, no] = complementaryBook({ yes_dollars: [['0.52', 10], ['0.53', 4], ['0.6', 0]], no_dollars: [['0.45', 7]] })
    expect(yes).toMatchObject({ side: 'yes', price: '0.54', askBasis: 'complement_of_opposite_bid',
      liquidity: { bestBid: '0.53', bestAsk: '0.55', bidQuantity: '4', askQuantity: '7', absoluteSpread: '0.02' } })
    expect(no).toMatchObject({ side: 'no', price: '0.46', liquidity: { bestBid: '0.45', bestAsk: '0.47' } })
    expect(complementaryBook({ yes_dollars: [['0.5', 1]], no_dollars: [] })).toEqual([])
    expect(complementaryBook({ yes_dollars: [['0.7', 1]], no_dollars: [['0.5', 1]] })).toEqual([])
    expect(complementaryBook(null)).toEqual([])
  })

  it('paces requests, retries one short rate limit, charges the budget per attempt and never forwards redirects', async () => {
    const reserve = vi.fn().mockResolvedValue(undefined)
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(Response.json({ yes_dollars: [['0.5', 1]], no_dollars: [['0.4', 1]] }))
    const service = new JupiterPredictionService('test-key', transport, { reserve }, 5)
    const book = await service.book('POLY-1', signal)
    expect(book.levels).toHaveLength(2)
    expect(reserve).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[0]![1]).toMatchObject({ redirect: 'error', headers: { 'x-api-key': 'test-key' } })
    const limited = new JupiterPredictionService('k', async () => new Response(null, { status: 429, headers: { 'retry-after': '60' } }), undefined, 1)
    await expect(limited.book('POLY-1', signal)).rejects.toThrow('jupiter_rate_limited')
    const leaky = new JupiterPredictionService('secret', async () => { throw new Error('secret') }, undefined, 1)
    await expect(leaky.book('POLY-1', signal)).rejects.toThrow(/^jupiter_response_unavailable$/)
  })

  it('does not charge the budget or reach Jupiter for an already aborted request', async () => {
    const reserve = vi.fn().mockResolvedValue(undefined)
    const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ yes_dollars: [['0.5', 1]], no_dollars: [['0.4', 1]] }))
    const service = new JupiterPredictionService('test-key', transport, { reserve }, 60_000)
    await service.book('POLY-1', signal)
    const abort = new AbortController()
    abort.abort()
    await expect(service.book('POLY-2', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(reserve).toHaveBeenCalledTimes(1)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('asks search for each event\'s markets so a match is selectable', async () => {
    const event = { eventId: 'POLY-E1', isActive: true, category: 'crypto', tags: [], metadata: { title: 'BTC touches 40k' }, markets: [polymarketRow] }
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [event] }))
    const service = new JupiterPredictionService('k', transport, undefined, 1)
    const result = await service.search('bitcoin', signal)
    const url = new URL(String(transport.mock.calls[0]![0]))
    expect(url.pathname).toBe('/prediction/v1/events/search')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ query: 'bitcoin', provider: 'polymarket', includeMarkets: 'true' })
    expect(result.events.flatMap((row) => row.markets).map((row) => row.marketId)).toEqual(['POLY-1339768'])
  })

  it('keeps payout and lost-position history rows whose order key is empty', async () => {
    const owner = '11111111111111111111111111111111'
    const row = { id: 5, eventType: 'payout_claimed', signature: '1'.repeat(64), slot: 9, timestamp: 1_700_000_000, ownerPubkey: owner,
      marketId: 'POLY-1', eventId: 'POLY-E1', orderPubkey: '', positionPubkey: '11111111111111111111111111111112', isYes: true,
      contractsSettledMicro: '1000000', payoutAmountUsd: '1000000' }
    const service = new JupiterPredictionService('k', async () => Response.json({ data: [row, { ...row, id: 6, ownerPubkey: '11111111111111111111111111111113' }],
      pagination: { hasNext: false } }), undefined, 1)
    const page = await service.history(owner, 0, signal)
    expect(page.events).toMatchObject([{ id: 5, orderPubkey: null, slot: '9' }])
    expect(page).toMatchObject({ nextStart: null, received: 2 })
  })
})

describe('live reference freshness', () => {
  it('expires live quotes after one window and never expires archival or execution evidence', () => {
    const effectiveAt = new Date(at.getTime() - 361_000)
    expect(liveReferenceExpired({ source: 'jupiter_orderbook', effectiveAt }, at)).toBe(true)
    expect(liveReferenceExpired({ source: 'jupiter_orderbook', effectiveAt, observedAt: new Date(at.getTime() - 60_000) }, at)).toBe(false)
    expect(liveReferenceExpired({ source: 'polymarket_clob', effectiveAt: new Date(at.getTime() - 300_000) }, at)).toBe(false)
    expect(liveReferenceWindowMs('hyperliquid_outcome_book')).toBe(120_000)
    expect(liveReferenceExpired({ source: 'hyperliquid_outcome_book', effectiveAt: new Date(at.getTime() - 121_000) }, at.toISOString())).toBe(true)
    for (const source of ['jupiter_chain_fill', 'jupiter_trade_feed', 'authorized_capture', 'kalshi_candles']) {
      expect(liveReferenceExpired({ source, effectiveAt: new Date(0) }, at)).toBe(false)
    }
  })
})

it('tracks held general Jupiter markets automatically, never Forecast rounds or foreign denominations', async () => {
  const { trackableMarket } = await import('../src/tracking/demand.js')
  expect(trackableMarket({ providerCode: 'jupiter', externalId: 'POLY-1339768', settlementAssetCode: 'JUPUSD' })).toBe(true)
  expect(trackableMarket({ providerCode: 'jupiter', externalId: 'KXBTC-26DEC31', settlementAssetCode: 'JUPUSD' })).toBe(true)
  expect(trackableMarket({ providerCode: 'jupiter', externalId: 'BISON-' + '1'.repeat(32), settlementAssetCode: 'JUPUSD' })).toBe(false)
  expect(trackableMarket({ providerCode: 'jupiter', externalId: 'POLY-1339768', settlementAssetCode: 'USDC' })).toBe(false)
})
