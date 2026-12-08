import { describe, expect, it, vi } from 'vitest'
import { PredictionClient } from '../src/providers/prediction/client.js'
import { MarketRouter, type MarketAcquisitionSource } from '../src/providers/market-router.js'

const cutoff = Date.parse('2026-12-05T15:40:00Z')
const date = new Date(cutoff - 2000).toISOString()
const kalshi = 'KX-2026-HIGH'
const pm = '0x' + 'a'.repeat(64)
const token = '42'
const signal = AbortSignal.timeout(60_000)

describe('Prediction.com acquisition', () => {
  it('keeps upstream authorization independent and preserves cents, spread inputs and source clock', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      market_id: kalshi, platform: 'kalshi', timestamp: date,
      yes: { bids: [{ price: 25.5, size: 3 }], asks: [{ price: 26, size: 4 }] },
      no: { bids: [{ price: 80, size: 1 }], asks: [{ price: 79, size: 1 }] },
    }))
    const client = new PredictionClient('fixture', new Set(['kalshi']), transport, () => cutoff)
    await expect(client.books('polymarket', pm, signal)).rejects.toThrow('prediction_disabled')
    const quotes = await client.books('kalshi', kalshi, signal)
    expect(quotes).toEqual([{ side: 'yes', bid: '0.255', ask: '0.26', askBasis: 'direct_ask', bidQuantity: '3', askQuantity: '4',
      observedAt: new Date(date), retrievedAt: new Date(cutoff) }])
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, init] = transport.mock.calls[0]!
    expect(String(url)).toMatch(/\/orderbook\?platform=kalshi/)
    expect(init?.headers).toEqual({ 'X-API-Key': 'fixture' })
    expect(init?.redirect).toBe('error')
  })

  it('uses the exact Polymarket leg and excludes an unfinished future candle', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      token_id: token, interval_seconds: 3600, candlesticks: [
        { t: Date.parse('2026-12-05T14:00:00Z') / 1000, c: 0.34 },
        { t: Date.parse('2026-12-05T15:00:00Z') / 1000, c: 0.91 },
      ],
    }))
    const client = new PredictionClient('fixture', new Set(['polymarket']), transport, () => cutoff)
    await expect(client.history('polymarket', pm, { side: 'no', nativeInstrument: token },
      cutoff - 7_200_000, cutoff, signal)).resolves.toEqual([
      { at: '2026-12-05T15:00:00.000Z', price: '0.34', methodology: 'historical_sample' },
    ])
    expect(String(transport.mock.calls[0]?.[0])).toContain('/candlesticks/token/42?')
  })

  it('keeps a provider cooldown and forbids wallet access under market-only permission', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429, headers: { 'retry-after': '45' } }))
    const client = new PredictionClient('fixture', new Set(['polymarket']), transport, () => cutoff)
    await expect(client.discover('polymarket', {}, signal)).rejects.toThrow('prediction_budget')
    await expect(client.discover('polymarket', {}, signal)).rejects.toThrow('prediction_budget')
    await expect(client.walletEvidence('0x' + '1'.repeat(40), 'positions', 0, signal)).rejects.toThrow('prediction_disabled')
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('falls back only to approved sources and binds paging to the source', async () => {
    const source = (name: 'predexon' | 'prediction', enabled: boolean): MarketAcquisitionSource => ({
      source: name, enabled: () => enabled, discover: vi.fn(async () => ({ markets: [], nextCursor: 'only-for-' + name })),
      kalshiMarket: vi.fn(), books: vi.fn(), history: vi.fn(),
    })
    const denied = source('predexon', false)
    const fallback = source('prediction', true)
    const router = new MarketRouter([denied, fallback])
    await expect(router.discover('kalshi', {}, 'auto', signal)).resolves.toMatchObject({
      source: 'prediction', data: { nextCursor: 'only-for-prediction' },
    })
    await expect(router.discover('kalshi', { cursor: 'only-for-prediction' }, 'auto', signal)).rejects.toThrow('market_source_required_for_cursor')
    expect(denied.discover).not.toHaveBeenCalled()
    const failing = { ...source('predexon', true), discover: vi.fn().mockRejectedValue(new Error('transport_down')) }
    await expect(new MarketRouter([failing, fallback]).discover('kalshi', {}, 'auto', signal)).resolves.toMatchObject({ fallback: true, source: 'prediction' })
  })
})

