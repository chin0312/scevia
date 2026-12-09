import { describe, expect, it } from 'vitest'
import { emptyInput, readPayoffs, type Baseline, type Evaluation, type Payoffs, type Range } from '../../data/live/scenarios'
import { draftOf, mergePayoffs } from './labMulti'
import { largestEventLoss, metrics } from './labModel'

const payoffs = (over: Partial<Payoffs> = {}): Payoffs => ({ status: 'available', markets: [], events: [], exclusions: [], constraints: [], ...over })
const range = (worst: string | null, best: string | null, p: Payoffs | null = payoffs()): Range => ({ authority: 'reviewed_rules', coverage: 'complete_selected_model', worst, best, status: 'exact', payoutWorst: null, payoutBest: null, payoffs: p })
const evaluation = (over: Partial<Evaluation> = {}): Evaluation => ({
  status: 'calculated', asset: 'USD', baselineAsOf: '2026-12-01T00:00:00Z', availability: {},
  bridge: { startingValue: '100', addedCapital: '50', withdrawnCapital: '0', executionEffect: '-1', fees: '-2', remarkEffect: '0', endingValue: '147', normalizedChange: '-0.02' },
  funding: [{ bucket: 'a', startingCash: '60', purchases: '30', grossSales: '0', fees: '2', endingCash: '78', shortfall: '0' }],
  operations: [{ bucket: 'a', instrument: 'new', delta: '100', notional: '30', feeAmount: '2', feeStatus: 'estimated', realized: '0' }],
  positions: [
    { bucket: 'a', instrument: 'held', initialQuantity: '80', initialValue: '40', initialBasis: '35', quantity: '80', mark: '0.5', value: '40', basis: '35', unrealized: '5' },
    { bucket: 'a', instrument: 'new', initialQuantity: '0', initialValue: '0', initialBasis: '0', quantity: '100', mark: '0.29', value: '29', basis: '32', unrealized: '-3' },
  ],
  settlement: { before: range('60', '140'), verified: range('78', '258', payoffs({ events: [{ id: 'e1', markets: ['m1'], basis: '35', worstPnl: '-35', bestPnl: '45' }, { id: 'e2', markets: ['m2'], basis: '32', worstPnl: '-32', bestPnl: '68' }] })), conditional: range(null, null) },
  additionalCapitalRequired: '0', knownAdditionalCapitalRequired: '0', ...over,
})

describe('Scenario Lab figures from one backend evaluation', () => {
  it('measures the start with added capital, so added capital is never a gain', () => {
    const M = metrics(evaluation(), (i) => (i === 'held' ? 'e1' : 'e2'))
    expect(M.B).toMatchObject({ total: 150, cash: 110, positionsValue: 40, committed: 35, events: 1, worst: 110, best: 190 })
    expect(M.A).toMatchObject({ total: 147, cash: 78, positionsValue: 69, committed: 67, events: 2, worst: 78, best: 258, largestEventLoss: -32 - 3 })
    expect(M).toMatchObject({ budget: 150, added: 50, fees: 2, realized: 0, shortfall: 0, normalized: -0.02 })
  })

  it('keeps a missing amount unavailable instead of zero', () => {
    const ev = evaluation({ positions: [{ bucket: 'a', instrument: 'held', initialQuantity: '80', initialValue: null, initialBasis: '35', quantity: '80', mark: null, value: null, basis: '35', unrealized: null }] })
    const M = metrics(ev, (i) => i)
    expect(M.A.positionsValue).toBeNull()
    expect(M.B.positionsValue).toBeNull()
    expect(metrics(evaluation({ bridge: { ...evaluation().bridge, addedCapital: null } }), (i) => i).B.total).toBeNull()
  })

  it('reports the worst single event only when every event is known', () => {
    expect(largestEventLoss(payoffs({ events: [{ id: 'x', markets: [], basis: null, worstPnl: null, bestPnl: null }] }))).toBeNull()
    expect(largestEventLoss(payoffs({ status: 'partial' }))).toBeNull()
    expect(largestEventLoss(payoffs())).toBe(0)
    expect(largestEventLoss(null)).toBeNull()
  })
})

