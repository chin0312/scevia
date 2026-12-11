import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { BenchmarkUpstreamError, type BenchmarkData } from '../benchmarks/coingecko.js'
import type { Database } from '../db/client.js'
import { events, markets, underlyingMarketMappings } from '../db/schema.js'
import { instant, loadContextCatalog, mappedAsset, publishedFactsAt, type Association } from './catalog.js'
import { ContextSources } from './sources.js'

const query = z.object({ asOf: instant.optional(), from: instant.optional(), through: instant.optional() }).strict()
const params = z.object({ marketId: z.uuid() })
const day = 86_400_000

export function researchRange(now: number, observationThrough?: string, from?: string, through?: string) {
  const end = through ? Date.parse(through) : Math.min(now, observationThrough ? Date.parse(observationThrough) : now)
  const start = from ? Date.parse(from) : end - 7 * day
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > now || end - start > 30 * day) return null
  return { start, end }
}

export function registerContextRoutes(app: FastifyInstance, db: Database, prices?: Pick<BenchmarkData, 'historyArchive'>,
  catalog = loadContextCatalog(), sources = new ContextSources()) {
  app.get('/markets/:marketId/research-context', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const path = params.safeParse(request.params)
    const input = query.safeParse(request.query)
    const now = Date.now()
    const cutoff = input.success && input.data.asOf ? Date.parse(input.data.asOf) : now
    if (!path.success || !input.success || !Number.isFinite(cutoff) || cutoff > now
      || (input.data.asOf && (input.data.from || input.data.through))) {
      return reply.code(422).send({ error: { code: 'invalid_context_scope' } })
    }

    const [market] = await db.select({
      eventId: events.id, venue: markets.providerCode, nativeMarket: markets.externalId, nativeEvent: events.externalId,
      identityKind: markets.eventIdentityKind, eventVenue: events.providerCode,
      title: markets.title, url: markets.officialLink, rules: markets.settlementRules,
      mapping: underlyingMarketMappings,
    }).from(markets).innerJoin(events, eq(markets.eventId, events.id))
      .leftJoin(underlyingMarketMappings, eq(underlyingMarketMappings.marketId, markets.id)).where(eq(markets.id, path.data.marketId))
    if (!market || market.eventVenue !== market.venue || market.identityKind !== 'provider_native') {
      return reply.code(404).send({ error: { code: 'research_context_not_found' } })
    }
    const entry = catalog(market) ?? (input.data.asOf ? undefined : fromUnderlyingMapping(market))
    if (!entry) return reply.code(404).send({ error: { code: 'research_context_not_found' } })
    const context = entry.context
    const base = {
      schemaVersion: 2, eventId: market.eventId, marketId: path.data.marketId, venue: market.venue,
      nativeEvent: market.nativeEvent, nativeMarket: market.nativeMarket, marketTitle: input.data.asOf ? entry.contract.conditions : market.title,
      mode: input.data.asOf ? 'knowledge_time' : 'retrospective',
      asOf: new Date(cutoff).toISOString(), category: context.category,
      contract: entry.contract, association: { reviewedAt: entry.reviewedAt, availableBy: entry.availableBy ?? null, availabilityEvidence: entry.availabilityEvidence ?? null },
      facts: [], spot: null, game: null,
    }
    if (input.data.asOf && Date.parse(entry.availableBy ?? entry.reviewedAt) > cutoff) {
      // The rule and relationship are themselves ineligible. Withhold even the category and current title.
      return reply.code(404).send({ error: { code: 'research_context_not_found' } })
    }
    if ((input.data.from || input.data.through) && context.category !== 'crypto') {
      return reply.code(422).send({ error: { code: 'invalid_context_scope' } })
    }
    const disconnect = new AbortController()
    const abort = () => disconnect.abort()
    reply.raw.once('close', abort)
    try {
      if (context.category === 'economics') {
        const releases = [...new Set(context.releaseDates)].filter((date) => Date.parse(date) <= cutoff)
        const facts = publishedFactsAt(await contextRead(Promise.all(releases.map((date) => sources.fed(date))), disconnect.signal), cutoff)
        return { ...base, facts, coverage: facts.length ? 'published_evidence' : 'before_evidence' }
      }
      if (context.category === 'sports') {
        // The current game center cannot reconstruct a previously published schedule or result vintage.
        if (input.data.asOf) return { ...base, coverage: 'publication_time_unknown' }
        const game = await contextRead(sources.nfl(context), disconnect.signal)
        return { ...base, game, coverage: 'official_game_center' }
      }
      if (input.data.asOf || !prices) {
        return { ...base, coverage: input.data.asOf ? 'publication_time_unknown' : 'spot_source_disabled' }
      }
      const range = researchRange(now, entry.contract.observationThrough, input.data.from, input.data.through)
      if (!range) return reply.code(422).send({ error: { code: 'invalid_context_scope' } })
      const archive = await contextRead(prices.historyArchive(context.asset, 'USD', range.start, range.end), disconnect.signal)
      const byTimestamp = new Map<number, number | null>()
      for (const [timestamp, value] of archive.points) {
        if (!Number.isSafeInteger(timestamp) || timestamp < range.start || timestamp > range.end || !Number.isFinite(value) || value <= 0) continue
        byTimestamp.set(timestamp, byTimestamp.has(timestamp) && byTimestamp.get(timestamp) !== value ? null : value)
      }
      const points = [...byTimestamp.entries()].sort(([a], [b]) => a - b)
        .flatMap(([timestamp, value]) => value === null ? [] : [{ observedAt: new Date(timestamp).toISOString(), value }])
      return { ...base, coverage: points.length ? 'retrospective_archive' : 'no_spot_observations',
        spot: points.length ? { asset: context.asset, name: context.name, unit: 'USD', sourceUrl: 'https://www.coingecko.com/en/coins/' + context.asset,
          source: 'CoinGecko', from: new Date(range.start).toISOString(), through: new Date(range.end).toISOString(),
          retrievedAt: archive.retrievedAt, points } : null }
    } catch (error) {
      if (disconnect.signal.aborted) return reply.hijack()
      if (error instanceof BenchmarkUpstreamError && error.retryAfterSeconds) reply.header('Retry-After', error.retryAfterSeconds)
      return reply.code(503).send({ error: { code: 'research_source_unavailable' } })
    } finally {
      reply.raw.removeListener('close', abort)
    }
  })
}

function fromUnderlyingMapping(market: { mapping: typeof underlyingMarketMappings.$inferSelect | null;
  rules: string | null; url: typeof markets.$inferSelect.officialLink; venue: string; nativeMarket: string; nativeEvent: string }) {
  const { mapping } = market
  if (!mapping || mapping.review !== 'maintainer_reviewed' || !market.rules || !market.url) return undefined
  const context = mappedAsset(mapping.underlying)
  if (!context) return undefined
  const venue = z.enum(['polymarket', 'kalshi', 'jupiter', 'hyperliquid']).safeParse(market.venue)
  if (!venue.success) return undefined
  const entry: Association = {
    venue: venue.data, nativeMarket: market.nativeMarket, nativeEvent: market.nativeEvent,
    reviewedAt: mapping.reviewedAt.toISOString(), status: 'reviewed', context,
    contract: { conditions: market.rules, url: market.url.url, reference: mapping.settlementSource,
      observationFrom: mapping.observationStartsAt?.toISOString(), observationThrough: mapping.observationEndsAt?.toISOString() },
  }
  return entry
}

function contextRead<T>(pending: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
