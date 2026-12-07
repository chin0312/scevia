import { and, asc, eq, lte, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { eventRelationships, events, instruments, markets, portfolios } from '../db/schema.js'
import { lifecycleAt, verifiedBinaryResolution } from './lifecycle.js'

const detailId = z.object({ id: z.uuid() })
const detailPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
}).strict()

export function registerMarketDetail(app: FastifyInstance, db: Database) {
  app.get('/market-events/:id', async (request, reply) => {
    const params = detailId.safeParse(request.params)
    const page = detailPage.safeParse(request.query)
    if (!params.success || !page.success) return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    const { id } = params.data
    const { limit, offset } = page.data
    return db.transaction(async (tx) => {
      const [event] = await tx.select().from(events).where(eq(events.id, id))
      if (!event) return reply.code(404).send({ error: { code: 'not_found' } })
      const identity = await catalogIdentity(tx, request.principalId!, event.externalId)
      if (!identity) return reply.code(404).send({ error: { code: 'not_found' } })
      const constituents = await tx.select().from(markets).where(eq(markets.eventId, id))
        .orderBy(asc(markets.id)).limit(limit + 1).offset(offset)
      const relationships = await reviewedRelationships(tx, id, new Date())
      return { event, identity, markets: constituents.slice(0, limit), limit, offset,
        nextOffset: constituents.length > limit && offset + limit <= 10_000 ? offset + limit : null,
        relationships, context: 'current_catalog_metadata' }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get('/markets/:id', async (request, reply) => {
    const params = detailId.safeParse(request.params)
    const query = z.object({ asOf: z.iso.datetime().optional() }).strict().safeParse(request.query)
    if (!params.success || !query.success || query.data.asOf && Date.parse(query.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    }
    const cutoff = new Date(query.data.asOf ?? Date.now()).toISOString()
    return db.transaction(async (tx) => {
      const [identity] = await tx.select({ market: markets, event: events }).from(markets)
        .innerJoin(events, eq(markets.eventId, events.id)).where(eq(markets.id, params.data.id))
      if (!identity) return reply.code(404).send({ error: { code: 'not_found' } })
      const { market, event } = identity
      const nativeIdentity = await catalogIdentity(tx, request.principalId!, market.externalId)
      if (!nativeIdentity) return reply.code(404).send({ error: { code: 'not_found' } })
      const [canonical] = nativeIdentity.kind === 'sample_capture'
        ? await tx.select({ id: markets.id }).from(markets).where(and(eq(markets.providerCode, market.providerCode),
          eq(markets.externalId, nativeIdentity.nativeId), sql`${markets.settlementAssetCode} is not distinct from ${market.settlementAssetCode}`))
        : [{ id: market.id }]
      const outcomes = await tx.select().from(instruments).where(eq(instruments.marketId, market.id))
        .orderBy(asc(instruments.id)).limit(101)
      const journal = (await lifecycleAt(tx, [market.id], cutoff, 501)).get(market.id) ?? []
      const complete = journal.length <= 500
      const latest = complete ? journal.at(-1) : undefined
      const verified = complete ? verifiedBinaryResolution(journal, market.providerCode, cutoff) : null
      const relationships = await reviewedRelationships(tx, event.id, new Date())
      return { ...identity, identity: nativeIdentity, canonicalMarketId: canonical?.id ?? null, outcomes: outcomes.slice(0, 100), outcomesTruncated: outcomes.length > 100, relationships, asOf: cutoff,
        metadataContext: 'current_catalog_metadata', lifecycleContext: 'locally_observed_by_cutoff',
        lifecycle: latest?.lifecycle ?? null,
        tradingWindow: {
          opensAt: complete ? journalTime(journal.map((row) => row.tradingOpensAt)) : null,
          closesAt: complete ? journalTime(journal.map((row) => row.tradingClosesAt)) : null,
          expectedResolutionAt: latest?.expectedResolutionAt ?? null,
        },
        resolution: verified ? { evidenceRevision: verified.revision, retrievedAt: verified.retrievedAt, ...verified.resolution } : null,
        lifecycleEvidenceStatus: !complete ? 'work_limit' : latest ? 'available' : 'unavailable',
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })
}

function reviewedRelationships(db: Pick<Database, 'select'>, id: string, cutoff: Date) {
  return db.select().from(eventRelationships).where(and(
    or(eq(eventRelationships.eventAId, id), eq(eventRelationships.eventBId, id)),
    eq(eventRelationships.review, 'confirmed'), lte(eventRelationships.createdAt, cutoff),
  )).orderBy(asc(eventRelationships.id)).limit(100)
}

function journalTime(values: Array<Date | null>) {
  const timestamps = [...new Set(values.flatMap((date) => date ? [date.toISOString()] : []))]
  return { value: timestamps.length === 1 ? timestamps[0] : null,
    status: timestamps.length > 1 ? 'conflicting' : timestamps.length ? 'established' : 'unavailable' }
}

async function catalogIdentity(db: Pick<Database, 'select'>, ownerId: string, externalId: string) {
  if (!externalId.startsWith('simulation:')) return { kind: 'canonical' as const, nativeId: externalId }
  const alias = /^simulation:([a-f0-9]{64}):(.+)$/.exec(externalId)
  const [, revision, nativeId] = alias ?? []
  if (!revision || !nativeId) return null
  const [capture] = await db.select({ id: portfolios.id }).from(portfolios).where(and(
    eq(portfolios.ownerId, ownerId), sql`${portfolios.demo}->>'revision' = ${revision}`,
  )).limit(1)
  return capture ? { kind: 'sample_capture' as const, nativeId } : null
}
