/* Episode and realized-calendar parsers: required counts are never replaced by zero, a missing result stays null,
   and the query only carries the filters that are set. */
import { describe, expect, it } from 'vitest'
import { episodeParams, readCalendarResponse, readEpisodesResponse, readRealizedDayResponse } from './episodes'
import { ContractError } from './contracts'

const stats = { closed: 3, eligible: 2, excluded: [{ reason: 'fee_unavailable', count: 1 }], profitable: 1, losing: 1, breakeven: 0, winRate: '0.5',
  netRealized: '7', sumOfGains: '18', sumOfLosses: '11', averageGain: '18', averageLoss: '-11', largestGain: '18', largestLoss: '-11',
  profitFactor: '1.636363636', profitFactorReason: null, expectancy: '3.5', returnOnCost: { episodes: 2, value: '0.1', averageEpisodeReturn: '0.12' },
  holding: { measured: 2, unmeasured: 0, meanMs: '86400000', medianMs: '86400000' }, gross: { episodes: 2, realized: '9' }, fees: { episodes: 2, unknown: 0, total: '2' },
  aligned: { basis: 'eligible_episodes_with_known_gross_and_fees', episodes: 1, excluded: 1, grossRealized: '9', fees: '2', netRealized: '7' } }
const dayStats = { activeTradingDays: 3, calendarDays: 10, tradingFrequency: '0.3', realizedDays: 3, incompleteDays: 1, executionOnlyDays: 0, profitableDays: 1, losingDays: 1,
  breakevenDays: 1, dayWinRate: '0.3333333333', averageProfitableDay: '10', averageLosingDay: '-4', bestDay: { day: '2026-11-03', value: '10' }, worstDay: { day: '2026-11-04', value: '-4' } }
const episode = { id: 'a'.repeat(32), venue: 'kalshi', account: 'acct', asset: 'USD', instrument: 'i1', status: 'closed', opening: 'recorded_entry',
  openedAt: '2026-11-01T00:00:00Z', closedAt: '2026-11-02T00:00:00Z', lastActivityAt: '2026-11-02T00:00:00Z', closing: 'exit', entries: 1, exits: 1,
  acquiredQuantity: '10', releasedQuantity: '10', quantity: '0', grossAcquisitionCost: '4', acquisitionFees: null, feeInclusiveAcquisitionCost: null,
  exitFees: '0.1', fees: null, exitProceeds: '5', grossRealized: '1', netRealized: null, returnOnCost: null, grossReturnOnCost: '0.25', durationMs: '86400000',
  settlement: { status: 'not_held_to_settlement', resolvedAt: null, entitled: '0', paid: '0', pending: '0', paidAt: null },
  eligibility: 'fee_unavailable', history: 'declared_complete', amountEvidence: ['provider_reported'], title: 'Market', outcome: 'yes', market: 'm1', event: null, category: 'Economics',
  reporting: { netRealized: null } }
const activity = { asset: 'USD', executions: 2, buys: 1, sells: 1, completeSetConversions: 0, excludedUnposted: 0, distinctInstruments: 1, activeDays: 2,
  firstExecutionAt: '2026-11-01T00:00:00Z', lastExecutionAt: '2026-11-02T00:00:00Z',
  volume: { total: '9', buy: '4', sell: '5', measuredExecutions: 2, unavailableExecutions: 0, completeness: 'complete', qualification: 'recorded' },
  amountEvidence: [{ evidence: 'provider_reported', executions: 2, volume: '9' }], fees: { knownExecutionFees: '0.1', executionsWithUnknownFee: 1, completeness: 'known_subtotal' }, reporting: null }
const body = { from: '2026-10-01T00:00:00Z', asOf: '2026-12-01T00:00:00Z', reportingCurrency: null,
  activity: { executions: [activity], distinctMarkets: 1, distinctEvents: 0 }, statistics: [{ asset: 'USD', ...stats }], reporting: null,
  openEpisodes: 0, historyCoverage: { declaredComplete: 1, notDeclared: 0 }, pagination: { offset: 0, limit: 25, total: 1 }, items: [episode] }

