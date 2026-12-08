import { and, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { digest } from '../../accounting/decisions.js'
import type { Database } from '../../db/client.js'
import { eventRelationships, events, instruments, marketLifecycleEvidence, markets, portfolios, providerAccounts, sharedMarketObservations } from '../../db/schema.js'
import { normalizedRecordSchema } from '../../domain/model.js'
import { upsertMarket } from '../../ingestion/persistence.js'
import { solanaAddress, type HeliusMintVerifier } from '../jupiter/solana.js'
import { DFlowMarketData, dflowKalshiTicker, dflowMarketStatus } from './market-data.js'

export interface DFlowMetadataAccess {
  storage: boolean
  walletInventory: boolean
}

export function dflowCapabilities(access?: DFlowMetadataAccess, verifierEnabled = false) {
  return { providerCode: 'dflow', denomination: 'USDC', enabled: Boolean(access), executionVenue: 'kalshi',
    acquisitionProvider: 'dflow', authorization: access ? 'internal_evaluation_only' : 'disabled',
    families: ['kalshi_solana_tokenized_binary'], discovery: true,
    currentReferences: true, historicalObservations: true, quoteScope: 'upstream_kalshi_usd',
    onDemandRefresh: true, continuousTracking: false,
    canonicalRegistrationEnabled: Boolean(access?.storage && verifierEnabled),
    actualAccountTracking: Boolean(access?.storage && access.walletInventory && verifierEnabled),
    financialReconciliation: false, verifiedSettlement: false, scenarioLab: true, historicalReplay: false,
    observedCoverage: 'awaiting_approved_live_validation' }
}

type RegisterOptions = {
  database: Database
  verifier?: Pick<HeliusMintVerifier, 'verify'> | undefined
  access?: DFlowMetadataAccess | undefined
  service?: DFlowMarketData | undefined
}

export function registerDFlowRoutes(app: FastifyInstance, { database, access, verifier, service = new DFlowMarketData() }: RegisterOptions) {
  const limiter = { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }
  const unavailable = { error: { code: 'dflow_metadata_unavailable' } }
  app.get('/market-evidence/dflow', limiter, async (request, reply) => {
    if (!access) return reply.code(503).send({ error: { code: 'dflow_metadata_disabled' } })
    const query = z.object({ status: dflowMarketStatus.default('active'),
      cursor: z.coerce.number().int().safe().nonnegative().optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try { return await service.list(query.data, AbortSignal.timeout(8_000)) }
    catch { return reply.code(502).send(unavailable) }
  })

  app.post('/market-evidence/dflow', limiter, async (request, reply) => {
    if (!access?.storage || !verifier) return reply.code(503).send({ error: { code: 'dflow_registration_disabled' } })
    const body = z.object({ market: dflowKalshiTicker }).strict().safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try {
      const signal = AbortSignal.timeout(12_000)
      const row = await service.lookup(body.data.market, signal)
      if (!row.wrapper) return { status: 'wrapper_identity_unavailable', metadata: row }
      const wrapped = row.wrapper
      const mints = [wrapped.yesMint, wrapped.noMint]
      const proofs = await verifier.verify(mints, signal, 'tokenized_kalshi')
      const record = normalizedRecordSchema.parse({ kind: 'market',
        externalEventId: row.eventTicker, eventIdentityKind: 'provider_native', eventName: row.title, eventDescription: null,
        resolutionRules: null, eventLifecycle: 'unknown', eventResolvesAt: null,
        externalMarketId: row.marketTicker, marketTitle: row.title, marketLifecycle: row.lifecycle,
        settlementRules: 'dflow_solana_usdc_ledger:' + wrapped.ledger, settlementAssetCode: 'USDC',
        eventSourceUpdatedAt: row.retrievedAt.toISOString(), sourceUpdatedAt: row.retrievedAt.toISOString(),
        outcomes: mints.map((mint, index) => ({ externalId: mint, name: index === 0 ? 'YES' : 'NO',
          outcomeType: index === 0 ? 'yes' : 'no', payoutAmount: null, settlementAssetCode: 'USDC' })),
        rawPayload: { upstreamVenue: 'kalshi', upstreamEvent: row.eventTicker, upstreamMarket: row.marketTicker } })
      if (record.kind !== 'market') throw new Error('dflow_market_identity_unverified')
      return await database.transaction(async (tx) => {
        const lockIds = [row.marketTicker, ...mints].sort()
        for (const id of lockIds) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'dflow:' + id}, 0))`)
        const [prior] = await tx.select({ id: markets.id, lifecycle: markets.lifecycle, rules: markets.settlementRules, event: events.externalId })
          .from(markets).innerJoin(events, eq(events.id, markets.eventId))
          .where(and(eq(markets.providerCode, 'dflow'), eq(markets.externalId, row.marketTicker))).limit(1)
        const existing = prior ? await tx.select().from(instruments).where(eq(instruments.marketId, prior.id)) : []
        if (prior && (prior.rules !== record.settlementRules || prior.event !== row.eventTicker || existing.length !== 2
          || existing.some((leg) => !record.outcomes.some((candidate) => candidate.externalId === leg.externalId && candidate.outcomeType === leg.outcomeType))
          || prior.lifecycle === 'closed' && row.lifecycle === 'open')) {
          return reply.code(409).send({ error: { code: 'dflow_market_identity_conflict' } })
        }
        const [overlap] = await tx.select({ id: instruments.id }).from(instruments)
          .innerJoin(markets, eq(markets.id, instruments.marketId)).where(and(eq(markets.providerCode, 'dflow'),
            sql`${markets.externalId} <> ${row.marketTicker}`, inArray(instruments.externalId, mints))).limit(1)
        if (overlap) return reply.code(409).send({ error: { code: 'dflow_market_identity_conflict' } })
        await upsertMarket(tx, 'dflow', record)
        const [market] = await tx.select({ id: markets.id, eventId: markets.eventId }).from(markets)
          .where(and(eq(markets.providerCode, 'dflow'), eq(markets.externalId, row.marketTicker))).limit(1)
        if (!market) throw new Error('dflow_market_identity_unverified')
        const canonical = await tx.select({ id: instruments.id, mint: instruments.externalId, side: instruments.outcomeType })
          .from(instruments).where(eq(instruments.marketId, market.id))
        await tx.insert(marketLifecycleEvidence).values({
          marketId: market.id, lifecycle: row.lifecycle, retrievedAt: row.retrievedAt, tradingOpensAt: row.openedAt,
          tradingClosesAt: row.closedAt, expectedResolutionAt: null, resolution: null, conflict: false,
          revision: digest([market.id, row.retrievedAt.toISOString().slice(0, 10), row.lifecycle,
            row.openedAt?.toISOString(), row.closedAt?.toISOString()]),
        }).onConflictDoNothing()
        const [upstream] = await tx.select({ id: markets.id, eventId: markets.eventId, lifecycle: markets.lifecycle }).from(markets)
          .innerJoin(events, eq(events.id, markets.eventId)).where(and(eq(markets.providerCode, 'kalshi'),
            eq(markets.externalId, row.marketTicker), eq(events.externalId, row.eventTicker), eq(markets.settlementAssetCode, 'USD'))).limit(1)
        if (upstream) {
          const [eventAId, eventBId] = [market.eventId, upstream.eventId].sort() as [string, string]
          await tx.insert(eventRelationships).values({ eventAId, eventBId, relationshipClass: 'related', review: 'confirmed',
            note: 'DFlow upstream Kalshi event and market ticker match. Distinct Solana-USDC wrapper settlement.' }).onConflictDoNothing()
          const upstreamOutcomes = await tx.select().from(instruments)
            .where(and(eq(instruments.marketId, upstream.id), eq(instruments.settlementAssetCode, 'USD')))
          for (const side of ['yes', 'no'] as const) {
            const leg = upstreamOutcomes.find((item) => item.outcomeType === side && item.externalId === row.marketTicker + ':' + side)
            const quote = row.upstreamQuotes[side]
            if (!leg || !quote || ['closed', 'resolved'].includes(upstream.lifecycle) || row.closedAt && row.closedAt <= new Date()) continue
            await tx.insert(sharedMarketObservations).values({ instrumentId: leg.id, asset: 'USD', price: quote.midpoint,
              method: 'book_midpoint', source: 'dflow_kalshi_book', retrievedAt: row.retrievedAt, observedAt: null,
              effectiveAt: row.retrievedAt, revision: digest([leg.id, 'dflow_kalshi_book', row.retrievedAt.toISOString(), quote]) }).onConflictDoNothing()
          }
        }
        return { status: 'identified', marketId: market.id, outcomes: canonical, metadata: row, mintProofs: proofs,
          upstreamCanonicalMarketId: upstream?.id ?? null, wrapperPriceAvailability: 'unavailable' }
      })
    } catch { return reply.code(502).send(unavailable) }
  })

  app.post('/portfolios/:portfolioId/sources/dflow', limiter, async (request, reply) => {
    if (!access?.storage || !access.walletInventory || !verifier) {
      return reply.code(503).send({ error: { code: 'dflow_inventory_disabled' } })
    }
    const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
    const body = z.object({ walletAddress: solanaAddress, label: z.string().trim().min(1).max(100).default('DFlow Solana') })
      .strict().safeParse(request.body)
    if (!params.success || !body.success || /^1+$/.test(body.data.walletAddress)) {
      return reply.code(422).send({ error: { code: 'invalid_wallet_address' } })
    }
    const [portfolio] = await database.select({ id: portfolios.id }).from(portfolios).where(and(eq(portfolios.id, params.data.portfolioId),
      eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false), sql`${portfolios.demo} is null`, sql`${portfolios.paper} is null`, sql`${portfolios.archivedAt} is null`)).limit(1)
    if (!portfolio) return reply.code(404).send({ error: { code: 'not_found' } })
    const { walletAddress, label } = body.data
    const fields = { id: providerAccounts.id, providerCode: providerAccounts.providerCode, label: providerAccounts.label, kind: providerAccounts.kind }
    const [created] = await database.insert(providerAccounts).values({ portfolioId: portfolio.id, providerCode: 'dflow',
      externalAccountId: walletAddress, label, kind: 'public_wallet' }).onConflictDoNothing().returning(fields)
    if (created) return reply.code(201).send({ ...created, alreadyRegistered: false })
    const [existing] = await database.select(fields).from(providerAccounts).where(and(eq(providerAccounts.portfolioId, portfolio.id),
      eq(providerAccounts.providerCode, 'dflow'), eq(providerAccounts.externalAccountId, walletAddress))).limit(1)
    return existing ? { ...existing, alreadyRegistered: true } : reply.code(409).send({ error: { code: 'source_registration_changed' } })
  })

  app.post('/market-evidence/dflow/:ticker/history', limiter, async (request, reply) => {
    if (!access) return reply.code(503).send({ error: { code: 'dflow_metadata_disabled' } })
    const params = z.object({ ticker: dflowKalshiTicker }).safeParse(request.params)
    const query = z.object({ from: z.coerce.number().int().safe().nonnegative(), through: z.coerce.number().int().safe().positive() })
      .strict().safeParse(request.body)
    if (!params.success || !query.success || query.data.through <= query.data.from
      || query.data.through - query.data.from > 31 * 86_400 || query.data.through > Math.floor(Date.now() / 1000)) {
      return reply.code(422).send({ error: { code: 'invalid_market_history_scope' } })
    }
    try {
      const page = await service.history(params.data.ticker, query.data.from, query.data.through, AbortSignal.timeout(10_000))
      const [canonical] = access.storage ? await database.select({ instrumentId: instruments.id }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId)).where(and(eq(markets.providerCode, 'kalshi'),
          eq(markets.externalId, page.marketTicker), eq(markets.settlementAssetCode, 'USD'), eq(instruments.settlementAssetCode, 'USD'),
          eq(instruments.outcomeType, 'yes'), eq(instruments.externalId, page.marketTicker + ':yes'))).limit(1) : []
      if (canonical && page.observations.length) await database.insert(sharedMarketObservations).values(page.observations.map((row) => ({
        instrumentId: canonical.instrumentId, asset: 'USD', price: row.price, method: 'historical_close', source: 'dflow_kalshi_archive',
        observedAt: row.observedAt, effectiveAt: row.observedAt, retrievedAt: page.retrievedAt,
        revision: digest([canonical.instrumentId, 'dflow_kalshi_archive', row.observedAt.toISOString(), row.price]),
      }))).onConflictDoNothing()
      return { ...page, requested: query.data, canonicalInstrumentId: canonical?.instrumentId ?? null }
    } catch { return reply.code(502).send(unavailable) }
  })
}