it('reads fixed-point Kalshi native depth and derives the complementary ask with its size', async () => {
  const { normalizeKalshiDepth } = await import('../src/providers/kalshi/market-data.js')
  expect(normalizeKalshiDepth({ orderbook_fp: {
    yes_dollars: [['0.1000', '3'], ['0.3550', '12.50']], no_dollars: [['0.6025', '8.25']],
  } })[0]).toMatchObject({ side: 'yes', price: '0.37625', liquidity: {
    bestBid: '0.355', bestAsk: '0.3975', bidQuantity: '12.5', askQuantity: '8.25', absoluteSpread: '0.0425',
  } })
  expect(normalizeKalshiDepth({ orderbook_fp: { yes_dollars: [['0.8', '1']], no_dollars: [['0.4', '1']] } })).toEqual([])
})

it('joins native Polymarket books by condition and CLOB token, never by array order', async () => {
  const { PolymarketMarketDataService } = await import('../src/providers/polymarket/market-data.js')
  const { PolymarketHttpClient } = await import('../src/providers/polymarket/http.js')
  const stamp = String(Date.now() - 100)
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json([
    { market: '0x' + 'b'.repeat(64), asset_id: '52', timestamp: stamp,
      bids: [{ price: '0.5', size: '4' }], asks: [{ price: '0.6', size: '6' }] },
    { market: pm, asset_id: '51', timestamp: stamp,
      bids: [{ price: '0.27', size: '7' }, { price: '0.31', size: '10' }], asks: [{ price: '0.36', size: '5' }] },
  ]))
  const service = new PolymarketMarketDataService(new PolymarketHttpClient(transport))
  const result = await service.nativeBooks({
    support: 'supported', conditionId: pm, asset: 'PUSD', lifecycle: 'open', generation: 'v2',
    title: 'Fixture binary', eventId: '100', eventTitle: 'Fixture event', expectedResolutionAt: null,
    retrievedAt: new Date().toISOString(), tradingOpensAt: null, tradingClosesAt: null,
    outcomes: [{ position: '61', clobToken: '51', name: 'Yes' }, { position: '62', clobToken: '52', name: 'No' }],
  }, signal)
  expect(result).toMatchObject([{ id: '61', asset: 'PUSD', price: '0.335',
    observedAt: new Date(Number(stamp)), liquidity: { bestBid: '0.31', bestAsk: '0.36', bidQuantity: '10' } }])
  expect(result).toHaveLength(1)
})

it('resolves an aggregator Gamma market id to its exact condition before native identity checks', async () => {
  const { PolymarketMarketDataService } = await import('../src/providers/polymarket/market-data.js')
  const { PolymarketHttpClient } = await import('../src/providers/polymarket/http.js')
  const condition = '0x' + 'C'.repeat(64)
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{ id: '1339768', conditionId: condition }]))
  const service = new PolymarketMarketDataService(new PolymarketHttpClient(transport))
  const exact = vi.spyOn(service, 'discoverCondition').mockResolvedValue({ support: 'supported' } as never)
  await service.discoverGammaMarket('1339768', signal)
  expect(exact).toHaveBeenCalledWith(condition.toLowerCase(), signal)
  expect(String(transport.mock.calls[0]![0])).toMatch(/\/markets\?id=1339768&closed=any&limit=2/)
  // A different id, an ambiguous answer or a malformed condition is never registered.
  for (const body of [[{ id: '1', conditionId: condition }], [{ id: '1339768', conditionId: condition }, { id: '1339768', conditionId: condition }],
    [{ id: '1339768', conditionId: '0x12' }]]) {
    transport.mockResolvedValueOnce(Response.json(body))
    await expect(service.discoverGammaMarket('1339768', signal)).rejects.toThrow('polymarket_market_identity_unavailable')
  }
  await expect(service.discoverGammaMarket('POLY-1', signal)).rejects.toThrow('invalid_market_id')
  expect(exact).toHaveBeenCalledTimes(1)
})
