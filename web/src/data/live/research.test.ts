/* Trade-research parser: required counts are never replaced by zero, fills without identity are dropped, and the
   backend's newer fields (holding period, distribution, largest results, daily activity) are read as returned. */
import { describe, expect, it } from 'vitest'
import { readTradeResearch } from './research'

const answer = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
const q = { asset: 'USDC', asOf: '2026-12-01T00:00:00Z', from: '2026-11-01T00:00:00Z', groupBy: 'holdingDurationBand' as const, offset: 0, limit: 25 }
const fill = { id: 'f1', at: '2026-11-20T10:00:00Z', venue: 'polymarket', quantity: '5', executionNotional: '2.5', notionalBasis: 'verified', realized: '0.4', category: 'Crypto', event: 'e1',
  entryExecutionPriceBand: '0.25_to_0.50', meanAcquisitionAgeMs: '172800000', holdingDurationBand: '1_to_7_days' }
const base = { sampleCount: 2, postedCount: 2, missingBasis: 0, missingFee: 1, availability: 'available_evidence', cohortBoundaries: 'inclusive_lower_exclusive_upper',
  groups: [{ id: '1_to_7_days', secondaryId: null, sampleCount: 2, eligibleCount: 1, winningCount: 1, excludedCount: 1, winRate: '1', knownNetRealized: '0.4' }],
  items: [fill, { ...fill, id: undefined }], pagination: { offset: 0, limit: 25, total: 2 },
  holdingDuration: { methodology: 'quantity_weighted_acquisition_age_under_proportional_inventory_release', available: 1, unavailable: 1 },
  distribution: { basis: 'net_realized_exit_fills', winRate: '1', gains: 1, losses: 0, breakeven: 0, unavailable: 1 },
  largestGains: [fill], largestLosses: [], dailyExitActivity: [{ day: '2026-11-20', exits: 2 }, { day: '2026-11-21', exits: 'x' }], categoryCoverage: { labeled: 1, unlabeled: 1 } }

describe('readTradeResearch', () => {
  it('reads the new dimensions and result fields', async () => {
    const r = await readTradeResearch('p1', q, answer(base))
    expect(r.items).toHaveLength(1) // the fill without an id is dropped
    expect(r.items[0]).toMatchObject({ category: 'Crypto', event: 'e1', entryExecutionPriceBand: '0.25_to_0.50', holdingDurationBand: '1_to_7_days', meanAcquisitionAgeMs: '172800000' })
    expect(r.distribution).toEqual({ basis: 'net_realized_exit_fills', winRate: '1', gains: 1, losses: 0, breakeven: 0, unavailable: 1 })
    expect(r.largestGains.map((x) => x.id)).toEqual(['f1'])
    expect(r.dailyExitActivity).toEqual([{ day: '2026-11-20', exits: 2 }]) // a malformed count is dropped, not zero
    expect(r.holdingDuration?.unavailable).toBe(1)
    expect(r.cohortBoundaries).toBe('inclusive_lower_exclusive_upper')
  })
  it('a missing or malformed required count is a contract error, never zero', async () => {
    await expect(readTradeResearch('p1', q, answer({ ...base, sampleCount: undefined }))).rejects.toThrow()
    await expect(readTradeResearch('p1', q, answer({ ...base, groups: [{ ...base.groups[0], eligibleCount: '1' }] }))).rejects.toThrow()
  })
  it('a missing quantity or notional stays unavailable', async () => {
    const r = await readTradeResearch('p1', q, answer({ ...base, items: [{ ...fill, quantity: null, executionNotional: undefined }] }))
    expect(r.items[0].quantity).toBeNull()
    expect(r.items[0].executionNotional).toBeNull()
  })
  it('optional summaries the backend omits are null, not zero', async () => {
    const r = await readTradeResearch('p1', q, answer({ ...base, distribution: undefined, holdingDuration: { available: 1 } }))
    expect(r.distribution).toBeNull()
    expect(r.holdingDuration).toBeNull()
  })
})
