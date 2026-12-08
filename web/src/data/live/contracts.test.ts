import { describe, expect, it } from 'vitest'
import { fmtRatio, fmtContractPrice, pricePlaces } from '../../lib/format'
import { ContractError, ratio, readDenominations, readExposure, readPerformance, readScope, readValuation, revisionConflicts, scopeAssets } from './contracts'
import * as fx from './fixtures'

describe('ratio formatting (backend fractions)', () => {
  it('formats fractions as percentages, keeps zero, and shows missing as unavailable', () => {
    expect(fmtRatio(ratio('0.155'))).toBe('15.5%')
    expect(fmtRatio(ratio('-0.126'))).toBe('−12.6%')
    expect(fmtRatio(ratio('0'))).toBe('0.0%')
    expect(fmtRatio(ratio(null))).toBe('Unavailable')
    expect(fmtRatio(null)).toBe('Unavailable')
    expect(fmtRatio(ratio('-0.00001'))).toBe('0.0%') // rounds to zero without a stray minus
    expect(fmtRatio(ratio('0.00894'), 2)).toBe('0.89%')
  })
})

describe('typed read models', () => {
  it('reads valuation with backend FX: converted, stale/missing reference, never at parity', () => {
    const usd = readValuation(fx.valuation('USD'))
    expect(usd.reporting.completeValue).toBe('99.208286') // 99.221185 × 0.99987 (rounded), as the backend reports it
    expect(usd.reporting.components[0]).toMatchObject({ asset: 'USDC', value: '99.221185', availability: 'available', rateAsOf: '2026-12-06T10:45:00.000Z', sources: ['stablecoin_reference'] })
    const gbp = readValuation(fx.valuation('GBP'))
    expect(gbp.reporting.completeValue).toBeNull()
    expect(gbp.reporting.components[0]).toMatchObject({ reportingValue: null, rate: null, availability: 'missing' })
    expect(gbp.cash[0].portfolioValue).toBe('99.221185') // the native figure is kept
  })
  it('discovers every asset from scope without truncation', () => {
    const many = { ...fx.scope, accounts: Array.from({ length: 12 }, (_, i) => ({ id: 'a' + i, venue: 'v', assets: ['A' + String(i).padStart(2, '0'), 'USDC'] })) }
    expect(scopeAssets(readScope(many))).toHaveLength(13)
    expect(scopeAssets(readScope(fx.scope))).toEqual(['USDC'])
  })
  it('reads native denominations without an assumed stablecoin rate', () => {
    const d = readDenominations(fx.denominations)
    expect(d.groups[0]).toMatchObject({ asset: 'USDC', value: '99.221185', complete: true })
  })
  it('keeps TWR unavailable with its reason, and drawdown as a qualified fraction', () => {
    const p = readPerformance(fx.performance)
    expect(p.twr).toEqual({ value: null, reason: 'return_index_unavailable', quality: 'unavailable' })
    expect(fmtRatio(p.twr.value)).toBe('Unavailable')
    expect(p.maximumDrawdown.quality).toBe('carry_forward_reference_estimate')
    expect(fmtRatio(p.maximumDrawdown.value)).toBe('−0.8%')
    expect(fmtRatio(p.maximumDrawdown.value, 2)).toBe('−0.78%')
    expect(p.unknownFeeEffects).toBe(2)
    expect(p.feeToNotional.value).toBeNull()
  })
  it('reads exposure with canonical instruments, contract prices, indicative depth and unavailable settlement', () => {
    const e = readExposure(fx.exposure)
    expect(e.instruments.map((i) => i.instrument)).toEqual([fx.BTC.instrument, fx.HYPE.instrument])
    const [btc, hype] = e.liquidity!.rows
    // Bid and ask keep their own precision and stay distinct.
    const places = pricePlaces(btc.bestBid, btc.bestAsk)
    expect(fmtContractPrice(Number(btc.bestBid), places, 'USDC')).toBe('0.31848 USDC')
    expect(fmtContractPrice(Number(btc.bestAsk), places, 'USDC')).toBe('0.32134 USDC')
    expect(fmtRatio(btc.relativeSpread, 2)).toBe('0.89%')
    expect(hype.unpricedBeyondTopBid).toBe('3')
    expect(e.byEvent.rows.map((r) => fmtRatio(r.weight))).toEqual(['59.3%', '40.7%'])
    expect(fmtRatio(e.byEvent.concentration!.hhi, 2)).toBe('51.74%')
    expect(e.settlement).toMatchObject({ status: 'unavailable', reason: 'verified_payout_unavailable', subset: null })
    expect(e.timeline!.buckets.find((b) => b.bucket === 'within30Days')).toMatchObject({ knownValue: '7.866875', positions: 2 })
  })
  it('keeps exposure counts and blocks the backend didn’t send as unavailable, never zero or empty', () => {
    const { liquidity: _l, resolutionExposure: _r, pendingEntitlements: _p, undatedPositions: _u, ...rest } = fx.exposure as Record<string, unknown>
    const { unmarkedPositions: _m, ...al } = fx.exposure.allocation as Record<string, unknown>
    const e = readExposure({ ...rest, allocation: al })
    expect(e.liquidity).toBeNull()
    expect(e.timeline).toBeNull()
    expect(e.pendingEntitlements).toBeNull()
    expect(e.unmarkedPositions).toBeNull()
    expect(readExposure(fx.exposure).unmarkedPositions).toBe(0)
    expect(() => readExposure({ ...fx.exposure, liquidity: { ...fx.exposure.liquidity, measuredInstruments: -1 } })).toThrow(ContractError)
  })
  it('rejects malformed responses as invalid, never as empty', () => {
    expect(() => readValuation({ ...fx.valuation(), asOf: 3 })).toThrow(ContractError)
    expect(() => readPerformance({ ...fx.performance, returns: { ...fx.performance.returns, twr: { availability: 'calculated', value: 'abc' } } })).toThrow(ContractError)
    expect(() => readExposure({ ...fx.exposure, exposure: { instruments: 'x' } })).toThrow(/invalid_response:exposure.instruments/)
  })
  it('flags results computed against a different cutoff or revision', () => {
    const p = readPerformance(fx.performance), e = readExposure(fx.exposure)
    expect(revisionConflicts(p, e, fx.AS_OF)).toEqual([])
    // Per-endpoint digests (catalog, evidence) differ by design; only the shared coverage revision must match.
    expect(revisionConflicts(p, readExposure({ ...fx.exposure, catalogRevision: 'k2' }), fx.AS_OF)).toEqual([])
    expect(revisionConflicts(p, readExposure({ ...fx.exposure, context: { ...fx.exposure.context, coverageRevision: 'c2' } }), fx.AS_OF)).toEqual(['coverage_revision'])
    expect(revisionConflicts(p, e, '2026-12-06T11:00:00.000Z')).toEqual(['performance_cutoff', 'exposure_cutoff'])
  })
  it('keeps every allocation dimension and basis the backend sends, and qualified payoffs after basis', () => {
    const e = readExposure(fx.exposure)
    expect(Object.keys(e.allocations).sort()).toEqual(['byAccount', 'byCategory', 'byEvent', 'byInstrument', 'byMarket', 'byVenue'])
    expect(e.allocations.byVenue?.rows[0]).toMatchObject({ id: 'hyperliquid', knownValue: '7.866875' })
    expect(e.bases.cashInclusive).toMatchObject({ availability: 'unavailable', reason: 'reporting_conversion_required', denominator: null })
    expect(e.bases.acquisition?.rows).toHaveLength(2)
    expect(e.settlementAfterBasis).toEqual({ gross: null, feeInclusive: null })
    const withPayoff = readExposure({ ...fx.exposure, settlement: { ...fx.exposure.settlement, grossPayoff: { basis: '8', worst: '-8', best: '9' }, feeInclusivePayoff: null } })
    expect(withPayoff.settlementAfterBasis.gross).toEqual({ basis: '8', worst: '-8', best: '9' })
    // A dimension the backend didn't send stays absent, not empty.
    const { byVenue: _v, ...rest } = fx.exposure.allocation
    expect(readExposure({ ...fx.exposure, allocation: rest }).allocations.byVenue).toBeUndefined()
  })
  it('reads tracked totals and per-holding tracked attribution; a missing change is null, not zero', () => {
    const tp = (u: string | null) => ({ availability: u == null ? 'mark_unavailable' : 'available', grossUnrealized: u, netUnrealized: null, grossRealized: '0', netRealized: null })
    const p = readPerformance({ ...fx.performance,
      ending: { ...fx.performance.ending, trackedHoldings: { scope: 'selected_tracked_inventory', markedValue: { knownSubtotal: '110', eligiblePositions: 1, unavailablePositions: 0 }, grossUnrealized: { knownSubtotal: '30', eligiblePositions: 1, unavailablePositions: 1 } } },
      trackedAttribution: { scope: 'selected_tracked_inventory', instruments: [{ venue: 'kalshi', account: 'a', instrument: 'i', opening: tp(null), ending: tp('30'), changes: { grossUnrealized: null, netUnrealized: null, grossRealized: '0', netRealized: null } }] } })
    expect(p.trackedHoldings?.grossUnrealized).toEqual({ knownSubtotal: '30', eligiblePositions: 1, unavailablePositions: 1 })
    expect(p.trackedHoldings?.netRealized).toBeNull() // not returned: unavailable, never an empty zero subtotal
    expect(p.trackedAttribution[0].changes).toEqual({ grossUnrealized: null, netUnrealized: null, grossRealized: '0', netRealized: null })
    expect(readPerformance(fx.performance).trackedAttribution).toEqual([])
  })
  it('reads periodic returns, the drawdown episode and grouped tracked attribution without inventing values', () => {
    const per = (from: string, through: string, twr: object, partial = false) => ({ from, through, openingValue: '100', endingValue: '104', partial, knownNetExternalFlows: '0', twr, trading: { fills: 3, buys: 2, sells: 1, grossNotional: '50' }, fees: { netExecutionFees: '0.4', unknownEffects: 0, observedZeroEffects: 0 } })
    const p = readPerformance({ ...fx.performance,
      returns: { ...fx.performance.returns, drawdownEpisode: { peak: '2026-03-01T00:00:00Z', trough: '2026-03-09T00:00:00Z', recovery: null } },
      periodicReturns: { monthly: [per('2026-03-01T00:00:00Z', '2026-03-31T23:59:59Z', { availability: 'calculated', value: '0.04', quality: 'reconstructed_selected_value' }), per('2026-04-01T00:00:00Z', '2026-04-10T00:00:00Z', { availability: 'unavailable', reason: 'no_eligible_opening' }, true)], daily: [], weekly: [] },
      trackedAttribution: { scope: 'selected_tracked_inventory', instruments: [], byEvent: [{ id: 'e1', changes: { netUnrealized: { knownSubtotal: '-2.5', eligiblePositions: 2, unavailablePositions: 1 } } }, { id: null, changes: {} }] } })
    expect(p.drawdownEpisode).toEqual({ peak: '2026-03-01T00:00:00Z', trough: '2026-03-09T00:00:00Z', recovery: null })
    const [mar, apr] = p.periodicReturns!.monthly
    expect(mar.twr.value?.value).toBeCloseTo(0.04)
    expect(mar.fills).toBe(3)
    expect(apr.partial).toBe(true)
    expect(apr.twr.value).toBeNull() // unavailable keeps its reason, never 0%
    expect(apr.twr.reason).toBe('no_eligible_opening')
    expect(p.trackedGroups!.byEvent[0].changes.netUnrealized).toEqual({ knownSubtotal: '-2.5', eligiblePositions: 2, unavailablePositions: 1 })
    expect(p.trackedGroups!.byEvent[0].changes.grossRealized).toBeNull()
    expect(p.trackedGroups!.byEvent[1].id).toBeNull()
    expect(p.trackedGroups!.byVenue).toEqual([]) // a group the backend didn't send stays empty, not synthesised
    const { periodicReturns: _omit, ...noPeriodic } = fx.performance as Record<string, unknown>
    expect(readPerformance(noPeriodic).periodicReturns).toBeNull()
    expect(readPerformance(fx.performance).trackedGroups).toBeNull()
    expect(() => readPerformance({ ...fx.performance, periodicReturns: { monthly: [{ ...per('2026-03-01T00:00:00Z', '2026-03-31T00:00:00Z', { availability: 'calculated', value: 'x' }) }] } })).toThrow(ContractError)
    expect(() => readPerformance({ ...fx.performance, periodicReturns: { monthly: [{ ...per('2026-03-01T00:00:00Z', '2026-03-31T00:00:00Z', { availability: 'unavailable' }), trading: { fills: -1 } }] } })).toThrow(ContractError)
  })
})
