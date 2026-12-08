import { and, eq, isNull, or } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { events, instruments, markets, reviewedBinaryRules, reviewedEventClassifications, reviewedSettlementConstraints, underlyingMarketMappings } from '../db/schema.js'
import { eventRegions, reviewedSubcategories, reviewedUnderlyings } from '../tracking/classification.js'
import { underlyingAssets, underlyingConditions } from '../analytics/underlying-stress.js'

const decimal = z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/)
const mappingBody = z.object({
  marketId: z.uuid(), underlying: z.enum(underlyingAssets), condition: z.enum(underlyingConditions),
  threshold: decimal.nullable(), referenceId: z.string().min(1).max(80),
  observationStartsAt: z.iso.datetime({ offset: true }).nullable(), observationEndsAt: z.iso.datetime({ offset: true }).nullable(),
  requiredTouchSeconds: z.number().int().min(1).max(31_536_000).optional(),
  settlementSource: z.string().trim().min(3).max(200), yesOutcome: z.enum(['condition_true', 'condition_false']),
  evidence: z.string().trim().min(10).max(2000),
}).strict().superRefine((value, context) => {
  if (value.requiredTouchSeconds !== undefined && !value.condition.startsWith('touch_')) {
    context.addIssue({ code: 'custom', path: ['requiredTouchSeconds'], message: 'touch_duration_scope' })
  }
  const thresholdNeeded = !['close_up', 'close_down'].includes(value.condition)
  if (thresholdNeeded !== (value.threshold !== null)) context.addIssue({ code: 'custom', path: ['threshold'], message: 'threshold_scope' })
  if (!thresholdNeeded && !value.observationStartsAt) context.addIssue({ code: 'custom', path: ['observationStartsAt'], message: 'opening_required' })
  if (value.observationStartsAt && value.observationEndsAt && value.observationStartsAt >= value.observationEndsAt) {
    context.addIssue({ code: 'custom', path: ['observationEndsAt'], message: 'window_order' })
  }
})

/**
 * Maintainer-reviewed links between one canonical binary market and an underlying price condition. A mapping
 * is a statement of the market's written settlement rule, with its evidence; it is never inferred from a title.
 */
