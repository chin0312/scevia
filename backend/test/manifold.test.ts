import { describe, expect, it, vi } from 'vitest'
import { ManifoldMarketData, manifoldPrice } from '../src/providers/manifold/market-data.js'
import { replayConfig } from '../src/replay/contracts.js'
import { validateReplay } from '../src/replay/engine.js'

describe('Manifold internal play-money acquisition', () => {
  it('accepts only MANA CPMM binaries and only contemporaneous single fills for history', async () => {
    const at = Date.now() - 60_000
    const id = 'FixtureManifold1'
    const fixture = { id, question: 'Fixture market', token: 'MANA', mechanism: 'cpmm-1', outcomeType: 'BINARY',
      probability: 0.20538311423083677, createdTime: at - 1000, closeTime: at + 120000, isResolved: false }
    const bet = { id: 'FixtureFill1', contractId: id, probAfter: 0.4, createdTime: at, amount: 12,
      fills: [{ timestamp: at }] }
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([fixture, { ...fixture, token: 'CASH' }]))
      .mockResolvedValueOnce(Response.json([bet, { ...bet, fills: [{ timestamp: at + 1 }] },
        { ...bet, contractId: 'DifferentMarket', fills: [{ timestamp: at }] }]))
    const service = new ManifoldMarketData(transport)
    expect(await service.discover('fixture', AbortSignal.timeout(1000))).toEqual([{ id, title: fixture.question, asset: 'MANA' }])
    expect(await service.history(id, at - 1000, at, null, AbortSignal.timeout(1000))).toEqual({
      points: [{ at: new Date(at).toISOString(), probability: 0.4 }], nextCursor: null,
    })
    expect(manifoldPrice(fixture.probability, 'yes')).toBe('0.205383114231')
    expect(manifoldPrice(fixture.probability, 'no')).toBe('0.794616885769')
  })

  it('keeps MANA Replay funding and reporting separate from real currencies', () => {
    const input = { version: 1, from: '2025-01-01T00:00:00Z', through: '2025-01-02T00:00:00Z',
      currency: 'MANA', buckets: [{ id: 'virtual', venue: 'manifold', asset: 'MANA', capital: '100' }], positions: [] }
    expect(() => validateReplay(replayConfig.parse(input), '2025-01-03T00:00:00Z')).not.toThrow()
    expect(() => validateReplay(replayConfig.parse({ ...input, currency: 'USD' }), '2025-01-03T00:00:00Z'))
      .toThrow('invalid_replay_funding_bucket')
  })
})
