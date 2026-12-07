/* Contract tests for the historical allocation and two-source overlap clients. These parse fixed response shapes and
   intercepted requests; they don't exercise a running backend. */
import { describe, expect, it, vi } from 'vitest'
import { readAllocationHistory, samplingFor } from './allocationHistory'
import { readLiveOverlap, readOverlap } from './overlap'
import { ContractError } from './contracts'

const item = (over: object = {}) => ({ asOf: '2026-11-01T00:00:00.000Z', availability: 'known_subset', reason: null, denominator: '120.5', unmarkedPositions: 1, unavailablePositions: null, unmappedPositions: 0, missingConversions: null,
  rows: [{ id: 'Economics', knownValue: '100.5', weight: '0.834' }, { id: 'unmapped', knownValue: '20', weight: '0.166' }], ...over })
const history = (items = [item()]) => ({ from: '2026-10-01T00:00:00.000Z', asOf: '2026-11-01T00:00:00.000Z', dimension: 'byCategory', basis: 'marked_value', sampling: 'weekly', total: items.length, offset: 0, items })

describe('allocation history contract', () => {
  it('reads cutoffs with their own availability and keeps unknown counts null, never 0', () => {
    const h = readAllocationHistory(history())
    expect(h.items[0].availability).toBe('known_subset')
    expect(h.items[0].unavailablePositions).toBeNull()
    expect(h.items[0].rows.map((r) => r.id)).toEqual(['Economics', 'unmapped'])
  })
  it('rejects malformed availability or values', () => {
    expect(() => readAllocationHistory(history([item({ availability: 'complete' })]))).toThrow(ContractError)
    expect(() => readAllocationHistory(history([item({ rows: [{ id: 'x', knownValue: 12, weight: null }] })]))).toThrow(ContractError)
  })
  it('chooses sampling that fits one page of 31 cutoffs', () => {
    expect(samplingFor('2026-11-01', '2026-11-20')).toBe('daily')
    expect(samplingFor('2026-06-01', '2026-11-20')).toBe('weekly')
    expect(samplingFor('2025-11-01', '2026-11-20')).toBe('monthly')
  })
})

const side = { markedDenominator: '100', unmarkedHoldings: 0, unmappedHoldings: 1, unmappedKnownValue: '10', unmatchedMappedWeight: '0.3' }
const overlap = (over: object = {}) => ({ asOf: '2026-11-01T00:00:00.000Z', asset: 'USDC', dimension: 'byEvent', basis: 'selected_tracked_open_positions_native_marked_value_excluding_cash', ratio: '0.6', methodology: 'sum_minimum_weights_on_selected_marked_positions',
  coverage: 'comparable_known_subset', left: side, right: side, rows: [{ id: 'e1', leftWeight: '0.6', rightWeight: '0.9', sharedWeight: '0.6' }], ...over })

describe('two-source overlap contract', () => {
  it('reads the backend ratio and per-group shared weights as they are', () => {
    const r = readOverlap(overlap())
    expect(r.ratio).toBe(0.6)
    expect(r.rows[0]).toEqual({ id: 'e1', left: 0.6, right: 0.9, shared: 0.6 })
    expect(r.left.unmapped).toBe(1)
  })
  it('keeps an unavailable ratio null and rejects weights outside [0, 1]', () => {
    expect(readOverlap(overlap({ ratio: null, coverage: 'unavailable', rows: [] })).ratio).toBeNull()
    expect(() => readOverlap(overlap({ ratio: '1.4' }))).toThrow(ContractError)
    expect(() => readOverlap(overlap({ coverage: 'full' }))).toThrow(ContractError)
  })
  it('posts one selection pair per query and caches the result (the route is rate limited)', async () => {
    const t = vi.fn(async () => new Response(JSON.stringify(overlap()), { status: 200 }))
    const q = { asset: 'USDC', asOf: '2026-11-01T00:00:00.000Z', dimension: 'byEvent' as const, basis: 'marked_value' as const, left: { venue: 'polymarket' }, right: { venue: 'kalshi' } }
    await readLiveOverlap('00000000-0000-4000-8000-000000000001', q, t as unknown as typeof fetch)
    await readLiveOverlap('00000000-0000-4000-8000-000000000001', q, t as unknown as typeof fetch)
    expect(t).toHaveBeenCalledTimes(1)
    const [url, init] = t.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/scevia-local/v1/portfolios/00000000-0000-4000-8000-000000000001/analytics/overlap')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual(q)
  })
})

describe('resolved positions contract', () => {
  it('reads the backend counts and rate; an unavailable rate stays null', async () => {
    const { readResolvedSummary } = await import('./research')
    expect(readResolvedSummary({ sampleCount: 5, eligibleCount: 4, excludedCount: 1, wins: 3, resolutionWinRate: '0.75', items: [] })).toEqual({ sampleCount: 5, eligibleCount: 4, excludedCount: 1, wins: 3, winRate: 0.75 })
    expect(readResolvedSummary({ sampleCount: 0, eligibleCount: 0, excludedCount: 0, wins: 0, resolutionWinRate: null }).winRate).toBeNull()
  })
  it('rejects inconsistent counts or rates outside [0, 1]', async () => {
    const { readResolvedSummary } = await import('./research')
    expect(() => readResolvedSummary({ sampleCount: 2, eligibleCount: 3, excludedCount: 0, wins: 1, resolutionWinRate: '0.3' })).toThrow(ContractError)
    expect(() => readResolvedSummary({ sampleCount: 2, eligibleCount: 2, excludedCount: 0, wins: 1, resolutionWinRate: '1.5' })).toThrow(ContractError)
  })
})
