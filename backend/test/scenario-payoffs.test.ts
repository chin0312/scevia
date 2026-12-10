import { describe, expect, it } from 'vitest'
import { evaluate, methodology, type ScenarioBaseline, type ScenarioInput } from '../src/scenarios/engine.js'

const empty: ScenarioInput = { operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] }
// Two markets of one event that can't both resolve YES, and an unconstrained third market on another event.
const baseline = (): ScenarioBaseline => ({
  methodology, asset: 'USD', mode: 'scratch', asOf: '2026-01-01T00:00:00.000Z',
  buckets: [{ id: 'a', venue: 'fixture', account: 'a', cash: '1000', pending: '0' }],
  instruments: [
    { id: 'a-yes', mark: '0.5', event: 'fed' }, { id: 'a-no', mark: '0.5', event: 'fed' },
    { id: 'b-yes', mark: '0.3', event: 'fed' }, { id: 'b-no', mark: '0.7', event: 'fed' },
    { id: 'c-yes', mark: '0.4', event: 'btc' }, { id: 'c-no', mark: '0.6', event: 'btc' },
  ],
  holdings: [],
  rules: [{ id: 'A', yes: 'a-yes', no: 'a-no' }, { id: 'B', yes: 'b-yes', no: 'b-no' }, { id: 'C', yes: 'c-yes', no: 'c-no' }],
  constraints: [{ left: 'A', right: 'B', kind: 'exclusive' }], revisions: {},
})
const buy = (instrument: string, amount: string, price: string) => ({ bucket: 'a', instrument, kind: 'buy' as const, amount, price, fee: { mode: 'excluded' as const } })

describe('scenario settlement payoffs', () => {
  it('reports each market’s payoff and each event’s feasible range from the reviewed constraints', () => {
    const result = evaluate(baseline(), { ...empty, operations: [buy('a-yes', '100', '0.5'), buy('b-yes', '100', '0.3'), buy('c-no', '50', '0.6')] })
    const payoffs = result.settlement.verified.payoffs
    expect(payoffs.status).toBe('available')
    expect(payoffs.markets.find((m) => m.id === 'A')).toMatchObject({ event: 'fed', basis: '50',
      outcomes: [{ winner: 'yes', payout: '100', pnl: '50', feasible: true }, { winner: 'no', payout: '0', pnl: '-50', feasible: true }] })
    // Both YES is excluded, so the event pays at most 100 and at least 0 (neither wins), never 200.
    expect(payoffs.events.find((e) => e.id === 'fed')).toMatchObject({ markets: ['A', 'B'], basis: '80', worstPayout: '0', bestPayout: '100', worstPnl: '-80', bestPnl: '20' })
    expect(payoffs.events.find((e) => e.id === 'btc')).toMatchObject({ basis: '30', worstPnl: '-30', bestPnl: '20' })
    expect(payoffs.exclusions).toEqual([{ left: 'A', right: 'B', combinations: [['yes', 'yes']] }])
    expect(payoffs.constraints).toEqual([{ left: 'A', right: 'B', kind: 'exclusive' }])
    // The start held nothing: no markets to report.
    expect(result.settlement.before.payoffs).toMatchObject({ status: 'available', markets: [] })
  })

  it('applies outcome assumptions only to the conditional view', () => {
    const result = evaluate(baseline(), { ...empty, operations: [buy('a-yes', '100', '0.5'), buy('b-yes', '100', '0.3')], outcomes: [{ group: 'A', winner: 'yes' }] })
    expect(result.settlement.verified.payoffs.markets.find((m) => m.id === 'B')!.outcomes[0]).toMatchObject({ winner: 'yes', feasible: true })
    expect(result.settlement.conditional.payoffs.markets.find((m) => m.id === 'B')!.outcomes[0]).toMatchObject({ winner: 'yes', feasible: false })
  })

  it('leaves feasibility unavailable when a constraint connects to a market without a reviewed rule', () => {
    const b = baseline()
    b.missingRules = ['M']
    b.constraints = [...b.constraints, { left: 'C', right: 'M', kind: 'equivalent' }]
    const payoffs = evaluate(b, { ...empty, operations: [buy('c-yes', '10', '0.4'), buy('a-yes', '10', '0.5')] }).settlement.verified.payoffs
    expect(payoffs.status).toBe('partial')
    expect(payoffs.markets.find((m) => m.id === 'C')!.outcomes.map((o) => o.feasible)).toEqual([null, null])
    expect(payoffs.events.find((e) => e.id === 'btc')).toMatchObject({ worstPnl: null, bestPnl: null })
    expect(payoffs.markets.find((m) => m.id === 'A')!.outcomes.map((o) => o.feasible)).toEqual([true, true])
  })
})

