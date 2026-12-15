import { beforeEach, describe, expect, it } from 'vitest'
import { analyzePerformance } from '../src/analytics/performance.js'
import { clearReplayMemo, cutoffKey, replayMemoStats, reusePoint, rowHashes, storeProjection } from '../src/analytics/replay-memo.js'
import { prepareHistoricalProjection } from '../src/accounting/historical-projection.js'
import { seriesState } from '../src/analytics/episodes.js'
import { consolidatePerformance } from '../src/fx/consolidated.js'
import type { Evidence, FinancialObservation } from '../src/accounting/model.js'

const day = 86_400_000
const at = (days: number, hours = 0) => new Date(Date.UTC(2026, 0, 1) + days * day + hours * 3_600_000).toISOString()

/** Two accounts with a declared complete history covering through the request cutoff (as a tracked Sample does),
 *  a trade, a deposit, daily marks (one exactly at a UTC midnight) and a mark that arrives later. */
function portfolio(cutoff: string, change: (rows: FinancialObservation[]) => FinancialObservation[] = (rows) => rows): Evidence[] {
  const rows: FinancialObservation[] = []
  for (const account of ['a', 'b']) {
    const base = { venue: 'v', account, asset: 'USD', sequence: null, instrument: null, quantity: null, price: null, amount: null, fee: null, feeAsset: null }
    rows.push(
      { ...base, id: account + ':cash', type: 'opening_cash', timestamp: at(0), amount: '100' },
      { ...base, id: account + ':inventory', type: 'opening_inventory', timestamp: at(0) },
      { ...base, id: account + ':history', type: 'history_complete', timestamp: at(0), coveredThrough: cutoff },
      { ...base, id: account + ':buy', type: 'buy', instrument: account + ':yes', quantity: '10', price: '0.5', timestamp: at(0, 2) },
      { ...base, id: account + ':fee', type: 'fee', relatedEventId: account + ':buy', feeTiming: 'execution_evidence', amount: '0.2', timestamp: at(0, 3) },
      { ...base, id: account + ':deposit', type: 'deposit', amount: '25', timestamp: at(4, 12) },
    )
    for (let index = 0; index <= 9; index++) {
      rows.push({ ...base, id: account + ':mark:' + index, type: 'mark', instrument: account + ':yes',
        price: String(0.4 + index / 50), timestamp: index === 0 ? at(0, 4) : index === 3 ? at(3) : at(index, 6) })
    }
  }
  return change(rows).map((observation, index) => ({ batchId: 'batch', row: index + 2, observation }))
}

const analyze = (evidence: Evidence[], from: string, through: string, memo?: { scope: string }) =>
  analyzePerformance(evidence, ['a', 'b'], 'USD', from, through, undefined, [], undefined, { carryForward: true }, memo)

