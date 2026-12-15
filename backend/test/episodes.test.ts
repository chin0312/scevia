import { describe, expect, it } from 'vitest'
import { Decimal } from 'decimal.js'
import { replayAccounting } from '../src/accounting/ledger.js'
import type { Evidence, FinancialObservation } from '../src/accounting/model.js'
import { cumulativeTradingRealized, directionalEpisodeStatistics, tradingUnrealized, dailyRealized, mondayUtc, episodeMembership, episodeStatistics, executionActivity, executionAmount, executionDates, positionEpisodes, realizedDayStatistics, realizedPostings, realizedTotal, tradingNetCalendar, sourceRecordKey } from '../src/analytics/episodes.js'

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
  // Most fixtures model known opening inventory. Incomplete initial history is exercised separately.
  const scopes = new Map(rows.map(({ observation: row }) => [JSON.stringify([row.venue, row.account, row.asset]), row]))
  const opening = [...scopes.values()].map(({ venue, account, asset }) =>
    ev({ venue, account, asset, id: 'inventory', timestamp: at(1, 0), type: 'opening_inventory' }, 'manual'))
  const state = replayAccounting([...opening, ...rows], asOf)
  return { state, episodes: positionEpisodes(state, rows, () => true) }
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
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), unit: () => true })).toMatchObject([{ executions: 0, completeSetConversions: 2, volume: { total: null, completeness: 'no_executions' } }])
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
    const [activity] = executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), unit: () => true })
    expect(activity).toMatchObject({ asset: 'USD', executions: 5, buys: 4, sells: 1, excludedUnposted: 1, distinctInstruments: 3,
      volume: { buy: '12.12', sell: '4', total: '16.12', completeness: 'complete', qualification: 'recorded' },
      fees: { knownExecutionFees: '0.1', executionsWithUnknownFee: 1 },
      amountEvidence: [{ evidence: 'provider_reported', executions: 1, volume: '5.02' }, { evidence: 'execution_derived', executions: 2, volume: '9' }, { evidence: 'user_declared', executions: 2, volume: '2.1' }] })
    // Two identical observations of one provider execution are one economic event.
    expect(state.events.filter((row) => row.economicId.includes('dup'))).toHaveLength(1)
  })

  it('labels hypothetical Sample executions, invalid prices and buy-only periods', () => {
    expect(executionAmount({ type: 'buy', quantity: '10', price: '0.4', authority: 'user_declared' }, 'demo', true)).toEqual({ evidence: 'hypothetical', notional: '4', reason: null })
    expect(executionAmount({ type: 'buy', quantity: '10', price: '1.5', authority: 'provider_evidence' }, 'provider')).toEqual({ evidence: 'unavailable', notional: null, reason: 'execution_price_outside_contract_range' })
    expect(executionAmount({ type: 'buy', quantity: '10', price: null, authority: 'provider_evidence' }, 'provider')).toMatchObject({ evidence: 'unavailable', reason: 'execution_price_unavailable' })
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.4'), 'demo'), ev(buy('2', at(3, 1), 'B', '10', '0.2'), 'demo')]
    const { state } = run(rows)
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), unit: () => true })).toMatchObject([{ buys: 2, sells: 0, activeDays: 2,
      volume: { total: '6', qualification: 'hypothetical' }, amountEvidence: [{ evidence: 'hypothetical', executions: 2, volume: '6' }] }])
    expect(executionActivity(state, rows, { from: at(2, 12), asOf: at(30, 0), unit: () => true })).toMatchObject([{ buys: 1, volume: { total: '2' } }])
  })

  it('keeps settlement assets apart and qualifies reporting-currency volume when a reference is missing', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.5')), ev({ ...buy('2', at(2, 1), 'P', '10', '0.4'), venue: 'polymarket', asset: 'USDC' })]
    const { state } = run(rows)
    const translate = (asset: string, _at: string, amount: string | null) => asset === 'USD' && amount !== null ? new Decimal(amount).mul('0.9').toFixed() : null
    expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), translate, unit: () => true })).toMatchObject([
      { asset: 'USD', volume: { total: '5' }, reporting: { buy: '4.5', sell: '0', total: '4.5', missingReference: 0, completeness: 'complete' } },
      { asset: 'USDC', volume: { total: '4' }, reporting: { buy: null, sell: '0', total: null, missingReference: 1, completeness: 'no_measured_amounts' } },
    ])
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
      ['2026-11-03', 'incomplete', null, 1, 2],
      ['2026-11-04', 'complete', '0', 0, 1]])
    const posted = state.ledger.filter((leg) => leg.realized !== null).reduce((total, leg) => total.plus(leg.realized!), new Decimal(0))
    expect(days[2]!.assets[0]!.knownSubtotal).toBe('-0.5')
    const daily = days.flatMap((row) => row.assets).reduce((total, row) => total.plus(row.knownSubtotal ?? 0), new Decimal(0))
    expect(daily.toFixed()).toBe(posted.toFixed())
  })

  it('translates each posting at its own time and withholds a day without a reference', () => {
    const rows = [ev(buy('1', at(1, 1), 'A', '10', '0.4')), ev(sell('2', at(2, 1), 'A', '10', '0.6')), ev(buy('3', at(2, 2), 'B', '10', '0.4')), ev(sell('4', at(3, 1), 'B', '10', '0.6'))]
    const { state } = run(rows)
    const translate = (_asset: string, time: string, amount: string | null) => time.startsWith('2026-11-02') && amount !== null ? new Decimal(amount).mul(2).toFixed() : null
    expect(dailyRealized(state, { from: at(1, 0), through: at(30, 0), translate, unit: () => true }).flatMap((row) => row.assets.map((asset) => asset.reporting))).toMatchObject([
      { netRealized: null, completeness: 'no_realization' }, { netRealized: '4', missingReference: 0 }, { netRealized: null, missingReference: 1 }])
  })
})