describe('position episodes', () => {
  it('reads statistics, activity and episodes as returned; a missing result stays null', () => {
    const r = readEpisodesResponse(body)
    expect(r.statistics[0]).toMatchObject({ asset: 'USD', eligible: 2, profitFactor: '1.636363636', excluded: [{ reason: 'fee_unavailable', count: 1 }] })
    expect(r.activity.executions[0].volume).toMatchObject({ total: '9', completeness: 'complete' })
    expect(r.activity.executions[0].fees.executionsWithUnknownFee).toBe(1)
    expect(r.items[0]).toMatchObject({ netRealized: null, feeInclusiveAcquisitionCost: null, eligibility: 'fee_unavailable', events: [] })
    expect(r.total).toBe(1)
  })
  it('rejects a response without required counts instead of treating them as zero', () => {
    expect(() => readEpisodesResponse({ ...body, statistics: [{ ...stats, asset: 'USD', eligible: undefined }] })).toThrow(ContractError)
    expect(() => readEpisodesResponse({ ...body, pagination: {} })).toThrow(ContractError)
    expect(() => readEpisodesResponse({ ...body, items: [{ ...episode, id: undefined }] })).toThrow(ContractError)
    expect(() => readEpisodesResponse({ ...body, activity: { ...body.activity, executions: [{ ...activity, asset: undefined }] } })).toThrow(ContractError)
    expect(() => readEpisodesResponse({ ...body, days: { byAsset: [{ ...dayStats, asset: 'USD', realizedDays: undefined }], reporting: null } })).toThrow(ContractError)
  })
  it('reads the list-only view (items and pagination, without figures) and still rejects a response with neither', () => {
    const r = readEpisodesResponse({ from: 'f', asOf: 'a', pagination: { total: 13, offset: 0, limit: 25 }, items: [episode] })
    expect(r.total).toBe(13)
    expect(r.items).toHaveLength(1)
    expect(() => readEpisodesResponse({ items: [] })).toThrow(ContractError)
  })
  it('keeps a volume with no measured amounts null, never zero', () => {
    const none = { ...activity, volume: { total: null, buy: null, sell: null, measuredExecutions: 0, unavailableExecutions: 2, completeness: 'no_measured_amounts', qualification: 'recorded' } }
    expect(readEpisodesResponse({ ...body, activity: { ...body.activity, executions: [none] } }).activity.executions[0].volume).toMatchObject({ total: null, buy: null, completeness: 'no_measured_amounts' })
  })
  it('reads the summary view: the union of active days, day statistics and the aligned gross-to-net population, without a list', () => {
    const r = readEpisodesResponse({ ...body, activity: { ...body.activity, activeTradingDays: 3 }, days: { byAsset: [{ asset: 'USD', ...dayStats }], reporting: { currency: 'USD', ...dayStats } },
      pagination: null, items: [] })
    expect(r.total).toBeNull()
    expect(r.activity.activeTradingDays).toBe(3)
    expect(r.days!.byAsset[0]).toMatchObject({ asset: 'USD', dayWinRate: '0.3333333333', breakevenDays: 1, bestDay: { day: '2026-11-03', value: '10' } })
    expect(r.statistics[0].aligned).toEqual({ episodes: 1, excluded: 1, grossRealized: '9', fees: '2', netRealized: '7' })
  })
  it('sends only the filters that are set', () => {
    const p = episodeParams({ from: 'f', asOf: 'a', status: 'closed', search: 'fed', asset: null, offset: 0, limit: 25 })
    expect(Object.fromEntries(p)).toEqual({ from: 'f', asOf: 'a', status: 'closed', search: 'fed', limit: '25' })
    expect(episodeParams({ from: 'f', asOf: 'a', view: 'summary' }).get('view')).toBe('summary')
  })
})

describe('realized calendar', () => {
  it('keeps an incomplete day null and an activity-only day distinct from zero', () => {
    const r = readCalendarResponse({ month: '2026-11', from: 'x', through: 'y', firstActivityAt: null, historyCoverage: { declaredComplete: 1, total: 1 },
      reporting: { currency: 'USD', missingReference: 1, netRealized: null, knownSubtotal: '1' },
      totals: [{ asset: 'USD', netRealized: null, completeness: 'known_subtotal', realizedDays: 1, unknownPostings: 1 }],
      days: [{ day: '2026-11-02', assets: [{ asset: 'USD', status: 'incomplete', netRealized: null, trading: '1', settlement: '0', other: '0', postings: 2, unknownPostings: 1, executions: 1, reporting: null }] },
        { day: '2026-11-03', assets: [{ asset: 'USD', status: 'executions_without_realization', netRealized: '0', trading: '0', settlement: '0', other: '0', postings: 0, unknownPostings: 0, executions: 2, reporting: null }] }] })
    expect(r.days[0].assets[0]).toMatchObject({ status: 'incomplete', netRealized: null })
    expect(r.days[1].assets[0].status).toBe('executions_without_realization')
    expect(r.reporting).toMatchObject({ netRealized: null, knownSubtotal: '1', missingReference: 1 })
  })
  it('rejects a day without its posting counts', () => {
    expect(() => readCalendarResponse({ days: [{ day: 'd', assets: [{ asset: 'USD' }] }], totals: [] })).toThrow(ContractError)
  })
})

describe('realized day', () => {
  const summary = { day: '2026-11-03', assets: [{ asset: 'USD', status: 'complete', netRealized: '30', trading: '30', settlement: '0', other: '0', postings: 2, unknownPostings: 0, executions: 0, reporting: null }] }
  const posting = (eventId: string, realized: string) => ({ eventId, kind: 'trading', type: 'sell', at: '2026-11-03T10:00:00.000Z', venue: 'kalshi', account: 'a', asset: 'USD', instrument: 'i1',
    quantityDelta: '-5', price: '0.6', fee: null, feeAsset: null, realized, resultKnown: true, reporting: null, episodes: ['e1'], market: 'm1', title: 'Market', outcome: 'yes' })
  it('reads the actual postings (each partial exit), paged, alongside the day summary', () => {
    const r = readRealizedDayResponse({ day: '2026-11-03', summary, pagination: { total: 2, offset: 0, limit: 25 }, items: [posting('x', '10'), posting('y', '20')] })
    expect(r.items.map((p) => p.realized)).toEqual(['10', '20'])
    expect(r.summary.assets[0].netRealized).toBe('30')
    expect(r.total).toBe(2)
  })
  it('rejects a posting of an unknown kind', () => {
    expect(() => readRealizedDayResponse({ day: 'd', summary, pagination: { total: 1 }, items: [{ ...posting('x', '1'), kind: 'redemption' }] })).toThrow(ContractError)
  })
})
