import { describe, expect, it, vi } from 'vitest'
import { readBenchmarkComparison, searchBenchmarks } from './benchmarks'

const path = (input: RequestInfo | URL) => decodeURIComponent(String(input).replace(/^.*\/v1\//, ''))

describe('benchmark data', () => {
  it('searches by query and lists suggestions without one, keeping stable ids', async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json({ items: [{ id: 'usd-coin', name: 'USDC', symbol: 'USDC', marketCapRank: 7 }, { id: 'x' }] }))
    expect(await searchBenchmarks('usdc', transport)).toEqual([{ id: 'usd-coin', name: 'USDC', symbol: 'USDC', marketCapRank: 7 }])
    await searchBenchmarks('', transport)
    expect(transport.mock.calls.map((c) => path(c[0]))).toEqual(['benchmarks/search?q=usdc', 'benchmarks/search'])
  })

  it('keeps the backend statuses, and unavailable values stay null rather than zero', async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json({
      currency: 'USD', assets: [{ id: 'bitcoin', name: 'Bitcoin', symbol: 'BTC', marketCapRank: 1, tokenized: [], listed: true },
        { id: 'sp500-xstock', name: 'SP500 xStock', symbol: 'SPYX', marketCapRank: 261, tokenized: ['Tokenized Stocks'], listed: true }, { id: 'gone', listed: false }],
      comparison: { status: 'compared', start: 'a', end: 'b', volatilityConvention: { minimumIntervals: 30 },
        portfolio: { return: '0.01', maximumDrawdown: '0', volatility: null, points: [{ asOf: 'a', value: '0' }] },
        benchmarks: [{ id: 'bitcoin', status: 'compared', return: '0', excessReturn: '0.01', maximumDrawdown: '-0.1', volatility: null, firstObservation: 'a', points: [{ asOf: 'a', value: '0', price: '100', observedAt: 'a' }] },
          { id: 'sp500-xstock', status: 'insufficient_history', return: null, excessReturn: null, maximumDrawdown: null, volatility: null, firstObservation: 'c', points: [] }] },
    }))
    const c = await readBenchmarkComparison('p', { from: 'f', asOf: 't', currency: 'USD', ids: ['bitcoin', 'sp500-xstock', 'gone'] }, transport)
    expect(path(transport.mock.calls[0]![0])).toBe('portfolios/p/analytics/benchmark-comparison?from=f&asOf=t&currency=USD&ids=bitcoin,sp500-xstock,gone')
    expect(c.rows.map((r) => [r.id, r.status, r.ret, r.excess])).toEqual([['bitcoin', 'compared', 0, 0.01], ['sp500-xstock', 'insufficient_history', null, null], ['gone', 'not_listed', null, null]])
    expect(c.rows[1]!.asset!.tokenized).toEqual(['Tokenized Stocks'])
    expect(c.portfolio.volatility).toBeNull()
  })
})