describe('episode membership', () => {
  /** Record keys of an episode, from the ledger's own event sources. */
  const recordsOf = (rows: Evidence[], asOf = at(30, 23)) => {
    const state = replayAccounting(rows, asOf)
    const episodes = positionEpisodes(state, rows)
    const { byRecord } = episodeMembership(state, episodes)
    const ids = new Map(rows.map((item) => [sourceRecordKey(item), item.observation.id]))
    return { episodes, of: (episode: { id: string }) => [...byRecord.entries()].filter(([, list]) => list.includes(episode.id)).map(([key]) => ids.get(key)).sort() }
  }
  it('keeps a partial exit and the final close in one episode, and a later episode apart', () => {
    const rows = [ev(buy('b1', at(2, 1), 'A', '100', '0.3')), ev(sell('s1', at(3, 1), 'A', '50', '0.5')), ev(sell('s2', at(4, 1), 'A', '50', '0.7')),
      ev(buy('b2', at(5, 1), 'A', '10', '0.4')), ev(sell('s3', at(6, 1), 'A', '10', '0.6'))]
    const { episodes, of } = recordsOf(rows)
    expect(episodes).toHaveLength(2)
    expect(of(episodes[0]!)).toEqual(['b1', 's1', 's2'])
    expect(of(episodes[1]!)).toEqual(['b2', 's3'])
  })
  it('separates a close and a reopening at the same timestamp', () => {
    const rows = [ev(buy('a-buy', at(2, 1), 'A', '10', '0.3')), ev(sell('b-close', at(3, 1), 'A', '10', '0.5', '0', { sequence: 1 })),
      ev(buy('c-reopen', at(3, 1), 'A', '5', '0.4', '0', { sequence: 2 })), ev(sell('d-exit', at(4, 1), 'A', '5', '0.6'))]
    const { episodes, of } = recordsOf(rows)
    expect(episodes.map((row) => [row.openedAt, row.closedAt])).toEqual([[at(2, 1), at(3, 1)], [at(3, 1), at(4, 1)]])
    expect(of(episodes[0]!)).toEqual(['a-buy', 'b-close'])
    expect(of(episodes[1]!)).toEqual(['c-reopen', 'd-exit'])
  })
  it('keeps a redemption with the settled episode after the next episode has begun', () => {
    const rows = [ev(buy('b1', at(2, 1), 'A', '10', '0.4')),
      ev({ id: 'set', timestamp: at(3, 1), type: 'settlement', instrument: 'A', quantity: '10', price: '1' }),
      ev(buy('b2', at(4, 1), 'A', '5', '0.5')),
      ev({ id: 'red', timestamp: at(5, 1), type: 'redemption', instrument: 'A', quantity: '10', amount: '10', entitlementId: 'set' })]
    const { episodes, of } = recordsOf(rows)
    expect(episodes).toHaveLength(2)
    expect(of(episodes[0]!)).toEqual(['b1', 'red', 'set'])
    expect(of(episodes[1]!)).toEqual(['b2'])
    expect(episodes[0]!.settlement).toMatchObject({ status: 'paid', paid: '10' })
  })
  it('keeps a late settlement correction with the settled episode and posts it on its own day', () => {
    const rows = [ev(buy('b1', at(2, 1), 'A', '10', '0.4')),
      ev({ id: 'set', timestamp: at(3, 1), type: 'settlement', instrument: 'A', quantity: '10', price: '0' }),
      ev(buy('b2', at(4, 1), 'A', '5', '0.5')),
      ev({ id: 'fix', timestamp: at(5, 1), type: 'paper_resolution_review', instrument: 'A', amount: '10', relatedEventId: 'set',
        paperResolutionReview: { conflictRevision: 'c', corroboratingRevision: 'r', note: 'n', correctedRate: '1', previousRate: '0' } })]
    const { episodes, of } = recordsOf(rows)
    expect(episodes).toHaveLength(2)
    expect(of(episodes[0]!)).toEqual(['b1', 'fix', 'set'])
    expect(of(episodes[1]!)).toEqual(['b2'])
    expect(episodes[0]!.netRealized).toBe('6')
    const days = dailyRealized(replayAccounting(rows, at(30, 23)), { from: at(1, 0), through: at(30, 0) })
    expect(days.map((row) => [row.day, row.assets[0]!.netRealized])).toEqual([['2026-11-02', null], ['2026-11-03', '-4'], ['2026-11-04', null], ['2026-11-05', '10']])
  })
  it('never combines accounts or settlement assets with identical timestamps', () => {
    const rows = [ev(buy('x1', at(2, 1), 'A', '10', '0.4')), ev({ ...buy('y1', at(2, 1), 'A', '10', '0.4'), account: 'acct-2' }),
      ev({ ...buy('z1', at(2, 1), 'A', '10', '0.4'), asset: 'USDC', venue: 'polymarket' }),
      ev(sell('x2', at(3, 1), 'A', '10', '0.5')), ev({ ...sell('y2', at(3, 1), 'A', '10', '0.5'), account: 'acct-2' }), ev({ ...sell('z2', at(3, 1), 'A', '10', '0.5'), asset: 'USDC', venue: 'polymarket' })]
    const { episodes, of } = recordsOf(rows)
    expect(episodes.map((row) => [row.account, row.asset, of(row)])).toEqual([
      ['acct-1', 'USD', ['x1', 'x2']], ['acct-2', 'USD', ['y1', 'y2']], ['acct-1', 'USDC', ['z1', 'z2']]])
  })
  it('assigns a complete-set conversion to the episode of each instrument it moves', () => {
    const split = { id: 'split', timestamp: at(2, 1), type: 'split' as const, instrument: 'Y', quantity: '10', amount: '10', completeSet: { counterInstrument: 'N', primaryBasisFraction: '0.6' } }
    const { episodes, of } = recordsOf([ev(split), ev(sell('sy', at(3, 1), 'Y', '10', '0.7')), ev(sell('sn', at(3, 2), 'N', '10', '0.2'))])
    expect(episodes.map((row) => [row.instrument, of(row)])).toEqual([['Y', ['split', 'sy']], ['N', ['sn', 'split']]])
  })
  it('attaches a separately recorded execution fee to its execution', () => {
    const rows = [ev(buy('b1', at(2, 1), 'A', '10', '0.4', null)), ev({ id: 'fee1', timestamp: at(2, 2), type: 'fee', amount: '0.1', relatedEventId: 'b1', feeTiming: 'execution_evidence' }),
      ev(sell('s1', at(3, 1), 'A', '10', '0.5'))]
    const { episodes, of } = recordsOf(rows)
    expect(of(episodes[0]!)).toEqual(['b1', 'fee1', 's1'])
    expect(episodes[0]).toMatchObject({ acquisitionFees: '0.1', netRealized: '0.9' })
  })
})

