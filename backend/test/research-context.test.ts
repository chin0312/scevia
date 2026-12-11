import Fastify from 'fastify'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { describe, expect, it, vi } from 'vitest'
import { BenchmarkData } from '../src/benchmarks/coingecko.js'
import type { Database } from '../src/db/client.js'
import { contextCatalog, loadContextCatalog, publishedFactsAt, type Association, type PublishedFact } from '../src/research/catalog.js'
import { registerContextRoutes, researchRange } from '../src/research/routes.js'
import { ContextSources, fedStatement, nflGame } from '../src/research/sources.js'

const marketId = '239a09c8-4b33-4cc3-9848-cc0d6ad9307e'
const eventId = '4f6774ac-d966-42ed-9620-523838d0917a'
const identity = { identityKind: 'provider_native', venue: 'polymarket',
  nativeMarket: '0xef5604329fee713a68f4faa9d3014614c7486525864a11f2ebb054179a0c362e', nativeEvent: 'polymarket:event:id:15665' }
const reviewed = loadContextCatalog()(identity)!
const version = { ...reviewed, reviewedAt: '2025-03-01T00:00:00Z' }
const row = [eventId, identity.venue, identity.nativeMarket, identity.nativeEvent, identity.identityKind, identity.venue, 'Fed decision', null, null]
const fedHtml = (date: string, zone: string) => '<h1>Federal Reserve issues FOMC statement</h1><time>' + date
  + '</time><p class="releaseTime">For release at 2:00 p.m. ' + zone
  + '</p><p>The Committee decided to maintain the target range for the federal funds rate at 4-1/4 to 4-1/2 percent.</p>'

async function request(url: string, entry: Association, source: ContextSources, selected = row) {
  const db = drizzle(async () => ({ rows: [[...selected, ...Array(13).fill(null)]] }))
  const app = Fastify()
  try {
    registerContextRoutes(app, db as unknown as Database, undefined, contextCatalog({ version: 1, associations: [entry] }), source)
    return await app.inject({ url: '/markets/' + marketId + '/research-context' + url })
  } finally { await app.close() }
}

