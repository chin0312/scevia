import { describe, expect, it, vi } from 'vitest'
import { compareBenchmarks, cleanPrices, observationAt, seriesStats, VOLATILITY_MIN_INTERVALS } from '../src/benchmarks/compare.js'
import { BenchmarkData, BenchmarkUpstreamError, OBSERVATION_TOLERANCE_MS, WINDOW_MS } from '../src/benchmarks/coingecko.js'
import { Decimal } from 'decimal.js'

const H = 3_600_000, DAY = 86_400_000
const dayEnd = (d: string) => `${d}T23:59:59.999Z`
/** A portfolio schedule like the report's: opening instant, UTC day ends, cutoff. */
const schedule = (open: string, days: string[], cutoff: string) => [open, ...days.map(dayEnd), cutoff]
const pts = (times: string[], index: Array<string | null>) => times.map((asOf, i) => ({ asOf, eligible: index[i] !== null, index: index[i]! }))
/** Hourly prices at every whole hour between two instants. */
const hourly = (from: string, to: string, price: (t: number) => number) => {
  const out: Array<[number, number]> = []
  for (let t = Math.ceil(Date.parse(from) / H) * H; t <= Date.parse(to); t += H) out.push([t, price(t)])
  return out
}
const T = schedule('2026-11-01T12:00:00.000Z', ['2026-11-01', '2026-11-02', '2026-11-03'], '2026-11-04T09:30:00.000Z')

