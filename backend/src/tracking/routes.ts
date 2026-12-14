import { trackableMarket } from './demand.js'
import { and, asc, desc, eq, inArray, isNull, lte, notInArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { accountTracking, automaticMarketWatches, instruments, markets, marketLifecycleEvidence, marketTracking, marketWatches, portfolios, providerAccounts, providerCredentials, sharedMarketObservations } from '../db/schema.js'
import { isLiveReferenceSource, liveReferenceExpired } from './freshness.js'

const portfolioParam = z.object({ portfolioId: z.uuid() })
const accountLifecycle = z.union([z.object({ paused: z.boolean() }).strict(),
  z.object({ action: z.enum(['disconnect', 'reconnect']) }).strict()])
const watchBody = z.object({ markets: z.array(z.uuid()).max(20) }).strict()

export function registerTrackingRoutes(app: FastifyInstance, db: Database, reconcile: (portfolioId: string) => Promise<void>,
  operational: () => { running: boolean; accountIds: string[]; stream: { status: string; heartbeatAt: string | null } }) {
  const path = '/portfolios/:portfolioId/tracking'
  const owner = (id: string, principal: string) => and(eq(portfolios.id, id), eq(portfolios.ownerId, principal), eq(portfolios.simulationOnly, false))
  const marketStatus = { marketId: markets.id, provider: markets.providerCode, nativeMarket: markets.externalId,
    lifecycle: marketTracking.lifecycle, checkedAt: marketTracking.lastAttemptAt, refreshedAt: marketTracking.lastSuccessAt,
    nextAttemptAt: marketTracking.nextAttemptAt, failures: marketTracking.failures, metadataAt: marketTracking.metadataAt,
    quoteAt: marketTracking.quoteAt, quoteStatus: marketTracking.quoteStatus, resolution: marketTracking.resolution }
  app.get(path, async (request, reply) => {
    const params = portfolioParam.safeParse(request.params)
    if (!params.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    const { portfolioId } = params.data
    const [portfolio] = await db.select({ id: portfolios.id, archivedAt: portfolios.archivedAt }).from(portfolios).where(owner(portfolioId, request.principalId!))
    if (!portfolio) return reply.code(404).send({ error: { code: 'not_found' } })
    const marketsStatus = await db.select(marketStatus).from(marketWatches)
      .innerJoin(marketTracking, eq(marketTracking.marketId, marketWatches.marketId))
      .innerJoin(markets, eq(markets.id, marketWatches.marketId))
      .where(eq(marketWatches.portfolioId, portfolioId)).orderBy(asc(markets.id))
    const holdingsMarkets = await db.select(marketStatus).from(automaticMarketWatches)
      .innerJoin(marketTracking, eq(marketTracking.marketId, automaticMarketWatches.marketId))
      .innerJoin(markets, eq(markets.id, automaticMarketWatches.marketId))
      .where(eq(automaticMarketWatches.portfolioId, portfolioId)).orderBy(asc(markets.id))
    const accounts = await db.select({ accountId: providerAccounts.id, kind: providerAccounts.kind, disabledAt: providerAccounts.disabledAt, disconnectedAt: providerAccounts.disconnectedAt,
      scope: accountTracking.scope, checkedAt: accountTracking.lastAttemptAt, refreshedAt: accountTracking.lastSuccessAt,
      nextAttemptAt: accountTracking.nextAttemptAt, failures: accountTracking.failures })
      .from(providerAccounts).leftJoin(accountTracking, eq(accountTracking.accountId, providerAccounts.id))
      .where(eq(providerAccounts.portfolioId, portfolioId)).orderBy(asc(providerAccounts.id), asc(accountTracking.scope)).limit(200)
    const marketIds = [...new Set([...marketsStatus, ...holdingsMarkets].map((row) => row.marketId))]
    const at = new Date()
    const journal = marketIds.length ? await db.selectDistinctOn([marketLifecycleEvidence.marketId]).from(marketLifecycleEvidence)
      .where(and(inArray(marketLifecycleEvidence.marketId, marketIds), lte(marketLifecycleEvidence.retrievedAt, at)))
      .orderBy(marketLifecycleEvidence.marketId, desc(marketLifecycleEvidence.retrievedAt), desc(marketLifecycleEvidence.revision)) : []
    const metadata = new Map(journal.map((row) => [row.marketId, row]))
    const observations = await db.selectDistinctOn([instruments.id, sharedMarketObservations.asset], {
      marketId: instruments.marketId, instrumentId: instruments.id, nativeOutcome: instruments.externalId,
      asset: sharedMarketObservations.asset, price: sharedMarketObservations.price, source: sharedMarketObservations.source,
      method: sharedMarketObservations.method, liquidity: sharedMarketObservations.liquidity, observedAt: sharedMarketObservations.observedAt,
      retrievedAt: sharedMarketObservations.retrievedAt, revision: sharedMarketObservations.revision,
    }).from(sharedMarketObservations)
      .innerJoin(instruments, eq(instruments.id, sharedMarketObservations.instrumentId))
      .where(and(inArray(instruments.marketId, marketIds), lte(sharedMarketObservations.effectiveAt, at),
        lte(sharedMarketObservations.retrievedAt, at), notInArray(sharedMarketObservations.method, ['historical_close', 'historical_sample', 'historical_execution'])))
      .orderBy(instruments.id, sharedMarketObservations.asset, desc(sharedMarketObservations.effectiveAt)).limit(501)
    const states = [...marketsStatus, ...holdingsMarkets]
    const terminal = new Set(states.filter((row) => {
      const evidence = metadata.get(row.marketId)
      return row.resolution || evidence?.conflict || ['closed', 'resolved'].includes(row.lifecycle ?? '')
        || ['closed', 'resolved'].includes(evidence?.lifecycle ?? '') || evidence?.tradingClosesAt && evidence.tradingClosesAt <= at
    }).map((row) => row.marketId))
    const unverified = new Set(states.filter((row) => row.provider === 'hyperliquid'
      && metadata.get(row.marketId)?.lifecycle !== 'open').map((row) => row.marketId))
    const qualified = observations.slice(0, 500).filter((row) => !terminal.has(row.marketId) && !unverified.has(row.marketId)).map((row) => ({
      ...row, freshness: liveReferenceExpired({ source: row.source, effectiveAt: row.retrievedAt, observedAt: row.observedAt }, at)
        || !isLiveReferenceSource(row.source) && at.getTime() - (row.observedAt ?? row.retrievedAt).getTime() > 360_000 ? 'stale' : 'recent',
      acquisition: row.source === 'polymarket_clob_ws' ? 'stream' : 'poll',
    }))
    const withCoverage = <T extends { marketId: string; resolution: unknown }>(row: T) => ({
      ...row, referenceCoverage: terminal.has(row.marketId) ? 'terminal' : qualified.filter((quote) => quote.marketId === row.marketId
        && quote.freshness === 'recent').length >= 2 ? 'recent_standard_pair'
        : qualified.some((quote) => quote.marketId === row.marketId) ? 'partial_or_stale' : 'unavailable',
    })
    const runtime = operational()
    return { portfolioId, workerRunning: runtime.running, stream: runtime.stream, markets: marketsStatus.map(withCoverage), holdingsMarkets: holdingsMarkets.map(withCoverage), observations: qualified,
      observationCoverage: observations.length > 500 ? 'truncated' : 'selected',
      accounts: accounts.map((row) => ({ ...row, active: !portfolio.archivedAt && runtime.running && row.scope !== null
        && row.disabledAt === null && runtime.accountIds.includes(row.accountId) })), valuation: { mechanism: 'read_through_accounting' } }
  })
  app.patch(path + '/accounts/:accountId', async (request, reply) => {
    const params = portfolioParam.extend({ accountId: z.uuid() }).safeParse(request.params)
    const body = accountLifecycle.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    const { portfolioId, accountId } = params.data
    const changed = await db.transaction(async (tx) => {
      const [portfolio] = await tx.select({ id: portfolios.id, archivedAt: portfolios.archivedAt }).from(portfolios).where(owner(portfolioId, request.principalId!)).for('update')
      if (!portfolio) return null
      if (portfolio.archivedAt) return 'archived'
      const [account] = await tx.select().from(providerAccounts).where(and(eq(providerAccounts.portfolioId, portfolioId),
        eq(providerAccounts.id, accountId))).for('update')
      if (!account) return null
      if (!['public_wallet', 'authenticated_account'].includes(account.kind)) return 'unsupported'
      const action = 'action' in body.data ? body.data.action : body.data.paused ? 'pause' : 'resume'
      if (action === 'resume' && account.disconnectedAt) return 'requires_reconnect' as const
      if (action === 'reconnect' && account.kind === 'authenticated_account' && account.providerCode === 'kalshi') return 'requires_reconnect' as const
      const timestamp = new Date()
      const disconnectedAt = action === 'disconnect' ? account.disconnectedAt ?? timestamp
        : action === 'reconnect' ? null : account.disconnectedAt
      const disabledAt = action === 'pause' || action === 'disconnect' || disconnectedAt ? account.disabledAt ?? timestamp : null
      await tx.update(providerAccounts).set({ disabledAt, disconnectedAt }).where(eq(providerAccounts.id, accountId))
      // Disconnecting forgets the account's API key; its records stay. Reconnecting a key-based account takes a new key.
      if (action === 'disconnect') await tx.delete(providerCredentials).where(eq(providerCredentials.accountId, accountId))
      if (!disabledAt) await tx.update(accountTracking).set({ nextAttemptAt: timestamp })
        .where(and(eq(accountTracking.accountId, accountId), isNull(accountTracking.leaseToken)))
      return { accountId, status: disconnectedAt ? 'disconnected' : disabledAt ? 'paused' : 'enabled', disabledAt, disconnectedAt }
    })
    if (!changed) return reply.code(404).send({ error: { code: 'not_found' } })
    if (changed === 'archived' || changed === 'requires_reconnect') return reply.code(409).send({ error: { code: changed === 'archived' ? 'portfolio_archived' : 'account_disconnected' } })
    if (changed === 'unsupported') return reply.code(422).send({ error: { code: 'account_tracking_unsupported' } })
    return changed
  })
  app.post(path + '/reconcile', async (request, reply) => {
    const params = portfolioParam.safeParse(request.params)
    if (!params.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    const { portfolioId } = params.data
    const [row] = await db.select({ id: portfolios.id }).from(portfolios).where(owner(portfolioId, request.principalId!))
    if (!row) return reply.code(404).send({ error: { code: 'not_found' } })
    await reconcile(portfolioId)
    return { portfolioId, status: 'reconciled' }
  })
  app.put(path + '/markets', async (request, reply) => {
    const params = portfolioParam.safeParse(request.params)
    const body = watchBody.safeParse(request.body)
    if (!params.success || !body.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    const { portfolioId } = params.data
    const ids = [...new Set(body.data.markets)]
    const result = await db.transaction(async (tx) => {
      const [portfolio] = await tx.select({ id: portfolios.id }).from(portfolios)
        .where(owner(portfolioId, request.principalId!)).for('update')
      if (!portfolio) return 'not_found'
      const catalog = ids.length ? await tx.select().from(markets).where(inArray(markets.id, ids)) : []
      if (catalog.length !== ids.length || catalog.some((market) => !trackableMarket(market))) return 'market_not_supported'
      await tx.delete(marketWatches).where(eq(marketWatches.portfolioId, portfolioId))
      for (const marketId of [...ids].sort()) {
        await tx.insert(marketTracking).values({ marketId }).onConflictDoNothing()
        await tx.insert(marketWatches).values({ portfolioId, marketId })
      }
      return 'ok'
    })
    if (result !== 'ok') return reply.code(result === 'not_found' ? 404 : 422).send({ error: { code: result } })
    return { portfolioId, markets: ids }
  })
}

export async function initializeTrackedAccounts(db: Database, ownerId: string, ids: string[] | undefined, polymarket: boolean, kalshiId?: string,
  outcomeWallets: readonly ('hyperliquid' | 'jupiter')[] = [], jupiterHistory = false, kalshiConnected = false) {
  if (ids?.length === 0) return []
  const rows = await db.select({ id: providerAccounts.id, provider: providerAccounts.providerCode, kind: providerAccounts.kind, credential: providerCredentials.accountId })
    .from(providerAccounts).innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
    .leftJoin(providerCredentials, eq(providerCredentials.accountId, providerAccounts.id))
    .where(and(eq(portfolios.ownerId, ownerId), eq(portfolios.simulationOnly, false), isNull(portfolios.demo), isNull(portfolios.archivedAt),
      isNull(providerAccounts.disabledAt), ids ? inArray(providerAccounts.id, ids) : undefined))
    .orderBy(asc(providerAccounts.id))
  const authorized = rows.filter((row) => (row.provider === 'polymarket' && polymarket && row.kind === 'public_wallet')
    || (row.provider === 'kalshi' && row.kind === 'authenticated_account' && (row.id === kalshiId || kalshiConnected && row.credential !== null))
    || (row.kind === 'public_wallet' && outcomeWallets.some((provider) => row.provider === provider)))
  if (authorized.length) await db.insert(accountTracking)
    .values(authorized.flatMap(({ id: accountId, provider }) =>
      (provider === 'jupiter' && !jupiterHistory ? ['current'] : ['current', 'history']).map((scope) => ({ accountId, scope })))).onConflictDoNothing()
  return authorized.map((row) => row.id)
}
