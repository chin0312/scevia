import { classifyMarket } from './classification.js'
import { bindCatalogLink, bindNativeLink } from './catalog-navigation.js'
import { ProviderAdapterError } from '../providers/adapter.js'
import { PredexonError } from '../providers/predexon/client.js'
import { parseCatalogLink } from './market-link.js'
import { acquireAggregatedMarket } from './aggregated-market.js'
import type { MarketRouter } from '../providers/market-router.js'
import { AcquisitionError } from '../providers/prediction/client.js'
import { hyperliquidOutcomeId, OutcomeDefinitionConflict, OutcomeNotListed, type OutcomeBookEvidence, type HyperliquidOutcomes } from '../providers/hyperliquid/outcomes.js'
import { manifoldMarketId, manifoldPrice, type ManifoldMarketData } from '../providers/manifold/market-data.js'
import { underlyingSpotContext, forecastBtcContext } from '../providers/jupiter/underlying.js'
import { solanaUsdcMint, type HeliusMintVerifier } from '../providers/jupiter/solana.js'
import { jupiterEventCategory, jupiterEventFilter, jupiterForecastId, jupiterSearchTerm, type JupiterForecastService } from '../providers/jupiter/market-data.js'
import { jupiterEventUrl, jupiterMarketId, type JupiterPredictionService } from '../providers/jupiter/prediction.js'
import { IdentityConflict, registerInstrumentMappings } from './instrument-mapping.js'
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { Database } from '../db/client.js'
import { events, instrumentUpstreamReferences, instruments, marketInstrumentMappings, marketLifecycleEvidence, type TrackedResolution, marketResearch, markets, marketTracking, reviewedBinaryRules, sharedMarketObservations, underlyingMarketMappings, users } from '../db/schema.js'
import { normalizedRecordSchema } from '../domain/model.js'
import { upsertMarket } from '../ingestion/persistence.js'
import { PublicMarketError, type PolymarketMarketDataService } from '../providers/polymarket/market-data.js'
import type { KalshiMarketDataService } from '../providers/kalshi/market-data.js'
import { conflictingResolution } from './lifecycle.js'
import { digest } from '../accounting/decisions.js'
import { Decimal } from 'decimal.js'

const acquisitionSource = z.enum(['auto', 'predexon', 'prediction', 'native'])
const selection = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('hyperliquid'), market: hyperliquidOutcomeId, follow: z.boolean().optional() }).strict(),
  z.object({ provider: z.literal('manifold'), market: manifoldMarketId, follow: z.boolean().optional() }).strict(),
  z.object({ provider: z.literal('jupiter'), market: z.union([z.string().regex(jupiterForecastId), jupiterMarketId]), follow: z.boolean().optional() }).strict(),
  z.object({ provider: z.literal('kalshi'), market: z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,127}$/), follow: z.boolean().default(false), source: acquisitionSource.optional() }).strict(),
  z.object({ provider: z.literal('polymarket'), market: z.string().regex(/^0x[0-9a-f]{64}$/i), follow: z.boolean().default(false), source: acquisitionSource.optional() }).strict(),
  // An aggregator-listed Gamma market ID is resolved to its exact condition before any registration.
  z.object({ provider: z.literal('polymarket_gamma'), market: z.string().regex(/^\d{1,12}$/), follow: z.boolean().default(false), source: acquisitionSource.optional() }).strict(),
])

type Choice = z.infer<typeof selection>

function acquisitionFailure(error: unknown) {
  if (error instanceof IdentityConflict || error instanceof PredexonError && error.code === 'identity_conflict') return { status: 409, reason: 'canonical_identity_conflict' }
  const upstream = error instanceof PublicMarketError ? error.httpStatus : error instanceof AcquisitionError ? error.status
    : error instanceof ProviderAdapterError ? Number(/_http_(\d{3})$/.exec(error.code)?.[1]) : null
  const code = error instanceof PublicMarketError || error instanceof AcquisitionError || error instanceof ProviderAdapterError || error instanceof PredexonError
    ? error.code : null
  if (upstream === 429 || code === 'budget' || code === 'rate_limited') return { status: 429, reason: 'provider_rate_limit' }
  if (upstream === 401 || upstream === 403 || code === 'credentials' || code === 'authentication' || code === 'entitlement' || code === 'disabled') {
    return { status: 503, reason: 'provider_access_unavailable' }
  }
  if (upstream === 404 || code === 'not_found' || error instanceof OutcomeNotListed) return { status: 404, reason: 'native_market_unavailable' }
  if (upstream === 400 || upstream === 422 || code === 'invalid_request') return { status: 422, reason: 'provider_rejected_identity_request' }
  if (error instanceof z.ZodError) return { status: 502, reason: 'invalid_provider_evidence' }
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return { status: 504, reason: 'provider_timeout' }
  if (error instanceof TypeError && error.message === 'fetch failed') return { status: 502, reason: 'provider_transport_failure' }
  return { status: 502, reason: 'acquisition_failed' }
}