describe('replay projection reuse', () => {
  beforeEach(() => clearReplayMemo())

  it('returns exactly the unshared result, and reuses projections across later cutoffs', () => {
    const first = at(9, 10)
    expect(analyze(portfolio(first), at(0, 1), first, { scope: 'p1' })).toEqual(analyze(portfolio(first), at(0, 1), first))
    // The fixture is fully valued and return-eligible, so a wrong projection would show in the results.
    const reference = analyze(portfolio(first), at(0, 1), first)
    expect(reference.history.filter((point) => point.value === null || !point.returnEligible).map((point) => [point.asOf, point.value, point.returnIneligibleReason])).toEqual([])
    const missesAfterFirst = replayMemoStats().misses
    expect(missesAfterFirst).toBeGreaterThan(0)
    // A later request: the declared history now covers through its own cutoff (the row changed), every other row is the same.
    const later = at(9, 10.01)
    expect(analyze(portfolio(later), at(0, 1.01), later, { scope: 'p1' })).toEqual(analyze(portfolio(later), at(0, 1.01), later))
    expect(replayMemoStats().hits).toBeGreaterThan(0)
  })

  it('recomputes every prefix that contains a new or corrected row (backfill, trade correction, market observation)', () => {
    const cutoff = at(9, 10)
    analyze(portfolio(cutoff), at(0, 1), cutoff, { scope: 'p1' })
    const variants = [
      // A backfilled mark inside history.
      (rows: FinancialObservation[]) => [...rows, { ...rows.find((row) => row.type === 'mark')!, id: 'a:backfill', price: '0.9', timestamp: at(2, 1) }],
      // A corrected trade price.
      (rows: FinancialObservation[]) => rows.map((row) => row.id === 'a:buy' ? { ...row, price: '0.55' } : row),
      // A corrected market observation (same row, new price).
      (rows: FinancialObservation[]) => rows.map((row) => row.id === 'a:mark:2' ? { ...row, price: '0.95' } : row),
      // A newer market observation.
      (rows: FinancialObservation[]) => [...rows, { ...rows.find((row) => row.type === 'mark')!, id: 'a:new', price: '0.2', timestamp: at(9, 9) }],
      // A settlement.
      (rows: FinancialObservation[]) => [...rows, { ...rows.find((row) => row.id === 'a:buy')!, id: 'a:settle', type: 'settlement' as const, price: '1', timestamp: at(7) }],
    ]
    for (const change of variants) {
      const evidence = portfolio(cutoff, change)
      expect(analyze(evidence, at(0, 1), cutoff, { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), cutoff))
    }
  })

  it('distinguishes a cutoff after the declared history from one inside it', () => {
    const declared = at(5)
    const evidence = portfolio(declared)
    // Both orders: projections stored for cutoffs past the declared history are never served inside it, and vice versa.
    expect(analyze(evidence, at(0, 1), at(9, 10), { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), at(9, 10)))
    expect(analyze(evidence, at(0, 1), at(4, 23), { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), at(4, 23)))
    clearReplayMemo()
    expect(analyze(evidence, at(0, 1), at(4, 23), { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), at(4, 23)))
    expect(analyze(evidence, at(0, 1), at(9, 10), { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), at(9, 10)))
    // A later request whose declared history reaches its own cutoff reuses only what it can observe identically.
    const extended = portfolio(at(9, 10))
    expect(analyze(extended, at(0, 1), at(9, 10), { scope: 'p1' })).toEqual(analyze(extended, at(0, 1), at(9, 10)))
  })

  it('keeps UTC day boundaries: a mark at midnight belongs to the interval it starts', () => {
    const cutoff = at(9, 10)
    const evidence = portfolio(cutoff)
    analyze(evidence, at(0, 1), cutoff, { scope: 'p1' })
    // Periods ending one millisecond before and exactly at the midnight mark.
    for (const through of [new Date(Date.parse(at(3)) - 1).toISOString(), at(3)]) {
      expect(analyze(evidence, at(0, 1), through, { scope: 'p1' })).toEqual(analyze(evidence, at(0, 1), through))
    }
  })

  it('keeps mark validity intervals apart: a gap in observations changes the valuation without a new row', () => {
    const cutoff = at(9, 10)
    // No observation on days 5 to 7: those cutoffs share one evidence prefix, but the last mark ages past its window.
    const evidence = portfolio(cutoff, (rows) => rows.filter((row) => !/:mark:[567]$/.test(row.id ?? '')))
    const unshared = analyze(evidence, at(0, 1), cutoff)
    expect(new Set(unshared.history.map((point) => point.valuationQuality)).size).toBeGreaterThan(1)
    expect(analyze(evidence, at(0, 1), cutoff, { scope: 'p1' })).toEqual(unshared)
  })

  it('never reuses a projection across portfolios', () => {
    const cutoff = at(9, 10)
    analyze(portfolio(cutoff), at(0, 1), cutoff, { scope: 'owner-1' })
    const hits = replayMemoStats().hits
    analyze(portfolio(cutoff), at(0, 1), cutoff, { scope: 'owner-2' })
    expect(replayMemoStats().hits).toBe(hits)
  })

  it('reuses a daily Net P&L state only for identical evidence at or before its close', () => {
    const closes = Array.from({ length: 9 }, (_, index) => new Date(Date.parse(at(index + 1)) - 1).toISOString())
    const series = (evidence: Evidence[], shared: boolean) => {
      const project = prepareHistoricalProjection(evidence, { carryForward: true })
      const hashes = rowHashes(evidence)
      return closes.map((close) => shared
        ? reusePoint(cutoffKey('p1', { carryForward: true }, evidence, hashes, close), () => seriesState(project(close)))
        : seriesState(project(close)))
    }
    const variants: Array<[string, Evidence[]]> = [
      ['first request', portfolio(at(9, 10))],
      ['later request (coverage through its own cutoff)', portfolio(at(9, 11))],
      ['backfilled mark', portfolio(at(9, 11), (rows) => [...rows, { ...rows.find((row) => row.type === 'mark')!, id: 'a:backfill', price: '0.9', timestamp: at(2, 1) }])],
      // The same id observed twice at different prices forces the canonical replay from the later time on.
      ['duplicate observation after some closes', portfolio(at(9, 11), (rows) => [...rows, { ...rows.find((row) => row.id === 'a:mark:2')!, price: '0.31', timestamp: at(6, 7) }])],
      ['settlement', portfolio(at(9, 11), (rows) => [...rows, { ...rows.find((row) => row.id === 'a:buy')!, id: 'a:settle', type: 'settlement' as const, price: '1', timestamp: at(7) }])],
    ]
    for (const [, evidence] of variants) expect(series(evidence, true)).toEqual(series(evidence, false))
    expect(replayMemoStats().hits).toBeGreaterThan(0)
    expect(replayMemoStats().points).toBeGreaterThan(0)
  })

  it('follows FX and financial evidence changes in consolidated reporting (FX is applied after the reused replay)', () => {
    const opened = '2026-01-01T00:00:00.000Z'
    const through = '2026-01-03T00:00:00.000Z'
    const evidence = (deposit: string): Evidence[] => ['USD', 'USDC'].flatMap((asset) => [
      { type: 'opening_cash' as const, amount: '100', timestamp: opened },
      { type: 'opening_inventory' as const, amount: null, timestamp: opened },
      { type: 'history_complete' as const, amount: null, timestamp: opened, coveredThrough: through },
      ...(asset === 'USDC' ? [{ type: 'deposit' as const, amount: deposit, timestamp: '2026-01-02T00:00:00.000Z' }] : []),
    ].map((row, index) => ({ batchId: asset, row: index, observation: { venue: asset, account: asset, asset, id: asset + index,
      instrument: null, price: null, quantity: null, sequence: null, feeAsset: asset, fee: '0', ...row } })))
    const rates = (later: string) => [{ at: opened, rate: '1' }, { at: '2026-01-02T12:00:00.000Z', rate: later }].map(({ at, rate }) => ({
      revision: at + rate, source: 'fixture', methodology: 'stablecoin_market_reference', base: 'USDC', quote: 'USD',
      rate, observedAt: new Date(at), retrievedAt: new Date('2026-11-26T00:00:00Z'),
    }))
    const run = (rows: Evidence[], fx: ReturnType<typeof rates>, shared: boolean) => consolidatePerformance(rows, fx, ['USD', 'USDC'], 'USD',
      opened, through, 'retrospective', false, undefined, {}, undefined, undefined, shared ? { scope: 'p1' } : undefined)
    const first = run(evidence('20'), rates('0.8'), true)
    expect(first).toEqual(run(evidence('20'), rates('0.8'), false))
    // A corrected FX reference: the shared replay is reused, the result follows the new rate.
    const corrected = run(evidence('20'), rates('0.9'), true)
    expect(corrected).toEqual(run(evidence('20'), rates('0.9'), false))
    expect(corrected.ending?.completeValue).not.toBe(first.ending?.completeValue)
    // A changed financial record (a different deposit amount) replays the affected prefixes.
    const changed = run(evidence('30'), rates('0.9'), true)
    expect(changed).toEqual(run(evidence('30'), rates('0.9'), false))
    expect(changed.ending?.completeValue).not.toBe(corrected.ending?.completeValue)
    expect(replayMemoStats().hits).toBeGreaterThan(0)
  })

  it('is bounded: the least recently used projections are evicted', () => {
    const { maxEntries } = replayMemoStats()
    for (let index = 0; index < maxEntries + 25; index++) storeProjection('k' + index, { cash: [], holdings: [] })
    expect(replayMemoStats()).toMatchObject({ entries: maxEntries, evictions: 25 })
  })
})
