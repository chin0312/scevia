import { describe, expect, it } from 'vitest'
import { emptyInput, readPayoffs, type Baseline, type Evaluation, type Payoffs, type Range } from '../../data/live/scenarios'
import { draftOf, mergeEvaluation } from './labMulti'
import { largestEventLoss, metrics, compareBases, compareGap, onBasis } from './labModel'

const payoffs = (over: Partial<Payoffs> = {}): Payoffs => ({ status: 'available', gaps: [], markets: [], events: [], exclusions: [], constraints: [], ...over })
type Ev = Payoffs['events'][number]
const ev = (o: Partial<Ev> & { id: string }): Ev => ({ markets: [], basis: null, coverage: 'complete', gaps: [], unsupported: [], worstPayout: null, bestPayout: null, worstPnl: null, bestPnl: null, ...o })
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
  settlement: { before: range('60', '140'), verified: range('78', '258', payoffs({ events: [ev({ id: 'e1', markets: ['m1'], basis: '35', worstPnl: '-35', bestPnl: '45' }), ev({ id: 'e2', markets: ['m2'], basis: '32', worstPnl: '-32', bestPnl: '68' })] })), conditional: range(null, null) },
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
    expect(largestEventLoss(payoffs({ events: [ev({ id: 'x' })] }))).toBeNull()
    expect(largestEventLoss(payoffs({ status: 'partial' }))).toBeNull()
    expect(largestEventLoss(payoffs())).toBe(0)
    expect(largestEventLoss(null)).toBeNull()
  })
})

describe('payoffs across settlement assets', () => {
  it('withholds the range of an event that isn’t completely covered', () => {
    const p = readPayoffs({ status: 'partial', gaps: ['missing_fx_reference'], markets: [{ id: 'm', event: 'e', yes: 'y', no: 'n', basis: '10', coverage: 'complete', outcomes: [{ winner: 'yes', payout: '20', pnl: '10', feasible: true }, { winner: 'no', payout: '0', pnl: '-10', feasible: null }] }],
      events: [{ id: 'e', markets: ['m'], basis: '10', coverage: 'partial', gaps: ['missing_fx_reference'], unsupported: ['u'], worstPayout: '0', bestPayout: '20', worstPnl: '-10', bestPnl: '10' }],
      exclusions: [{ left: 'm', right: 'k', combinations: [['yes', 'yes'], ['bad', 'no']] }], constraints: [] })!
    expect(p.exclusions[0].combinations).toEqual([['yes', 'yes']])
    expect(p.events[0]).toMatchObject({ coverage: 'partial', unsupported: ['u'], worstPnl: null, bestPnl: null })
    expect(p.markets[0].outcomes[1].feasible).toBeNull()
    expect(largestEventLoss(p)).toBeNull()
  })
  it('uses the backend’s consolidated payoffs, never per-asset lists stitched together', () => {
    const one = readPayoffs({ status: 'available', gaps: [], markets: [], events: [{ id: 'nba', markets: ['K', 'P'], basis: '75', coverage: 'complete', gaps: [], unsupported: [], worstPayout: '50', bestPayout: '100', worstPnl: '-25', bestPnl: '25' }], exclusions: [], constraints: [] })
    const e = evaluation()
    const merged = mergeEvaluation({ currency: 'USD', startingValue: '100', endingValue: '147', investmentGain: '-3', fees: '-2', rates: [{ asset: 'USD', rate: '1', availability: null }],
      components: [e, { ...e, asset: 'USDC' }], jointSettlement: 'exact', digest: null, joint: null, payoffs: { before: one, verified: one, conditional: null } })
    expect(merged.settlement.verified.payoffs!.events).toHaveLength(1)
    expect(largestEventLoss(merged.settlement.verified.payoffs)).toBe(-25)
    expect(merged.settlement.conditional.payoffs).toBeNull()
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
  it('reopens amount-sized purchases with fees excluded exactly as saved', () => {
    const input = { ...emptyInput(), operations: [
      { bucket: 'a', instrument: 'n1', kind: 'buy_notional' as const, amount: '100', price: '0.25', fee: { mode: 'excluded' as const } },
      { bucket: 'a', instrument: 'n2', kind: 'buy_notional' as const, amount: '100', price: '0.5', fee: { mode: 'excluded' as const } }] }
    const d = draftOf([{ asset: 'USD', input, baseline: b }])
    if (typeof d === 'string') throw new Error(d)
    expect(d).toMatchObject({ mode: 'Amount', fee: { mode: 'excluded' } })
    expect(d.changes.map((c) => [c.instrument, c.target, c.price])).toEqual([['n1', '100', '0.25'], ['n2', '100', '0.5']])
  })
  it('refuses what one row per position can’t show, instead of changing it', () => {
    const mixed = { ...emptyInput(), operations: [
      { bucket: 'a', instrument: 'held', kind: 'exit' as const, price: '0.5', fee: { mode: 'excluded' as const } },
      { bucket: 'a', instrument: 'new', kind: 'buy_notional' as const, amount: '10', price: '0.2', fee: { mode: 'excluded' as const } }] }
    expect(typeof draftOf([{ asset: 'USD', input: mixed, baseline: b }])).toBe('string')
  })
})

describe('comparison funding and evidence', () => {
  it('keeps unknown cash separate from a fully funded evaluation', () => {
    const base = evaluation()
    const M = metrics(evaluation({ additionalCapitalRequired: null,
      funding: [{ ...base.funding[0]!, startingCash: null, endingCash: null, shortfall: null }] }), (i) => i)
    expect(M.shortfall).toBeNull()
    expect(compareGap(M)).toBe('cash_unconfirmed')
    expect(compareGap(metrics(base, (i) => i))).toBeNull()
  })

  it('does not reconstruct a withheld return or offer shared absolute values across cutoffs or currencies', () => {
    const base = evaluation()
    const M = metrics(evaluation({ bridge: { ...base.bridge, normalizedChange: null } }), (i) => i)
    const usd = { M, currency: 'USD', start: 'first cutoff' }
    expect(compareBases([usd, { ...usd, start: 'different cutoff' }])).toEqual(['Change from start'])
    expect(compareBases([usd, { ...usd, currency: 'GBP' }])).toEqual([])
    expect(onBasis(147, M, '% of own start')).toBeNull()
  })
})

it('withholds totals and concentration when inventory quantity is missing', () => {
  const base = evaluation()
  const partial = evaluation({ positions: [{ ...base.positions[0]!, quantity: null }, base.positions[1]!] })
  const result = metrics(partial, (id) => id)
  expect(result.A).toMatchObject({ total: null, positionsValue: null, events: null, committed: null, worst: null, best: null })
  expect(compareGap(result)).toBe('unvalued')
  expect(metrics(evaluation({ positions: [{ ...base.positions[0]!, quantity: '0' }] }), (id) => id).A.events).toBe(0)
})
