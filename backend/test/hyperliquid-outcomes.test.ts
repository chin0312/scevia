import { describe, expect, it, vi } from 'vitest'
import { HyperliquidOutcomes } from '../src/providers/hyperliquid/outcomes.js'

describe('Hyperliquid outcome sources', () => {
  it('binds book and completed candles to a USDC BTC touch contract', async () => {
    const now = Date.now()
    const start = Math.floor(now / 3_600_000) * 3_600_000
    const deadline = new Date(now + 7 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '') + '-0000'
    const outcome = { outcome: 120, name: 'template:priceTouch', venue: 'out', quoteToken: 'USDC',
      sideSpecs: [{ name: 'template:Yes' }, { name: 'template:No' }],
      description: 'perp:BTC|priceDescription:BTC-USDC perp mark|seconds:3|target:70000|time:' + deadline }
    const book = (coin: string, time: number) => ({ coin, time, levels: [[{ px: '0.2', sz: '1' }], [{ px: '0.3', sz: '2' }]] })
    const candle = { s: '#1200', i: '1h', t: start - 3_600_000, T: start - 1, c: '0.17', n: 2 }
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ outcomes: [outcome, { ...outcome, outcome: 121, quoteToken: 'OTHER' }] }))
      .mockResolvedValueOnce(Response.json(book('#1200', now - 500)))
      .mockResolvedValueOnce(Response.json(book('#1201', now - 130_000)))
      .mockResolvedValueOnce(Response.json([candle, { ...candle, t: start, T: start + 3_599_999 }]))
    const api = new HyperliquidOutcomes(transport)
    const signal = AbortSignal.timeout(1000)
    expect(await api.lookup('120', signal)).toMatchObject({ id: '120',
      quotes: [{ id: '#1200', price: '0.25', observedAt: new Date(now - 500), asset: 'USDC' }] })
    expect(await api.history('#1200', start - 7_200_000, now, signal)).toEqual([{ at: new Date(start - 1).toISOString(), price: '0.17' }])
    expect(transport).toHaveBeenCalledTimes(4)
  })
})