describe('payoffs across settlement assets', () => {
  it('reads the backend payoffs and converts amounts at each asset’s rate', () => {
    const p = readPayoffs({ status: 'available', markets: [{ id: 'm', event: 'e', yes: 'y', no: 'n', basis: '10', outcomes: [{ winner: 'yes', payout: '20', pnl: '10', feasible: true }, { winner: 'no', payout: '0', pnl: '-10', feasible: false }] }],
      events: [{ id: 'e', markets: ['m'], basis: '10', worstPnl: '-10', bestPnl: '10' }], exclusions: [{ left: 'm', right: 'k', combinations: [['yes', 'yes'], ['bad', 'no']] }], constraints: [] })!
    expect(p.exclusions[0].combinations).toEqual([['yes', 'yes']])
    const merged = mergePayoffs([{ payoffs: p, rate: '2' }, { payoffs: null, rate: '1' }])!
    expect(merged.status).toBe('partial')
    expect(merged.markets[0].outcomes[0]).toMatchObject({ payout: '40', pnl: '20', feasible: true })
    expect(merged.events[0]).toMatchObject({ worstPnl: '-20', bestPnl: '20' })
    expect(mergePayoffs([{ payoffs: p, rate: null }])!.events[0].worstPnl).toBeNull()
  })
})

describe('reopening a saved scenario as an editable draft', () => {
  const b: Baseline = { token: 't', asOf: '2026-12-01T00:00:00Z', asset: 'USD', source: { mode: 'scratch', asset: 'USD', asOf: '2026-12-01T00:00:00Z', buckets: [], catalog: [] },
    buckets: [{ id: 'a', venue: 'kalshi', account: 'a', cash: '100', pending: '0', inventoryComplete: true }],
    holdings: [{ bucket: 'a', instrument: 'held', quantity: '80', basis: '35', mark: '0.5', quantityKnown: true }], instruments: [], rules: [] }
  it('shows each saved operation as the row that produces it', () => {
    const input = { ...emptyInput(), funding: [{ bucket: 'a', added: '25' }], outcomes: [{ group: 'g', winner: 'no' as const }], operations: [
      { bucket: 'a', instrument: 'held', kind: 'sell' as const, amount: '30', price: '0.5', fee: { mode: 'rate' as const, value: '0.01' } },
      { bucket: 'a', instrument: 'new', kind: 'buy' as const, amount: '10', price: '0.2', fee: { mode: 'rate' as const, value: '0.01' } }] }
    const d = draftOf([{ asset: 'USD', input, baseline: b }])
    if (typeof d === 'string') throw new Error(d)
    expect(d.changes).toEqual([{ key: 'USD~a|held', bucket: 'USD~a', instrument: 'held', target: '50', price: '0.5' }, { key: '+|new', bucket: 'USD~a', instrument: 'new', target: '10', price: '0.2' }])
    expect(d).toMatchObject({ mode: 'Shares', fee: { mode: 'rate', value: '1' }, funding: { 'USD~a': '25' }, outcomes: { g: 'no' }, added: [{ id: 'new', asset: 'USD' }] })
  })
  it('refuses what one row per position can’t show, instead of changing it', () => {
    const mixed = { ...emptyInput(), operations: [
      { bucket: 'a', instrument: 'held', kind: 'exit' as const, price: '0.5', fee: { mode: 'excluded' as const } },
      { bucket: 'a', instrument: 'new', kind: 'buy_notional' as const, amount: '10', price: '0.2', fee: { mode: 'excluded' as const } }] }
    expect(typeof draftOf([{ asset: 'USD', input: mixed, baseline: b }])).toBe('string')
  })
})
