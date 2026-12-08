import { IdentityConflict } from '../tracking/instrument-mapping.js'
import type { registerMarketEvidence } from '../tracking/discovery.js'
import { conflictingResolution } from '../tracking/lifecycle.js'
import { trackedDemoCapture } from '../tracking/demand.js'
import { and, desc, eq, isNotNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { financialImportBatches, instruments, markets, portfolios, providerAccounts, users } from '../db/schema.js'
import { normalizedRecordSchema } from '../domain/model.js'
import { upsertMarket } from '../ingestion/persistence.js'
import type { FinancialObservation } from '../accounting/model.js'
import { digest } from '../accounting/decisions.js'
import { replayAccounting } from '../accounting/ledger.js'
import { accountKey, availableAt, demoMarketFingerprint, executionAt, marketKey, readDemoDataset } from './dataset.js'

export function registerDemoRoutes(app: FastifyInstance, db: Database, settings?: { path: string; cacheMs: number; allowFixture: boolean }, live?: { refresh: ReturnType<typeof registerMarketEvidence>; hyperliquid: boolean; manifold: boolean; kalshi?: boolean; polymarket?: boolean; jupiter?: boolean }) {
  const providerAvailability = (provider: string) => {
    if (!['hyperliquid', 'manifold', 'kalshi', 'polymarket', 'jupiter'].includes(provider)) return 'unsupported'
    return live?.[provider as 'hyperliquid' | 'manifold' | 'kalshi' | 'polymarket' | 'jupiter'] ? 'enabled' : 'disabled'
  }
  let cache: { value: Promise<Awaited<ReturnType<typeof readDemoDataset>>>; expires: number } | undefined
  const dataset = async () => {
    if (!settings) return null
    if (cache && cache.expires > Date.now()) return cache.value.catch(() => null)
    cache = { value: readDemoDataset(settings.path, settings.allowFixture), expires: Date.now() + settings.cacheMs }
    return cache.value.catch(() => null)
  }
  const payload = async (row: { id: string; demo: NonNullable<typeof portfolios.$inferSelect.demo> }) => {
    const current = await trackedDemoCapture(db, row.demo, new Date().toISOString())
    return {
      status: 'available', portfolioId: row.id, mode: row.demo.dataset.evidenceKind === 'fixture' ? 'fixture' : 'demo',
      revision: row.demo.revision, catalogRevision: row.demo.catalogRevision ?? row.demo.revision, capturedAt: row.demo.dataset.capturedAt,
      marketEvidence: 'captured', transactions: 'hypothetical', trackingCoverage: current.trackingCoverage.map((market) => ({
        ...market, providerAvailability: providerAvailability(market.provider),
      })), markets: current.dataset.markets.map((market) => ({
        ...market, latestRetrievedAt: row.demo.marketRetrievedAt?.[marketKey(market)] ?? market.retrievedAt,
      })),
      trades: row.demo.dataset.trades.map((trade) => {
        const quote = row.demo.dataset.quotes[trade.quoteIndex]!
        const time = executionAt(trade, quote)
        return { id: trade.id, quoteIndex: trade.quoteIndex, executionAt: time,
          priceAssumption: time === availableAt(quote) ? 'at_reference_time' : 'prior_observation' }
      }),
      quotes: row.demo.dataset.quotes.map((quote) => ({ ...quote, effectiveAt: availableAt(quote),
        freshness: Date.now() - Date.parse(quote.retrievedAt) > 86_400_000 ? 'stale_capture' : 'recent_capture' })),
    }
  }
  const unavailable = { status: 'unavailable', reason: 'authorized_demo_dataset_unavailable' }
  const current = async (owner: string) => {
    const [row] = await db.select({ id: portfolios.id, demo: portfolios.demo }).from(portfolios)
      .where(and(eq(portfolios.ownerId, owner), isNotNull(portfolios.demo))).orderBy(desc(portfolios.createdAt), desc(portfolios.id)).limit(1)
    return row?.demo ? { id: row.id, demo: row.demo } : null
  }

  for (const path of ['/demo', '/sample']) app.get(path, async (request) => {
    const existing = await current(request.principalId!)
    return existing ? payload(existing) : await dataset() ? { status: 'initialization_required' } : unavailable
  })
  // A full Sample sweep is ceil(markets / 4) pages; it must finish inside one window so every live quote shares the
  // valuation cutoff (live outcome books stand for two minutes).
  app.post<{ Body: unknown }>('/demo/refresh', { config: { rateLimit: { max: 16, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = z.object({ portfolioId: z.uuid(), revision: z.string().length(64), offset: z.number().int().min(0).max(500).optional() }).strict().safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_demo_request' } })
    const { portfolioId, revision, offset: requestedOffset } = body.data
    const [selected] = await db.select({ id: portfolios.id, demo: portfolios.demo }).from(portfolios)
      .where(and(eq(portfolios.id, portfolioId), eq(portfolios.ownerId, request.principalId!))).limit(1)
    if (!selected?.demo) return reply.code(404).send({ error: { code: 'not_found' } })
    if (selected.demo.revision !== revision) return reply.code(409).send({ error: { code: 'demo_workspace_changed' } })
    const runtimeMarkets = selected.demo.dataset.evidenceKind === 'authorized_capture' ? selected.demo.dataset.markets : []
    const refresh: Array<{ provider: string; market: string; status: string }> = []
    const offset = requestedOffset ?? (runtimeMarkets.length ? Math.floor(Date.now() / 30_000) % runtimeMarkets.length : 0)
    const candidates = requestedOffset === undefined
      ? [...runtimeMarkets.slice(offset), ...runtimeMarkets.slice(0, offset)].slice(0, 4)
      : runtimeMarkets.slice(offset, offset + 4)
    const refreshCoverage = {
      attempted: candidates.length, total: runtimeMarkets.length,
      ...(requestedOffset !== undefined ? { offset, nextOffset: offset + candidates.length < runtimeMarkets.length
        ? offset + candidates.length : null } : {}),
    }
    if (candidates.length) {
      // Acquisition is shared across requests. Keep waiting bounded without cancelling work another reader may need.
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<'refresh_pending'>((resolve) => {
        timer = setTimeout(() => resolve('refresh_pending'), 6_000)
      })
      try {
        refresh.push(...await Promise.all(candidates.map(async (market) => {
          const provider = market.provider as 'hyperliquid' | 'manifold' | 'kalshi' | 'polymarket' | 'jupiter'
          const identity = { provider, market: market.nativeMarket }
          const availability = providerAvailability(provider)
          if (!live || availability !== 'enabled') return { ...identity,
            status: availability === 'unsupported' ? 'provider_unsupported' : 'provider_disabled' }
          if (market.lifecycle !== 'open' || market.tradingClosesAt && Date.parse(market.tradingClosesAt) <= Date.now()) {
            return { ...identity, status: 'closed' }
          }
          const acquisition = live.refresh(provider, market.nativeMarket)
            .then((result) => result.status === 'identified' ? result.quoteAvailability : result.status)
            .catch((error: unknown) => error instanceof IdentityConflict ? 'identity_conflict' : 'acquisition_unavailable')
          return { ...identity, status: await Promise.race([deadline, acquisition]) }
        })))
      } finally {
        clearTimeout(timer)
      }
      if (runtimeMarkets.length === selected.demo.dataset.markets.length
        && runtimeMarkets.every((market) => market.provider === 'hyperliquid' || market.provider === 'manifold')) return { ...await payload({ id: selected.id, demo: selected.demo }), refresh,
        refreshCoverage }
    }
    const capture = await dataset()
    if (!capture) {
      if (runtimeMarkets.length) return { ...await payload({ id: selected.id, demo: selected.demo }), refresh,
        refreshCoverage }
      return reply.code(503).send(unavailable)
    }
    const result = await db.transaction(async (tx) => {
      const [workspace] = await tx.select({ id: portfolios.id, demo: portfolios.demo }).from(portfolios)
        .where(and(eq(portfolios.id, portfolioId), eq(portfolios.ownerId, request.principalId!))).for('update')
      if (!workspace?.demo) return { status: 'not_found' as const }
      const demo = workspace.demo
      if (demo.revision !== revision) return { status: 'stale' as const }
      if (demo.dataset.evidenceKind !== capture.manifest.evidenceKind) return { status: 'stale' as const }
      const curated = new Map(demo.dataset.markets.map((row) => [marketKey(row), row]))
      const capturedMarkets = new Map(capture.manifest.markets.map((row) => [marketKey(row), row]))
      const rank = { open: 0, closed: 1, resolved: 2 } as const
      const matches = (original: typeof demo.dataset.markets[number], incoming: typeof demo.dataset.markets[number]) =>
        incoming.asset === original.asset && incoming.nativeEvent === original.nativeEvent
        && original.outcomes.every((leg) => incoming.outcomes.some((item) => item.instrument === leg.instrument && item.name === leg.name))
      const tracked = await trackedDemoCapture(tx, demo, new Date().toISOString())
      if (tracked.dataset.markets.some((market) => {
        const incoming = capturedMarkets.get(marketKey(market))
        return incoming && matches(market, incoming) && conflictingResolution(market.resolution, incoming.resolution)
      })) return { status: 'resolution_conflict' as const }
      const marketRetrievedAt = { ...demo.marketRetrievedAt }
      for (const original of demo.dataset.markets) {
        const incoming = capturedMarkets.get(marketKey(original))
        if (incoming && matches(original, incoming) && original.resolution && incoming.resolution
          && (original.resolution.winningInstrument !== incoming.resolution.winningInstrument
            || original.resolution.knownAt !== incoming.resolution.knownAt
            || original.resolution.simulatedPayoutAt !== incoming.resolution.simulatedPayoutAt)) {
          return { status: 'resolution_conflict' as const }
        }
      }
      const updatedMarkets = demo.dataset.markets.map((original) => {
        const incoming = capturedMarkets.get(marketKey(original))
        if (!incoming || !matches(original, incoming) || incoming.retrievedAt <= (marketRetrievedAt[marketKey(original)] ?? original.retrievedAt)
          || rank[incoming.lifecycle] < rank[original.lifecycle]) return original
        marketRetrievedAt[marketKey(original)] = incoming.retrievedAt
        const merged = { ...incoming, ...(original.resolution ? { resolution: original.resolution } : {}) }
        return demoMarketFingerprint(merged) === demoMarketFingerprint(original) ? original : merged
      })
      const marketRevisions = new Map(updatedMarkets.map((row) => [marketKey(row), row]))
      const previousQuoteTimes = new Map<string, string>()
      for (const quote of demo.dataset.quotes) {
        const key = JSON.stringify([marketKey(quote), quote.instrument])
        if (availableAt(quote) > (previousQuoteTimes.get(key) ?? '')) previousQuoteTimes.set(key, availableAt(quote))
      }
      const latest = capture.manifest.quotes.filter((quote) => {
        if (live && runtimeMarkets.some((market) => marketKey(market) === marketKey(quote))) return false
        const original = curated.get(marketKey(quote))
        const incoming = marketRevisions.get(marketKey(quote))
        const observedMarket = capturedMarkets.get(marketKey(quote))
        return original && observedMarket && matches(original, observedMarket) && incoming?.lifecycle === 'open' && original.outcomes.some((leg) => leg.instrument === quote.instrument)
          && (quote.method === 'book_midpoint' || quote.provider === 'manifold' && quote.method === 'indicative_cpmm_reference')
          && quote.retrievedAt > (previousQuoteTimes.get(JSON.stringify([marketKey(quote), quote.instrument])) ?? '')
      })
      if (!latest.length && digest(marketRetrievedAt) === digest(demo.marketRetrievedAt ?? {})) {
        return { status: 'ok' as const, row: { id: portfolioId, demo } }
      }
      if (latest.length + demo.dataset.quotes.length > 2000) return { status: 'limit' as const }

      const catalogRevision = demo.catalogRevision ?? revision
      const capturedAt = capture.manifest.capturedAt > demo.dataset.capturedAt ? capture.manifest.capturedAt : demo.dataset.capturedAt
      const nextDataset = { ...demo.dataset, capturedAt, markets: updatedMarkets, quotes: [...demo.dataset.quotes, ...latest] }
      const history = demo.dataset.markets.filter((row, index) => row !== updatedMarkets[index])
      const priorMarkets = [...(demo.priorMarkets ?? []), ...history]
      if (priorMarkets.length > 500) return { status: 'limit' as const }
      const nextDemo = { catalogRevision, dataset: nextDataset, priorMarkets, marketRetrievedAt, revision: digest([nextDataset, priorMarkets, marketRetrievedAt]) }
      const observations = new Map<string, FinancialObservation[]>()
      const accounts = await tx.select().from(providerAccounts).where(eq(providerAccounts.portfolioId, portfolioId))
      for (const [index, quote] of latest.entries()) {
        const market = curated.get(marketKey(quote))!
        const account = accounts.find((row) => row.providerCode === market.provider && row.externalAccountId === 'simulation:' + market.asset)
        const namespace = 'simulation:' + catalogRevision + ':'
        const [instrument] = await tx.select({ id: instruments.id }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
          .where(and(eq(markets.providerCode, market.provider), eq(markets.externalId, namespace + market.nativeMarket),
            eq(instruments.externalId, namespace + quote.instrument))).limit(1)
        if (!account || !instrument) return { status: 'stale' as const }
        const rows = observations.get(account.id) ?? []
        rows.push({ venue: market.provider, account: account.id, asset: market.asset,
          id: 'simulation:refresh:' + nextDemo.revision + ':' + index, type: 'mark', timestamp: quote.retrievedAt,
          sequence: null, instrument: instrument.id, canonicalInstrumentId: instrument.id, price: quote.price,
          quantity: null, fee: null, feeAsset: null, amount: null })
        observations.set(account.id, rows)
      }
      for (const [account, rows] of observations) {
        await tx.insert(financialImportBatches).values({ portfolioId, associatedAccountId: account,
          contentHash: 'simulation:' + nextDemo.revision + ':' + account, observations: rows, expiresAt: new Date(), confirmedAt: new Date() })
      }
      await tx.update(portfolios).set({ demo: nextDemo }).where(eq(portfolios.id, portfolioId))
      return { status: 'ok' as const, row: { id: portfolioId, demo: nextDemo } }
    })
    if (result.status === 'not_found') return reply.code(404).send({ error: { code: 'not_found' } })
    if (result.status === 'stale') return reply.code(409).send({ error: { code: 'demo_workspace_changed' } })
    if (result.status === 'resolution_conflict') return reply.code(409).send({ error: { code: 'demo_resolution_conflict' } })
    if (result.status === 'limit') return reply.code(422).send({ error: { code: 'demo_quote_limit' } })
    const updated = await payload(result.row)
    return refresh.length || requestedOffset !== undefined ? { ...updated, refresh, refreshCoverage } : updated
  })
  for (const path of ['/demo', '/sample']) app.post<{ Body: unknown }>(path, async (request, reply) => {
    const body = z.object({ resetFromPortfolioId: z.uuid().optional() }).strict().safeParse(request.body ?? {})
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_demo_request' } })
    const owner = request.principalId!
    const existing = await current(owner)
    if (existing && !body.data.resetFromPortfolioId) return payload(existing)
    const capture = await dataset()
    if (!capture) return reply.code(503).send(unavailable)
    try {
      const result = await db.transaction(async (tx) => {
        await tx.insert(users).values({ id: owner, authSubject: 'development:' + owner }).onConflictDoNothing()
        await tx.select({ id: users.id }).from(users).where(eq(users.id, owner)).for('update')
        const [prior] = await tx.select({ id: portfolios.id, demo: portfolios.demo }).from(portfolios)
          .where(and(eq(portfolios.ownerId, owner), isNotNull(portfolios.demo))).orderBy(desc(portfolios.createdAt), desc(portfolios.id)).limit(1)
        const reset = body.data.resetFromPortfolioId
        if (reset !== undefined && reset !== prior?.id) return null
        if (!reset && prior?.demo) return { id: prior.id, demo: prior.demo }

        const { manifest, revision } = capture
        const demo = { revision, dataset: manifest }
        const [portfolio] = await tx.insert(portfolios).values({ ownerId: owner, name: 'Demo Portfolio', demo }).returning({ id: portfolios.id })
        const portfolioId = portfolio!.id
        const accountRows = await tx.insert(providerAccounts).values(manifest.capital.map((row) => ({ portfolioId, providerCode: row.provider,
          externalAccountId: 'simulation:' + row.asset, label: row.provider + ' simulated ' + row.asset, kind: 'file_import' as const,
          disabledAt: new Date() }))).returning()
        const accounts = new Map(accountRows.map((row) => [row.providerCode + ':' + row.externalAccountId.slice('simulation:'.length), row.id]))
        const observations = new Map<string, FinancialObservation[]>()
        function record(scope: { provider: string; asset: string }, value: Pick<FinancialObservation, 'id' | 'type' | 'timestamp'> & Partial<FinancialObservation>) {
          const account = accounts.get(accountKey(scope))!
          const list = observations.get(account) ?? []
          list.push({ venue: scope.provider, asset: scope.asset, account, sequence: null, instrument: null,
            price: null, quantity: null, amount: null, fee: null, feeAsset: null, ...value })
          observations.set(account, list)
        }
        for (const row of manifest.capital) {
          record(row, { id: 'simulation:opening_cash', type: 'opening_cash', timestamp: row.openedAt, amount: row.amount })
          record(row, { id: 'simulation:opening_inventory', type: 'opening_inventory', timestamp: row.openedAt })
          record(row, { id: 'simulation:coverage', type: 'history_complete', timestamp: row.openedAt, coveredThrough: manifest.capturedAt })
        }
        const catalog = new Map<string, { market: typeof manifest.markets[number]; instruments: Map<string, string> }>()
        for (const market of manifest.markets) {
          // Separate catalog rows keep capture revisions from rewriting another portfolio's metadata.
          const namespace = 'simulation:' + revision + ':'
          const externalMarketId = namespace + market.nativeMarket
          const normalized = normalizedRecordSchema.parse({
            kind: 'market', externalEventId: namespace + market.nativeEvent, externalMarketId, eventIdentityKind: 'provider_native',
            eventName: market.eventTitle, eventDescription: null, resolutionRules: null, eventLifecycle: market.lifecycle,
            eventResolvesAt: market.resolvesAt, marketTitle: market.title, marketLifecycle: market.lifecycle,
            settlementRules: null, settlementAssetCode: market.asset, eventSourceUpdatedAt: market.retrievedAt,
            sourceUpdatedAt: market.retrievedAt,
            outcomes: market.outcomes.map((row) => ({ externalId: namespace + row.instrument, name: row.name,
              outcomeType: row.name.toLowerCase(), payoutAmount: null, settlementAssetCode: market.asset })),
            rawPayload: market,
          })
          if (normalized.kind !== 'market') throw new Error('invalid_demo_market')
          await upsertMarket(tx, market.provider, normalized)
          // The captured catalog category belongs to this revision's own copy; category analytics read the catalog row.
          if (market.category) await tx.update(markets).set({ category: market.category })
            .where(and(eq(markets.providerCode, market.provider), eq(markets.externalId, externalMarketId)))
          if (manifest.evidenceKind === 'authorized_capture') {
            const [existing] = await tx.select({ id: markets.id }).from(markets)
              .where(and(eq(markets.providerCode, market.provider), eq(markets.externalId, market.nativeMarket))).limit(1)
            if (!existing) await upsertMarket(tx, market.provider, { ...normalized,
              externalEventId: market.nativeEvent, externalMarketId: market.nativeMarket,
              outcomes: normalized.outcomes.map((outcome) => ({ ...outcome, externalId: outcome.externalId.slice(namespace.length) })),
            })
          }
          const legs = await tx.select({ id: instruments.id, native: instruments.externalId }).from(instruments)
            .innerJoin(markets, eq(instruments.marketId, markets.id)).where(and(eq(markets.providerCode, market.provider), eq(markets.externalId, externalMarketId)))
          catalog.set(marketKey(market), { market, instruments: new Map(legs.map((row) => [row.native.slice(namespace.length), row.id])) })
        }
        for (const [index, quote] of manifest.quotes.entries()) {
          const entry = catalog.get(marketKey(quote))!
          const instrument = entry.instruments.get(quote.instrument)!
          record(entry.market, { id: 'simulation:mark:' + index, type: 'mark', timestamp: availableAt(quote), instrument,
            canonicalInstrumentId: instrument, price: quote.price })
        }
        for (const [sequence, trade] of manifest.trades.entries()) {
          const quote = manifest.quotes[trade.quoteIndex]!
          const entry = catalog.get(marketKey(quote))!
          const instrument = entry.instruments.get(quote.instrument)!
          record(entry.market, { id: 'simulation:trade:' + trade.id, type: trade.direction, sequence: sequence + 1, timestamp: executionAt(trade, quote),
            instrument, canonicalInstrumentId: instrument, quantity: trade.quantity, price: quote.price, fee: trade.assumedFee })
        }
        const replay = (list: FinancialObservation[], asOf: string) => replayAccounting(
          list.map((observation, row) => ({ observation, batchId: portfolioId, row })), asOf)
        for (const [account, list] of observations) {
          if (replay(list, manifest.capturedAt).discrepancies.length) throw new Error('demo_dataset_replay_invalid')
          await tx.insert(financialImportBatches).values({ portfolioId, contentHash: 'simulation:' + revision + ':' + account,
            associatedAccountId: account, observations: list, expiresAt: new Date(), confirmedAt: new Date() })
        }
        return { id: portfolioId, demo }
      })
      return result ? payload(result) : reply.code(409).send({ error: { code: 'demo_workspace_changed' } })
    } catch {
      return reply.code(422).send({ error: { code: 'demo_dataset_replay_invalid' } })
    }
  })
}
