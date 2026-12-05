import { describe, expect, it } from 'vitest'
import { alignByElapsed, fmtInstant, nearest, niceTicks, observationDates, pathWithGaps, scaleTime, tickFormat, tickStep, timeDomain, timeTicks, toIso, toMs, valueDomain } from './timescale'
import { attributionBridge, drawdownEpisodes, performanceFromSeries } from './analytics'
import { createFinance } from './finance'
import { SAMPLE_PORTFOLIO } from '../data/sample'

describe('time-aware chart scales', () => {
  it('places irregular observations by date, not by index', () => {
    const d = timeDomain([[{ t: '2026-01-01', v: 1 }, { t: '2026-01-02', v: 2 }, { t: '2026-01-11', v: 3 }]])
    const x = scaleTime(d, [0, 100])
    expect(x(toMs('2026-01-02'))).toBeCloseTo(10)
    expect(x(toMs('2026-01-11'))).toBeCloseTo(100)
  })
  it('aligns series of different lengths on one shared domain', () => {
    const a = [{ t: '2026-01-01', v: 1 }, { t: '2026-01-31', v: 2 }], b = [{ t: '2026-01-16', v: 5 }]
    const x = scaleTime(timeDomain([a, b]), [0, 300])
    expect(x(toMs('2026-01-16'))).toBeCloseTo(150)
    expect(observationDates([a, b])).toEqual(['2026-01-01', '2026-01-16', '2026-01-31'])
    expect(nearest(a, toMs('2026-01-20'))!.t).toBe('2026-01-31')
  })
  it('never divides by zero for a single point or a flat series', () => {
    const d = timeDomain([[{ t: '2026-01-01', v: 5 }]])
    expect(d[1]).toBeGreaterThan(d[0])
    expect(Number.isFinite(scaleTime(d, [0, 100])(toMs('2026-01-01')))).toBe(true)
    expect(valueDomain([7, 7], false)).toEqual([6.3, 7.7])
    expect(valueDomain([0], true)).toEqual([-1, 1])
    const nt = niceTicks(0, 0)
    expect(nt.hi).toBeGreaterThan(nt.lo)
  })
  it('breaks the line at unavailable values instead of interpolating', () => {
    const x = (t: number) => t / 1e9, y = (v: number) => v
    const d = pathWithGaps([{ t: '2026-01-01', v: 1 }, { t: '2026-01-02', v: null }, { t: '2026-01-03', v: 3 }, { t: '2026-01-04', v: 4 }], x, y)
    expect(d.match(/M/g)).toHaveLength(2)
    expect(pathWithGaps([{ t: '2026-01-01', v: null }], x, y)).toBe('')
  })
  it('aligns a prior period by elapsed time and keeps the original observation dates', () => {
    const p = alignByElapsed([{ t: '2025-12-01', v: 1 }], '2025-12-01', '2026-01-01')
    expect(p[0]).toEqual({ t: '2026-01-01', v: 1, source: '2025-12-01' })
  })
})