// ---- Aggregation across accounts and buckets, and coverage ----
import { Decimal } from 'decimal.js'
import { JOINT, type JointSettlementInput } from '../src/scenarios/engine.js'
import { aggregateHoldings, consolidatedPayoffs, type PayoffPart } from '../src/scenarios/payoffs.js'

const accounts = (): ScenarioBaseline => ({
  ...baseline(), mode: 'actual',
  buckets: [
    { id: 'a', venue: 'fixture', account: 'acct-1', cash: '100', pending: '0', inventoryComplete: true },
    { id: 'b', venue: 'fixture', account: 'acct-2', cash: '100', pending: '0', inventoryComplete: true },
    { id: 'c', venue: 'fixture', account: 'acct-2', cash: '50', pending: '0', inventoryComplete: true },
  ],
  instruments: [...baseline().instruments, { id: 'x-yes', mark: '0.2', event: 'fed' }],
  holdings: [
    { bucket: 'a', instrument: 'a-yes', quantity: '100', basis: '40', mark: '0.5' },
    { bucket: 'b', instrument: 'a-yes', quantity: '50', basis: '30', mark: '0.5' },
    { bucket: 'c', instrument: 'a-yes', quantity: '10', basis: '6', mark: '0.5' },
    { bucket: 'b', instrument: 'a-no', quantity: '20', basis: '10', mark: '0.5' },
  ],
})
const market = (p: { markets: Array<{ id: string }> }, id: string) => (p.markets as Array<{ id: string } & Record<string, unknown>>).find((m) => m.id === id)!
const sell = (bucket: string, instrument: string, amount: string) => ({ bucket, instrument, kind: 'sell' as const, amount, price: '0.5', fee: { mode: 'excluded' as const } })

