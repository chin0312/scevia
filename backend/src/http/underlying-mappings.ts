import { and, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { instruments, markets, underlyingMarketMappings } from '../db/schema.js'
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
}
