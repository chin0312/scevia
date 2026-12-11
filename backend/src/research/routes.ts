import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { BenchmarkUpstreamError, type BenchmarkData } from '../benchmarks/coingecko.js'
import type { Database } from '../db/client.js'
import { events, markets } from '../db/schema.js'
import { evidenceCheckedAt, publishedFactsAt, reviewedContext } from './catalog.js'

const params = z.object({ marketId: z.uuid() })
const query = z.object({ asOf: z.iso.datetime({ offset: true }).optional() }).strict()
const day = 86_400_000

export function registerContextRoutes(app: FastifyInstance, db: Database, prices?: Pick<BenchmarkData, 'history'>) {
  app.get('/markets/:marketId/research-context', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const path = params.safeParse(request.params)
    const input = query.safeParse(request.query)
    const now = Date.now()
    const cutoff = input.success && input.data.asOf ? Date.parse(input.data.asOf) : now
    if (!path.success || !input.success || !Number.isFinite(cutoff) || cutoff > now) {
      return reply.code(422).send({ error: { code: 'invalid_context_scope' } })
    }

    const [market] = await db.select({
      eventId: events.id, venue: markets.providerCode, nativeMarket: markets.externalId, nativeEvent: events.externalId,
      identityKind: markets.eventIdentityKind, eventVenue: events.providerCode,
    }).from(markets).innerJoin(events, eq(markets.eventId, events.id)).where(eq(markets.id, path.data.marketId))
    const entry = market && market.eventVenue === market.venue ? reviewedContext(market) : undefined
    if (!entry || !market) return reply.code(404).send({ error: { code: 'research_context_not_found' } })

    const { context } = entry
    const base = {
      schemaVersion: 1, eventId: market.eventId, marketId: path.data.marketId, venue: market.venue,
      nativeEvent: market.nativeEvent, nativeMarket: market.nativeMarket, asOf: new Date(cutoff).toISOString(),
      category: context.category, entity: context.entity,
      contract: { conditions: entry.conditions, terms: entry.terms ?? null, url: 'https://polymarket.com/event/' + entry.slug },
      evidenceCheckedAt,
    }
    if (context.category !== 'crypto') {
      const facts = publishedFactsAt(context.facts, cutoff)
      return { ...base, facts, spot: null, coverage: facts.length ? 'published_evidence' : 'before_evidence' }
    }

    // CoinGecko history provides observation timestamps, with no original publication/vintage clock.
    // Its archive may be inspected today, but is ineligible for historical knowledge-time reads.
    if (input.data.asOf || !prices) {
      return { ...base, facts: [], spot: null, coverage: input.data.asOf ? 'publication_time_unknown' : 'spot_source_disabled' }
    }
    const through = Date.parse(context.through)
    const from = through - 3 * day
    const disconnect = new AbortController()
    const abort = () => disconnect.abort()
    reply.raw.once('close', abort)
    try {
      const rows = await contextRead(prices.history(context.entity, 'USD', from, through), disconnect.signal)
      const byTimestamp = new Map<number, number | null>()
      for (const [timestamp, value] of rows) {
        if (!Number.isSafeInteger(timestamp) || timestamp < from || timestamp > through || !Number.isFinite(value) || value <= 0) continue
        byTimestamp.set(timestamp, byTimestamp.has(timestamp) && byTimestamp.get(timestamp) !== value ? null : value)
      }
      const points = [...byTimestamp.entries()].sort(([a], [b]) => a - b)
        .flatMap(([timestamp, value]) => value === null ? [] : [{ observedAt: new Date(timestamp).toISOString(), value }])
      return { ...base, facts: [], coverage: points.length ? 'retrospective_archive' : 'no_spot_observations',
        spot: points.length ? { unit: 'USD', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin',
          source: 'CoinGecko', from: new Date(from).toISOString(), through: context.through, readAt: new Date().toISOString(), points } : null }
    } catch (error) {
      if (disconnect.signal.aborted) return reply.hijack()
      if (error instanceof BenchmarkUpstreamError && error.retryAfterSeconds) reply.header('Retry-After', error.retryAfterSeconds)
      return reply.code(503).send({ error: { code: 'research_source_unavailable' } })
    } finally {
      reply.raw.removeListener('close', abort)
    }
  })
}

// Detach a disconnected client while allowing bounded shared upstream work to fill its cache.
function contextRead<T>(pending: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
