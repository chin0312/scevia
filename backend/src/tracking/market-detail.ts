import { demoMarketAt, readDemoDataset } from '../demo/dataset.js'
import { classifyMarket } from './classification.js'
import { boundNavigation } from './catalog-navigation.js'
import { reviewedEvent, reviewedEventsByMarket } from './reviewed-classification.js'
import { readEventRelationships } from './event-relationships.js'
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { events, instruments, instrumentUpstreamReferences, markets, portfolios, reviewedBinaryRules, underlyingMarketMappings } from '../db/schema.js'
import { parseKalshiLink } from '../providers/kalshi/market-data.js'
import { parseCatalogLink } from './market-link.js'
import { lifecycleAt, verifiedBinaryResolution } from './lifecycle.js'

const detailId = z.object({ id: z.uuid() })
const detailIds = z.string().max(2000).transform((value) => [...new Set(value.split(','))]).pipe(z.array(z.uuid()).min(1).max(50))
const detailPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
}).strict()

/** The approved Sample dataset's category for a canonical market it lists (same venue and native market), as of a
 *  cutoff. The Sample's categories are the classification Overview, Analytics and Risk use for those markets. */
export function approvedSampleCategories(settings: { path: string; cacheMs: number; allowFixture: boolean } | undefined) {
  let cache: { value: Promise<Awaited<ReturnType<typeof readDemoDataset>> | null>; expires: number } | undefined
  return async (provider: string, nativeMarket: string, cutoff: string): Promise<string | null> => {
    if (!settings) return null
    if (!cache || cache.expires <= Date.now()) cache = { value: readDemoDataset(settings.path, settings.allowFixture).catch(() => null), expires: Date.now() + settings.cacheMs }
    const dataset = await cache.value
    const row = dataset?.manifest.markets.find((market) => market.provider === provider && market.nativeMarket === nativeMarket)
    return row && row.retrievedAt <= cutoff ? row.category : null
  }
}

