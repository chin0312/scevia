import { describe, expect, it } from 'vitest'
import { alignByElapsed, nearest, niceTicks, observationDates, pathWithGaps, scaleTime, timeDomain, toMs, valueDomain } from './timescale'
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