describe('payoffs aggregate every account and funding bucket', () => {
  it('adds quantities and bases of one instrument held in several accounts and buckets, with YES and NO held', () => {
    const p = evaluate(accounts(), empty).settlement.before.payoffs
    expect(market(p, 'A')).toMatchObject({ basis: '86', coverage: 'complete',
      outcomes: [{ winner: 'yes', payout: '160', pnl: '74', feasible: true }, { winner: 'no', payout: '20', pnl: '-66', feasible: true }] })
    // B is linked by the exclusive constraint but not held; the event's range is joint: A no & B no pays 20.
    expect(p.events.find((e) => e.id === 'fed')).toMatchObject({ coverage: 'complete', basis: '86', worstPayout: '20', bestPayout: '160', worstPnl: '-66', bestPnl: '74' })
    expect(p.status).toBe('available')
  })

  it('makes the total unknown when one contributing account has no basis, never a partial sum', () => {
    const b = accounts(); b.holdings[1] = { ...b.holdings[1]!, basis: null }
    const p = evaluate(b, empty).settlement.before.payoffs
    expect(market(p, 'A')).toMatchObject({ basis: null, coverage: 'partial', outcomes: [{ payout: '160', pnl: null }, { payout: '20', pnl: null }] })
    expect(p.events.find((e) => e.id === 'fed')).toMatchObject({ coverage: 'partial', gaps: ['unknown_basis'], worstPnl: null, bestPnl: null })
    expect(p.status).toBe('partial')
  })

  it('makes payouts unknown when one account’s quantity is unknown', () => {
    const b = accounts(); b.holdings[2] = { ...b.holdings[2]!, quantity: '0', quantityKnown: false }
    const p = evaluate(b, empty).settlement.before.payoffs
    expect(market(p, 'A')).toMatchObject({ coverage: 'partial', outcomes: [{ winner: 'yes', payout: null, pnl: null }, { winner: 'no', payout: '20' }] })
    expect(p.events.find((e) => e.id === 'fed')).toMatchObject({ coverage: 'partial', worstPayout: null, bestPayout: null })
  })

  it('follows partial and complete exits in every bucket', () => {
    const r = evaluate(accounts(), { ...empty, operations: [sell('a', 'a-yes', '30'), { bucket: 'b', instrument: 'a-yes', kind: 'exit', price: '0.5', fee: { mode: 'excluded' } }] })
    // a: 70 shares, basis 28; b: exited; c: 10 shares, basis 6; NO 20, basis 10.
    expect(market(r.settlement.verified.payoffs, 'A')).toMatchObject({ basis: '44', outcomes: [{ payout: '80', pnl: '36' }, { payout: '20', pnl: '-24' }] })
    const all = evaluate(accounts(), { ...empty, operations: ['a', 'b', 'c'].map((bucket) => ({ bucket, instrument: 'a-yes', kind: 'exit' as const, price: '0.5', fee: { mode: 'excluded' as const } })) })
    expect(market(all.settlement.verified.payoffs, 'A')).toMatchObject({ basis: '10', outcomes: [{ payout: '0', pnl: '-10' }, { payout: '20', pnl: '10' }] })
  })

  it('reconciles market, event and portfolio settlement payouts', () => {
    const b = accounts(); b.holdings.push({ bucket: 'c', instrument: 'c-no', quantity: '40', basis: '20', mark: '0.6' })
    const v = evaluate(b, empty).settlement.before
    const events = v.payoffs.events
    // Independent components: the portfolio's worst/best payout is the sum of each event's.
    const sum = (k: 'worstPayout' | 'bestPayout') => events.reduce((s, e) => s.plus(e[k]!), new Decimal(0)).toFixed()
    expect(v.result).toMatchObject({ status: 'exact', worst: { payout: sum('worstPayout') }, best: { payout: sum('bestPayout') } })
    // A single-market event's range is its market's payouts.
    const btc = events.find((e) => e.id === 'btc')!, c = market(v.payoffs, 'C') as unknown as { outcomes: Array<{ payout: string }> }
    expect([btc.worstPayout, btc.bestPayout]).toEqual(['0', '40'])
    expect(c.outcomes.map((o) => o.payout)).toEqual(['0', '40'])
  })

  it('treats holdings without a reviewed market, and an incomplete inventory, as gaps', () => {
    const b = accounts(); b.holdings.push({ bucket: 'a', instrument: 'x-yes', quantity: '5', basis: '1', mark: '0.2' })
    const p = evaluate(b, empty).settlement.before.payoffs
    expect(p.events.find((e) => e.id === 'fed')).toMatchObject({ coverage: 'partial', unsupported: ['x-yes'], gaps: ['unsupported_holding'], worstPayout: null, basis: null })
    const inc = accounts(); inc.buckets[2] = { ...inc.buckets[2]!, inventoryComplete: false }
    const q = evaluate(inc, empty).settlement.before.payoffs
    expect(q.status).toBe('partial')
    expect(q.events.every((e) => e.coverage !== 'complete' && e.gaps.includes('inventory_incomplete'))).toBe(true)
  })

  it('aggregates exactly with decimals', () => {
    const t = aggregateHoldings([{ instrument: 'i', quantity: new Decimal('0.1'), basis: new Decimal('0.07') }, { instrument: 'i', quantity: new Decimal('0.2'), basis: new Decimal('0.03') }])
    expect([t.get('i')!.quantity!.toFixed(), t.get('i')!.basis!.toFixed()]).toEqual(['0.3', '0.1'])
  })
})