describe('populations', () => {
  it('counts active trading days as the union of dates across settlement assets', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', '0.4')), ev({ ...buy('2', at(2, 5), 'P', '10', '0.4'), venue: 'polymarket', asset: 'USDC' }),
      ev(buy('3', at(3, 1), 'A', '10', '0.4')), ev({ ...buy('4', at(4, 1), 'P', '10', '0.4'), venue: 'polymarket', asset: 'USDC' })]
    const { state } = run(rows)
    const activity = executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), unit: () => true })
    expect(activity.map((row) => row.activeDays)).toEqual([2, 2])
    expect(executionDates(state, { from: at(1, 0), asOf: at(30, 0) })).toEqual(['2026-11-02', '2026-11-03', '2026-11-04'])
  })
  it('reports no measured volume, never zero, when every amount is unknown or the contract unit is unverified', () => {
    const rows = [ev(buy('1', at(2, 1), 'A', '10', null)), ev(buy('2', at(2, 2), 'B', '10', '0.4'))]
    const { state } = run(rows)
    const activity = executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), unit: (row) => row.instrument === 'A' })
    expect(activity[0]!.volume).toMatchObject({ total: null, buy: null, completeness: 'no_measured_amounts', unavailableExecutions: 2 })
    expect(executionAmount({ type: 'buy', quantity: '10', price: '0.4', authority: 'provider_evidence' }, 'provider', false))
      .toEqual({ evidence: 'unavailable', notional: null, reason: 'contract_unit_unverified' })
    // A genuine zero: a measured execution at price 0.
    const zero = [ev(buy('z', at(2, 1), 'A', '10', '0'))]
    expect(executionActivity(run(zero).state, zero, { from: at(1, 0), asOf: at(30, 0), unit: () => true })[0]!.volume).toMatchObject({ total: '0', completeness: 'complete' })
  })
  it('reconciles gross, fees and net over one aligned population', () => {
    const rows = [ev(buy('a1', at(2, 1), 'A', '100', '0.40', '1')), ev(sell('a2', at(2, 3), 'A', '100', '0.60', '1')),
      ev(buy('b1', at(3, 1), 'B', '50', '0.5', '0.5')), ev(sell('b2', at(4, 1), 'B', '50', '0.3', null))]
    const summary = stats(run(rows).episodes)
    expect(summary.eligible).toBe(1)
    // B's gross is known but its net isn't: the broader gross coverage includes it, the aligned population doesn't.
    expect(summary.gross).toMatchObject({ episodes: 2, realized: '10' })
    expect(summary.aligned).toMatchObject({ episodes: 1, grossRealized: '20', fees: '2', netRealized: '18' })
    expect(new Decimal(summary.aligned.grossRealized!).minus(summary.aligned.fees!).toFixed()).toBe(summary.aligned.netRealized)
  })
})

