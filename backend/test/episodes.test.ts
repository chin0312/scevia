import { describe, expect, it } from 'vitest'
import { Decimal } from 'decimal.js'
import { replayAccounting } from '../src/accounting/ledger.js'
import type { Evidence, FinancialObservation } from '../src/accounting/model.js'
import { dailyRealized, episodeStatistics, executionActivity, executionAmount, positionEpisodes } from '../src/analytics/episodes.js'

const at = (day: number, hour: number) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`
type Row = Partial<FinancialObservation> & { id: string; timestamp: string; type: FinancialObservation['type'] }
const observation = (row: Row): FinancialObservation => ({ venue: 'kalshi', account: 'acct-1', sequence: null, instrument: null, asset: 'USD',
  quantity: null, price: null, amount: null, fee: null, feeAsset: null, ...row })
let sequence = 0
/** Provider evidence (a synchronized account) unless `source` says otherwise. */
const ev = (row: Row, source: 'provider' | 'manual' | 'import' | 'demo' = 'provider'): Evidence => {
  sequence++
  const value = observation(row)
  if (source === 'provider') return { providerAccountId: value.account, sourceRecordId: 'src-' + sequence, payloadSha256: 'sha-' + sequence, observation: value }
  return { batchId: 'batch', row: sequence, observation: value, ...(source === 'manual' ? { acquisition: 'manual' as const, authority: 'user_accepted' as const } : source === 'demo' ? { acquisition: 'demo' as const } : {}) }
}
const buy = (id: string, time: string, instrument: string, quantity: string, price: string, fee: string | null = '0', extra: Partial<Row> = {}) =>
  ({ id, timestamp: time, type: 'buy' as const, instrument, quantity, price, fee, ...extra })
const sell = (id: string, time: string, instrument: string, quantity: string, price: string, fee: string | null = '0', extra: Partial<Row> = {}) =>
  ({ id, timestamp: time, type: 'sell' as const, instrument, quantity, price, fee, ...extra })
const run = (rows: Evidence[], asOf = at(30, 23)) => {
  const state = replayAccounting(rows, asOf)
  return { state, episodes: positionEpisodes(state, rows) }
}
const stats = (episodes: ReturnType<typeof positionEpisodes>) => episodeStatistics(episodes.filter((row) => row.status === 'closed')
  .map((episode) => ({ episode, net: episode.netRealized, gross: episode.grossRealized, cost: episode.feeInclusiveAcquisitionCost, fees: episode.fees })))

describe('position episodes', () => {
  it('derives profitable, losing and breakeven episodes and their statistics from ledger postings', () => {
    const rows = [
      ev(buy('a1', at(2, 1), 'A', '100', '0.40', '1')), ev(sell('a2', at(2, 3), 'A', '100', '0.60', '1')),
      ev(buy('b1', at(3, 1), 'B', '50', '0.5', '0.5')), ev(sell('b2', at(4, 1), 'B', '50', '0.3', '0.5')),
      ev(buy('c1', at(5, 1), 'C', '10', '0.5')), ev(sell('c2', at(5, 2), 'C', '10', '0.5')),
    ]
    const { episodes } = run(rows)
    expect(episodes.map((row) => [row.instrument, row.status, row.netRealized, row.grossRealized, row.feeInclusiveAcquisitionCost, row.fees, row.eligibility]))
      .toEqual([['A', 'closed', '18', '20', '41', '2', 'eligible'], ['B', 'closed', '-11', '-10', '25.5', '1', 'eligible'], ['C', 'closed', '0', '0', '5', '0', 'eligible']])
    expect(episodes[0]).toMatchObject({ durationMs: String(2 * 3_600_000), closing: 'exit', exitProceeds: '60', grossAcquisitionCost: '40', amountEvidence: ['execution_derived'] })
    expect(new Decimal(episodes[0]!.returnOnCost!).toFixed(6)).toBe(new Decimal(18).div(41).toFixed(6))
    const summary = stats(episodes)
    expect(summary).toMatchObject({ closed: 3, eligible: 3, profitable: 1, losing: 1, breakeven: 1, netRealized: '7', sumOfGains: '18', sumOfLosses: '11',
      averageGain: '18', averageLoss: '-11', largestGain: '18', largestLoss: '-11', profitFactorReason: null,
      gross: { realized: '10' }, fees: { total: '3', unknown: 0 } })
    expect(new Decimal(summary.winRate!).toFixed(6)).toBe('0.333333')
    expect(new Decimal(summary.profitFactor!).toFixed(6)).toBe(new Decimal(18).div(11).toFixed(6))
    expect(new Decimal(summary.expectancy!).toFixed(6)).toBe(new Decimal(7).div(3).toFixed(6))
    expect(new Decimal(summary.returnOnCost.value!).toFixed(9)).toBe(new Decimal(7).div('71.5').toFixed(9))
    expect(summary.holding).toMatchObject({ measured: 3, medianMs: String(2 * 3_600_000) })
  })

  it('keeps partial entries and exits in one episode and starts a new one on reopening', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '100', '0.4')), ev(buy('2', at(2, 2), 'A', '100', '0.6')), ev(sell('3', at(2, 3), 'A', '50', '0.7')),
      ev(sell('4', at(2, 4), 'A', '150', '0.4')), ev(buy('5', at(3, 1), 'A', '10', '0.2'))]
    const { episodes } = run(rows)
    expect(episodes).toHaveLength(2)
    expect(episodes[0]).toMatchObject({ status: 'closed', entries: 2, exits: 2, acquiredQuantity: '200', releasedQuantity: '200', netRealized: '-5',
      grossAcquisitionCost: '100', exitProceeds: '95', closedAt: at(2, 4) })
    expect(episodes[1]).toMatchObject({ status: 'open', eligibility: 'open', quantity: '10', openedAt: at(3, 1), closedAt: null, netRealized: '0' })
    expect(episodes[0]!.id).not.toBe(episodes[1]!.id)
    expect(stats(episodes)).toMatchObject({ closed: 1, losing: 1, profitFactor: '0', profitFactorReason: null, averageGain: null })
  })

  it('reconciles closed episodes with the ledger’s realized postings', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '100', '0.4', '1')), ev(sell('2', at(2, 3), 'A', '40', '0.7', '0.5')), ev(sell('3', at(3, 1), 'A', '60', '0.2', '0.5')),
      ev(buy('4', at(4, 1), 'A', '10', '0.3')), ev(sell('5', at(4, 2), 'A', '10', '0.5')), ev(buy('6', at(5, 1), 'B', '20', '0.5', '0.2')), ev(sell('7', at(6, 1), 'B', '20', '0.9', '0.2'))]
    const { state, episodes } = run(rows)
    const ledger = state.ledger.reduce((total, leg) => total.plus(leg.realized ?? 0), new Decimal(0))
    const closed = episodes.filter((row) => row.status === 'closed').reduce((total, row) => total.plus(row.netRealized!), new Decimal(0))
    expect(episodes.filter((row) => row.status === 'closed')).toHaveLength(3)
    expect(closed.toFixed()).toBe(ledger.toFixed())
  })

  it('never combines accounts holding the same instrument', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.5')), ev(sell('2', at(2, 2), 'A', '10', '0.6')),
      ev({ ...buy('1', at(2, 1), 'A', '10', '0.5'), account: 'acct-2' }), ev({ ...sell('2', at(2, 3), 'A', '10', '0.4'), account: 'acct-2' })]
    const { episodes } = run(rows)
    expect(episodes.map((row) => [row.account, row.netRealized])).toEqual([['acct-1', '1'], ['acct-2', '-1']])
  })

  it('separates the end of exposure from payout: pending entitlement, redemption and a losing settlement', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '100', '0.3')), ev({ id: 's', timestamp: at(3, 1), type: 'settlement', instrument: 'A', quantity: '100', price: '1' }),
      ev(buy('3', at(2, 1), 'B', '40', '0.25')), ev({ id: 'l', timestamp: at(3, 2), type: 'settlement', instrument: 'B', quantity: '40', price: '0' })]
    const pending = run(rows, at(3, 12))
    expect(pending.episodes.map((row) => [row.instrument, row.closing, row.netRealized, row.settlement.status, row.settlement.pending]))
      .toEqual([['A', 'settlement', '70', 'pending_payout', '100'], ['B', 'settlement', '-10', 'no_payout', '0']])
    const paid = run([...rows, ev({ id: 'r', timestamp: at(4, 1), type: 'redemption', instrument: 'A', quantity: '100', amount: '100', entitlementId: 's' })])
    expect(paid.episodes[0]).toMatchObject({ netRealized: '70', settlement: { status: 'paid', paid: '100', pending: '0', paidAt: at(4, 1), resolvedAt: at(3, 1) } })
    // Settlement is recognized once, when the entitlement is posted; the redemption adds no result.
    const days = dailyRealized(paid.state, { from: at(1, 0), through: at(30, 23) })
    expect(days.map((row) => [row.day, row.assets[0]!.netRealized, row.assets[0]!.status])).toEqual([
      ['2026-11-02', null, 'executions_without_realization'], ['2026-11-03', '60', 'complete']])
  })

  it('withholds results with unknown acquisition cost, unknown fees, a declared opening or conflicting evidence', () => {
    const rows = [
      ev(buy('1', at(2, 1), 'A', '10', '0.5', null)), ev(sell('2', at(2, 2), 'A', '10', '0.6')),
      ev(buy('3', at(2, 1), 'B', '10', '0.5')), ev(sell('4', at(2, 2), 'B', '10', '0.6', null)),
      ev({ id: 'o', timestamp: at(2, 1), type: 'opening_position', instrument: 'C', quantity: '100', amount: '40' }, 'import'), ev(sell('6', at(2, 5), 'C', '100', '0.5')),
      ev(buy('7', at(2, 1), 'D', '10', '0.5')), ev(sell('8', at(2, 2), 'D', '20', '0.6')), ev(sell('9', at(2, 3), 'D', '10', '0.6')),
    ]
    const { episodes } = run(rows)
    const by = Object.fromEntries(episodes.map((row) => [row.instrument, row]))
    expect(by.A).toMatchObject({ eligibility: 'acquisition_cost_unavailable', netRealized: null, grossRealized: '1', fees: null })
    expect(by.B).toMatchObject({ eligibility: 'fee_unavailable', netRealized: null, grossRealized: '1' })
    expect(by.C).toMatchObject({ eligibility: 'eligible', opening: 'declared_opening', netRealized: '10', durationMs: null, grossAcquisitionCost: null })
    expect(by.D).toMatchObject({ eligibility: 'unresolved_evidence', netRealized: null })
    const summary = stats(episodes)
    expect(summary).toMatchObject({ closed: 4, eligible: 1, netRealized: '10', holding: { measured: 0, unmeasured: 1 },
      excluded: [{ reason: 'acquisition_cost_unavailable', count: 1 }, { reason: 'fee_unavailable', count: 1 }, { reason: 'unresolved_evidence', count: 1 }] })
  })

  it('counts a complete loss and keeps an all-gain population without a profit factor', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.5')), ev(sell('2', at(2, 2), 'A', '10', '0')), ev(buy('3', at(2, 1), 'B', '10', '0.5')), ev(sell('4', at(2, 2), 'B', '10', '0.9'))]
    const { episodes } = run(rows)
    expect(episodes.map((row) => [row.netRealized, row.returnOnCost])).toEqual([['-5', '-1'], ['4', '0.8']])
    expect(stats(episodes.slice(1))).toMatchObject({ profitFactor: null, profitFactorReason: 'no_losing_episodes', winRate: '1' })
  })

  it('books complete-set conversions as conversions, not fills, and withholds per-leg results', () => {
    const split = { id: 'split', timestamp: at(2, 1), type: 'split' as const, instrument: 'Y', quantity: '10', amount: '10', completeSet: { counterInstrument: 'N', primaryBasisFraction: '0.6' } }
    const merge = { id: 'merge', timestamp: at(2, 3), type: 'merge' as const, instrument: 'Y', quantity: '10', amount: '10', completeSet: { counterInstrument: 'N', primaryBasisFraction: '0.6' } }
    const rows = [ev(split), ev(merge)]
    const { state, episodes } = run(rows)
    expect(episodes.map((row) => [row.instrument, row.opening, row.closing, row.eligibility])).toEqual([
      ['Y', 'complete_set_conversion', 'complete_set_conversion', 'complete_set_conversion'], ['N', 'complete_set_conversion', 'complete_set_conversion', 'complete_set_conversion']])
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0) })).toMatchObject([{ executions: 0, completeSetConversions: 2, volume: { total: '0', completeness: 'no_executions' } }])
    expect(dailyRealized(state, { from: at(1, 0), through: at(30, 0) })).toMatchObject([{ day: '2026-11-02', assets: [{ postings: 1, netRealized: '0' }] }])
  })
})

describe('execution activity', () => {
  it('classifies amount evidence and never counts unposted, duplicate or non-execution events', () => {
    const duplicate = observation(buy('dup', at(2, 2), 'A', '10', '0.5'))
    const rows: Evidence[] = [
      ev(buy('v', at(2, 1), 'A', '10', '0.5', '0', { verifiedNotional: '5.02' })),
      { providerAccountId: 'acct-1', sourceRecordId: 'x1', payloadSha256: 'h1', observation: duplicate },
      { providerAccountId: 'acct-1', sourceRecordId: 'x2', payloadSha256: 'h2', observation: duplicate },
      ev(buy('m', at(2, 3), 'B', '4', '0.25', '0'), 'manual'),
      ev(buy('d', at(2, 4), 'C', '4', '0.25', null, { declaredNotional: '1.1' }), 'import'),
      ev(sell('x', at(2, 5), 'A', '25', '0.5')),
      ev({ id: 'dep', timestamp: at(2, 6), type: 'deposit', amount: '100' }, 'import'),
      ev(sell('s', at(2, 7), 'A', '5', '0.8', '0.1')),
    ]
    const { state } = run(rows)
    const [activity] = executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0) })
    expect(activity).toMatchObject({ asset: 'USD', executions: 5, buys: 4, sells: 1, excludedUnposted: 1, distinctInstruments: 3,
      volume: { buy: '12.12', sell: '4', total: '16.12', completeness: 'complete', qualification: 'recorded' },
      fees: { knownExecutionFees: '0.1', executionsWithUnknownFee: 1 },
      amountEvidence: [{ evidence: 'provider_reported', executions: 1, volume: '5.02' }, { evidence: 'execution_derived', executions: 2, volume: '9' }, { evidence: 'user_declared', executions: 2, volume: '2.1' }] })
    // Two identical observations of one provider execution are one economic event.
    expect(state.events.filter((row) => row.economicId.includes('dup'))).toHaveLength(1)
  })

  it('labels hypothetical Sample executions, invalid prices and buy-only periods', () => {
    expect(executionAmount({ type: 'buy', quantity: '10', price: '0.4', authority: 'user_declared' }, 'demo')).toEqual({ evidence: 'hypothetical', notional: '4', reason: null })
    expect(executionAmount({ type: 'buy', quantity: '10', price: '1.5', authority: 'provider_evidence' }, 'provider')).toEqual({ evidence: 'unavailable', notional: null, reason: 'execution_price_outside_contract_range' })
    expect(executionAmount({ type: 'buy', quantity: '10', price: null, authority: 'provider_evidence' }, 'provider')).toMatchObject({ evidence: 'unavailable', reason: 'execution_price_unavailable' })
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.4'), 'demo'), ev(buy('2', at(3, 1), 'B', '10', '0.2'), 'demo')]
    const { state } = run(rows)
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0) })).toMatchObject([{ buys: 2, sells: 0, activeDays: 2,
      volume: { total: '6', qualification: 'hypothetical' }, amountEvidence: [{ evidence: 'hypothetical', executions: 2, volume: '6' }] }])
    expect(executionActivity(state, rows, { from: at(2, 12), asOf: at(30, 0) })).toMatchObject([{ buys: 1, volume: { total: '2' } }])
  })

  it('keeps settlement assets apart and qualifies reporting-currency volume when a reference is missing', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.5')), ev({ ...buy('2', at(2, 1), 'P', '10', '0.4'), venue: 'polymarket', asset: 'USDC' })]
    const { state } = run(rows)
    const translate = (asset: string, _at: string, amount: string | null) => asset === 'USD' && amount !== null ? new Decimal(amount).mul('0.9').toFixed() : null
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), translate }).map((row) => [row.asset, row.volume.total, row.reporting])).toEqual([
      ['USD', '5', { buy: '4.5', sell: '0', total: '4.5', missingReference: 0, completeness: 'complete' }],
      ['USDC', '4', { buy: '0', sell: '0', total: '0', missingReference: 1, completeness: 'known_subtotal' }]])
  })
})

describe('daily realized results', () => {
  it('assigns postings to UTC days and reconciles with the ledger', () => {
    const rows = [ev(buy('1', at(1, 1), 'A', '100', '0.4')),
      ev(sell('2', '2026-11-02T23:59:59.999Z', 'A', '50', '0.5', '0.25')), ev(sell('3', '2026-11-03T00:00:00.000Z', 'A', '50', '0.3', null)),
      ev(buy('4', at(3, 2), 'B', '10', '0.5')), ev({ id: 'f', timestamp: at(3, 4), type: 'fee', amount: '0.5' }, 'import'),
      ev(sell('5', at(4, 1), 'B', '10', '0.5'))]
    const { state } = run(rows)
    const days = dailyRealized(state, { from: '2026-11-01T00:00:00.000Z', through: '2026-11-30T23:59:59.999Z' })
    expect(days.map((row) => [row.day, row.assets[0]!.status, row.assets[0]!.netRealized, row.assets[0]!.unknownPostings, row.assets[0]!.executions])).toEqual([
      ['2026-11-01', 'executions_without_realization', null, 0, 1],
      ['2026-11-02', 'complete', '4.75', 0, 1],
      ['2026-11-03', 'incomplete', '-0.5', 1, 2],
      ['2026-11-04', 'complete', '0', 0, 1]])
    const posted = state.ledger.filter((leg) => leg.realized !== null).reduce((total, leg) => total.plus(leg.realized!), new Decimal(0))
    const daily = days.flatMap((row) => row.assets).reduce((total, row) => total.plus(row.netRealized ?? 0), new Decimal(0))
    expect(daily.toFixed()).toBe(posted.toFixed())
  })

  it('translates each posting at its own time and withholds a day without a reference', () => {
    const rows = [ev(buy('1', at(1, 1), 'A', '10', '0.4')), ev(sell('2', at(2, 1), 'A', '10', '0.6')), ev(buy('3', at(2, 2), 'B', '10', '0.4')), ev(sell('4', at(3, 1), 'B', '10', '0.6'))]
    const { state } = run(rows)
    const translate = (_asset: string, time: string, amount: string | null) => time.startsWith('2026-11-02') && amount !== null ? new Decimal(amount).mul(2).toFixed() : null
    expect(dailyRealized(state, { from: at(1, 0), through: at(30, 0), translate }).flatMap((row) => row.assets.map((asset) => asset.reporting))).toEqual([
      null, { netRealized: '4', missingReference: 0 }, { netRealized: null, missingReference: 1 }])
  })
})
