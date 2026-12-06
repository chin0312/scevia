import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../db/client.js'
import { instruments, markets, portfolios, providerAccounts } from '../../db/schema.js'
import type { JupiterForecastService } from './market-data.js'

export function registerJupiterActivity(app: FastifyInstance, database: Database,
  jupiter?: Pick<JupiterForecastService, 'ownerHistory'>) {
  app.get('/provider-accounts/:accountId/jupiter-activity', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!jupiter) return reply.code(503).send({ error: { code: 'jupiter_activity_disabled' } })
      const params = z.object({ accountId: z.uuid() }).safeParse(request.params)
      const query = z.object({ start: z.coerce.number().int().min(0).max(10000).default(0) }).strict().safeParse(request.query)
      if (!params.success || !query.success) return reply.code(422).send({ error: { code: 'invalid_jupiter_activity_scope' } })
      const [account] = await database.select({ owner: providerAccounts.externalAccountId }).from(providerAccounts)
        .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId)).where(and(
          eq(providerAccounts.id, params.data.accountId), eq(portfolios.ownerId, request.principalId!),
          eq(providerAccounts.providerCode, 'jupiter'), eq(providerAccounts.kind, 'public_wallet'),
          isNull(providerAccounts.disabledAt), isNull(portfolios.demo), eq(portfolios.simulationOnly, false))).limit(1)
      if (!account) return reply.code(404).send({ error: { code: 'not_found' } })
      try {
        const page = await jupiter.ownerHistory(account.owner, query.data.start, AbortSignal.timeout(8_000))
        const eventIds = [...new Set(page.events.map((row) => row.eventId))]
        const matching = eventIds.length ? await database.select({ eventId: markets.externalId, instrumentId: instruments.id,
          outcome: instruments.outcomeType }).from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
          .where(and(eq(markets.providerCode, 'jupiter'), inArray(markets.externalId, eventIds),
            eq(instruments.settlementAssetCode, 'USDC'))) : []
        const events = page.events.map((row) => ({ ...row, canonicalInstrumentId: matching.find((leg) => leg.eventId === row.eventId
          && row.marketId === row.eventId + '-' + leg.outcome.toUpperCase())?.instrumentId ?? null }))
        return { events, nextStart: page.hasNext && query.data.start + 20 <= 10000 ? query.data.start + 20 : null,
          coverage: 'provider_reported_partial', retrievedAt: page.retrievedAt, received: page.received,
          excluded: page.received - events.length, onChainVerification: 'not_established', reconciliation: 'not_posted' }
      } catch { return reply.code(502).send({ error: { code: 'jupiter_activity_unavailable' } }) }
    })
}
