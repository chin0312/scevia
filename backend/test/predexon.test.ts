import { describe, expect, it, vi } from 'vitest'
import { PredexonClient } from '../src/providers/predexon/client.js'
import { PredexonMarketSource } from '../src/providers/predexon/market-source.js'
import { predexonPositionEvidence } from '../src/providers/predexon/wallet-evidence.js'

const market = '0x' + 'e'.repeat(64)
const wallet = '0x' + 'a'.repeat(40)
const unrelated = '0x' + 'b'.repeat(40)
const kalshi = { ticker: 'KXBTC-TEST', event_ticker: 'KXBTC', title: 'BTC threshold', status: 'active',
  open_time: '2026-11-30T00:00:00Z', close_time: '2099-12-15T00:00:00Z',
  outcomes: [{ label: 'Yes' }, { label: 'No' }] }
const poly = { condition_id: market, event_id: '421', title: 'Crypto event', status: 'open',
  outcomes: [{ label: 'Yes', token_id: '123' }, { label: 'No', token_id: '124' }] }
const signal = () => AbortSignal.timeout(5000)
const client = (transport: typeof fetch, walletPermitted = false) =>
  new PredexonClient({ apiKey: 'fixture-only', permitted: new Set(['kalshi', 'polymarket']), fetcher: transport, intervalMs: 0, walletPermitted })

describe('Predexon public acquisition', () => {
  it('requires an explicit venue grant and never follows credential-bearing redirects', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const adapter = new PredexonClient({ apiKey: 'fixture-only', permitted: new Set(['kalshi']), fetcher })
    await expect(adapter.discover('polymarket', {}, signal())).rejects.toMatchObject({ code: 'disabled' })
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockResolvedValueOnce(Response.json({ markets: [kalshi] }))
    await expect(adapter.lookup('kalshi', kalshi.ticker, signal())).resolves.toMatchObject({ nativeMarket: kalshi.ticker, nativeEvent: kalshi.event_ticker })
    const [url, options] = fetcher.mock.calls[0]!
    expect(String(url)).toBe('https://api.predexon.com/v2/kalshi/markets?limit=3&ticker=KXBTC-TEST')
    expect(options).toMatchObject({ redirect: 'error', headers: { 'x-api-key': 'fixture-only' } })
  })

  it('normalizes sub-cent latest Kalshi books and complements both opposite sides', async () => {
    const now = Math.floor(Date.now() / 5000) * 5000 - 1000
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ markets: [kalshi] }))
      .mockResolvedValueOnce(Response.json({ snapshots: [{ ticker: kalshi.ticker, timestamp: now,
        yes_bids: [{ price: '36.50', size: '100.5' }], yes_asks: [{ price: '37.00', size: '31.5' }] }] }))
    const source = new PredexonMarketSource(client(fetcher))
    await expect(source.books('kalshi', kalshi.ticker, signal())).resolves.toEqual([
      expect.objectContaining({ side: 'yes', nativeInstrument: kalshi.ticker + ':yes', bid: '0.365', ask: '0.37',
        bidQuantity: '100.5', askQuantity: '31.5', observedAt: new Date(now) }),
      expect.objectContaining({ side: 'no', nativeInstrument: kalshi.ticker + ':no', bid: '0.63', ask: '0.635',
        bidQuantity: '31.5', askQuantity: '100.5' }),
    ])
    expect(String(fetcher.mock.calls[1]![0])).toContain('/kalshi/orderbooks-subcent?')
  })

  it('uses exact CLOB identities and completed historical observations without inferring collateral', async () => {
    const through = Math.floor(Date.now() / 1000) * 1000 - 3600_000
    const from = through - 7200_000
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ markets: [poly], pagination: { has_more: false } }))
      .mockResolvedValueOnce(Response.json({ token_id: '123', condition_id: market, interval_seconds: 3600, candlesticks: [
        { end_period_ts: through / 1000, price: { close_dollars: '0.125' }, trades_count: 3 },
        { end_period_ts: through / 1000 + 1, price: { close_dollars: '0.5' }, trades_count: 1 },
        { end_period_ts: through / 1000 - 3600, price: { close_dollars: '0.2' }, trades_count: 0 },
      ] }))
    const adapter = client(fetcher)
    const item = await adapter.lookup('polymarket', market, signal())
    expect(item).toMatchObject({ settlementAsset: null, tradingOpensAt: null, nativeMarket: market,
      outcomes: [{ nativeInstrument: '123', side: 'yes' }, { nativeInstrument: '124', side: 'no' }] })
    const result = await adapter.history(item, '123', { from: new Date(from).toISOString(), through: new Date(through).toISOString() }, signal())
    expect(result).toMatchObject({ points: [{ price: '0.125', observedAt: new Date(through).toISOString(), method: 'historical_close' }] })
    await expect(adapter.history(item, '999', { from: new Date(from).toISOString(), through: new Date(through).toISOString() }, signal()))
      .rejects.toMatchObject({ code: 'identity_conflict' })
  })

  it('handles rate limits and rejects foreign market identifiers instead of caching them', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ markets: [{ ...kalshi, ticker: 'OTHER' }] }))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '30' } }))
    const adapter = client(fetcher)
    await expect(adapter.lookup('kalshi', kalshi.ticker, signal())).rejects.toMatchObject({ code: 'identity_conflict' })
    await expect(adapter.lookup('kalshi', 'OTHER', signal())).rejects.toMatchObject({ code: 'rate_limited' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('keeps wallet positions owner scoped and only imports independently mapped reported inventory', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ wallet_address: wallet,
      positions: [{ market: { condition_id: market, token_id: '123', status: 'open' },
        position: { shares: 15, avg_entry_price: 0.4 }, current: { price: 0.55 } }],
    })).mockResolvedValueOnce(Response.json({ wallet_address: unrelated, positions: [] }))
    await expect(client(fetcher).walletPositions(wallet, {}, signal())).rejects.toMatchObject({ code: 'disabled' })
    const adapter = client(fetcher, true)
    const data = await adapter.walletPositions(wallet, {}, signal())
    expect(predexonPositionEvidence(data, [])).toMatchObject({ records: [], unmapped: 1 })
    expect(predexonPositionEvidence(data, [{ conditionId: market, clobToken: '123', nativePosition: '999', asset: 'PUSD' }]))
      .toMatchObject({ unmapped: 0, authoritative: false, records: [{ origin: 'provider_reported', quantity: '15',
        externalInstrumentId: '999', settlementAssetCode: 'PUSD', reconciliationStatus: 'not_started', markPrice: null }] })
    await expect(adapter.walletPositions(wallet, {}, signal())).rejects.toMatchObject({ code: 'identity_conflict' })
  })
})
