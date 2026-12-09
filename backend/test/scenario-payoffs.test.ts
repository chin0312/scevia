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
