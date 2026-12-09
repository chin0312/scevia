import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvedSampleCategories } from '../src/tracking/market-detail.js'

describe('approved Sample categories for canonical markets', () => {
  it('reads the category the approved Sample records for the same venue market, as of the cutoff', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'scevia-sample-category-'))
    const path = join(directory, 'fixture-capture.json')
    const capturedAt = '2026-01-03T00:00:00.000Z'
    const market = { provider: 'kalshi', asset: 'USD', nativeMarket: 'FIXTURE-CAT', nativeEvent: 'FIXTURE-EVENT',
      title: 'Fixture market', eventTitle: 'Fixture event', category: 'Economics', lifecycle: 'open', resolvesAt: null,
      retrievedAt: capturedAt, source: 'authorized_capture',
      outcomes: [{ instrument: 'FIXTURE-CAT:yes', name: 'YES' }, { instrument: 'FIXTURE-CAT:no', name: 'NO' }] }
    await writeFile(path, JSON.stringify({ evidenceKind: 'authorized_capture', capturedAt, markets: [market, { ...market, nativeMarket: 'FIXTURE-NONE', category: null,
      outcomes: [{ instrument: 'FIXTURE-NONE:yes', name: 'YES' }, { instrument: 'FIXTURE-NONE:no', name: 'NO' }] }],
      capital: [{ provider: 'kalshi', asset: 'USD', amount: '100', openedAt: '2026-01-01T00:00:00.000Z' }],
      quotes: [{ provider: 'kalshi', nativeMarket: market.nativeMarket, instrument: 'FIXTURE-CAT:yes', price: '0.4',
        method: 'historical_close', source: 'authorized_capture', observedAt: '2026-01-02T00:00:00.000Z', retrievedAt: capturedAt }],
      trades: [{ id: 'buy', quoteIndex: 0, quantity: '10', direction: 'buy', assumedFee: '0' }] }))
    const category = approvedSampleCategories({ path, cacheMs: 1000, allowFixture: true })
    expect(await category('kalshi', 'FIXTURE-CAT', '2026-02-01T00:00:00.000Z')).toBe('Economics')
    // Not before the Sample recorded it, not for another venue or market, and never invented when the Sample has none.
    expect(await category('kalshi', 'FIXTURE-CAT', '2026-01-01T00:00:00.000Z')).toBeNull()
    expect(await category('polymarket', 'FIXTURE-CAT', '2026-02-01T00:00:00.000Z')).toBeNull()
    expect(await category('kalshi', 'FIXTURE-NONE', '2026-02-01T00:00:00.000Z')).toBeNull()
    expect(await approvedSampleCategories(undefined)('kalshi', 'FIXTURE-CAT', '2026-02-01T00:00:00.000Z')).toBeNull()
    expect(await approvedSampleCategories({ path: join(directory, 'missing.json'), cacheMs: 1000, allowFixture: true })('kalshi', 'FIXTURE-CAT', '2026-02-01T00:00:00.000Z')).toBeNull()
  })
})

describe('provider-neutral category names', () => {
  it('maps venue spellings onto one set without reassigning a category', async () => {
    const { canonicalCategory, classifyMarket } = await import('../src/tracking/classification.js')
    expect(canonicalCategory('crypto')).toBe('Crypto')
    expect(canonicalCategory('tech')).toBe('Technology')
    expect(canonicalCategory('Technology')).toBe('Technology')
    expect(canonicalCategory(' economics ')).toBe('Economics')
    expect(canonicalCategory('Mentions')).toBe('Mentions')
    expect(canonicalCategory('')).toBeNull()
    expect(canonicalCategory(null)).toBeNull()
    expect(classifyMarket('jupiter', 'POLY-1', 'sports', null, new Date().toISOString()).category).toBe('Sports')
  })
})