describe('day-level results', () => {
  it('shows each partial exit on its own day, not the episode result', () => {
    const rows = [ev(buy('b', at(2, 1), 'A', '100', '0.3')), ev(sell('s1', at(3, 1), 'A', '50', '0.5')), ev(sell('s2', at(4, 1), 'A', '50', '0.7'))]
    const { state, episodes } = run(rows)
    expect(episodes[0]!.netRealized).toBe('30')
    const days = dailyRealized(state, { from: at(1, 0), through: at(30, 0) })
    expect(days.map((row) => [row.day, row.assets[0]!.netRealized])).toEqual([['2026-11-02', null], ['2026-11-03', '10'], ['2026-11-04', '20']])
    expect(realizedPostings(state, { from: '2026-11-03T00:00:00.000Z', through: '2026-11-03T23:59:59.999Z' }).map((row) => [row.kind, row.event.id, row.realized])).toEqual([['trading', 's1', '10']])
  })
  it('recognizes a settlement once and a redemption never; a correction and standalone fees post on their own day', () => {
    const rows = [ev(buy('b', at(2, 1), 'A', '10', '0.4')), ev({ id: 'set', timestamp: at(3, 1), type: 'settlement', instrument: 'A', quantity: '10', price: '1' }),
      ev({ id: 'red', timestamp: at(4, 1), type: 'redemption', instrument: 'A', quantity: '10', amount: '10', entitlementId: 'set' }),
      ev({ id: 'f', timestamp: at(4, 2), type: 'fee', amount: '0.2' }, 'import'), ev({ id: 'r', timestamp: at(5, 1), type: 'rebate', amount: '0.05' }, 'import')]
    const { state } = run(rows)
    const days = dailyRealized(state, { from: at(1, 0), through: at(30, 0) })
    expect(days.map((row) => [row.day, row.assets[0]!.status, row.assets[0]!.netRealized, row.assets[0]!.settlement, row.assets[0]!.other])).toEqual([
      ['2026-11-02', 'executions_without_realization', null, '0', '0'], ['2026-11-03', 'complete', '6', '6', '0'],
      ['2026-11-04', 'complete', '-0.2', '0', '-0.2'], ['2026-11-05', 'complete', '0.05', '0', '0.05']])
    const ledger = state.ledger.reduce((total, leg) => total.plus(leg.realized ?? 0), new Decimal(0))
    expect(days.flatMap((row) => row.assets).reduce((total, row) => total.plus(row.netRealized ?? 0), new Decimal(0)).toFixed()).toBe(ledger.toFixed())
  })
  it('computes the day win rate over complete realized days only, break-even included', () => {
    const result = realizedDayStatistics([
      { day: '2026-11-02', value: '5', state: 'complete' }, { day: '2026-11-03', value: '-2', state: 'complete' }, { day: '2026-11-04', value: '0', state: 'complete' },
      { day: '2026-11-05', value: null, state: 'incomplete' }, { day: '2026-11-06', value: null, state: 'executions_without_realization' }],
    ['2026-11-02', '2026-11-03', '2026-11-06'], '2026-11-01T00:00:00.000Z', '2026-11-11T00:00:00.000Z')
    expect(result).toMatchObject({ realizedDays: 3, incompleteDays: 1, executionOnlyDays: 1, profitableDays: 1, losingDays: 1, breakevenDays: 1,
      averageProfitableDay: '5', averageLosingDay: '-2', bestDay: { day: '2026-11-02', value: '5' }, worstDay: { day: '2026-11-03', value: '-2' }, activeTradingDays: 3, calendarDays: 11 })
    expect(new Decimal(result.dayWinRate!).toFixed(4)).toBe('0.3333')
    expect(new Decimal(result.tradingFrequency!).toFixed(4)).toBe('0.2727')
  })
})


