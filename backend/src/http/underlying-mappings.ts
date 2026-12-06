import { and, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { instruments, markets, reviewedBinaryRules, underlyingMarketMappings } from '../db/schema.js'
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