// ---- One canonical event across settlement assets ----
const venueBaseline = (asset: string, holdings: ScenarioBaseline['holdings'], kind: 'equivalent' | 'exclusive' | 'implies' | null, missing = false): ScenarioBaseline => ({
  methodology, asset, mode: 'actual', asOf: '2026-01-01T00:00:00.000Z',
  buckets: [{ id: asset, venue: asset === 'USD' ? 'kalshi' : 'polymarket', account: asset, cash: '0', pending: '0', inventoryComplete: true }],
  instruments: [{ id: 'k-yes', mark: '0.6', event: 'nba' }, { id: 'k-no', mark: '0.4', event: 'nba' }, { id: 'p-yes', mark: '0.6', event: 'nba' }, { id: 'p-no', mark: '0.4', event: 'nba' }],
  holdings,
  rules: [{ id: 'K', yes: 'k-yes', no: 'k-no' }, { id: 'P', yes: 'p-yes', no: 'p-no' }],
  constraints: [...(kind ? [{ left: 'K', right: 'P', kind }] : []), ...(missing ? [{ left: 'P', right: 'M', kind: 'equivalent' as const }] : [])],
  ...(missing ? { missingRules: ['M'] } : {}), revisions: {},
})
const partsFor = (kind: 'equivalent' | 'exclusive' | 'implies' | null, usdcRate: string | null = '0.5', missing = false): PayoffPart[] => [
  ['USD', '1', [{ bucket: 'USD', instrument: 'k-yes', quantity: '100', basis: '60', mark: '0.6' }]] as const,
  ['USDC', usdcRate, [{ bucket: 'USDC', instrument: 'p-no', quantity: '100', basis: '30', mark: '0.4' }]] as const,
].map(([asset, rate, holdings]) => {
  const joint = (evaluate(venueBaseline(asset, [...holdings], kind, missing), empty).settlement.verified as unknown as Record<symbol, JointSettlementInput>)[JOINT]!
  return { asset, rate, groups: joint.groups, constraints: joint.constraints, missing: joint.missing, graphLimit: joint.graphLimit, ...(joint.payoff ? { payoff: joint.payoff } : {}) }
})

describe('consolidated event payoffs across settlement assets', () => {
  it('gives one canonical event held in USD and USDC one joint range in the reporting currency', () => {
    // Equivalent: both YES or both NO. YES: Kalshi YES pays 100. NO: Polymarket NO pays 100 USDC = 50.
    const p = consolidatedPayoffs(partsFor('equivalent'))
    expect(p.events).toEqual([expect.objectContaining({ id: 'nba', markets: ['K', 'P'], coverage: 'complete', basis: '75', worstPayout: '50', bestPayout: '100', worstPnl: '-25', bestPnl: '25' })])
    // Opposing positions on two venues keep their own identities.
    expect(p.markets.map((m) => [m.id, m.yes, m.no])).toEqual([['K', 'k-yes', 'k-no'], ['P', 'p-yes', 'p-no']])
    expect(p.exclusions).toEqual([{ left: 'K', right: 'P', combinations: [['yes', 'no'], ['no', 'yes']] }])
  })

  it('applies exclusive and implication relationships across venues, never summing independent worst cases', () => {
    expect(consolidatedPayoffs(partsFor('exclusive')).events[0]).toMatchObject({ worstPayout: '0', bestPayout: '150' })
    expect(consolidatedPayoffs(partsFor('implies')).events[0]).toMatchObject({ worstPayout: '0', bestPayout: '100' })
    expect(consolidatedPayoffs(partsFor(null)).events[0]).toMatchObject({ worstPayout: '0', bestPayout: '150', coverage: 'complete' })
  })

  it('marks an event partial when an asset has no conversion evidence, without assuming parity', () => {
    const p = consolidatedPayoffs(partsFor('equivalent', null))
    expect(p.status).toBe('partial')
    expect(p.events[0]).toMatchObject({ coverage: 'partial', gaps: ['missing_fx_reference'], unsupported: ['p-no'], worstPayout: null, bestPayout: null, basis: null })
    expect(p.markets.map((m) => m.id)).not.toContain('P')
  })

  it('leaves an event unavailable when a reviewed relationship is missing', () => {
    const p = consolidatedPayoffs(partsFor('equivalent', '0.5', true))
    expect(p.events[0]).toMatchObject({ coverage: 'partial', worstPnl: null })
    expect(p.events[0]!.gaps).toContain('connected_rule_unavailable')
    expect(p.markets.find((m) => m.id === 'K')!.outcomes.map((o) => o.feasible)).toEqual([null, null])
  })

  it('reports the worst single event from consolidated ranges', () => {
    const p = consolidatedPayoffs(partsFor('equivalent'))
    const worst = Math.min(...p.events.map((e) => Number(e.worstPnl)))
    expect(worst).toBe(-25)
  })
})
