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
    expect(quotes).toEqual([{ side: 'yes', bid: '0.255', ask: '0.26', bidQuantity: '3', askQuantity: '4',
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
