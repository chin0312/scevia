import { describe, expect, it } from 'vitest'
import type { ReportingPoint, TrackedTotal } from '../../data/live/research'
import type { AllocationItem } from '../../data/live/allocationHistory'
import { scopeCash, committedShare, completeAllocation, completePnl, currentPnl, lifetimePnl, pnlOf, portfolioValue, venueValue } from './overviewFigures'

const t = (knownSubtotal: string | null, unavailablePositions = 0): TrackedTotal => ({ knownSubtotal, unavailablePositions })
const point = (asOf: string, completeValue: string | null, knownSubtotal: string | null, realized: TrackedTotal, unrealized: TrackedTotal): ReportingPoint =>
  ({ asOf, completeValue, knownSubtotal, eligible: completeValue != null, reason: null, twr: null, drawdown: null, realized, unrealized, marked: t('0'), grossRealized: realized, rolling: [] })
const alloc = (o: Partial<AllocationItem>): AllocationItem => ({ asOf: '2026-12-09T16:00:00.000Z', availability: 'known_marked_scope', reason: null, denominator: '50', rows: [],
  unmarkedPositions: 0, unavailablePositions: 0, unmappedPositions: 0, missingConversions: 0, concentration: null, ...o })

describe('Overview figures by coverage (Issue #18)', () => {
  it('all assets converted: the complete value and P&L are the figures', () => {
    const p = point('2026-12-09', '120', '120', t('5'), t('15'))
    expect(portfolioValue(true, p.completeValue, null)).toBe('120')
    expect(pnlOf(p)).toBe(20)
    expect(currentPnl(true, '120', t('5'))).toBe('5')
  })

  it('all conversion references missing: no value and no P&L, never a zero', () => {
    const p = point('2026-12-09', null, null, t(null, 3), t(null, 3))
    expect(portfolioValue(true, null, null)).toBeNull()
    expect(pnlOf(p)).toBeNull()
    expect(currentPnl(true, null, t(null, 3))).toBeNull()
  })

  it('mixed assets with some references: the known subtotal is never the portfolio value', () => {
    const p = point('2026-12-09', null, '80', t('4', 1), t('6', 2))
    expect(portfolioValue(true, p.completeValue, '999')).toBeNull()
    expect(pnlOf(p)).toBeNull()
    expect(currentPnl(true, null, t('4', 0))).toBeNull() // even a covered subtotal isn't shown beside an unvalued portfolio
  })

  it('a known subtotal of zero with positions left out is not a zero result', () => {
    expect(completePnl(t('0', 1))).toBeNull()
    expect(pnlOf(point('2026-12-09', '100', '100', t('0', 1), t('0')))).toBeNull()
  })

  it('a genuine complete zero stays zero', () => {
    expect(completePnl(t('0'))).toBe('0')
    expect(pnlOf(point('2026-12-09', '100', '100', t('0'), t('0')))).toBe(0)
    expect(currentPnl(true, '100', t('0'))).toBe('0')
  })

  it('missing current valuation keeps the last eligible historical P&L, dated', () => {
    const history = [point('2026-12-07T23:59:59Z', '100', '100', t('1'), t('2')), point('2026-12-08T23:59:59Z', '101', '101', t('1'), t('3')), point('2026-12-09T23:59:59Z', null, '90', t(null, 2), t(null, 2))]
    expect(lifetimePnl(history, '2026-12-09T16:00:00Z')).toEqual({ value: 4, asOf: '2026-12-08T23:59:59Z', current: false })
    expect(lifetimePnl(history.slice(0, 2), '2026-12-08T16:00:00Z')?.current).toBe(true)
    expect(lifetimePnl([history[2]], '2026-12-09T16:00:00Z')).toBeNull()
  })

  it('shares use only complete denominators', () => {
    expect(completeAllocation(alloc({}))).toBe(true)
    expect(committedShare(alloc({}), '200')).toBe(0.25)
    for (const gap of [{ availability: 'known_subset' as const }, { missingConversions: 1 }, { unmarkedPositions: 1 }, { unavailablePositions: 1 }, { denominator: null }]) {
      expect(completeAllocation(alloc(gap))).toBe(false)
      expect(committedShare(alloc(gap), '200')).toBeNull()
    }
    expect(committedShare(alloc({}), null)).toBeNull() // no complete portfolio value
  })
})

describe('platform value from tracking valuation (Issue #19)', () => {
  it('sums every account of the venue in its denomination', () => {
    // Multiple accounts within one venue, all valued (current or carried-forward marks are already in each account value).
    expect(venueValue([{ portfolioValue: '994.524285' }, { portfolioValue: '5.475715' }])).toBe('1000')
  })
  it('one incomplete account makes the venue value incomplete, never a subtotal', () => {
    expect(venueValue([{ portfolioValue: '994.524285' }, { portfolioValue: null }])).toBeNull()
  })
  it('no accounts in scope is not a zero value', () => {
    expect(venueValue([])).toBeNull()
  })
  it('the platform hero is the native tracking value, independent of the reporting valuation', () => {
    expect(portfolioValue(false, null, '994.524285')).toBe('994.524285')
    expect(portfolioValue(false, '4026.8', null)).toBeNull()
  })
  const cash = [
    { venue: 'hyperliquid', account: 'h1', asset: 'USDC', portfolioValue: '600' },
    { venue: 'hyperliquid', account: 'h2', asset: 'USDC', portfolioValue: '394.524285' },
    { venue: 'hyperliquid', account: 'h1', asset: 'USDH', portfolioValue: '50' },
    { venue: 'polymarket', account: 'p1', asset: 'USDC', portfolioValue: '940' },
  ]
  it('a venue sharing its denomination with another venue is valued over its own accounts only', () => {
    expect(venueValue(scopeCash(cash, { all: false, asset: 'USDC', venue: 'polymarket' }))).toBe('940')
    expect(venueValue(scopeCash(cash, { all: false, asset: 'USDC', venue: 'hyperliquid' }))).toBe('994.524285')
  })
  it('a venue with several denominations is valued per denomination, never one as the whole venue', () => {
    expect(scopeCash(cash, { all: false, asset: 'USDH', venue: 'hyperliquid' }).map((c) => c.account)).toEqual(['h1'])
    expect(venueValue(scopeCash(cash, { all: false, asset: 'USDH', venue: 'hyperliquid' }))).toBe('50')
  })
})