it('qualifies an incomplete Actual lifecycle only after a recorded opening inventory and a verified flat boundary', () => {
  const rows = [
    ev(buy('observed', at(2, 1), 'A', '10', '0.4')),
    ev(sell('local-zero', at(2, 2), 'A', '10', '0.6')),
    ev({ id: 'known', timestamp: at(3, 1), type: 'opening_position', instrument: 'B', quantity: '10', amount: '4' }, 'manual'),
    ev(sell('verified-close', at(3, 2), 'B', '10', '0.6')),
    ev(buy('reopen', at(4, 1), 'B', '10', '0.4')),
    ev(sell('close', at(4, 2), 'B', '10', '0.6')),
  ]
  const state = replayAccounting(rows, at(30, 23))
  const episodes = positionEpisodes(state, rows, () => true)
  expect(episodes).toMatchObject([
    { openingBoundary: 'first_observed', eligibility: 'opening_boundary_unverified', netRealized: '2', durationMs: null, returnOnCost: null },
    { openingBoundary: 'declared_inventory', eligibility: 'eligible', netRealized: '2', durationMs: null },
    { openingBoundary: 'verified_flat', eligibility: 'eligible', netRealized: '2', durationMs: '3600000' },
  ])
  expect(stats(episodes)).toMatchObject({ closed: 3, eligible: 2, netRealized: '4', excluded: [{ reason: 'opening_boundary_unverified', count: 1 }] })
})

it('qualifies each side independently in native and reporting currency', () => {
  const rows = [
    ev(buy('buy', at(2, 1), 'A', '10', '0.4', null, { verifiedNotional: '4' })),
    ev(sell('sell', at(2, 2), 'A', '5', '0.6', null)),
    ev(sell('sell2', at(2, 3), 'A', '5', '0.6', '0.1', { feeAsset: 'USDC', verifiedNotional: '3' })),
  ]
  const { state } = run(rows)
  const translate = (_asset: string, time: string, amount: string | null) => time === at(2, 1) ? amount : null
  const [activity] = executionActivity(state, rows, { from: at(1, 0), asOf: at(30, 0), translate })
  expect(activity).toMatchObject({
    buys: 1, sells: 2,
    volume: { buy: '4', sell: '3', total: '7', sides: { buy: { completeness: 'complete' }, sell: { completeness: 'known_subtotal', unavailableExecutions: 1 } } },
    reporting: { buy: '4', sell: null, missingReference: 1, sides: { sell: { completeness: 'no_measured_amounts' } } },
    fees: { knownExecutionFees: null, executionsWithUnknownFee: 2, executionsWithCrossAssetFee: 1 },
  })
  expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(2, 2) })[0]?.volume).toMatchObject({ buy: '4', sell: null })
  expect(executionActivity(state, rows, { from: at(1, 0), asOf: at(2, 1) })[0]?.volume).toMatchObject({ buy: '4', sell: '0', sides: { sell: { completeness: 'no_executions' } } })
})

it.each([
  [at(7, 23), at(8, 1), 2, '2026-11-07', '2026-11-08'],
  [at(8, 0), at(9, 0), 2, '2026-11-08', '2026-11-09'],
  [at(8, 0), at(8, 1), 1, '2026-11-08', '2026-11-08'],
  ['2026-11-07T23:59:59.999Z', '2026-11-08T23:59:59.999Z', 1, null, null],
])('uses included UTC dates for (%s, %s]', (from, asOf, calendarDays, partialOpeningDay, partialClosingDay) => {
  const rows = [ev(buy('outside', from, 'X', '10', '0.4')), ev(buy('first', new Date(Date.parse(from) + 1).toISOString(), 'A', '10', '0.4')),
    ev(buy('last', asOf, 'B', '10', '0.4', '0', { asset: 'USDC' }))]
  const dates = executionDates(replayAccounting(rows, asOf), { from, asOf })
  expect(realizedDayStatistics([], dates, from, asOf)).toMatchObject({
    activeTradingDays: calendarDays, calendarDays, tradingFrequency: '1', partialOpeningDay, partialClosingDay,
  })
})

it('keeps empty, all-missing, partial and complete-zero realized results distinct', () => {
  expect(realizedTotal([])).toMatchObject({ knownSubtotal: null, netRealized: null, completeness: 'no_realization' })
  const rows = [
    ev(buy('a', at(2, 1), 'A', '10', '0.4')),
    ev(sell('a-exit', at(3, 1), 'A', '10', '0.6', null)),
    ev(buy('b', at(2, 1), 'B', '10', '0.4', '0', { asset: 'USDC' })),
    ev(sell('b-exit', at(3, 2), 'B', '10', '0.4', '0', { asset: 'USDC' })),
  ]
  const { state } = run(rows)
  const days = dailyRealized(state, { from: at(3, 0), through: at(3, 23), translate: () => null })
  expect(days[0]).toMatchObject({ partial: true, assets: [
    { asset: 'USD', knownSubtotal: null, netRealized: null, status: 'incomplete' },
    { asset: 'USDC', knownSubtotal: '0', netRealized: '0', status: 'complete' },
  ], reporting: { knownSubtotal: null, netRealized: null, completeness: 'no_known_amounts', missing: 2 } })
  const translated = dailyRealized(state, { from: at(3, 0), through: at(3, 23), translate: (_asset, _at, amount) => amount })
  expect(translated[0]?.reporting).toMatchObject({ knownSubtotal: '0', netRealized: null, completeness: 'known_subtotal' })
})


