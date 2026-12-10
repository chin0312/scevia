import { describe, expect, it, vi } from 'vitest'
import { readBenchmarkComparison, searchBenchmarks } from './benchmarks'
import { pinBackendReads } from '../liveWorkspace'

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
          { id: 'sp500-xstock', status: 'missing_opening', return: null, excessReturn: null, maximumDrawdown: null, volatility: null, firstObservation: 'c', suggestedFrom: '2026-07-02', points: [] }] },
    }))
    const c = await readBenchmarkComparison('p', { from: 'f', asOf: 't', currency: 'USD', ids: ['bitcoin', 'sp500-xstock', 'gone'] }, transport)
    expect(path(transport.mock.calls[0]![0])).toBe('portfolios/p/analytics/benchmark-comparison?asOf=t&currency=USD&from=f&ids=bitcoin,sp500-xstock,gone')
    expect(c.rows.map((r) => [r.id, r.status, r.ret, r.excess])).toEqual([['bitcoin', 'compared', 0, 0.01], ['sp500-xstock', 'missing_opening', null, null], ['gone', 'not_listed', null, null]])
    expect(c.rows[1]!.asset!.tokenized).toEqual(['Tokenized Stocks'])
    expect(c.portfolio.volatility).toBeNull()
    expect(c.rows[1]!.suggestedFrom).toBe('2026-07-02')
  })

  it('keeps a complete loss (−100%) distinct from unavailable, and carries reasons, the effective end and per-asset failures', async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json({
      currency: 'USD', retryAfterSeconds: 60,
      assets: [{ id: 'gone-to-zero', name: 'Zero', symbol: 'ZERO', listed: true, tokenized: [] }, { id: 'eth', listed: null, error: 'benchmark_rate_limited', retryable: true }],
      comparison: { status: 'compared', start: 'a', end: 'b', requestedEnd: 'c', portfolioReason: null,
        portfolio: { return: '0.1', maximumDrawdown: null, maximumDrawdownReason: 'observation_gaps', volatility: null, volatilityReason: 'insufficient_duration', observed: 4, scheduled: 5, points: [] },
        benchmarks: [{ id: 'gone-to-zero', status: 'compared', return: '-1', excessReturn: '1.1', maximumDrawdown: '-1', volatility: null, volatilityReason: 'complete_loss', observed: 5, scheduled: 5, points: [{ asOf: 'b', value: '-1' }] }] },
    }))
    const c = await readBenchmarkComparison('p', { from: 'f', asOf: 't', currency: 'USD', ids: ['gone-to-zero', 'eth'] }, transport)
    expect(c).toMatchObject({ end: 'b', requestedEnd: 'c', retryAfterSeconds: 60, portfolio: { maxDrawdown: null, maxDrawdownReason: 'observation_gaps', volatilityReason: 'insufficient_duration', observed: 4, scheduled: 5 } })
    expect(c.rows[0]).toMatchObject({ status: 'compared', ret: -1, maxDrawdown: -1, volatility: null, volatilityReason: 'complete_loss' })
    expect(c.rows[0]!.points[0]!.value).toBe(-1)
    expect(c.rows[1]).toMatchObject({ status: 'error', error: 'benchmark_rate_limited', retryable: true, ret: null })
    // A partial failure is not reused: the retry reaches the backend again even for a pinned portfolio.
    pinBackendReads('portfolios/p', 'r1', transport)
    await readBenchmarkComparison('p', { from: 'f', asOf: 't', currency: 'USD', ids: ['gone-to-zero', 'eth'] }, transport)
    expect(transport).toHaveBeenCalledTimes(2)
  })
})