export function registerUnderlyingMappings(app: FastifyInstance, db: Database) {
  app.put('/underlying-mappings', { bodyLimit: 8192 }, async (request, reply) => {
    const body = mappingBody.safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_underlying_mapping' } })
    const legs = await db.select({ side: instruments.outcomeType }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
      .where(eq(markets.id, body.data.marketId)).limit(3)
    if (legs.length !== 2 || !legs.some((leg) => leg.side === 'yes') || !legs.some((leg) => leg.side === 'no')) {
      return reply.code(422).send({ error: { code: 'binary_market_required' } })
    }
    const value = { ...body.data, requiredTouchSeconds: body.data.requiredTouchSeconds ?? null, observationStartsAt: body.data.observationStartsAt ? new Date(body.data.observationStartsAt) : null,
      observationEndsAt: body.data.observationEndsAt ? new Date(body.data.observationEndsAt) : null, review: 'maintainer_reviewed', reviewedAt: new Date() }
    await db.insert(underlyingMarketMappings).values(value).onConflictDoUpdate({ target: underlyingMarketMappings.marketId, set: value })
    return { marketId: body.data.marketId, review: value.review, reviewedAt: value.reviewedAt.toISOString() }
  })

  app.get('/underlying-mappings', async (request, reply) => {
    const query = z.object({ underlying: z.enum(underlyingAssets).optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_underlying_scope' } })
    const rows = await db.select({ mapping: underlyingMarketMappings, market: markets.externalId, provider: markets.providerCode, title: markets.title })
      .from(underlyingMarketMappings).innerJoin(markets, eq(markets.id, underlyingMarketMappings.marketId))
      .where(and(query.data.underlying ? eq(underlyingMarketMappings.underlying, query.data.underlying) : undefined)).limit(500)
    return { items: rows.map(({ mapping, ...market }) => ({ ...mapping, ...market, observationStartsAt: mapping.observationStartsAt?.toISOString() ?? null,
      observationEndsAt: mapping.observationEndsAt?.toISOString() ?? null, reviewedAt: mapping.reviewedAt.toISOString() })) }
  })

  /**
   * Maintainer review that a native market settles as a standard binary: exactly one of YES and NO pays one
   * settlement-asset unit. The settlement solver and Risk use only reviewed rules. A rule is recorded once and
   * never moved in time, so earlier analyses keep their knowledge boundary; a conflicting re-review is rejected.
   */
  app.put('/reviewed-binary-rules', { bodyLimit: 4096 }, async (request, reply) => {
    const body = z.object({ marketId: z.uuid(), evidence: z.string().trim().min(10).max(2000) }).strict().safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_binary_rule' } })
    const legs = await db.select({ id: instruments.id, side: instruments.outcomeType, asset: instruments.settlementAssetCode,
      market: markets.externalId, marketAsset: markets.settlementAssetCode }).from(instruments)
      .innerJoin(markets, eq(markets.id, instruments.marketId)).where(eq(markets.id, body.data.marketId)).limit(3)
    const yes = legs.find((leg) => leg.side === 'yes')
    const no = legs.find((leg) => leg.side === 'no')
    if (legs.length !== 2 || !yes || !no || !yes.marketAsset || legs.some((leg) => leg.asset !== yes.marketAsset)) {
      return reply.code(422).send({ error: { code: 'binary_market_required' } })
    }
    if (yes.market.startsWith('simulation:')) return reply.code(422).send({ error: { code: 'native_market_required' } })
    const value = { marketId: body.data.marketId, yesInstrumentId: yes.id, noInstrumentId: no.id, assetCode: yes.marketAsset,
      evidence: body.data.evidence, reviewedAt: new Date() }
    await db.insert(reviewedBinaryRules).values(value).onConflictDoNothing()
    const [stored] = await db.select().from(reviewedBinaryRules).where(eq(reviewedBinaryRules.marketId, body.data.marketId)).limit(1)
    if (!stored || stored.yesInstrumentId !== yes.id || stored.noInstrumentId !== no.id || stored.assetCode !== yes.marketAsset) {
      return reply.code(409).send({ error: { code: 'binary_rule_conflict' } })
    }
    return { marketId: stored.marketId, yes: stored.yesInstrumentId, no: stored.noInstrumentId, asset: stored.assetCode,
      evidence: stored.evidence, reviewedAt: stored.reviewedAt.toISOString() }
  })

  app.get('/reviewed-binary-rules', async (request, reply) => {
    const query = z.object({ market: z.uuid().optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_binary_rule_scope' } })
    const rows = await db.select({ rule: reviewedBinaryRules, provider: markets.providerCode, market: markets.externalId, title: markets.title })
      .from(reviewedBinaryRules).innerJoin(markets, eq(markets.id, reviewedBinaryRules.marketId))
      .where(query.data.market ? eq(reviewedBinaryRules.marketId, query.data.market) : undefined).limit(500)
    return { items: rows.map(({ rule, ...market }) => ({ marketId: rule.marketId, yes: rule.yesInstrumentId, no: rule.noInstrumentId,
      asset: rule.assetCode, evidence: rule.evidence, reviewedAt: rule.reviewedAt.toISOString(), ...market })) }
  })
}

/**
 * Maintainer review of a native event's geography and subject, from the venue's own rules or series (e.g. "the
 * Federal Open Market Committee's decision" → North America, monetary policy). It fills only what exact venue series
 * rules leave unclassified, is recorded once and never moved in time; a conflicting re-review is rejected.
 */
export function registerReviewedEventClassifications(app: FastifyInstance, db: Database) {
  app.put('/reviewed-event-classifications', { bodyLimit: 4096 }, async (request, reply) => {
    const body = z.object({ eventId: z.uuid(), region: z.enum(eventRegions.filter((r) => r !== 'Unclassified') as [string, ...string[]]),
      subcategory: z.enum(reviewedSubcategories).nullable(), underlying: z.enum(reviewedUnderlyings).nullable().optional(),
      evidence: z.string().trim().min(10).max(2000) }).strict().safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_event_classification' } })
    const [event] = await db.select({ id: events.id, externalId: events.externalId }).from(events).where(eq(events.id, body.data.eventId)).limit(1)
    if (!event) return reply.code(404).send({ error: { code: 'not_found' } })
    if (event.externalId.startsWith('simulation:')) return reply.code(422).send({ error: { code: 'native_event_required' } })
    const underlying = body.data.underlying ?? null
    const now = new Date()
    await db.insert(reviewedEventClassifications).values({ ...body.data, underlying, underlyingReviewedAt: underlying === null ? null : now, reviewedAt: now }).onConflictDoNothing()
    let [stored] = await db.select().from(reviewedEventClassifications).where(eq(reviewedEventClassifications.eventId, event.id)).limit(1)
    if (!stored || stored.region !== body.data.region || stored.subcategory !== body.data.subcategory) {
      return reply.code(409).send({ error: { code: 'event_classification_conflict' } })
    }
    // A later review may add the underlying an earlier one left open (with the same region and subject); it is known
    // from that review's own time, so earlier cutoffs keep it unclassified. A recorded underlying is never replaced.
    if (stored.underlying === null && underlying !== null) {
      [stored] = await db.update(reviewedEventClassifications).set({ underlying, underlyingReviewedAt: now, evidence: `${stored.evidence}\n${body.data.evidence}` })
        .where(and(eq(reviewedEventClassifications.eventId, event.id), isNull(reviewedEventClassifications.underlying))).returning()
      if (!stored) return reply.code(409).send({ error: { code: 'event_classification_conflict' } })
    }
    if (underlying !== null && stored.underlying !== underlying) return reply.code(409).send({ error: { code: 'event_classification_conflict' } })
    return { eventId: stored.eventId, region: stored.region, subcategory: stored.subcategory, underlying: stored.underlying, underlyingReviewedAt: stored.underlyingReviewedAt?.toISOString() ?? null, evidence: stored.evidence, reviewedAt: stored.reviewedAt.toISOString() }
  })

  /**
   * Maintainer review of how two reviewed binary markets settle together: `exclusive` (at most one YES, e.g. two teams
   * winning one championship), `equivalent` (the same YES condition on two venues) or `implies` (left YES ⇒ right YES).
   * Both markets need a reviewed binary rule. Recorded once and never moved in time.
   */
  app.put('/reviewed-settlement-constraints', { bodyLimit: 4096 }, async (request, reply) => {
    const body = z.object({ leftMarketId: z.uuid(), rightMarketId: z.uuid(), kind: z.enum(['equivalent', 'exclusive', 'implies']),
      evidence: z.string().trim().min(10).max(2000) }).strict().safeParse(request.body)
    if (!body.success || body.data.leftMarketId === body.data.rightMarketId) return reply.code(422).send({ error: { code: 'invalid_settlement_constraint' } })
    // Symmetric kinds are stored in one order so a pair is recorded once.
    const [left, right] = body.data.kind === 'implies' ? [body.data.leftMarketId, body.data.rightMarketId]
      : [body.data.leftMarketId, body.data.rightMarketId].sort() as [string, string]
    const rules = await db.select({ id: reviewedBinaryRules.marketId }).from(reviewedBinaryRules)
      .where(or(eq(reviewedBinaryRules.marketId, left), eq(reviewedBinaryRules.marketId, right)))
    if (rules.length !== 2) return reply.code(422).send({ error: { code: 'reviewed_binary_rules_required' } })
    await db.insert(reviewedSettlementConstraints).values({ leftMarketId: left, rightMarketId: right, kind: body.data.kind,
      evidence: body.data.evidence, reviewedAt: new Date() }).onConflictDoNothing()
    const [stored] = await db.select().from(reviewedSettlementConstraints).where(and(eq(reviewedSettlementConstraints.leftMarketId, left),
      eq(reviewedSettlementConstraints.rightMarketId, right), eq(reviewedSettlementConstraints.kind, body.data.kind))).limit(1)
    if (!stored) return reply.code(409).send({ error: { code: 'settlement_constraint_conflict' } })
    return { ...stored, reviewedAt: stored.reviewedAt.toISOString() }
  })

  app.get('/reviewed-event-classifications', async (request, reply) => {
    const query = z.object({ event: z.uuid().optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_event_classification_scope' } })
    const rows = await db.select({ row: reviewedEventClassifications, provider: events.providerCode, nativeEvent: events.externalId, name: events.name })
      .from(reviewedEventClassifications).innerJoin(events, eq(events.id, reviewedEventClassifications.eventId))
      .where(query.data.event ? eq(reviewedEventClassifications.eventId, query.data.event) : undefined).limit(500)
    return { items: rows.map(({ row, ...event }) => ({ ...row, reviewedAt: row.reviewedAt.toISOString(), ...event })) }
  })
}