export function registerMarketDetail(app: FastifyInstance, db: Database, sampleCategory: (provider: string, nativeMarket: string, cutoff: string) => Promise<string | null> = async () => null) {
  // Names of several events at once (lists that label outcomes by their event), with the same owner checks as the
  // event detail. Events the owner can't read are omitted, never guessed.
  app.get('/market-events/names', async (request, reply) => {
    const query = z.object({ ids: z.string().max(4000).transform((value) => [...new Set(value.split(','))]).pipe(z.array(z.uuid()).min(1).max(100)) })
      .strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    return db.transaction(async (tx) => {
      const rows = await tx.select().from(events).where(inArray(events.id, query.data.ids))
      const counts = new Map((await tx.select({ event: markets.eventId, count: sql<number>`count(*)::int` }).from(markets)
        .where(inArray(markets.eventId, rows.map((row) => row.id))).groupBy(markets.eventId)).map((row) => [row.event, row.count]))
      const items = []
      for (const event of rows) {
        if (!await catalogIdentity(tx, request.principalId!, event.externalId)) continue
        items.push({ id: event.id, name: event.name, providerCode: event.providerCode, marketCount: counts.get(event.id) ?? 0 })
      }
      return { items: items.sort((a, b) => a.id.localeCompare(b.id)), context: 'current_catalog_metadata' }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get('/market-events/:id', async (request, reply) => {
    const params = detailId.safeParse(request.params)
    const page = detailPage.safeParse(request.query)
    if (!params.success || !page.success) return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    const detail = await db.transaction((tx) => eventDetail(tx, request.principalId!, params.data.id, page.data.limit, page.data.offset),
      { isolationLevel: 'repeatable read', accessMode: 'read only' })
    return detail ?? reply.code(404).send({ error: { code: 'not_found' } })
  })

  // Several event or market details at once (lists that show many: Risk's held events, Overview's closed markets), each
  // exactly as its own detail route returns it (first page of an event's markets), read in one snapshot. An id the
  // owner can't read, or that doesn't exist, is listed as not found, never guessed.
  app.get('/market-events/details', async (request, reply) => {
    const query = z.object({ ids: detailIds }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    return db.transaction(async (tx) => {
      const items = []
      for (const id of query.data.ids) {
        const detail = await eventDetail(tx, request.principalId!, id, 30, 0)
        items.push(detail ? { id, status: 'available' as const, detail } : { id, status: 'not_found' as const })
      }
      return { items, context: 'current_catalog_metadata' }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get('/markets/details', async (request, reply) => {
    const query = z.object({ ids: detailIds, asOf: z.iso.datetime().optional() }).strict().safeParse(request.query)
    if (!query.success || query.data.asOf && Date.parse(query.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    }
    const cutoff = new Date(query.data.asOf ?? Date.now()).toISOString()
    return db.transaction(async (tx) => {
      const items = []
      for (const id of query.data.ids) {
        const detail = await marketDetail(tx, request.principalId!, id, cutoff, sampleCategory)
        items.push(detail ? { id, status: 'available' as const, detail } : { id, status: 'not_found' as const })
      }
      return { items, asOf: cutoff, context: 'current_catalog_metadata' }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get('/markets/:id', async (request, reply) => {
    const params = detailId.safeParse(request.params)
    const query = z.object({ asOf: z.iso.datetime().optional() }).strict().safeParse(request.query)
    if (!params.success || !query.success || query.data.asOf && Date.parse(query.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_market_detail_request' } })
    }
    const cutoff = new Date(query.data.asOf ?? Date.now()).toISOString()
    const detail = await db.transaction((tx) => marketDetail(tx, request.principalId!, params.data.id, cutoff, sampleCategory),
      { isolationLevel: 'repeatable read', accessMode: 'read only' })
    return detail ?? reply.code(404).send({ error: { code: 'not_found' } })
  })
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]

/** An event's detail with the first page of its markets, or null when it doesn't exist or the owner can't read it. */
async function eventDetail(tx: Tx, ownerId: string, id: string, limit: number, offset: number) {
  const [event] = await tx.select().from(events).where(eq(events.id, id))
  if (!event) return null
  const identity = await catalogIdentity(tx, ownerId, event.externalId)
  if (!identity) return null
  const constituents = await tx.select().from(markets).where(eq(markets.eventId, id))
    .orderBy(asc(markets.id)).limit(limit + 1).offset(offset)
  const canonical = await canonicalEvent(tx, event, identity)
  const relationships = canonical ? await reviewedRelationships(tx, canonical, new Date()) : []
  const link = identity.kind === 'sample_capture'
    ? identity.capture.markets.filter((row) => row.provider === event.providerCode && row.nativeEvent === identity.nativeId)
      .map((row) => verifiedLink(row.publicLink, event.providerCode, 'event', identity.nativeId)).find(Boolean)
    : undefined
  const [eventLink] = canonical && canonical !== event.id ? await tx.select({ link: events.officialLink }).from(events)
    .where(eq(events.id, canonical)) : [{ link: event.officialLink }]
  const categories = identity.kind === 'sample_capture'
    ? [...new Set(identity.capture.markets.filter((market) => market.provider === event.providerCode && market.nativeEvent === identity.nativeId)
      .map((market) => market.category))]
    : (await tx.selectDistinct({ category: markets.category }).from(markets).where(eq(markets.eventId, id)).limit(2)).map((row) => row.category)
  const reviewedClass = await reviewedEvent(tx, canonical ?? event.id, new Date())
  return { event, classification: classifyMarket(event.providerCode, identity.nativeId,
    categories.length === 1 ? categories[0] ?? null : null, event.resolvesAt, new Date().toISOString(), undefined, false, event.name, reviewedClass),
    navigation: boundNavigation(eventLink?.link, 'event') ?? link ?? venueNavigation(event.providerCode), identity: { kind: identity.kind, nativeId: identity.nativeId }, canonicalEventId: canonical, markets: constituents.slice(0, limit), limit, offset,
    nextOffset: constituents.length > limit && offset + limit <= 10_000 ? offset + limit : null,
    relationships, context: 'current_catalog_metadata' }
}

/** A market's detail at `cutoff`, or null when it doesn't exist or the owner can't read it. */
async function marketDetail(tx: Tx, ownerId: string, id: string, cutoff: string, sampleCategory: (provider: string, nativeMarket: string, cutoff: string) => Promise<string | null>) {
  const [identity] = await tx.select({ market: markets, event: events }).from(markets)
    .innerJoin(events, eq(markets.eventId, events.id)).where(eq(markets.id, id))
  if (!identity) return null
  const { market, event } = identity
  const nativeIdentity = await catalogIdentity(tx, ownerId, market.externalId)
  if (!nativeIdentity) return null
  const [canonical] = nativeIdentity.kind === 'sample_capture'
    ? await tx.select({ id: markets.id, link: markets.officialLink }).from(markets).where(and(eq(markets.providerCode, market.providerCode),
      eq(markets.externalId, nativeIdentity.nativeId), sql`${markets.settlementAssetCode} is not distinct from ${market.settlementAssetCode}`))
    : [{ id: market.id, link: market.officialLink }]
  const outcomes = await tx.select().from(instruments).where(eq(instruments.marketId, market.id))
    .orderBy(asc(instruments.id)).limit(101)
  const nativeOutcome = (externalId: string) => nativeIdentity.kind === 'sample_capture'
    ? externalId.startsWith(nativeIdentity.prefix) ? externalId.slice(nativeIdentity.prefix.length) : null
    : externalId
  const nativeOutcomes = outcomes.flatMap((outcome) => nativeOutcome(outcome.externalId) ?? [])
  const canonicalOutcomes = nativeIdentity.kind === 'sample_capture' && canonical && nativeOutcomes.length
    ? await tx.select().from(instruments).where(and(eq(instruments.marketId, canonical.id), inArray(instruments.externalId, nativeOutcomes)))
    : outcomes
  const eventAlias = await catalogIdentity(tx, ownerId, event.externalId)
  const canonicalEventId = eventAlias ? await canonicalEvent(tx, event, eventAlias) : null
  const journal = (await lifecycleAt(tx, [canonical?.id ?? market.id], cutoff, 501)).get(canonical?.id ?? market.id) ?? []
  const complete = journal.length <= 500
  const latest = complete ? journal.at(-1) : undefined
  const verified = complete ? verifiedBinaryResolution(journal, market.providerCode, cutoff) : null
  const relationships = canonicalEventId ? await reviewedRelationships(tx, canonicalEventId, new Date()) : []
  // The market's own page where the venue has one; otherwise its event's page (Kalshi lists a market on its event).
  const [canonicalEventRow] = canonicalEventId ? await tx.select({ link: events.officialLink }).from(events).where(eq(events.id, canonicalEventId)) : []
  const canonicalEventLink = canonicalEventRow?.link ?? undefined
  const capturedCategory = nativeIdentity.kind === 'sample_capture'
    ? demoMarketAt(nativeIdentity.historicalCapture, market.providerCode, market.externalId, cutoff)?.asOf?.category
    : market.category ? null : await sampleCategory(market.providerCode, market.externalId, cutoff)
  const captureLink = nativeIdentity.kind === 'sample_capture'
    ? nativeIdentity.capture.markets.find((row) => row.provider === market.providerCode && row.nativeMarket === nativeIdentity.nativeId)?.publicLink
    : undefined
  const upstreamRows = market.providerCode === 'jupiter' && canonicalOutcomes.length ? await tx.select({
    venue: instrumentUpstreamReferences.venue, nativeMarket: instrumentUpstreamReferences.nativeMarket,
  }).from(instrumentUpstreamReferences).where(inArray(instrumentUpstreamReferences.instrumentId, canonicalOutcomes.map((row) => row.id))) : []
  const upstreamIdentity = upstreamRows[0]
  const exactUpstream = upstreamIdentity?.nativeMarket && upstreamRows.length === canonicalOutcomes.length
    && upstreamRows.every((row) => row.venue === upstreamIdentity.venue && row.nativeMarket === upstreamIdentity.nativeMarket)
    ? { venue: upstreamIdentity.venue, nativeMarket: upstreamIdentity.nativeMarket } : null
  const [upstream] = exactUpstream ? await tx.select({ market: markets.officialLink, event: events.officialLink }).from(markets)
      .innerJoin(events, eq(events.id, markets.eventId)).where(and(eq(markets.providerCode, exactUpstream.venue),
        eq(markets.externalId, exactUpstream.nativeMarket))) : []
  const upstreamNavigation = exactUpstream ? {
    venue: exactUpstream.venue, nativeMarket: exactUpstream.nativeMarket,
    market: boundNavigation(upstream?.market, 'market') ?? venueNavigation(exactUpstream.venue),
    event: boundNavigation(upstream?.event, 'event'),
  } : null
  const [underlying] = canonical ? await tx.select().from(underlyingMarketMappings).where(and(eq(underlyingMarketMappings.marketId, canonical.id),
    eq(underlyingMarketMappings.review, 'maintainer_reviewed'), lte(underlyingMarketMappings.reviewedAt, new Date(cutoff)))) : []
  const [binary] = canonical ? await tx.select({ id: reviewedBinaryRules.marketId }).from(reviewedBinaryRules)
    .where(and(eq(reviewedBinaryRules.marketId, canonical.id), lte(reviewedBinaryRules.reviewedAt, new Date(cutoff)))) : []
  return { ...identity, upstreamNavigation, navigation: boundNavigation(canonical?.link, 'market') ?? verifiedLink(captureLink, market.providerCode, 'market', nativeIdentity.nativeId)
    ?? boundNavigation(canonicalEventLink, 'event') ?? venueNavigation(market.providerCode), identity: { kind: nativeIdentity.kind, nativeId: nativeIdentity.nativeId }, canonicalEventId,
    canonicalMarketId: canonical?.id ?? null, outcomes: outcomes.slice(0, 100).map((outcome) => ({
      ...outcome, canonicalInstrumentId: canonical ? canonicalOutcomes.find((row) =>
        row.externalId === nativeOutcome(outcome.externalId) && row.settlementAssetCode === outcome.settlementAssetCode
        && (row.outcomeType === outcome.outcomeType || market.providerCode === 'jupiter'
          && ((row.outcomeType === 'up' && outcome.outcomeType === 'yes') ||
            (row.outcomeType === 'down' && outcome.outcomeType === 'no'))))?.id ?? null : null,
    })), outcomesTruncated: outcomes.length > 100, relationships, asOf: cutoff,
    classification: classifyMarket(market.providerCode, eventAlias?.nativeId ?? event.externalId, market.category ?? capturedCategory ?? null,
      latest?.expectedResolutionAt ?? (event.updatedAt.toISOString() <= cutoff ? event.resolvesAt : null), cutoff, underlying, Boolean(binary), market.title,
      canonical ? (await reviewedEventsByMarket(tx, [canonical.id], cutoff)).get(canonical.id) ?? null : null, market.title + ' ' + event.name),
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
}

async function reviewedRelationships(db: Pick<Database, 'select' | 'selectDistinctOn'>, id: string, cutoff: Date) {
  return (await readEventRelationships(db, [id], cutoff, false, 100))
    .filter((row) => row.review === 'confirmed').slice(0, 100)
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
  const [capture] = await db.select({ demo: portfolios.demo }).from(portfolios).where(and(
    eq(portfolios.ownerId, ownerId), sql`coalesce(${portfolios.demo}->>'catalogRevision', ${portfolios.demo}->>'revision') = ${revision}`,
  )).limit(1)
  return capture?.demo ? { kind: 'sample_capture' as const, nativeId, capture: capture.demo.dataset, historicalCapture: capture.demo, prefix: 'simulation:' + revision + ':' } : null
}

async function canonicalEvent(db: Pick<Database, 'select'>, event: typeof events.$inferSelect,
  identity: NonNullable<Awaited<ReturnType<typeof catalogIdentity>>>) {
  if (identity.kind === 'canonical') return event.id
  const [canonical] = await db.select({ id: events.id }).from(events).where(and(
    eq(events.providerCode, event.providerCode), eq(events.externalId, identity.nativeId),
  ))
  return canonical?.id ?? null
}

function verifiedLink(url: string | undefined, provider: string, kind: 'market' | 'event', nativeId: string) {
  // The Kalshi parser exposes the ticker. Slug-only Polymarket links require a separate provider identity binding.
  if (!url || provider !== 'kalshi') return null
  const parsed = parseCatalogLink(url)
  return parsed.status === 'supported' && parsed.provider === provider && parsed.kind === kind && parseKalshiLink(parsed.url).ticker === nativeId
    ? { kind, url: parsed.url } : null
}

function venueNavigation(provider: string) {
  const urls = new Map([
    ['polymarket', 'https://polymarket.com/'],
    ['kalshi', 'https://kalshi.com/'],
    ['jupiter', 'https://jup.ag/'],
    ['hyperliquid', 'https://app.hyperliquid.xyz/'],
  ])
  const url = urls.get(provider)
  return url ? { kind: 'venue', url } : null
}