describe('closed episode ratios and streaks', () => {
  const { episodes } = run([ev(buy('start', at(2, 1), 'A', '1', '0.4')), ev(sell('close', at(2, 2), 'A', '1', '0.6'))])
  const episode = episodes.find((row) => row.status === 'closed')!
  const series = (outcomes: (string | null)[], simultaneous: number[] = []) => outcomes.map((net, index) => ({
    episode: { ...episode, id: 'episode-' + index, account: index % 2 ? 'acct-2' : 'acct-1',
      closedAt: at(5, simultaneous.includes(index) ? 4 : index), history: 'declared_complete' as const,
      eligibility: net === null ? 'reporting_reference_missing' as const : 'eligible' as const },
    net, gross: null, cost: null, fees: null,
  }))
  it('uses unrounded positive and negative means and withholds the ratio without either side', () => {
    expect(episodeStatistics(series(['12', '9', '-3', '0'])).averageWinLossRatio).toBe('3.5')
    expect(episodeStatistics(series(['0', '-3'])).averageWinLossRatioReason).toBe('no_profitable_episodes')
    expect(episodeStatistics(series(['3', '0'])).averageWinLossRatioReason).toBe('no_losing_episodes')
  })
  it('uses closure order across accounts and reused instruments, with breaks for zero and missing FX', () => {
    const rows = series(['1', '2', null, '1', '0', '-2', '-1', '1', '-1'])
    expect(episodeStatistics([...rows].reverse()).streaks).toMatchObject({ longestWin: 2, longestLoss: 2, current: { outcome: 'loss', count: 1 } })
    expect(episodeStatistics(rows.slice(5, 7)).streaks).toMatchObject({ longestWin: 0, longestLoss: 2, current: { outcome: 'loss', count: 2 } })
    expect(episodeStatistics(rows.slice(0, 3)).streaks.current).toBeNull()
    expect(episodeStatistics(rows, false).streaks).toMatchObject({ current: null, longestWin: null, reason: 'history_incomplete' })
  })
  it('counts simultaneous same-sign closures as a batch and breaks at mixed outcomes', () => {
    const mixed = series(['1', '1', '1', '1', '-1'], [3, 4])
    expect(episodeStatistics(mixed).streaks).toMatchObject({ longestWin: 3, longestLoss: 0, current: null })
    expect(episodeStatistics(series(['1', '1', '1', '1', '1'], [3, 4])).streaks.current).toEqual({ outcome: 'win', count: 5 })
  })
})


it('assigns December and January postings to the same UTC week', () => {
  expect(['2025-12-29', '2025-12-31', '2026-01-01', '2026-01-04'].map(mondayUtc)).toEqual(Array(4).fill('2025-12-29'))
  expect(mondayUtc('2026-01-05')).toBe('2026-01-05')
})

it('reconciles signed net P&L by UTC date and period, including missing adjacent valuations', () => {
  const points = [
    { at: '2025-12-29T00:00:00.000Z', amount: '0' },
    { at: '2025-12-29T23:59:59.999Z', amount: '0.12' },
    { at: '2025-12-30T23:59:59.999Z', amount: null },
    { at: '2025-12-31T23:59:59.999Z', amount: '0.19' },
    { at: '2026-01-01T12:00:00.000Z', amount: '0.09' },
  ]
  const result = tradingNetCalendar(points)
  expect(result.day?.map((row) => row.amount)).toEqual(['0.12', null, null, '-0.1'])
  expect(result.week).toEqual([{ period: '2025-12-29', from: points[0]?.at, through: points.at(-1)?.at, amount: '0.09' }])
  expect(result.month?.map((row) => [row.period, row.amount])).toEqual([['2025-12', '0.19'], ['2026-01', '-0.1']])
  expect(result.year?.map((row) => [row.period, row.amount])).toEqual([['2025', '0.19'], ['2026', '-0.1']])
})