describe('timestamp-aware time series', () => {
  const H = 3_600_000
  it('keeps full UTC timestamps, including offsets, and never truncates to a day', () => {
    expect(toMs('2026-03-04T14:05:00Z')).toBe(Date.UTC(2026, 2, 4, 14, 5))
    expect(toMs('2026-03-04T16:05:00+02:00')).toBe(Date.UTC(2026, 2, 4, 14, 5))
    expect(toIso(Date.UTC(2026, 2, 4, 14, 5))).toBe('2026-03-04T14:05:00.000Z')
  })
  it('places minute and hourly observations by their instant', () => {
    const s = [{ t: '2026-03-04T00:00:00Z', v: 1 }, { t: '2026-03-04T01:00:00Z', v: 2 }, { t: '2026-03-04T01:15:00Z', v: 3 }, { t: '2026-03-04T04:00:00Z', v: 4 }]
    const x = scaleTime(timeDomain([s]), [0, 400])
    expect(x(toMs('2026-03-04T01:00:00Z'))).toBeCloseTo(100)
    expect(x(toMs('2026-03-04T01:15:00Z'))).toBeCloseTo(125)
    expect(observationDates([s])).toHaveLength(4)
  })
  it('chooses tick intervals by duration and labels them with times, days, months or years', () => {
    const hours: [number, number] = [Date.UTC(2026, 2, 4, 0), Date.UTC(2026, 2, 4, 12)]
    expect(tickStep(hours).unit).toBe('hour')
    const ht = timeTicks(hours)
    expect(ht.every((t) => t % (3 * H) === 0)).toBe(true)
    expect(tickFormat(ht, hours)).toEqual(['Mar 4, 2026 00:00', '03:00', '06:00', '09:00', '12:00'])
    const minutes: [number, number] = [Date.UTC(2026, 2, 4, 9, 0), Date.UTC(2026, 2, 4, 10, 0)]
    expect(tickStep(minutes).unit).toBe('minute')
    expect(tickFormat(timeTicks(minutes), minutes)[1]).toBe('09:15')
    const weeks: [number, number] = [toMs('2026-01-01'), toMs('2026-02-15')]
    expect(timeTicks(weeks).every((t) => new Date(t).getUTCDay() === 1)).toBe(true)
    const months: [number, number] = [toMs('2025-10-15'), toMs('2026-04-01')]
    const mt = timeTicks(months)
    expect(mt.every((t) => new Date(t).getUTCDate() === 1)).toBe(true)
    expect(tickFormat(mt, months)).toContain('Jan 2026')
    const years: [number, number] = [toMs('2019-01-01'), toMs('2026-06-01')]
    expect(tickFormat(timeTicks(years), years).every((l) => /^\d{4}$/.test(l))).toBe(true)
  })
  it('gives a six-month axis monthly ticks, not two', () => {
    const d: [number, number] = [toMs('2026-05-27'), toMs('2026-11-24')]
    expect(timeTicks(d).length).toBeGreaterThanOrEqual(5)
    expect(timeTicks(d).length).toBeLessThanOrEqual(6)
  })
  it('shows the year where a day-level axis crosses a year boundary', () => {
    const d: [number, number] = [toMs('2025-12-20'), toMs('2026-01-12')]
    const labels = tickFormat(timeTicks(d), d)
    expect(labels[0]).toMatch(/2025/)
    expect(labels.some((l) => /2026/.test(l))).toBe(true)
  })
  it('formats readouts with the UTC time when the observation has one', () => {
    expect(fmtInstant('2026-03-04')).toBe('Mar 4, 2026')
    expect(fmtInstant('2026-03-04T14:05:00Z')).toBe('Mar 4, 2026, 14:05 UTC')
    expect(fmtInstant('not a date')).toBe('—')
  })
  it('aligns hourly observations by elapsed time without losing the time of day', () => {
    const p = alignByElapsed([{ t: '2026-03-01T13:00:00Z', v: 1 }], '2026-03-01T00:00:00Z', '2026-03-08T00:00:00Z')
    expect(p[0]).toEqual({ t: '2026-03-08T13:00:00.000Z', v: 1, source: '2026-03-01T13:00:00Z' })
    expect(alignByElapsed([{ t: '2026-03-01', v: 1 }], '2026-03-01', '2026-03-01T12:00:00Z')[0].t).toBe('2026-03-01T12:00:00.000Z')
  })
})

