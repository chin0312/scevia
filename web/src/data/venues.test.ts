import { describe, expect, it } from 'vitest'
import { UNCATEGORIZED, assetDisplay, categoryColor, categoryLabel, knownVenues, orderCategories, orderVenues, registerVenues, scenarioVenues, venueColor, venueForHost, venueInfo, venueName, venuesOf } from './venues'
import { mergeCatalogEvents, parseMarketLink, type CatalogEvent, type CatalogMarket } from '../lib/markets'
import { cohorts } from '../lib/analytics'
import { createFinance, sumCash } from '../lib/finance'
import { readSettings } from '../lib/settings'
import { DEV_VENUE, FIXTURE_E } from './devWorkspaces'
import type { ClosedTrade } from './types'

describe('venue registry', () => {
  it('names known venues and falls back to the id for an unknown one, with no capabilities', () => {
    expect(venueName('pm')).toBe('Polymarket')
    expect(venueInfo('zz').name).toBe('zz')
    expect(venueInfo('zz').capabilities.marketDiscovery).toBe(false)
    expect(venueColor('zz')).toMatch(/^var\(--color-data-\d\)$/)
    expect(venueColor('zz')).toBe(venueColor('zz'))
  })
  it('orders venues from the data, registry first, and lists only the venues a portfolio holds', () => {
    expect(orderVenues(['zz', 'ks', 'aa', 'pm', 'ks'])).toEqual(['pm', 'ks', 'aa', 'zz'])
    expect(venuesOf([{ venue: 'ks' }, { venue: 'ks' }])).toEqual(['ks'])
    expect(venuesOf([])).toEqual([])
  })
  it('accepts an injected venue without special cases, and keeps link hosts exact', () => {
    registerVenues([DEV_VENUE])
    expect(venueName('dev-x')).toBe('Example venue (fixture)')
    expect(knownVenues().some((v) => v.id === 'dev-x')).toBe(true)
    expect(venueForHost('www.polymarket.com')).toBe('pm')
    expect(venueForHost('polymarket.com.evil.example')).toBeNull()
    expect(venueForHost('example.com')).toBeNull()
    expect(parseMarketLink('https://example.com/market/1')).toMatchObject({ ok: false })
    // A fixture venue without market discovery isn't offered for scenario funding.
    expect(scenarioVenues([], {}, true)).toEqual(['pm', 'ks', 'jupiter', 'hyperliquid'])
    expect(scenarioVenues([{ venue: 'dev-x' }], { zz: 10 })).toEqual(['pm', 'ks', 'jupiter', 'hyperliquid', 'dev-x', 'zz'])
  })
  it('shows supported asset labels and leaves unknown codes as given', () => {
    expect(assetDisplay('PUSD')).toBe('pUSD')
    expect(assetDisplay('USDC.e')).toBe('USDC.e')
  })
})

describe('categories', () => {
  it('keeps new and missing categories instead of forcing a known one', () => {
    expect(categoryLabel('')).toBe(UNCATEGORIZED)
    expect(categoryLabel('  Space  ')).toBe('Space')
    expect(orderCategories(['Space', 'Sports', '', 'Economics', 'Art'])).toEqual(['Economics', 'Sports', 'Art', 'Space', UNCATEGORIZED])
    expect(categoryColor('Economics')).toBe('var(--color-data-1)')
    expect(categoryColor('A very long newly encountered category name')).toBe(categoryColor('A very long newly encountered category name'))
  })
})

describe('market identity across acquisition providers', () => {
  const market = (o: Partial<CatalogMarket>): CatalogMarket => ({ provider: 'pm', marketId: 'm1', marketTitle: 'Fed cut?', settlementGroup: 'g', category: 'Economics', status: 'open', resolves: '2027-01-01', rules: '', outcomes: [], refAsOf: null, fee: null, ...o })
  const event = (markets: CatalogMarket[], eventId = 'e1'): CatalogEvent => ({ provider: 'pm', eventId, eventTitle: 'Fed', url: '', available: true, markets } as CatalogEvent)
  it('keeps one market when two providers return the same instrument, and unions where it came from', () => {
    const out = mergeCatalogEvents([[event([market({ acquiredVia: ['Provider A'] })])], [event([market({ acquiredVia: ['Provider B'] })])]])
    expect(out).toHaveLength(1)
    expect(out[0].markets).toHaveLength(1)
    expect(out[0].markets[0].acquiredVia).toEqual(['Provider A', 'Provider B'])
  })
  it('never merges by title, and uses a canonical id when the service has one', () => {
    const out = mergeCatalogEvents([[event([market({ marketId: 'm1' }), market({ marketId: 'm2' })])], [event([market({ marketId: 'x9', canonicalId: 'c-1' })], 'e2'), event([market({ marketId: 'y7', canonicalId: 'c-1' })], 'e3')]])
    expect(out.flatMap((e) => e.markets.map((m) => m.marketId))).toEqual(['m1', 'm2', 'x9'])
  })
})

describe('asset-aware cohorts and a third venue', () => {
  const t = (o: Partial<ClosedTrade>): ClosedTrade => ({ id: Math.random().toString(36), market: 'M', category: 'Crypto', platform: 'pm', side: 'YES', opened: '2026-01-01', closed: '2026-01-10', shares: 1000, entry: 0.5, exit: 1, fees: 0, feeKnown: true, outcome: 'Won', ...o } as ClosedTrade)
  it('never puts USD, USDC and pUSD notionals on one scale', () => {
    const cs = cohorts([t({ denomination: 'USDC' }), t({ denomination: 'PUSD' }), t({ denomination: 'USD', platform: 'ks' }), t({})], 'Position size')
    expect(cs.map((c) => c.label)).toEqual(['250 to under 1,000 USD', '250 to under 1,000 USDC', '250 to under 1,000 pUSD', '250 to under 1,000 (asset unknown)'])
  })
  it('values and simulates a portfolio on a venue the registry has never seen, with no NaN', () => {
    const F = createFinance(FIXTURE_E)
    expect(venuesOf(F.ACCOUNTS)).toEqual(['pm', 'dev-x'])
    expect(F.account('dev-x').openCount).toBe(2)
    expect(F.account('all').openCount).toBe(F.account('pm').openCount + F.account('dev-x').openCount)
    const start = F.startingPoint('portfolio', { 'dev-x': 500 })
    expect(Object.keys(start.cash).sort()).toEqual(['dev-x', 'pm'])
    expect(start.cash['dev-x']).toBeCloseTo(F.account('dev-x').cash + 500)
    expect(Number.isFinite(sumCash(start.cash))).toBe(true)
    // Two accounts on one venue stay separate accounts.
    expect(F.accountsOn('dev-x').map((a) => a.id)).toEqual(['x-a', 'x-b'])
    expect(cohorts(F.CLOSED_TRADES, 'Position size').every((c) => !c.label.includes('asset unknown'))).toBe(true)
  })
  it('keeps a saved default scope for any venue id; the page falls back when the portfolio lacks it', () => {
    expect(readSettings({ defaultScope: 'dev-x' }).defaultScope).toBe('dev-x')
    expect(readSettings({ defaultScope: 42 }).defaultScope).toBe('all')
  })
})