describe('intraday realized points', () => {
  const identity = (_asset: string, _at: string, value: string | null) => value
  const t = (day: number, hour: number, minute = 0) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`
  const trades = [
    ev(buy('a-open', t(2, 1), 'A', '100', '0.4')),
    ev(buy('b-open', t(2, 2), 'B', '100', '0.5')),
    ev(buy('c-open', t(2, 3), 'C', '100', '0.25')),
    ev(sell('a-part', t(3, 22, 15), 'A', '40', '0.6')), // partial exit before midnight: +8
    ev(sell('a-rest', t(4, 0, 45), 'A', '60', '0.6')), // full exit after midnight: +12
    ev(sell('b-one', t(4, 9), 'B', '50', '0.7')), // two postings in one hour of one day: +10, +5
    ev(sell('b-two', t(4, 9, 30), 'B', '50', '0.6')),
    ev({ id: 'c-settle', timestamp: t(4, 14), type: 'settlement', instrument: 'C', quantity: '100', price: '1' }), // +75
  ]
  const from = t(3, 18), asOf = t(4, 18)

  it('stamps each realized posting at its own time while daily points keep end-of-day stamps', () => {
    const { state } = run(trades, asOf)
    const result = cumulativeTradingRealized(state, { from, asOf, translate: identity })
    expect(result.amount).toBe('110')
    expect(result.intraday).toEqual([
      { at: from, amount: '0', missing: 0 },
      { at: t(3, 22, 15), amount: '8', missing: 0 },
      { at: t(4, 0, 45), amount: '20', missing: 0 },
      { at: t(4, 9), amount: '30', missing: 0 },
      { at: t(4, 9, 30), amount: '35', missing: 0 },
      { at: t(4, 14), amount: '110', missing: 0 },
      { at: asOf, amount: '110', missing: 0 },
    ])
    expect(result.points).toEqual([
      { at: from, amount: '0', missing: 0 },
      { at: '2026-11-03T23:59:59.999Z', amount: '8', missing: 0 },
      { at: asOf, amount: '110', missing: 0 },
    ])
    // Daily, weekly and monthly aggregation is unchanged.
    expect(result.months).toEqual([{ month: '2026-11', amount: '110' }])
  })

  it('carries an untranslatable posting as missing from its own time', () => {
    const { state } = run(trades, asOf)
    const translate = (asset: string, at: string, value: string | null) => value === '5' ? null : identity(asset, at, value)
    const result = cumulativeTradingRealized(state, { from, asOf, translate })
    expect(result).toMatchObject({ amount: '105', missing: 1 })
    expect(result.intraday.slice(3, 6)).toEqual([
      { at: t(4, 9), amount: '30', missing: 0 },
      { at: t(4, 9, 30), amount: '30', missing: 1 },
      { at: t(4, 14), amount: '105', missing: 1 },
    ])
  })

  it('has no intraday series when there is no daily series', () => {
    const { state } = run([ev(buy('only', t(2, 1), 'A', '10', '0.4'))], asOf)
    expect(cumulativeTradingRealized(state, { from, asOf, translate: identity })).toMatchObject({ points: [], intraday: [] })
  })
})

describe('trade-derived results without a cash-account history', () => {
  const trades = [
    ev(buy('a-open', at(2, 1), 'A', '100', '0.4')),
    ev(sell('a-close', at(3, 1), 'A', '100', '0.7')),
    ev(buy('b-open', at(4, 1), 'B', '100', '0.3')),
    ev(sell('b-close', at(5, 1), 'B', '100', '0.1')),
    ev(buy('c-open', at(6, 1), 'C', '100', '0.25')),
    ev({ id: 'c-refund', timestamp: at(7, 1), type: 'settlement', instrument: 'C', quantity: '100', price: '0.25' }),
    ev(buy('d-open', at(8, 1), 'D', '100', '0.5')),
  ]
  const asOf = at(8, 3)
  const from = at(1, 0)
  const identity = (_asset: string, _at: string, value: string | null) => value

  it('retains realized results with or without an open mark', () => {
    const mark = ev({ id: 'd-mark', timestamp: at(8, 2), type: 'mark', instrument: 'D', price: '0.65' })
    const marked = run([...trades, mark], asOf)
    const missing = run(trades, asOf)
    for (const { state, episodes } of [marked, missing]) {
      const result = cumulativeTradingRealized(state, { from, asOf, translate: identity })
      expect(result).toMatchObject({ amount: '10', known: 3, missing: 0 })
      expect(result.points.map((point) => point.amount)).toEqual(['0', '30', '10', '10', '10'])
      expect(directionalEpisodeStatistics(episodes.filter((row) => row.status === 'closed')))
        .toMatchObject({ eligible: 3, profitable: 1, losing: 1, breakeven: 1 })
    }
    expect(tradingUnrealized(marked.state, undefined, asOf, identity)).toBe('15')
    expect(tradingUnrealized(missing.state, undefined, asOf, identity)).toBeNull()
  })

  it('reports a flat zero only when the evidence covers the entire period without realization', () => {
    const openedAt = at(1, 0)
    const entry = ev(buy('only-entry', at(2, 1), 'A', '10', '0.4'))
    const declared = [
      ev({ id: 'opening-cash', timestamp: openedAt, type: 'opening_cash', amount: '100' }, 'manual'),
      ev({ id: 'opening-inventory', timestamp: openedAt, type: 'opening_inventory' }, 'manual'),
      ev({ id: 'history', timestamp: openedAt, type: 'history_complete', coveredThrough: asOf }, 'manual'),
    ]
    const options = { from: openedAt, asOf, translate: identity }
    for (const trades of [[], [entry]]) {
      const complete = replayAccounting([...declared, ...trades], asOf)
      expect(cumulativeTradingRealized(complete, options)).toEqual({
        amount: '0', known: 0, missing: 0, attribution: { exits: '0', grossExits: '0', exitFees: '0', otherRealized: '0' }, points: [{ at: openedAt, amount: '0', missing: 0 }, { at: asOf, amount: '0', missing: 0 }],
        intraday: [{ at: openedAt, amount: '0', missing: 0 }, { at: asOf, amount: '0', missing: 0 }], months: [],
      })
      expect(cumulativeTradingRealized(complete, { ...options, from: '2026-10-31T00:00:00.000Z' }).amount).toBeNull()
    }
    const calendar = { from: openedAt, through: asOf, translate: identity, tradingOnly: true }
    expect(dailyRealized(replayAccounting([...declared, entry], asOf), calendar)[0])
      .toMatchObject({ assets: [{ asset: 'USD', netRealized: '0' }], reporting: { netRealized: '0', postings: 0 } })
    const incomplete = replayAccounting([entry], asOf)
    expect(dailyRealized(incomplete, calendar)[0]?.reporting?.netRealized).toBeNull()
    expect(cumulativeTradingRealized(incomplete, options)).toMatchObject({ amount: null, points: [] })
  })

  it('verifies a trading zero from trading evidence alone, independent of cash history', () => {
    const openedAt = at(1, 0)
    const entry = ev(buy('only-entry', at(2, 1), 'A', '10', '0.4'))
    // Opening cash is not declared and a transfer is unclassified: cash accounting is incomplete, trading is not.
    const declared = [
      ev({ id: 'opening-inventory', timestamp: openedAt, type: 'opening_inventory' }, 'manual'),
      ev({ id: 'history', timestamp: openedAt, type: 'history_complete', coveredThrough: asOf }, 'manual'),
      ev({ id: 'transfer', timestamp: at(3, 1), type: 'deposit', amount: '5' }, 'manual'),
    ]
    const options = { from: openedAt, asOf, translate: identity }
    const state = replayAccounting([...declared, entry], asOf)
    expect(state.cash[0]).toMatchObject({ opening: null, historyCoverage: 'opening_state_incompatible' })
    expect(cumulativeTradingRealized(state, options)).toMatchObject({ amount: '0', missing: 0 })
    expect(dailyRealized(state, { from: openedAt, through: asOf, translate: identity, tradingOnly: true })[0])
      .toMatchObject({ reporting: { netRealized: '0', postings: 0 } })
    // Without a declared opening inventory, trading history is not complete.
    const noInventory = replayAccounting([declared[1]!, entry], asOf)
    expect(cumulativeTradingRealized(noInventory, options).amount).toBeNull()
    // Unresolved trading evidence still prevents a verified zero.
    const unresolved = replayAccounting([...declared, entry, { ...ev(buy('broken', at(4, 1), 'A', '1', '0.4')), unresolvedReason: 'economic_id_missing' }], asOf)
    expect(cumulativeTradingRealized(unresolved, options).amount).toBeNull()
  })

  it('uses the same cutoff rate for all recognized postings', () => {
    const { state } = run(trades, asOf)
    const translate = (_asset: string, cutoff: string, value: string | null) => cutoff === asOf && value !== null
      ? new Decimal(value).mul('0.8').toFixed() : null
    expect(cumulativeTradingRealized(state, { from, asOf, translate })).toMatchObject({ amount: '8', missing: 0 })
  })
})

it('preserves a cross-year lifecycle and does not replay the same source record twice', () => {
  const old = ev(buy('long-entry', '2023-12-31T12:00:00.000Z', 'A', '100', '0.4'))
  const first = ev(sell('partial', '2024-01-01T10:00:00.000Z', 'A', '40', '0.7'))
  const final = ev(sell('final', '2026-01-02T10:00:00.000Z', 'A', '60', '0.5'))
  const opening = ev({ id: 'qualified-opening', type: 'opening_inventory', timestamp: '2023-12-31T00:00:00.000Z' }, 'manual')
  const evidence = [opening, old, first, first, final]
  const asOf = '2026-01-02T23:59:59.999Z'
  const state = replayAccounting(evidence, asOf)
  const episodes = positionEpisodes(state, evidence, () => true)
  expect(episodes.filter((episode) => episode.status === 'closed')).toHaveLength(1)
  const realized = cumulativeTradingRealized(state, {
    from: '2023-12-31T00:00:00.000Z', asOf, translate: (_asset, _at, value) => value,
  })
  expect(realized).toMatchObject({ amount: '18', known: 2, missing: 0 })
  expect(realized.points.map((point) => point.amount)).toEqual(['0', '12', '18'])
})
