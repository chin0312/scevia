import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../db/client.js'
import { instruments, markets, portfolios, providerAccounts } from '../../db/schema.js'
import type { HeliusMintVerifier } from './solana.js'
import { jupiterForecastId, type JupiterForecastService } from './market-data.js'

export function registerJupiterActivity(app: FastifyInstance, database: Database,
  jupiter?: Pick<JupiterForecastService, 'ownerHistory'> & Partial<Pick<JupiterForecastService, 'tradingStatus'>>,
  helius?: Pick<HeliusMintVerifier, 'forecastArchive'>) {
  app.get('/market-evidence/jupiter/trading-status', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      if (!jupiter?.tradingStatus) return reply.code(503).send({ error: { code: 'jupiter_market_data_disabled' } })
      try { return await jupiter.tradingStatus(AbortSignal.timeout(8_000)) }
      catch { return reply.code(502).send({ error: { code: 'jupiter_trading_status_unavailable' } }) }
    })

  app.get('/market-evidence/jupiter/:eventId/chain-history', { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!helius || !jupiter) return reply.code(503).send({ error: { code: 'jupiter_chain_history_disabled' } })
      const params = z.object({ eventId: z.string().regex(jupiterForecastId) }).safeParse(request.params)
      const query = z.object({ from: z.iso.datetime({ offset: true }), through: z.iso.datetime({ offset: true }),
        cursor: z.string().regex(/^\d{1,16}:\d{1,10}$/).optional() }).strict().safeParse(request.query)
      if (!params.success || !query.success) return reply.code(422).send({ error: { code: 'invalid_jupiter_chain_history_scope' } })
      const from = new Date(query.data.from)
      const through = new Date(query.data.through)
      if (Math.ceil(from.getTime() / 1000) > Math.floor(through.getTime() / 1000)
        || through.getTime() > Date.now() || through.getTime() - from.getTime() > 7 * 86_400_000
        || from.getTime() <= 0) return reply.code(422).send({ error: { code: 'invalid_jupiter_chain_history_scope' } })
      const [market] = await database.select({ id: markets.id }).from(markets).where(and(
        eq(markets.providerCode, 'jupiter'), eq(markets.externalId, params.data.eventId),
        eq(markets.settlementAssetCode, 'USDC'))).limit(1)
      if (!market) return reply.code(404).send({ error: { code: 'jupiter_forecast_not_registered' } })
      try {
        return await helius.forecastArchive(params.data.eventId, from, through, query.data.cursor, AbortSignal.timeout(12_000))
      } catch { return reply.code(502).send({ error: { code: 'jupiter_chain_history_unavailable' } }) }
    })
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