export function registerMarketEvidence(app: FastifyInstance, db: Database,
  kalshi?: Pick<KalshiMarketDataService, 'lookup'> & Partial<Pick<KalshiMarketDataService, 'depth' | 'resolve' | 'list' | 'eventPage'>>, polymarket?: Pick<PolymarketMarketDataService, 'discoverCondition' | 'trackingSnapshot'> & Partial<Pick<PolymarketMarketDataService, 'nativeBooks'>>, jupiter?: Pick<JupiterForecastService, 'list' | 'lookup'> & Partial<Pick<JupiterForecastService, 'search' | 'orderbook'>>, solana?: Pick<HeliusMintVerifier, 'verify'>, coingeckoKey?: string, manifold?: ManifoldMarketData, hyperliquid?: HyperliquidOutcomes, hyperliquidContextKey?: string, router?: MarketRouter,
  jupiterMarkets?: Pick<JupiterPredictionService, 'market' | 'book'> & Partial<Pick<JupiterPredictionService, 'discover' | 'search'>>,
  polymarketGamma?: Pick<PolymarketMarketDataService, 'discoverGammaMarket'> & Partial<Pick<PolymarketMarketDataService, 'resolve' | 'search'>>,
  /** Background tracking's writable store. Defaults to the request pool. */
  acquisitionDb: Database = db) {
  const pending = new Map<string, { expires: number; value: ReturnType<typeof acquire> }>()
  type CoreChoice = Exclude<Choice, { provider: 'polymarket_gamma' }>
  async function acquire(choice: Choice, forceAggregator = false, store: Database = db) {
    let input: CoreChoice
    if (choice.provider === 'polymarket_gamma') {
      if (!polymarketGamma) return { status: 'provider_disabled' as const }
      const identity = await polymarketGamma.discoverGammaMarket(choice.market, AbortSignal.timeout(12_000))
      if (identity.support !== 'supported') return { status: 'unsupported_contract' as const, metadata: identity }
      input = { provider: 'polymarket', market: identity.conditionId, follow: choice.follow, ...(choice.source ? { source: choice.source } : {}) }
    } else input = choice
    const aggregated = input.provider === 'polymarket' && input.source !== 'native'
      && (forceAggregator || input.source === 'predexon' || input.source === 'prediction' || !polymarket)
    if (aggregated && router && input.provider === 'polymarket' && polymarket) {
      // Establish exact native condition, CLOB token, position and collateral identity once. Explicitly selected
      // aggregator sources stay strict because this step stores identity only and no native quotes.
      const [mapped] = await store.select({ id: marketInstrumentMappings.instrumentId }).from(markets)
        .innerJoin(instruments, eq(instruments.marketId, markets.id))
        .innerJoin(marketInstrumentMappings, eq(marketInstrumentMappings.instrumentId, instruments.id))
        .where(and(eq(markets.providerCode, 'polymarket'), eq(markets.externalId, input.market.toLowerCase()))).limit(1)
      if (!mapped) {
        const bootstrap = await acquireCore({ provider: 'polymarket', market: input.market, follow: false, source: 'native' }, false, true, store)
        if (bootstrap.status !== 'identified') return bootstrap
      }
    }
    return acquireCore(input, forceAggregator, false, store)
  }
  async function acquireCore(input: CoreChoice, forceAggregator = false, identityOnly = false, store: Database = db) {
    const signal = AbortSignal.timeout(12_000)
    let upstream: { venue: string; nativeMarket: string | null; nativeOutcomes: { yes: string; no: string } | null; identity: string } | null = null
    let market: ReturnType<typeof normalizedRecordSchema.parse>
    let mappings: Array<{ position: string; clobToken: string }> = []
    let generation: string | null = null
    let quotes: Array<{ id: string; price: string; retrievedAt: Date; observedAt?: Date; asset: string; liquidity?: OutcomeBookEvidence }> = []
    let providerSource: string | null = null
    let preserveCatalog = false
    let metadata: unknown
    let forecastMetadata: Awaited<ReturnType<JupiterForecastService['lookup']>> | undefined
    let tradingOpensAt: Date | null = null
    let tradingClosesAt: Date | null = null
    let resolution: TrackedResolution | null = null
    /** Official pages built from the venue's own identifiers (Jupiter and Hyperliquid publish no link field). */
    let nativeLinks: { market: string; event: string } | null = null
    let kalshiEventLink: string | null = null
    const aggregate = (input.provider === 'kalshi' || input.provider === 'polymarket') && input.source !== 'native'
      && (forceAggregator || input.source === 'predexon' || input.source === 'prediction' || !(input.provider === 'kalshi' ? kalshi : polymarket))
    if (aggregate && router && (input.provider === 'kalshi' || input.provider === 'polymarket')) {
      const choice = input.source === 'native' ? 'auto' : input.source ?? 'auto'
      if (!router.enabled(input.provider, choice)) return { status: 'provider_disabled' as const }
      const acquired = await acquireAggregatedMarket(store, router, input.provider, input.market, choice, signal)
      if (acquired.data.status !== 'identified') return acquired.data
      metadata = { ...acquired.data.metadata, acquisitionProvider: acquired.source, fallback: acquired.fallback, retrievedAt: new Date() }
      providerSource = acquired.source + '_' + input.provider + '_book'
      market = acquired.data.market
      preserveCatalog = acquired.data.preserveCatalog
      quotes = acquired.data.quotes
      tradingOpensAt = acquired.data.tradingOpensAt
      tradingClosesAt = acquired.data.tradingClosesAt
    } else if (input.provider === 'hyperliquid' && hyperliquid) {
      const row = await hyperliquid.lookup(input.market, signal).catch(async (error) => {
        if (error instanceof OutcomeDefinitionConflict) throw new IdentityConflict('hyperliquid_outcome_definition_conflict')
        if (!(error instanceof OutcomeNotListed)) throw error
        const seen = new Date()
        await store.transaction(async (tx) => {
          const [prior] = await tx.select({ id: markets.id }).from(markets).where(and(
            eq(markets.providerCode, input.provider), eq(markets.externalId, input.market))).for('update')
          if (!prior) return
          const [latest] = await tx.select().from(marketLifecycleEvidence).where(eq(marketLifecycleEvidence.marketId, prior.id))
            .orderBy(desc(marketLifecycleEvidence.retrievedAt)).limit(1)
          if (latest && (latest.retrievedAt >= seen || latest.lifecycle === 'closed' || latest.lifecycle === 'resolved'
            || latest.lifecycle === 'unknown' && !latest.tradingClosesAt)) return
          await tx.insert(marketLifecycleEvidence).values({ marketId: prior.id, retrievedAt: seen,
            lifecycle: 'unknown', conflict: false, revision: digest([prior.id, 'not_in_catalog', seen.toISOString()]) }).onConflictDoNothing()
        })
        return null
      })
      if (!row) return { status: 'lifecycle_unverified' as const }
      const lifecycle = row.deadline <= row.retrievedAt ? 'closed' : row.quotes.length ? 'open' : 'unknown'
      metadata = { denomination: 'USDC', lifecycle, lifecycleBasis: 'deadline_or_eligible_book', bookDiagnostics: row.diagnostics, closeTime: row.deadline.getTime(),
        retrievedAt: row.retrievedAt, family: row.family, resolvesAt: row.resolvesAt.toISOString(),
        ...(row.underlying ? { threshold: row.threshold, underlying: row.underlying, rule: row.underlying + '-USDC perpetual mark touch for three seconds' } : {}) }
      nativeLinks = { market: row.link, event: row.eventLink }
      tradingClosesAt = row.deadline
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventId, externalMarketId: row.id,
        eventName: row.eventName, marketTitle: row.title, marketLifecycle: lifecycle, eventLifecycle: 'unknown',
        settlementAssetCode: 'USDC', rawPayload: {}, sourceUpdatedAt: row.retrievedAt.toISOString(),
        eventSourceUpdatedAt: row.retrievedAt.toISOString(), eventResolvesAt: row.resolvesAt.toISOString(), eventDescription: null,
        resolutionRules: row.rules, settlementRules: null,
        outcomes: row.outcomes.map((leg) => ({ externalId: leg.id, name: leg.side.toUpperCase(), outcomeType: leg.side,
          payoutAmount: null, settlementAssetCode: 'USDC' })) })
      quotes = row.quotes
    } else if (input.provider === 'manifold' && manifold) {
      const row = await manifold.lookup(input.market, signal)
      const lifecycle = row.isResolved ? 'resolved' : row.closeTime <= row.retrievedAt.getTime() ? 'closed' : 'open'
      metadata = { denomination: 'MANA', virtualCurrency: true, lifecycle, closeTime: row.closeTime, retrievedAt: row.retrievedAt }
      tradingOpensAt = new Date(row.createdTime)
      tradingClosesAt = new Date(row.closeTime)
      const outcomes = (['yes', 'no'] as const).map((side) => ({
        externalId: row.id + ':' + side, name: side.toUpperCase(), outcomeType: side, payoutAmount: null, settlementAssetCode: 'MANA',
      }))
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.id, externalMarketId: row.id,
        eventName: row.question, marketTitle: row.question, marketLifecycle: lifecycle, eventLifecycle: 'unknown',
        settlementAssetCode: 'MANA', rawPayload: {}, sourceUpdatedAt: row.retrievedAt.toISOString(),
        eventSourceUpdatedAt: row.retrievedAt.toISOString(), eventResolvesAt: null, eventDescription: null,
        resolutionRules: null, settlementRules: null, outcomes })
      if (lifecycle === 'open') quotes = outcomes.map((leg) => ({ id: leg.externalId, asset: 'MANA',
        price: manifoldPrice(row.probability, leg.outcomeType), retrievedAt: row.retrievedAt }))
    } else if (input.provider === 'jupiter' && jupiterMarkets && !jupiterForecastId.test(input.market)) {
      const row = await jupiterMarkets.market(input.market, signal)
      upstream = row.upstream.venue === 'bisonfi' ? null : row.upstream
      metadata = { executionVenue: 'jupiter', acquisitionProvider: 'jupiter', network: 'solana-mainnet', denomination: row.settlementAsset,
        settlementMint: row.settlementMint, quoteUnit: row.quoteUnit, upstreamProvider: row.upstreamProvider, upstream: row.upstream,
        lifecycle: row.lifecycle, retrievedAt: row.retrievedAt, eventTitle: row.eventTitle, category: row.category, tags: row.tags,
        providerResult: row.result, settlementEvidence: row.result ? 'provider_reported_unverified' : 'unavailable',
        quotes: row.quotes, volume: row.volume, observationSource: 'jupiter_orderbook' }
      tradingOpensAt = row.openTime
      tradingClosesAt = row.closeTime
      providerSource = 'jupiter_orderbook'
      nativeLinks = { market: jupiterEventUrl(row.eventId), event: jupiterEventUrl(row.eventId) }
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventId, externalMarketId: row.marketId,
        eventName: row.eventTitle ?? row.eventId, marketTitle: row.title, marketLifecycle: row.lifecycle, eventLifecycle: 'unknown',
        eventDescription: null, resolutionRules: row.rules, settlementRules: null, eventSourceUpdatedAt: row.retrievedAt.toISOString(),
        settlementAssetCode: row.settlementAsset, sourceUpdatedAt: row.retrievedAt.toISOString(),
        // Jupiter's scheduled resolution, else its close (a mirrored market settles when its upstream market does).
        eventResolvesAt: (row.resolveAt ?? row.closeTime)?.toISOString() ?? null,
        outcomes: row.outcomes.map((leg) => ({ externalId: leg.id, name: leg.name, outcomeType: leg.side, payoutAmount: null,
          settlementAssetCode: row.settlementAsset })), rawPayload: {} })
      if (row.lifecycle === 'open' && !identityOnly) {
        const book = await jupiterMarkets.book(row.marketId, signal).catch(() => null)
        if (book && book.levels.length && (!tradingClosesAt || book.retrievedAt < tradingClosesAt)) {
          quotes = book.levels.map((level) => ({ id: row.marketId + ':' + level.side, price: level.price, retrievedAt: book.retrievedAt,
            asset: row.settlementAsset, liquidity: level.liquidity }))
        } else {
          // Jupiter's own executable quote without depth. Kept as an indicative reference, not book liquidity.
          providerSource = 'jupiter_quote'
          quotes = row.quotes.flatMap((leg) => leg.bid !== null && leg.ask !== null ? [{ id: row.marketId + ':' + leg.side,
            price: new Decimal(leg.bid).plus(leg.ask).div(2).toFixed(), retrievedAt: row.retrievedAt, asset: row.settlementAsset }] : [])
        }
        metadata = { ...(metadata as object), observationSource: providerSource }
      }
    } else if (input.provider === 'jupiter' && jupiter) {
      if (!jupiterForecastId.test(input.market)) return { status: 'provider_disabled' as const }
      const fetched = await jupiter.lookup(input.market, signal)
      if (!solana) return { status: 'verification_disabled' as const }
      const proofs = await solana.verify(fetched.outcomes.map((leg) => leg.id), signal)
      const row = fetched.lifecycle !== 'closed' && Date.now() >= fetched.closeTime.getTime()
        ? { ...fetched, lifecycle: 'closed' as const, outcomes: fetched.outcomes.map((leg) => ({ ...leg, price: null })) }
        : fetched
      forecastMetadata = row
      metadata = { ...row, chain: 'solana-mainnet', collateralMint: solanaUsdcMint, proofs }
      tradingOpensAt = row.openTime
      tradingClosesAt = row.closeTime
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventId, externalMarketId: row.eventId,
        eventName: row.title, marketTitle: row.title, marketLifecycle: row.lifecycle, eventLifecycle: 'unknown',
        eventDescription: null, resolutionRules: null, settlementRules: null, eventSourceUpdatedAt: row.retrievedAt.toISOString(),
        settlementAssetCode: 'USDC', sourceUpdatedAt: row.retrievedAt.toISOString(), eventResolvesAt: null,
        outcomes: row.outcomes.map((leg) => ({ externalId: leg.id, name: leg.side === 'up' ? 'Up' : 'Down',
          outcomeType: leg.side, payoutAmount: null, settlementAssetCode: 'USDC' })), rawPayload: {} })
      quotes = row.outcomes.flatMap((leg) => leg.price === null ? []
        : [{ id: leg.id, price: leg.price, retrievedAt: row.retrievedAt, asset: 'USDC' }])
    } else if (input.provider === 'kalshi' && kalshi) {
      const row = await kalshi.lookup(input.market, signal)
      if (row.marketTicker !== input.market || row.establishedPayoutUnit !== '1') return { status: 'unsupported_contract' as const, metadata: row }
      metadata = row
      tradingOpensAt = row.tradingOpensAt ? new Date(row.tradingOpensAt) : null
      tradingClosesAt = row.tradingClosesAt ? new Date(row.tradingClosesAt) : null
      resolution = row.resolution && row.outcomes.some((leg) => leg.id === row.resolution?.winningInstrument)
        ? { ...row.resolution, source: 'kalshi_trade_api', settlementTime: row.resolution.knownAt } : null
      const page = kalshi.eventPage ? await kalshi.eventPage(row.eventTicker, signal).catch(() => null) : null
      if (page?.url) kalshiEventLink = page.url
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventTicker, externalMarketId: row.marketTicker,
        eventName: page?.title ?? row.eventTicker, marketTitle: row.title, marketLifecycle: row.lifecycle, eventLifecycle: 'unknown',
        eventDescription: null, resolutionRules: null, settlementRules: null, eventSourceUpdatedAt: row.retrievedAt,
        settlementAssetCode: 'USD', sourceUpdatedAt: row.retrievedAt, eventResolvesAt: row.expectedResolutionAt,
        outcomes: row.outcomes.map((leg) => ({ externalId: leg.id, name: leg.name, outcomeType: leg.side, payoutAmount: null, settlementAssetCode: 'USD' })),
        rawPayload: {} })
      if (row.lifecycle === 'open') quotes = row.outcomes.flatMap((leg) => leg.quote?.provenance.includes('midpoint')
        ? [{ id: leg.id, price: leg.quote.value, retrievedAt: new Date(leg.quote.retrievedAt), asset: 'USD' }] : [])
      if (row.lifecycle === 'open' && kalshi.depth) {
        try {
          const depth = await kalshi.depth(input.market, signal)
          if (tradingClosesAt && depth.retrievedAt >= tradingClosesAt) quotes = []
          else if (depth.quotes.length) quotes = depth.quotes.flatMap((leg) => {
            const outcome = row.outcomes.find((item) => item.side === leg.side)
            return outcome ? [{ id: outcome.id, price: leg.price, retrievedAt: depth.retrievedAt, asset: 'USD', liquidity: leg.liquidity }] : []
          })
        } catch { /* The exact market response remains the qualified native fallback. */ }
      }
    } else if (input.provider === 'polymarket' && polymarket) {
      const row = await polymarket.discoverCondition(input.market, signal)
      if (row.support !== 'supported') return { status: 'unsupported_contract' as const, metadata: row }
      metadata = row
      tradingOpensAt = row.tradingOpensAt ? new Date(row.tradingOpensAt) : null
      tradingClosesAt = row.tradingClosesAt ? new Date(row.tradingClosesAt) : null
      generation = row.generation ?? null
      mappings = row.outcomes
      market = normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventId, externalMarketId: row.conditionId,
        eventName: row.eventTitle ?? row.eventId, marketTitle: row.title, marketLifecycle: row.lifecycle, eventLifecycle: 'unknown',
        eventDescription: null, resolutionRules: null, settlementRules: null, eventSourceUpdatedAt: row.retrievedAt,
        settlementAssetCode: row.asset, sourceUpdatedAt: row.retrievedAt, eventResolvesAt: row.expectedResolutionAt,
        outcomes: row.outcomes.map((leg) => ({ externalId: leg.position, name: leg.name, outcomeType: leg.name.toLowerCase(), payoutAmount: null,
          settlementAssetCode: row.asset })), rawPayload: {} })
      if (row.lifecycle === 'open' && !identityOnly) {
        try {
          if (polymarket.nativeBooks) {
            quotes = await polymarket.nativeBooks(row, signal)
            providerSource = 'polymarket_clob_depth'
          } else {
            const snapshot = await polymarket.trackingSnapshot(row.conditionId, signal)
            if (snapshot.lifecycle === 'open') quotes = snapshot.quotes
          }
        } catch { /* Valid identity remains available when the book is unavailable. */ }
      }
    } else return { status: 'provider_disabled' as const }
    if (market.kind !== 'market') throw new Error('market_evidence_invalid')
    const catalog = market
    return store.transaction(async (tx) => {
      if (input.provider === 'jupiter' || input.provider === 'hyperliquid') {
        const lockKeys = [catalog.externalMarketId, ...catalog.outcomes.map((leg) => leg.externalId)].sort()
        for (const key of lockKeys) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.provider + ':' + key}, 0))`)
      }
      const [previous] = await tx.select({ id: markets.id, asset: markets.settlementAssetCode, event: events.externalId, rules: events.resolutionRules, lifecycle: markets.lifecycle }).from(markets)
        .innerJoin(events, eq(events.id, markets.eventId)).where(and(eq(markets.providerCode, input.provider),
          eq(markets.externalId, catalog.externalMarketId))).for('update')
      if (previous && (previous.asset && previous.asset !== catalog.settlementAssetCode || previous.event !== catalog.externalEventId)) {
        return { status: 'identity_conflict' as const, metadata }
      }
      if (input.provider === 'hyperliquid' && previous && previous.rules && previous.rules !== catalog.resolutionRules) {
        return { status: 'identity_conflict' as const }
      }
      if (input.provider === 'jupiter' || input.provider === 'hyperliquid') {
        if (previous) {
          const [window] = await tx.select({ opens: marketLifecycleEvidence.tradingOpensAt, closes: marketLifecycleEvidence.tradingClosesAt })
            .from(marketLifecycleEvidence).where(eq(marketLifecycleEvidence.marketId, previous.id))
            .orderBy(desc(marketLifecycleEvidence.retrievedAt)).limit(1)
          if (window && (input.provider === 'jupiter' && jupiterForecastId.test(input.market) || window.closes) && (window.opens?.getTime() !== tradingOpensAt?.getTime()
            || window.closes?.getTime() !== tradingClosesAt?.getTime())) return { status: 'identity_conflict' as const }
          const existing = await tx.select().from(instruments).where(eq(instruments.marketId, previous.id))
          if (existing.length !== catalog.outcomes.length || existing.some((leg) => !catalog.outcomes.some((incoming) =>
            leg.externalId === incoming.externalId && leg.outcomeType === incoming.outcomeType
            && leg.settlementAssetCode === incoming.settlementAssetCode))) {
            return { status: 'identity_conflict' as const }
          }
        }
        const collision = await tx.select({ id: instruments.id }).from(instruments)
          .innerJoin(markets, eq(markets.id, instruments.marketId))
          .where(and(eq(markets.providerCode, input.provider), sql`${markets.externalId} <> ${catalog.externalMarketId}`,
            inArray(instruments.externalId, catalog.outcomes.map((leg) => leg.externalId)))).limit(1)
        if (collision.length) return { status: 'identity_conflict' as const }
      }
      if (input.provider === 'hyperliquid' && previous && ['closed', 'resolved'].includes(previous.lifecycle)
        && catalog.marketLifecycle === 'open') return { status: 'identity_conflict' as const }
      if (!preserveCatalog) await upsertMarket(tx, input.provider, catalog)
      const [entry] = await tx.select({ id: markets.id }).from(markets).where(and(eq(markets.providerCode, input.provider),
        eq(markets.externalId, catalog.externalMarketId))).limit(1)
      const category = z.object({ category: z.string().trim().min(1).max(100) }).safeParse(metadata)
      if (category.success && catalog.sourceUpdatedAt) {
        await tx.update(markets).set({ category: category.data.category }).where(and(eq(markets.id, entry!.id),
          sql`${markets.sourceUpdatedAt} <= ${new Date(catalog.sourceUpdatedAt).toISOString()}::timestamptz`))
      }
      if (kalshiEventLink && input.provider === 'kalshi') {
        await bindCatalogLink(tx, { provider: 'kalshi', kind: 'event', nativeId: catalog.externalEventId, url: kalshiEventLink })
      }
      if (nativeLinks && (input.provider === 'jupiter' || input.provider === 'hyperliquid')) {
        await bindNativeLink(tx, { provider: input.provider, kind: 'market', nativeId: catalog.externalMarketId, url: nativeLinks.market })
        await bindNativeLink(tx, { provider: input.provider, kind: 'event', nativeId: catalog.externalEventId, url: nativeLinks.event })
      }
      if (input.provider === 'polymarket' && !aggregate) {
        const links = z.object({ marketUrl: z.string().optional(), eventUrl: z.string().optional() }).safeParse(metadata)
        if (links.success) {
          if (links.data.marketUrl) await bindCatalogLink(tx, { provider: 'polymarket', kind: 'market',
            nativeId: catalog.externalMarketId, url: links.data.marketUrl })
          if (links.data.eventUrl) await bindCatalogLink(tx, { provider: 'polymarket', kind: 'event',
            nativeId: catalog.externalEventId, url: links.data.eventUrl })
        }
      }
      const legs = await tx.select().from(instruments).where(eq(instruments.marketId, entry!.id))
      if (mappings.length && generation && catalog.settlementAssetCode) {
        await registerInstrumentMappings(tx, entry!.id, catalog.settlementAssetCode, generation, mappings)
      }
      if (upstream) {
        const reference = upstream
        for (const leg of legs) {
          const side = leg.outcomeType === 'yes' || leg.outcomeType === 'no' ? leg.outcomeType : null
          await tx.insert(instrumentUpstreamReferences).values({ instrumentId: leg.id, venue: reference.venue,
            nativeMarket: reference.nativeMarket, nativeInstrument: side && reference.nativeOutcomes ? reference.nativeOutcomes[side] : null,
            identity: reference.identity, relation: 'venue_intermediated_position', provenance: 'jupiter_prediction_api',
            retrievedAt: new Date(catalog.sourceUpdatedAt ?? Date.now()) })
            .onConflictDoUpdate({ target: instrumentUpstreamReferences.instrumentId, set: { identity: reference.identity,
              nativeMarket: reference.nativeMarket, nativeInstrument: side && reference.nativeOutcomes ? reference.nativeOutcomes[side] : null,
              retrievedAt: new Date(catalog.sourceUpdatedAt ?? Date.now()) } })
        }
      }
      if (!preserveCatalog && catalog.sourceUpdatedAt && (catalog.marketLifecycle !== 'unknown' || input.provider === 'hyperliquid')) {
        const [prior] = await tx.select({ resolution: marketLifecycleEvidence.resolution }).from(marketLifecycleEvidence)
          .where(and(eq(marketLifecycleEvidence.marketId, entry!.id), sql`${marketLifecycleEvidence.resolution} is not null`))
          .orderBy(desc(marketLifecycleEvidence.retrievedAt)).limit(1)
        const conflict = conflictingResolution(prior?.resolution, resolution)
        const proof = resolution ?? prior?.resolution ?? null
        const retrievedAt = new Date(catalog.sourceUpdatedAt)
        const expectedResolutionAt = catalog.eventResolvesAt ? new Date(catalog.eventResolvesAt) : null
        const [latest] = input.provider === 'hyperliquid' ? await tx.select().from(marketLifecycleEvidence)
          .where(eq(marketLifecycleEvidence.marketId, entry!.id)).orderBy(desc(marketLifecycleEvidence.retrievedAt)).limit(1) : []
        if (!latest || latest.retrievedAt < retrievedAt && (latest.lifecycle !== catalog.marketLifecycle
          || latest.tradingClosesAt?.getTime() !== tradingClosesAt?.getTime())) {
          await tx.insert(marketLifecycleEvidence).values({ marketId: entry!.id, retrievedAt, lifecycle: catalog.marketLifecycle,
            tradingOpensAt, tradingClosesAt, expectedResolutionAt, resolution: proof, conflict,
            revision: digest([entry!.id, retrievedAt.toISOString().slice(0, input.provider === 'hyperliquid' ? 24 : 10), catalog.marketLifecycle,
              tradingOpensAt?.toISOString(), tradingClosesAt?.toISOString(), expectedResolutionAt?.toISOString(), proof, conflict]),
          }).onConflictDoNothing()
        }
      }
      let eligibleQuotes = 0
      let quoteRetrievedThrough: Date | undefined
      for (const quote of quotes) {
        const leg = legs.find((item) => item.externalId === quote.id && item.settlementAssetCode === quote.asset)
        if (!leg) continue
        eligibleQuotes++
        if (!quoteRetrievedThrough || quote.retrievedAt > quoteRetrievedThrough) quoteRetrievedThrough = quote.retrievedAt
        const source = providerSource ?? (input.provider === 'hyperliquid' ? 'hyperliquid_outcome_book' : input.provider === 'manifold' ? 'manifold_cpmm' : input.provider === 'jupiter' ? 'jupiter_forecast' : input.provider === 'kalshi' ? 'kalshi_book' : 'polymarket_clob')
        await tx.insert(sharedMarketObservations).values({ instrumentId: leg.id, asset: quote.asset, price: quote.price,
          method: input.provider === 'manifold' ? 'indicative_cpmm_reference' : input.provider === 'jupiter' && providerSource !== 'jupiter_orderbook' ? 'indicative_quote_midpoint' : 'book_midpoint',
          source, liquidity: quote.liquidity, retrievedAt: quote.retrievedAt, observedAt: quote.observedAt ?? null, effectiveAt: quote.observedAt ?? quote.retrievedAt,
          revision: digest([leg.id, quote.asset, source, (quote.observedAt ?? quote.retrievedAt).toISOString(), quote.price, ...(quote.liquidity ? [quote.liquidity] : [])]) }).onConflictDoNothing()
      }
      return { status: 'identified' as const, marketId: entry!.id, metadata, forecastMetadata, quoteRetrievedThrough, outcomes: legs.map((leg) => ({
        id: leg.id, nativePosition: leg.externalId, denomination: leg.settlementAssetCode, outcome: leg.outcomeName,
      })), quoteAvailability: eligibleQuotes === 2 ? 'observed' : eligibleQuotes ? 'partial' : 'unavailable' }
    })
  }
  async function acquireWithFallback(input: Choice, store: Database) {
    if ((input.provider !== 'kalshi' && input.provider !== 'polymarket') || input.source && input.source !== 'auto'
      || !router?.enabled(input.provider) || !(input.provider === 'kalshi' ? kalshi : polymarket)) return acquire(input, false, store)
    const native = await acquire(input, false, store).catch((error) => {
      if (acquisitionFailure(error).status === 409) throw error
      return null
    })
    if (native?.status === 'identity_conflict' || native?.status === 'identified' &&
      (native.quoteAvailability === 'observed' || (native.metadata as { lifecycle?: string })?.lifecycle === 'closed')) return native
    const secondary = await acquire(input, true, store).catch((error) => {
      if (!native || acquisitionFailure(error).status === 409) throw error
      return null
    })
    if (!native || secondary?.status === 'identified' && secondary.quoteAvailability === 'observed') return secondary!
    if (secondary?.status === 'identified' && (native.status !== 'identified' || native.quoteAvailability === 'unavailable')) return secondary
    return native
  }
  // Request handlers acquire through the request pool; background tracking passes its own writable store, so a
  // read-only public pool never shares an in-flight acquisition with the worker.
  function acquireShared(input: Choice, store: Database = db) {
    const key = input.provider + ':' + input.market + ':' + ('source' in input ? input.source ?? 'default' : 'default') + (store === db ? '' : ':worker')
    const previous = pending.get(key)
    if (!previous || previous.expires <= Date.now()) {
      if (pending.size >= 64) pending.delete(pending.keys().next().value!)
      const value = acquireWithFallback(input, store).catch((error) => { pending.delete(key); throw error })
      pending.set(key, { value, expires: Date.now() + 30_000 })
    }
    return pending.get(key)!.value
  }
  app.get('/market-evidence/sources/:venue', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const params = z.object({ venue: z.enum(['polymarket', 'kalshi']) }).safeParse(request.params)
    const query = z.object({ source: z.enum(['auto', 'predexon', 'prediction']).default('auto'),
      status: z.enum(['active', 'closed', 'all']).optional(), q: z.string().trim().max(100).optional(),
      category: z.string().trim().max(100).optional(), cursor: z.string().max(1024).optional() }).strict().safeParse(request.query)
    if (!params.success || !query.success || query.data.cursor && query.data.source === 'auto') {
      return reply.code(422).send({ error: { code: 'invalid_market_source_scope' } })
    }
    const { source, ...scope } = query.data
    if (!router?.enabled(params.data.venue, source)) return reply.code(503).send({ error: { code: 'market_source_disabled' } })
    try { return await router.discover(params.data.venue, scope, source, AbortSignal.timeout(12_000)) }
    catch (error) {
      const limited = error instanceof AcquisitionError && error.status === 429
      return reply.code(limited ? 429 : 502).send({ error: { code: limited ? 'market_source_budget' : 'market_evidence_unavailable' } })
    }
  })
  app.get('/market-evidence/jupiter-prediction', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const query = z.object({ provider: z.enum(['polymarket', 'kalshi']).default('polymarket'),
        q: jupiterSearchTerm.optional(), start: z.coerce.number().int().min(0).max(2000).optional(),
        category: jupiterEventCategory.optional(), filter: jupiterEventFilter.optional() }).strict().safeParse(request.query)
      if (!query.success || query.data.q && (query.data.start !== undefined || query.data.category || query.data.filter)) {
        return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
      }
      if (!jupiterMarkets?.discover || !jupiterMarkets.search) return reply.code(503).send({ error: { code: 'provider_disabled' } })
      const { q, ...scope } = query.data
      const signal = AbortSignal.timeout(12_000)
      try {
        const data = q ? await jupiterMarkets.search(q, signal, scope.provider) : await jupiterMarkets.discover(scope, signal)
        return { ...data, acquisitionProvider: 'jupiter', upstreamVenue: scope.provider, settlementAsset: 'JUPUSD' }
      } catch (error) {
        const limited = error instanceof Error && ['jupiter_rate_limited', 'provider_budget_exceeded'].includes(error.message)
        return reply.code(limited ? 429 : 502).send({ error: { code: limited ? 'market_source_budget' : 'market_evidence_unavailable' } })
      }
    })
  app.get('/market-evidence/jupiter', async (request, reply) => {
    if (!jupiter) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const query = z.object({ start: z.coerce.number().int().min(0).max(1000).default(0),
      category: jupiterEventCategory.optional(), tag: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
      filter: jupiterEventFilter.optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try { return await jupiter.list(query.data.start, AbortSignal.timeout(8000), query.data) }
    catch { return reply.code(502).send({ error: { code: 'market_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/jupiter/search', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!jupiter?.search) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const query = z.object({ q: jupiterSearchTerm }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try { return await jupiter.search(query.data.q, AbortSignal.timeout(8000)) }
    catch { return reply.code(502).send({ error: { code: 'market_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/jupiter/:id/book', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!jupiter?.orderbook || !solana) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const params = z.object({ id: z.string().regex(jupiterForecastId) }).safeParse(request.params)
    const query = z.object({ side: z.enum(['up', 'down']) }).strict().safeParse(request.query)
    if (!params.success || !query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try {
      const signal = AbortSignal.timeout(12_000)
      const book = await jupiter.orderbook(params.data.id, query.data.side, signal)
      if (book.book) await solana.verify([book.mint], signal)
      if (book.book && book.lifecycle === 'open' && Date.now() >= book.closeTime.getTime()) {
        return { ...book, lifecycle: 'closed', book: null }
      }
      return book
    } catch { return reply.code(502).send({ error: { code: 'market_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/jupiter/:id/underlying', async (request, reply) => {
    if (!jupiter || !coingeckoKey) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const params = z.object({ id: z.string().regex(jupiterForecastId) }).safeParse(request.params)
    const query = z.object({ asOf: z.iso.datetime({ offset: true }).optional() }).strict().safeParse(request.query)
    if (!params.success || !query.success || query.data.asOf && Date.parse(query.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    }
    try {
      const signal = AbortSignal.timeout(12_000)
      const round = await jupiter.lookup(params.data.id, signal)
      if (round.underlying !== 'BTC') return reply.code(422).send({ error: { code: 'underlying_rule_unverified' } })
      return await forecastBtcContext({ proKey: coingeckoKey }, round.openTime, round.closeTime, signal, query.data.asOf)
    } catch { return reply.code(502).send({ error: { code: 'underlying_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/hyperliquid', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!hyperliquid) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const query = z.object({ q: z.string().trim().max(100).optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try {
      const result = await hyperliquid.coverage(AbortSignal.timeout(8000))
      const q = query.data.q?.toLowerCase()
      return { ...result, markets: result.markets.filter((row) => !q || row.title.toLowerCase().includes(q) || row.id === q),
        denomination: 'USDC', lifecycle: 'catalog_candidates' }
    }
    catch { return reply.code(502).send({ error: { code: 'market_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/hyperliquid/:id/underlying', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!hyperliquid || !hyperliquidContextKey) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const params = z.object({ id: hyperliquidOutcomeId }).safeParse(request.params)
    if (!params.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try {
      const acquired = await acquireShared({ provider: 'hyperliquid', market: params.data.id })
      if (acquired.status !== 'identified') return reply.code(409).send({ error: { code: acquired.status } })
      const metadata = acquired.metadata as { threshold: string; closeTime: number; lifecycle: string; underlying: 'BTC' | 'HYPE' }
      const series = await db.select({ instrumentId: sharedMarketObservations.instrumentId,
        price: sharedMarketObservations.price, observedAt: sharedMarketObservations.observedAt,
        retrievedAt: sharedMarketObservations.retrievedAt, method: sharedMarketObservations.method,
        source: sharedMarketObservations.source }).from(sharedMarketObservations)
        .where(inArray(sharedMarketObservations.instrumentId, acquired.outcomes.map((leg) => leg.id)))
        .orderBy(desc(sharedMarketObservations.effectiveAt)).limit(150)
      const now = Date.now()
      return { marketId: acquired.marketId, nativeMarket: params.data.id, outcomes: acquired.outcomes,
        contractReferences: metadata.closeTime <= now || metadata.lifecycle !== 'open' ? [] : series.filter((row) => row.source === 'hyperliquid_outcome_book'
          && row.observedAt && now - row.observedAt.getTime() <= 120_000).filter((row, index, rows) =>
          rows.findIndex((item) => item.instrumentId === row.instrumentId) === index),
        contractHistory: series.filter((row) => row.method === 'historical_close'),
        underlying: await underlyingSpotContext({ proKey: hyperliquidContextKey }, metadata.underlying === 'HYPE' ? 'hyperliquid' : 'bitcoin', AbortSignal.timeout(12_000)),
        contract: { observationStartsAt: null, deadline: new Date(metadata.closeTime), threshold: metadata.threshold,
          settlementReference: metadata.underlying + '-USDC perpetual mark', condition: 'touch_threshold_for_three_seconds',
          spotUsedForSettlement: false, verifiedPayout: null,
          conditionalPayoutPerUnit: { asset: 'USDC', yesOutcome: { yes: '1', no: '0' }, noOutcome: { yes: '0', no: '1' },
            authority: 'hypothetical_binary_assumption' } } }
    } catch { return reply.code(502).send({ error: { code: 'underlying_evidence_unavailable' } }) }
  })
  app.get('/market-evidence/manifold', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!manifold) return reply.code(503).send({ error: { code: 'provider_disabled' } })
    const query = z.object({ q: z.string().trim().min(1).max(100) }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    try { return { markets: await manifold.discover(query.data.q, AbortSignal.timeout(8000)), virtualCurrency: true } }
    catch { return reply.code(502).send({ error: { code: 'market_evidence_unavailable' } }) }
  })
  app.get('/market-catalog/:marketId/relationships', async (request, reply) => {
    const params = z.object({ marketId: z.uuid() }).safeParse(request.params)
    if (!params.success) return reply.code(422).send({ error: { code: 'invalid_market_catalog_scope' } })
    const [market] = await db.select({ id: markets.id, event: markets.eventId }).from(markets)
      .where(eq(markets.id, params.data.marketId)).limit(1)
    if (!market) return reply.code(404).send({ error: { code: 'unknown_market' } })
    const sameEvent = await db.select({ id: markets.id, nativeMarket: markets.externalId, provider: markets.providerCode,
      title: markets.title, lifecycle: markets.lifecycle }).from(markets).where(eq(markets.eventId, market.event)).limit(101)
    const upstream = await db.select({ instrumentId: instruments.id, venue: instrumentUpstreamReferences.venue,
      nativeMarket: instrumentUpstreamReferences.nativeMarket, nativeInstrument: instrumentUpstreamReferences.nativeInstrument,
      identity: instrumentUpstreamReferences.identity, relation: instrumentUpstreamReferences.relation,
      provenance: instrumentUpstreamReferences.provenance }).from(instrumentUpstreamReferences)
      .innerJoin(instruments, eq(instruments.id, instrumentUpstreamReferences.instrumentId))
      .where(eq(instruments.marketId, market.id)).limit(101)
    return { marketId: market.id, eventId: market.event, sameEvent: sameEvent.filter((row) => row.id !== market.id).slice(0, 100),
      upstream: upstream.slice(0, 100), limited: sameEvent.length > 100 || upstream.length > 100,
      payoffEquivalence: 'not_established_by_event_or_upstream_identity' }
  })

  app.get('/market-catalog', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (request, reply) => {
    const venues = ['polymarket', 'kalshi', 'jupiter', 'hyperliquid'] as const
    const query = z.object({ provider: z.enum(venues).optional(), q: z.string().trim().min(2).max(100).optional(),
      category: z.string().trim().min(1).max(80).optional(), status: z.enum(['active', 'closed', 'all', 'upcoming']).default('active'),
      event: z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,127}$/).optional(),
      source: z.enum(['auto', 'predexon', 'prediction', 'native']).default('auto'),
      cursor: z.string().min(1).max(1024).optional() }).strict().safeParse(request.query)
    if (!query.success || query.data.cursor && !query.data.provider || query.data.source === 'native' && !query.data.provider || query.data.event &&
      (query.data.provider !== 'kalshi' || query.data.source !== 'auto' || query.data.q || query.data.category)) {
      return reply.code(422).send({ error: { code: 'invalid_market_catalog_scope' } })
    }
    const scope = query.data
    const signal = AbortSignal.timeout(12_000)
    const pages = await Promise.all((scope.provider ? [scope.provider] : venues).map(async (provider) => {
      const empty = (status: string) => ({ provider, status, items: [], nextCursor: null })
      try {
        if (provider === 'polymarket' || provider === 'kalshi') {
          if (scope.status === 'upcoming') return empty('filter_unsupported')
          if (provider === 'kalshi' && scope.event) {
            if (!kalshi?.list) return empty('provider_disabled')
            const native = await kalshi.list(scope.event, scope.cursor, signal,
              scope.status === 'active' ? 'open' : undefined)
            const selected = scope.status === 'closed'
              ? native.items.filter((row) => row.lifecycle === 'closed' || row.lifecycle === 'resolved') : native.items
            return { provider, status: 'observed', source: 'kalshi_public_market_api', fallback: false,
              partial: native.partial || selected.length !== native.items.length, nextCursor: native.nextCursor,
              items: selected.map((row) => ({
                nativeMarket: row.marketTicker, nativeEvent: row.eventTicker, title: row.title, lifecycle: row.lifecycle,
                settlementAsset: row.settlementAsset, outcomes: row.outcomes, identityStatus: 'requires_exact_resolution',
                currentReferenceStatus: 'requires_read',
              })) }
          }
          if (scope.source === 'native') {
            if (provider !== 'polymarket' || !scope.q || scope.category) return empty('filter_unsupported')
            if (!polymarketGamma?.search) return empty('provider_disabled')
            const page = scope.cursor ? Number(scope.cursor) : 1
            if (scope.cursor && (!/^\d{1,3}$/.test(scope.cursor) || page < 1 || page > 100)) return empty('invalid_native_cursor')
            const result = z.object({
              items: z.array(z.object({ eventId: z.string().nullable(), eventTitle: z.string().nullable(), eventSlug: z.string().nullable(),
                markets: z.array(z.object({ conditionId: z.string().nullable(), url: z.string().optional(), lifecycle: z.string().optional() }).passthrough()) })),
              pagination: z.object({ nextPage: z.number().int().nullable(), truncated: z.boolean() }),
              enrichment: z.object({ status: z.string() }),
            }).parse(await polymarketGamma.search(scope.q, 5, page, signal))
            const items = result.items.flatMap((event) => event.markets.flatMap((market) => {
              if (!market.conditionId || (scope.status === 'active' && market.lifecycle !== 'open')
                || (scope.status === 'closed' && !['closed', 'resolved'].includes(market.lifecycle ?? ''))) return []
              const safeMarket = market.url ? parseCatalogLink(market.url) : null
              const safeEvent = event.eventId && event.eventSlug ? parseCatalogLink('https://polymarket.com/event/' + event.eventSlug) : null
              return [{ ...market, navigation: safeMarket?.status === 'supported' && safeMarket.provider === 'polymarket' && safeMarket.kind === 'market'
                ? { kind: 'market', url: safeMarket.url } : null,
                eventNavigation: safeEvent?.status === 'supported' && safeEvent.provider === 'polymarket' && safeEvent.kind === 'event'
                  ? { kind: 'event', url: safeEvent.url } : null,
                nativeMarket: market.conditionId, nativeEvent: event.eventId, eventTitle: event.eventTitle,
                settlementAsset: null, identityStatus: 'requires_exact_resolution', currentReferenceStatus: 'requires_read' }]
            }))
            await db.transaction(async (tx) => {
              const boundEvents = new Set<string>()
              for (const item of items) {
                if (item.navigation) await bindCatalogLink(tx, { provider, kind: 'market', nativeId: item.nativeMarket.toLowerCase(), url: item.navigation.url })
                if (item.nativeEvent && item.eventNavigation && !boundEvents.has(item.nativeEvent)) {
                  await bindCatalogLink(tx, { provider, kind: 'event', nativeId: item.nativeEvent, url: item.eventNavigation.url })
                  boundEvents.add(item.nativeEvent)
                }
              }
            })
            return { provider, status: 'observed', source: 'polymarket_gamma', fallback: false,
              partial: result.pagination.truncated || result.enrichment.status !== 'complete',
              nextCursor: result.pagination.nextPage?.toString() ?? null, items }
          }
          if (!router?.enabled(provider, scope.source)) return empty('provider_disabled')
          if (scope.cursor && scope.source === 'auto') return empty('source_required_for_cursor')
          const result = z.object({ source: z.string(), fallback: z.boolean(), data: z.unknown() }).parse(
            await router.discover(provider, { status: scope.status, q: scope.q, category: scope.category, cursor: scope.cursor }, scope.source, signal))
          const page = z.object({ markets: z.array(z.object({
            nativeMarket: z.string(), nativeEvent: z.string().nullish(), title: z.string().nullish(), eventTitle: z.string().nullish(),
            category: z.string().nullish(), lifecycle: z.string().nullish(), outcomes: z.array(z.unknown()).optional(),
          }).passthrough()), nextCursor: z.string().nullable() }).parse(result.data)
          return { provider, status: 'observed', source: result.source, fallback: result.fallback, nextCursor: page.nextCursor,
            items: page.markets.map((row) => ({ ...row, settlementAsset: provider === 'kalshi' ? 'USD' : null,
              identityStatus: 'requires_exact_resolution', currentReferenceStatus: 'requires_read' })) }
        }
        if (provider === 'jupiter') {
          if (!jupiterMarkets?.discover || !jupiterMarkets.search) return empty('provider_disabled')
          const category = jupiterEventCategory.optional().safeParse(scope.category)
          if (!category.success || scope.cursor && (!/^\d{1,4}$/.test(scope.cursor) || Number(scope.cursor) > 2000)
            || scope.q && (scope.cursor || scope.category || scope.status === 'upcoming')) return empty('filter_unsupported')
          const result = scope.q ? await jupiterMarkets.search(scope.q, signal) : await jupiterMarkets.discover({
            start: Number(scope.cursor ?? '0'), category: category.data,
            filter: scope.status === 'upcoming' ? 'upcoming' : scope.status === 'active' ? 'live' : undefined,
          }, signal)
          return { provider, status: 'observed', source: 'jupiter', nextCursor: 'nextStart' in result && result.nextStart != null
            ? String(result.nextStart) : null,
            items: result.events.flatMap((event) => event.markets).filter((row) => scope.status === 'all' || scope.status === 'upcoming'
              || (scope.status === 'active' ? row.lifecycle === 'open' : ['closed', 'resolved'].includes(row.lifecycle)))
              .map((row) => ({ ...row, nativeMarket: row.marketId, nativeEvent: row.eventId,
                identityStatus: 'requires_exact_resolution', currentReferenceStatus: row.quotes.some((quote) => quote.bid && quote.ask)
                  ? 'provider_reference' : 'unavailable' })) }
        }
        if (!hyperliquid) return empty('provider_disabled')
        if (scope.cursor || scope.category || scope.status === 'closed' || scope.status === 'upcoming') return empty('filter_unsupported')
        const catalog = await hyperliquid.coverage(signal)
        const q = scope.q?.toLowerCase()
        return { provider, status: 'supported_families_only', source: 'hyperliquid', nextCursor: null,
          items: catalog.markets.filter((row) => !q || row.title.toLowerCase().includes(q) || row.id === q)
            .map((row) => ({ ...row, nativeMarket: row.id, nativeEvent: row.id, settlementAsset: 'USDC',
              lifecycle: 'catalog_candidate', identityStatus: 'requires_exact_resolution', currentReferenceStatus: 'requires_read' })) }
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        const failure = error instanceof z.ZodError ? 'invalid_provider_response'
          : signal.aborted || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) ? 'provider_timeout'
            : /budget_exceeded|rate_limited|(?:^|\D)429(?:$|\D)/i.test(message) ? 'provider_rate_limit'
              : /(?:^|\D)(?:401|403)(?:$|\D)/.test(message) ? 'provider_access_rejected'
                : error instanceof TypeError && message === 'fetch failed' ? 'provider_transport_failure' : 'provider_request_failed'
        return { ...empty('provider_temporarily_unavailable'), failure }
      }
    }))
    const wanted = [...new Set(pages.flatMap((page) => page.items.map((item) => item.nativeMarket)))].slice(0, 500)
    const facts = wanted.length ? await db.select({
      venue: markets.providerCode, native: markets.externalId, category: markets.category, nativeEvent: events.externalId,
      expectedResolutionAt: events.resolvesAt, underlying: underlyingMarketMappings.underlying, condition: underlyingMarketMappings.condition,
      binary: reviewedBinaryRules.marketId,
    }).from(markets).innerJoin(events, eq(events.id, markets.eventId))
      .leftJoin(underlyingMarketMappings, and(eq(underlyingMarketMappings.marketId, markets.id), eq(underlyingMarketMappings.review, 'maintainer_reviewed')))
      .leftJoin(reviewedBinaryRules, eq(reviewedBinaryRules.marketId, markets.id))
      .where(and(inArray(markets.providerCode, [...venues]), inArray(markets.externalId, wanted))) : []
    const byIdentity = new Map(facts.map((row) => [JSON.stringify([row.venue, row.native]), row]))
    const cutoff = new Date().toISOString()
    return { pages: pages.map((page) => ({ ...page, items: page.items.map((item) => {
      const fact = byIdentity.get(JSON.stringify([page.provider, item.nativeMarket]))
      const category = 'category' in item && typeof item.category === 'string' ? item.category : null
      return { ...item, classification: classifyMarket(page.provider, fact?.nativeEvent ?? item.nativeEvent ?? '',
        fact?.category ?? category, fact?.expectedResolutionAt, cutoff,
        fact?.underlying && fact.condition ? { underlying: fact.underlying, condition: fact.condition } : undefined, Boolean(fact?.binary), 'title' in item && typeof item.title === 'string' ? item.title : undefined) }
    }) })), coverage: 'bounded_provider_pages' }
  })

  app.post('/market-catalog/resolve', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    const schema = z.union([
      z.object({ url: z.string().min(1).max(2048), cursor: z.string().min(1).max(1024).optional() }).strict(),
      z.object({ provider: z.enum(['polymarket', 'kalshi', 'jupiter', 'hyperliquid']), market: z.string().min(1).max(128) }).strict(),
    ])
    const input = schema.safeParse(request.body)
    if (!input.success) return reply.code(422).send({ status: 'invalid_market_reference' })
    try {
      if ('provider' in input.data) {
        const selected = selection.safeParse(input.data)
        if (!selected.success) return reply.code(422).send({ status: 'invalid_market_reference' })
        const result = await acquireShared(selected.data)
        const { forecastMetadata: _forecastMetadata, ...resolved } = result.status === 'identified' ? result : { ...result, forecastMetadata: undefined }
        return { provider: input.data.provider, ...resolved, selectionRequired: true }
      }
      const parsed = parseCatalogLink(input.data.url)
      if (parsed.status !== 'supported') return parsed
      if (input.data.cursor && (parsed.provider !== 'kalshi' || parsed.kind !== 'event')) {
        return reply.code(422).send({ status: 'event_continuation_unsupported', provider: parsed.provider })
      }
      const signal = AbortSignal.timeout(10_000)
      if (parsed.provider === 'polymarket' && !polymarketGamma?.resolve || parsed.provider === 'kalshi' && !kalshi?.resolve) {
        return { status: 'provider_disabled', provider: parsed.provider }
      }
      const entry = parsed.provider === 'polymarket'
        ? await polymarketGamma!.resolve!(parsed.url, signal) : await kalshi!.resolve!(parsed.url, signal, undefined, input.data.cursor)
      const shape = z.object({ item: z.object({ eventId: z.string().nullish(), id: z.string().nullish(), markets: z.array(z.object({ conditionId: z.string(),
        title: z.string(), lifecycle: z.string(), outcomes: z.array(z.unknown()) })).optional() }).optional(),
        items: z.array(z.object({ marketTicker: z.string(), eventTicker: z.string().optional(), title: z.string(), lifecycle: z.string(), outcomes: z.array(z.unknown()) })).optional(),
        nextCursor: z.string().nullish(), partial: z.boolean().optional() }).passthrough().parse(entry)
      const choices = parsed.provider === 'polymarket' ? (shape.item?.markets ?? []).map(({ conditionId, ...row }) => ({ market: conditionId, ...row }))
        : (shape.items ?? []).map(({ marketTicker, ...row }) => ({ market: marketTicker, ...row }))
      if (!choices.length) return { status: 'unknown_market', provider: parsed.provider }
      if (parsed.kind === 'event') {
        const eventIdentity = parsed.provider === 'polymarket' ? shape.item?.eventId ?? shape.item?.id ?? null
          : shape.items?.[0]?.eventTicker ?? null
        if (eventIdentity) await bindCatalogLink(db, { provider: parsed.provider, kind: 'event', nativeId: eventIdentity, url: parsed.url })
        return { status: 'event_choices', provider: parsed.provider, eventIdentity,
          choices, partial: shape.partial === true || Boolean(shape.nextCursor), nextCursor: shape.nextCursor ?? null, selectionRequired: true }
      }
      if (choices.length !== 1) return { status: 'market_identity_conflict', provider: parsed.provider }
      const selected = selection.parse({ provider: parsed.provider, market: choices[0]!.market })
      const result = await acquireShared(selected)
      if (result.status === 'identified') await bindCatalogLink(db, { provider: parsed.provider, kind: 'market',
        nativeId: parsed.provider === 'polymarket' ? choices[0]!.market.toLowerCase() : choices[0]!.market, url: parsed.url })
      return { ...result, provider: parsed.provider, selectionRequired: true }
    } catch (error) {
      if (error instanceof IdentityConflict) return { status: 'market_identity_conflict' }
      if (error instanceof OutcomeNotListed || error instanceof PublicMarketError && error.httpStatus === 404) {
        return { status: 'unknown_market' }
      }
      return reply.code(502).send({ status: 'provider_temporarily_unavailable' })
    }
  })

  app.post('/market-evidence', { config: { rateLimit: { max: 16, timeWindow: '1 minute' } } }, async (request, reply) => {
    const parsed = selection.safeParse(request.body)
    if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    const input = parsed.data
    try {
      const acquired = await acquireShared(input)
      if (acquired.status !== 'identified') return acquired
      const { forecastMetadata, ...result } = acquired
      if (['manifold', 'hyperliquid'].includes(input.provider) && (result.metadata as { closeTime: number }).closeTime <= Date.now()) {
        return { ...result, quoteAvailability: 'unavailable', metadata: { ...(result.metadata as object), lifecycle: 'closed' } }
      }
      if (forecastMetadata && forecastMetadata.closeTime.getTime() <= Date.now()) {
        const details = result.metadata as typeof forecastMetadata & { proofs: unknown; chain: string; collateralMint: string }
        return { ...result, quoteAvailability: 'unavailable', metadata: { ...details, lifecycle: 'closed',
          outcomes: details.outcomes.map((leg) => ({ ...leg, price: null })) } }
      }
      if (result.status !== 'identified' || !('follow' in input) || !input.follow) return result
      const ownerId = request.principalId!
      const expiresAt = new Date(Date.now() + 30 * 60_000)
      const followed = await db.transaction(async (tx) => {
        const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).for('update')
        if (!owner) return false
        const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(marketResearch).where(and(
          eq(marketResearch.ownerId, ownerId), gt(marketResearch.expiresAt, new Date()), sql`${marketResearch.marketId} <> ${result.marketId}`))
        if (count!.count >= 20) return false
        await tx.insert(marketTracking).values({ marketId: result.marketId }).onConflictDoNothing()
        await tx.insert(marketResearch).values({ marketId: result.marketId, ownerId, expiresAt })
          .onConflictDoUpdate({ target: [marketResearch.ownerId, marketResearch.marketId], set: { expiresAt } })
        return true
      })
      return followed ? { ...result, researchThrough: expiresAt.toISOString() }
        : reply.code(422).send({ error: { code: 'market_research_limit' } })
    } catch (error) {
      const failure = acquisitionFailure(error)
      return reply.code(failure.status).send({ error: { code: failure.status === 409 ? 'market_identity_conflict' : 'market_evidence_unavailable',
        provider: input.provider, market: input.market, reason: failure.reason } })
    }
  })
  app.delete('/market-evidence/:marketId/follow', async (request, reply) => {
    const parsed = z.object({ marketId: z.uuid() }).safeParse(request.params)
    if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_market_evidence_request' } })
    await db.delete(marketResearch).where(and(eq(marketResearch.ownerId, request.principalId!), eq(marketResearch.marketId, parsed.data.marketId)))
    return reply.code(204).send()
  })
  return async (provider: 'hyperliquid' | 'manifold' | 'kalshi' | 'polymarket' | 'jupiter', market: string, _signal?: AbortSignal) => {
    const input = selection.parse({ provider, market })
    return acquireShared(input, acquisitionDb)
  }
}