describe('benchmark comparison methodology', () => {
  it('computes a simple aligned price return from the latest observation at or before each point', () => {
    // Price 100 until the opening, 110 at the end; an observation after a point is never used for it.
    const prices: Array<[number, number]> = [[Date.parse('2026-11-01T11:00:00Z'), 100], [Date.parse('2026-11-01T12:00:00.001Z'), 999],
      [Date.parse('2026-11-01T23:00:00Z'), 104], [Date.parse('2026-11-02T23:00:00Z'), 106], [Date.parse('2026-11-03T23:00:00Z'), 108], [Date.parse('2026-11-04T09:00:00Z'), 110]]
    const c = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'bitcoin', prices }], OBSERVATION_TOLERANCE_MS)
    const b = c.benchmarks[0]!
    expect(b.status).toBe('compared')
    expect(b.points[0]).toMatchObject({ price: '100', observedAt: '2026-11-01T11:00:00.000Z', value: '0' })
    expect(b.return).toBe('0.1')
    expect(c.portfolio.return).toBe('0')
    expect(b.excessReturn).toBe('-0.1')
  })

  it('rebases a cumulative time-weighted index to the comparison start instead of subtracting percentages', () => {
    // Cumulative TWR from an earlier origin: +10% at the opening, +21% at the end, so +10% over the period (not 11 points).
    const c = compareBenchmarks(pts(T, ['1.1', '1.1', '1.155', '1.21', '1.21']), [], OBSERVATION_TOLERANCE_MS)
    expect(c.portfolio.return).toBe('0.1')
    expect(c.portfolio.points.map((p) => p.value)).toEqual(['0', '0', '0.05', '0.1', '0.1'])
  })

  it('a deposit does not move the flow-adjusted index, so it is not counted as performance', () => {
    // Value doubled by a deposit on day 2 while the backend index (flow-adjusted) stayed flat.
    const c = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'x', prices: hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', () => 50) }], OBSERVATION_TOLERANCE_MS)
    expect(c.portfolio.return).toBe('0')
    expect(c.benchmarks[0]!.return).toBe('0')
    expect(c.benchmarks[0]!.excessReturn).toBe('0') // a genuine zero, not unavailable
  })

  it('reports positive and negative returns and excess in percentage points', () => {
    const up = hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', (t) => (t < Date.parse('2026-11-02T00:00Z') ? 200 : 250))
    const down = hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', (t) => (t < Date.parse('2026-11-02T00:00Z') ? 200 : 150))
    const c = compareBenchmarks(pts(T, ['1', '1', '1.02', '1.03', '1.05']), [{ id: 'up', prices: up }, { id: 'down', prices: down }], OBSERVATION_TOLERANCE_MS)
    expect(c.benchmarks.map((b) => [b.id, b.return, b.excessReturn])).toEqual([['up', '0.25', '-0.2'], ['down', '-0.25', '0.3']])
  })

  it('does not compare an asset whose history starts after the period opening, and reports its first observation', () => {
    const late = hourly('2026-11-02T05:00Z', '2026-11-04T10:00Z', () => 10)
    const c = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'late', prices: late }], OBSERVATION_TOLERANCE_MS)
    expect(c.benchmarks[0]).toMatchObject({ status: 'insufficient_history', firstObservation: '2026-11-02T05:00:00.000Z', return: null, excessReturn: null })
    expect(compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'none', prices: [] }], OBSERVATION_TOLERANCE_MS).benchmarks[0]!.status).toBe('no_observations')
  })

  it('treats a missing ending observation as insufficient and a missing middle one as a gap without interpolation', () => {
    const endless = hourly('2026-11-01T00:00Z', '2026-11-03T12:00Z', () => 10)
    expect(compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'e', prices: endless }], OBSERVATION_TOLERANCE_MS).benchmarks[0]!.status).toBe('insufficient_history')
    const gap = hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', (t) => 10 + t / 1e12).filter(([t]) => t < Date.parse('2026-11-02T20:00Z') || t > Date.parse('2026-11-03T01:00Z'))
    const b = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'g', prices: gap }], OBSERVATION_TOLERANCE_MS).benchmarks[0]!
    expect(b.status).toBe('compared')
    expect(b.points[2]).toMatchObject({ asOf: dayEnd('2026-11-02'), price: null, value: null })
    expect(b.return).not.toBeNull()
    expect(b.maximumDrawdown).toBeNull() // only reported for a series observed at every point
  })

  it('sorts, de-duplicates and drops invalid or zero prices before use', () => {
    expect(cleanPrices([[3, 1], [1, 2], [3, 4], [2, 0], [2, -1], [5, Number.NaN]])).toEqual([[1, 2], [3, 4]])
    const prices: Array<[number, number]> = [[Date.parse('2026-11-04T09:00Z'), 110], [Date.parse('2026-11-01T11:00Z'), 0], [Date.parse('2026-11-01T11:30Z'), 100],
      [Date.parse('2026-11-01T11:30Z'), 100], [Date.parse('2026-11-01T23:00Z'), 100], [Date.parse('2026-11-02T23:00Z'), 100], [Date.parse('2026-11-03T23:00Z'), 100]]
    const b = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'z', prices }], OBSERVATION_TOLERANCE_MS).benchmarks[0]!
    expect(b.points[0]!.price).toBe('100')
    expect(b.return).toBe('0.1')
    expect(observationAt([[0, 1]], 3 * H, OBSERVATION_TOLERANCE_MS)).toBeNull()
  })

  it('makes the comparison unavailable when the portfolio return is not eligible at the opening', () => {
    const c = compareBenchmarks(pts(T, [null, '1', '1', '1', '1']), [{ id: 'b', prices: hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', () => 1) }], OBSERVATION_TOLERANCE_MS)
    expect(c.status).toBe('portfolio_return_unavailable')
    expect(c.benchmarks[0]!.return).toBeNull()
  })

  it('ends every series at the latest point where the portfolio return is eligible', () => {
    const c = compareBenchmarks(pts(T, ['1', '1', '1.1', '1.2', null]), [{ id: 'b', prices: hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', (t) => t / 1e9) }], OBSERVATION_TOLERANCE_MS)
    expect(c.end).toBe(dayEnd('2026-11-03'))
    expect(c.benchmarks[0]!.points.at(-1)!.asOf).toBe(dayEnd('2026-11-03'))
  })

  it('maximum drawdown uses the prior peak within the comparison interval', () => {
    const s = seriesStats(['a', 'b', 'c', 'd', 'e'], [100, 120, 90, 130, 117].map((v) => new Decimal(v)))
    expect(s.maximumDrawdown).toBe('-0.25')
    expect(s.return).toBe('0.17')
  })

  it('reports annualized volatility only with enough consecutive daily intervals', () => {
    const days = Array.from({ length: VOLATILITY_MIN_INTERVALS + 1 }, (_, i) => new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10))
    const times = days.map(dayEnd)
    const levels = times.map((_, i) => new Decimal(i % 2 ? 1.01 : 1))
    const s = seriesStats(times, levels)
    // Alternating +1% / −0.990099% daily returns; sample standard deviation × √365.
    const r = levels.slice(1).map((l, i) => l.div(levels[i]!).minus(1).toNumber())
    const mean = r.reduce((a, b) => a + b, 0) / r.length
    const sd = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1))
    expect(Number(s.volatility)).toBeCloseTo(sd * Math.sqrt(365), 12)
    expect(seriesStats(times.slice(0, VOLATILITY_MIN_INTERVALS), levels.slice(0, VOLATILITY_MIN_INTERVALS)).volatility).toBeNull()
  })

  it('compares several assets on one schedule, including two sharing a symbol under different ids', () => {
    const a = hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', () => 1)
    const b = hourly('2026-11-01T00:00Z', '2026-11-04T10:00Z', (t) => (t > Date.parse('2026-11-03T00:00Z') ? 2 : 1))
    const c = compareBenchmarks(pts(T, ['1', '1', '1', '1', '1']), [{ id: 'usd-coin', prices: a }, { id: 'usd-coin-wormhole', prices: b }], OBSERVATION_TOLERANCE_MS)
    expect(c.benchmarks.map((x) => [x.id, x.return])).toEqual([['usd-coin', '0'], ['usd-coin-wormhole', '1']])
    expect(new Set(c.benchmarks.map((x) => x.points.map((p) => p.asOf).join()))).toEqual(new Set([c.schedule.join()]))
  })
})

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
const chart = (from: number, to: number, price = 1) => { const prices: Array<[number, number]> = []; for (let t = Math.ceil(from / H) * H; t <= to; t += H) prices.push([t, price]); return { prices } }
const pathOf = (input: RequestInfo | URL) => String(input).replace('https://pro-api.coingecko.com/api/v3', '')

describe('CoinGecko benchmark data', () => {
  const now = Date.parse('2026-12-10T00:00:00Z')
  const make = (transport: typeof fetch, extra: Partial<ConstructorParameters<typeof BenchmarkData>[1]> = {}) =>
    new BenchmarkData({ proKey: 'test-key' }, { transport, now: () => now, sleep: async () => undefined, ...extra })

  it('reads history in epoch-aligned 90-day windows, shares them between requests and coalesces concurrent reads', async () => {
    const transport = vi.fn<typeof fetch>(async (input) => {
      const u = new URL(String(input))
      await new Promise((r) => setTimeout(r, 5))
      return json(chart(+u.searchParams.get('from')! * 1000, +u.searchParams.get('to')! * 1000))
    })
    const data = make(transport)
    const from = now - 200 * DAY, to = now - DAY
    const [a, b] = await Promise.all([data.history('bitcoin', 'USD', from, to), data.history('bitcoin', 'USD', from, to)])
    const windows = Math.floor(to / WINDOW_MS) - Math.floor((from - OBSERVATION_TOLERANCE_MS) / WINDOW_MS) + 1
    expect(transport).toHaveBeenCalledTimes(windows)
    expect(a).toEqual(b)
    expect(a.every(([t]) => t <= to)).toBe(true)
    expect(transport.mock.calls.every(([u]) => /^\/coins\/bitcoin\/market_chart\/range\?vs_currency=usd&from=\d+&to=\d+$/.test(pathOf(u)))).toBe(true)
    await data.history('bitcoin', 'USD', from + DAY, to)
    expect(transport).toHaveBeenCalledTimes(windows)
    // Another currency is another series.
    await data.history('bitcoin', 'EUR', from, to)
    expect(transport).toHaveBeenCalledTimes(windows * 2)
    expect(data.stats.coalesced).toBeGreaterThan(0)
  })

  it('never sends the key anywhere but the CoinGecko header, and validates ids, queries and ranges', async () => {
    const transport = vi.fn<typeof fetch>(async () => json({ coins: [] }))
    const data = make(transport)
    await data.search('btc')
    const [url, init] = transport.mock.calls[0]!
    expect(String(url)).not.toContain('test-key')
    expect((init!.headers as Record<string, string>)['x-cg-pro-api-key']).toBe('test-key')
    expect(() => data.search('x'.repeat(51))).toThrow()
    await expect(data.history('../../etc', 'USD', 0, 1)).rejects.toThrow()
    await expect(data.history('bitcoin', 'USD', now - 400 * DAY, now)).rejects.toThrow('benchmark_range')
  })

  it('keeps only listed coins from search results, with their stable ids', async () => {
    const data = make(async () => json({ coins: [{ id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', market_cap_rank: 1 }, { id: 'Bad Id', name: 'x', symbol: 'x' }],
      rwas: [{ id: 'gold', name: 'Gold', symbol: 'XAU', asset_type: 'commodity' }] }))
    expect(await data.search('btc')).toEqual([{ id: 'bitcoin', name: 'Bitcoin', symbol: 'BTC', marketCapRank: 1 }])
  })

  it('identifies tokenized instruments from provider categories and remembers unlisted ids', async () => {
    const transport = vi.fn<typeof fetch>(async (input) => (pathOf(input).startsWith('/coins/nvidia-xstock')
      ? json({ id: 'nvidia-xstock', name: 'NVIDIA xStock', symbol: 'nvdax', market_cap_rank: 188, categories: ['Tokenized Assets', 'Solana Ecosystem', 'Tokenized Stocks', null] })
      : json({ error: 'coin not found' }, 404)))
    const data = make(transport)
    expect(await data.asset('nvidia-xstock')).toEqual({ id: 'nvidia-xstock', name: 'NVIDIA xStock', symbol: 'NVDAX', marketCapRank: 188, tokenized: ['Tokenized Assets', 'Tokenized Stocks'] })
    expect(await data.asset('no-such-coin')).toBeNull()
    expect(await data.asset('no-such-coin')).toBeNull()
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('retries HTTP 429 honouring Retry-After, then reports rate limiting with a retry time', async () => {
    const sleeps: number[] = []
    const limited = make(async () => json({}, 429, { 'retry-after': '3' }), { sleep: async (ms) => { sleeps.push(ms) } })
    await expect(limited.search('eth')).rejects.toMatchObject({ code: 'benchmark_rate_limited', retryAfterSeconds: 3 })
    expect(sleeps).toEqual([3000, 3000])
    let n = 0
    const recovers = make(async () => (n++ ? json({ coins: [] }) : json({}, 429)))
    await expect(recovers.search('eth')).resolves.toEqual([])
    expect(recovers.stats.retries).toBe(1)
  })

  it('treats a timeout or upstream failure as temporary, and does not cache the failure', async () => {
    let calls = 0
    const data = make(async (_input, init) => {
      calls++
      if (calls <= 3) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
      return json({ coins: [{ id: 'solana', name: 'Solana', symbol: 'sol' }] })
    }, { timeoutMs: 10 })
    await expect(data.search('sol')).rejects.toBeInstanceOf(BenchmarkUpstreamError)
    await expect(data.search('sol')).resolves.toHaveLength(1)
  })

  it('stops before spending when the provider budget is exhausted', async () => {
    const transport = vi.fn<typeof fetch>()
    const data = make(transport, { budget: { reserve: async () => { throw new Error('provider_budget_exceeded') } } })
    await expect(data.search('btc')).rejects.toMatchObject({ code: 'benchmark_budget_exhausted' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('bounds the history cache and keeps the window in progress only briefly', async () => {
    let t = now
    const transport = vi.fn<typeof fetch>(async (input) => { const u = new URL(String(input)); return json(chart(+u.searchParams.get('from')! * 1000, +u.searchParams.get('to')! * 1000)) })
    const data = new BenchmarkData({ proKey: 'k' }, { transport, now: () => t, sleep: async () => undefined, limits: { minute: 1000, day: 1000 } })
    await data.history('bitcoin', 'USD', now - 10 * DAY, now - H)
    const first = transport.mock.calls.length
    t += 11 * 60_000
    await data.history('bitcoin', 'USD', now - 10 * DAY, now - H)
    expect(transport.mock.calls.length).toBeGreaterThan(first) // the current window was refreshed
    for (let i = 0; i < 300; i++) await data.history('coin-' + i, 'USD', now - 2 * DAY, now - DAY)
    expect(data.cacheSizes().windows).toBeLessThanOrEqual(240)
  })
})

describe('CoinGecko benchmark call limits', () => {
  it('refuses calls beyond the in-process minute limit without contacting the provider, and recovers next minute', async () => {
    let t = Date.parse('2026-12-10T00:00:00Z')
    const transport = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ coins: [] })))
    const data = new BenchmarkData({ proKey: 'k' }, { transport, now: () => t, sleep: async () => undefined, limits: { minute: 2, day: 10 } })
    await data.search('a'); await data.search('b')
    await expect(data.search('c')).rejects.toMatchObject({ code: 'benchmark_budget_exhausted', retryAfterSeconds: 60 })
    expect(transport).toHaveBeenCalledTimes(2)
    t += 60_000
    await expect(data.search('c')).resolves.toEqual([])
  })
})