describe('drawdown episodes and the attribution bridge', () => {
  const pt = (date: string, value: number) => ({ date, deposits: 1000, netPnl: value - 1000, value })
  it('lists each fall below a prior peak with its own peak, trough and recovery, deepest first', () => {
    const p = performanceFromSeries([pt('2026-01-04', 1000), pt('2026-01-11', 900), pt('2026-01-18', 1050), pt('2026-01-25', 800), pt('2026-02-01', 900)])
    const eps = drawdownEpisodes(p.index)
    expect(eps.map((e) => [e.peakDate, e.troughDate, e.recoveredOn])).toEqual([['2026-01-18', '2026-01-25', null], ['2026-01-04', '2026-01-11', '2026-01-18']])
    expect(eps[0].depth).toBeCloseTo(p.maximumDrawdown.value!, 9)
    expect(eps[1].days).toBe(14)
  })
  it('has no episodes for a flat series or a broken chain', () => {
    expect(drawdownEpisodes(performanceFromSeries([pt('2026-01-04', 1000), pt('2026-01-11', 1000)]).index)).toEqual([])
    expect(drawdownEpisodes(performanceFromSeries([pt('2026-01-04', 1000), pt('2026-01-11', 0), pt('2026-01-18', 900)]).index)).toEqual([])
  })
  it('reconciles the bridge to net P&L without counting fees twice', () => {
    const F = createFinance(SAMPLE_PORTFOLIO)
    for (const per of ['1M', '6M', 'All'] as const) {
      const s = F.periodStats('all', F.periodRange(per))
      const b = attributionBridge(s)
      const steps = b.filter((x) => !x.total).reduce((a, x) => a + x.value, 0)
      expect(steps).toBeCloseTo(s.netPnl, 6)
      expect(b.at(-1)!.value).toBeCloseTo(s.netPnl, 6)
    }
  })
})

describe('provider readiness corrections', () => {
  it('marks conflicting fields unavailable instead of letting response order decide', async () => {
    const { mergeCatalogEvents } = await import('./markets')
    const mk = (o: Record<string, unknown>) => ({ provider: 'pm', marketId: 'm1', marketTitle: 'T', settlementGroup: 'g', category: 'Crypto', status: 'open', resolves: '2027-01-01', rules: '', refAsOf: '2026-11-24', fee: null, denomination: 'USDC', outcomes: [{ outcome: 'YES', refPrice: 0.4 }, { outcome: 'NO', refPrice: 0.6 }], ...o })
    const ev = (m: object) => ({ provider: 'pm', eventId: 'e', eventTitle: 'E', url: '', available: true, markets: [m] })
    const [a] = mergeCatalogEvents([[ev(mk({ acquiredVia: ['A'] })) as never], [ev(mk({ acquiredVia: ['B'], denomination: 'PUSD', outcomes: [{ outcome: 'YES', refPrice: 0.45 }, { outcome: 'NO', refPrice: 0.55 }] })) as never]])
    const m = a.markets[0]
    expect(m.conflicts).toEqual(['prices', 'settlement asset'])
    expect(m.denomination).toBeNull()
    expect(m.outcomes.every((o) => o.refPrice == null)).toBe(true)
    // Agreeing records merge without conflicts.
    const [b] = mergeCatalogEvents([[ev(mk({})) as never], [ev(mk({})) as never]])
    expect(b.markets[0].conflicts).toBeUndefined()
  })
  it('keys instruments by canonical id when known, and keeps it through a saved scenario', async () => {
    const { instrumentKey } = await import('./finance')
    const SC = await import('./scenarios')
    expect(instrumentKey({ provider: 'pm', marketId: 'x', outcome: 'YES' })).toBe('pm:x:YES')
    expect(instrumentKey({ provider: 'pm', marketId: 'x', outcome: 'YES', canonicalId: 'c-9' })).toBe('c-9:YES')
    expect(instrumentKey({ provider: 'ks', marketId: 'y', outcome: 'YES', canonicalId: 'c-9' })).toBe(instrumentKey({ provider: 'pm', marketId: 'x', outcome: 'YES', canonicalId: 'c-9' }))
    // A saved scenario keeps the canonical id after storage and sanitizing.
    const inst = { provider: 'pm', eventId: 'e', eventTitle: 'E', marketId: 'x', marketTitle: 'M', outcome: 'YES' as const, category: 'Crypto', resolves: '2027-01-01', refPrice: 0.4, refAsOf: '2026-11-24', source: 'provider' as const, fee: null, canonicalId: 'c-9' }
    const s0 = SC.addPositions(SC.create('k', '', 'T', 'scratch', '2026-11-24'), [{ id: instrumentKey(inst), to: 10, price: 0.4, instrument: inst }]).scenario
    const back = SC.sanitize(JSON.parse(JSON.stringify([s0])), () => true)!.scenarios[0]
    expect(back.adjs[0].instrument?.canonicalId).toBe('c-9')
    expect(back.adjs[0].id).toBe('c-9:YES')
  })
})