describe('reviewed research context', () => {
  it('separates exact accepted markets from candidates, aliases and other events', () => {
    const catalog = contextCatalog({ version: 1, associations: [version, { ...version, status: 'candidate', nativeMarket: 'candidate' }] })
    expect(catalog(identity)).toEqual(version)
    expect(catalog({ ...identity, nativeMarket: 'candidate' })).toBeUndefined()
    expect(catalog({ ...identity, nativeEvent: 'other' })).toBeUndefined()
    expect(catalog({ ...identity, venue: 'kalshi' })).toBeUndefined()
    expect(catalog({ ...identity, identityKind: 'provider_slug' })).toBeUndefined()
    expect(() => contextCatalog({ version: 1, associations: [version, version] })).toThrow('duplicate_reviewed_context')
  })

  it('withholds the whole association before it was known and chooses releases by their publication, including DST', async () => {
    const get = vi.fn(async (url: string | URL | Request) => new Response(String(url).includes('20250129')
      ? fedHtml('January 29, 2025', 'EST') : fedHtml('March 19, 2025', 'EDT')))
    const source = new ContextSources(get)
    expect((await request('?asOf=2025-02-28T00:00:00Z', version, source)).statusCode).toBe(404)
    expect((await request('?asOf=2025-02-30T00:00:00Z', version, source)).statusCode).toBe(422)
    expect(get).not.toHaveBeenCalled()
    const before = await request('?asOf=2025-03-19T17:59:59Z', version, source)
    expect(before.json().facts).toMatchObject([{ id: 'fomc-2025-01-29', availableBy: '2025-01-29T19:00:00.000Z' }])
    const after = await request('?asOf=2025-03-19T18:00:00Z', version, source)
    expect(after.json().facts).toHaveLength(2)
    expect(get).toHaveBeenCalledTimes(2)
    expect((await request('?asOf=2025-03-19T18:00:00Z', version, source, [...row.slice(0, 5), 'kalshi', ...row.slice(6)])).statusCode).toBe(404)
  })

  it('rejects wrong release documents and qualifies later vintages separately', () => {
    expect(() => fedStatement(fedHtml('January 29, 2025', 'EST'), '2025-03-19', '2026-01-01T00:00:00Z')).toThrow()
    const revisedPage = fedHtml('March 19, 2025', 'EDT') + '<p>Last Update: March 20, 2025</p>'
    expect(fedStatement(revisedPage, '2025-03-19', '2026-01-01T00:00:00Z')).toMatchObject({
      availableBy: '2025-03-21T05:00:00.000Z', publicationPrecision: 'conservative_day_bound',
    })
    const original: PublishedFact = { id: 'release', label: 'Original', value: '2.1%', sourceUrl: 'https://example.test/release',
      observedOn: '2025-03-01', availableBy: '2025-04-01T12:00:00Z', publicationPrecision: 'exact' }
    const revised: PublishedFact = { ...original, value: '2.2%', availableBy: '2025-05-01T12:00:00Z' }
    expect(publishedFactsAt([revised, original], Date.parse('2025-04-15'))).toEqual([original])
    expect(publishedFactsAt([original, revised], Date.parse(revised.availableBy))).toEqual([revised])
  })

  it('honors active and resolved research bounds without inventing a future sample', () => {
    const now = Date.parse('2026-12-12T00:00:00Z')
    expect(researchRange(now, '2026-12-13T18:00:00Z')?.end).toBe(now)
    expect(researchRange(now, '2026-12-11T18:00:00Z')?.end).toBe(Date.parse('2026-12-11T18:00:00Z'))
    expect(researchRange(now, undefined, '2026-10-01T00:00:00Z')).toBeNull()
  })

  it('retains scheduled NFL context and rejects changed game identity', () => {
    const kickoff = '2026-12-13T18:00:00Z'
    const game = { category: 'sports' as const, competition: 'NFL' as const, game: 'colts-at-eagles-2026-reg-14',
      season: 2026, home: 'PHI', away: 'IND', kickoff, gamebookId: 'ac411814-4feb-11f1-abca-2c54536568a9' }
    const document = (variant: number, gameTime = kickoff) => JSON.stringify({ gameId: game.gamebookId, bannerProps: { content: {
      awayTeam: { abbreviation: 'IND', fullName: 'Indianapolis Colts', recordOrScoreText: '3-9' },
      homeTeam: { abbreviation: 'PHI', fullName: 'Philadelphia Eagles', recordOrScoreText: '4-8' }, gameTime, variant,
    } } })
    const now = '2026-12-11T12:00:00Z'
    expect(nflGame(document(4), game, now)).toMatchObject({ status: 'scheduled', home: { score: null } })
    expect(nflGame(document(3), game, now)).toMatchObject({ status: 'schedule_only', away: { score: null } })
    expect(nflGame(document(4, '2026-12-14T00:00:00Z'), game, now)).toMatchObject({
      status: 'scheduled', scheduledAt: '2026-12-14T00:00:00Z', reviewedKickoff: kickoff,
    })
    expect(() => nflGame(document(4), { ...game, gamebookId: '2fc16359-757d-4cab-955d-28f474684c31' }, now)).toThrow('nfl_game_id_mismatch')
    expect(() => nflGame(document(4), { ...game, away: 'KC' }, now)).toThrow('nfl_identity_mismatch')
  })

  it('shares keyless history across requests and refreshes an incomplete window', async () => {
    let now = Date.parse('2026-12-11T12:00:00Z')
    const get = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toBeUndefined()
      return Response.json({ prices: [[now - 3_600_000, 1950]] })
    })
    const client = new BenchmarkData(null, { now: () => now, transport: get })
    const read = () => client.historyArchive('ethereum', 'USD', now - 7 * 86_400_000, now)
    const [a, b] = await Promise.all([read(), read()])
    expect(a).toEqual(b)
    expect(a.retrievedAt).toEqual([new Date(now).toISOString()])
    expect(get).toHaveBeenCalledTimes(1)
    now += 11 * 60_000
    expect((await read()).retrievedAt).toEqual([new Date(now).toISOString()])
    expect(get).toHaveBeenCalledTimes(2)
  })
})
