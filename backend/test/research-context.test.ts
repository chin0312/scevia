import Fastify from 'fastify'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BenchmarkUpstreamError } from '../src/benchmarks/coingecko.js'
import type { Database } from '../src/db/client.js'
import { publishedFactsAt, type PublishedFact } from '../src/research/catalog.js'
import { registerContextRoutes } from '../src/research/routes.js'

const marketId = '239a09c8-4b33-4cc3-9848-cc0d6ad9307e'
const eventId = '4f6774ac-d966-42ed-9620-523838d0917a'
const fed = [eventId, 'polymarket', '0xef5604329fee713a68f4faa9d3014614c7486525864a11f2ebb054179a0c362e',
  'polymarket:event:id:15665', 'provider_native', 'polymarket']
const btc = [eventId, 'polymarket', '0x74223f22b1c97212e21f0cbe8fa71ce2b8ad4a69f51de22242240390f5b04ca7',
  'polymarket:event:id:121564', 'provider_native', 'polymarket']
const sports = [eventId, 'polymarket', '0x0d2b2dbef0efeeb942f4de41dabe268552a07426b8fc19a8b85d602f6af5653d',
  'polymarket:event:id:17330', 'provider_native', 'polymarket']
const apps: ReturnType<typeof Fastify>[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())) })

async function read(row: string[] | null, suffix = '', prices?: { history: () => Promise<Array<[number, number]>> }) {
  const db = drizzle(async (_sql, params) => ({ rows: row && params.includes(marketId) ? [row] : [] }))
  const app = Fastify()
  apps.push(app)
  registerContextRoutes(app, db as unknown as Database, prices)
  return app.inject({ url: '/markets/' + marketId + '/research-context' + suffix })
}

describe('reviewed research context', () => {
  it('admits the March decision at the exact publication instant', async () => {
    const before = await read(fed, '?asOf=2025-03-19T17:59:59.999Z')
    expect(before.json().facts.map((fact: { id: string }) => fact.id)).toEqual(['fomc-2025-01-29'])
    const after = await read(fed, '?asOf=2025-03-19T18:00:00Z')
    expect(after.json()).toMatchObject({ eventId, marketId, category: 'economics', facts: [
      { value: '4.25–4.50%' }, { value: '4.25–4.50%', availableBy: '2025-03-19T18:00:00Z' },
    ] })
  })

  it('qualifies corrections by their own publication time', () => {
    const original: PublishedFact = { id: 'release', label: 'Original', value: '2.1%',
      sourceUrl: 'https://example.test/release', observedOn: '2025-03-01',
      availableBy: '2025-04-01T12:00:00Z', publicationPrecision: 'exact' }
    const revised: PublishedFact = { ...original, value: '2.2%', availableBy: '2025-05-01T12:00:00Z' }
    const invalid = { ...original, value: '2.3%', availableBy: 'invalid' }
    const facts = [revised, invalid, original, original]
    expect(publishedFactsAt(facts, Date.parse('2025-04-15T00:00:00Z'))).toEqual([original])
    expect(publishedFactsAt(facts, Date.parse(revised.availableBy))).toEqual([revised])
  })

  it('uses a conservative cutoff for the exact NFL game', async () => {
    expect((await read(sports, '?asOf=2025-02-10T23:59:59Z')).json()).toMatchObject({ facts: [], coverage: 'before_evidence' })
    expect((await read(sports)).json()).toMatchObject({ category: 'sports', facts: [
      { value: 'Philadelphia Eagles 40 · Kansas City Chiefs 22', publicationPrecision: 'conservative_day_bound' },
    ] })
  })

  it('rejects unmatched events, venue substitution, fallback identities and unsupported markets', async () => {
    for (const row of [
      null, [...fed.slice(0, 2), btc[2]!, ...fed.slice(3)], [...fed.slice(0, 3), btc[3]!, ...fed.slice(4)],
      [...fed.slice(0, 4), 'provider_slug', 'polymarket'], [...fed.slice(0, 5), 'kalshi'],
      [eventId, 'kalshi', ...fed.slice(2, 5), 'kalshi'],
    ]) expect((await read(row)).statusCode).toBe(404)
  })

  it('excludes the CoinGecko archive from historical knowledge-time reads', async () => {
    const history = vi.fn(async () => [])
    expect((await read(btc, '?asOf=2025-12-31T17:00:00Z', { history })).json())
      .toMatchObject({ coverage: 'publication_time_unknown', spot: null })
    expect(history).not.toHaveBeenCalled()
    expect((await read(btc, '?asOf=2025-02-30T17:00:00Z')).statusCode).toBe(422)
    expect((await read(btc, '?asOf=2099-01-01T00:00:00Z')).statusCode).toBe(422)
  })

  it('keeps provider gaps and excludes conflicting, future and invalid prices', async () => {
    const end = Date.parse('2025-12-31T17:00:00Z')
    const hour = 3_600_000
    const response = await read(btc, '', { history: async () => [
      [end, 87_000], [end, 87_000], [end - hour, 88_000], [end - hour, 89_000],
      [end - 2 * hour, 0], [end - 3 * hour, 92_000], [end + hour, 90_000], [NaN, 100],
    ] })
    expect(response.json()).toMatchObject({ coverage: 'retrospective_archive', spot: { unit: 'USD', points: [
      { observedAt: '2025-12-31T14:00:00.000Z', value: 92_000 }, { observedAt: '2025-12-31T17:00:00.000Z', value: 87_000 },
    ] } })
    expect((await read(btc, '', { history: async () => [] })).json()).toMatchObject({ coverage: 'no_spot_observations', spot: null })
  })

  it('preserves upstream rate-limit guidance', async () => {
    const response = await read(btc, '', { history: async () => { throw new BenchmarkUpstreamError('benchmark_rate_limited', 73) } })
    expect(response.statusCode).toBe(503)
    expect(response.headers['retry-after']).toBe('73')
  })
})
