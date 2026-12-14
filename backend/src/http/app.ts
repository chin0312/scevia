import { performance } from 'node:perf_hooks'
import { enterProfile, mark, profiling, serverTiming } from '../observability/profile.js'
import { compressResponse, readCache, snapshotClock } from './read-cache.js'
import { allocationBases, allocationDimensions, eventRegions } from '../tracking/classification.js'
import fastifyStatic from '@fastify/static'
import { readFile, stat } from 'node:fs/promises'
import { importSPKI, jwtVerify } from 'jose'
import { join } from 'node:path'
import { registerEventRelationships } from './event-relationships.js'
import { approvedSampleCategories, registerMarketDetail } from '../tracking/market-detail.js'
import { registerResearchExample } from '../scenarios/research-example.js'
import { registerNotifications } from './notifications.js'
import { createPaperPortfolio, paperCreation } from '../accounting/paper.js'
import { registerJupiterActivity } from '../providers/jupiter/history-routes.js'
import { dflowCapabilities, registerDFlowRoutes } from '../providers/dflow/routes.js'
import { HyperliquidAccountAdapter } from '../providers/hyperliquid/account.js'
import { hyperliquidAccountAddress } from '../providers/hyperliquid/outcomes.js'
import { PredexonInventoryAdapter } from '../providers/predexon/inventory-adapter.js'
import type { OutcomeTrackingProvider } from '../tracking/worker.js'
import { PredictionClient } from '../providers/prediction/client.js'
import { PredexonClient } from '../providers/predexon/client.js'
import { PredexonMarketSource } from '../providers/predexon/market-source.js'
import { MarketRouter } from '../providers/market-router.js'
import { HyperliquidOutcomes } from '../providers/hyperliquid/outcomes.js'
import { ManifoldMarketData } from '../providers/manifold/market-data.js'
import { z } from 'zod'
import { JupiterInventoryAdapter } from '../providers/jupiter/adapter.js'
import { JupiterAccountAdapter } from '../providers/jupiter/account.js'
import { HeliusTransactions } from '../providers/solana/helius.js'
import { collectJupiterTrades, projectChainExecutions } from '../tracking/jupiter-executions.js'
import { SolanaWalletIngestion } from '../tracking/solana-ingestion.js'
import { registerReviewedEventClassifications, registerUnderlyingMappings } from './underlying-mappings.js'
import { HeliusMintVerifier, solanaAddress } from '../providers/jupiter/solana.js'
import { JupiterForecastService } from '../providers/jupiter/market-data.js'
import { JupiterPredictionService } from '../providers/jupiter/prediction.js'
import { ProviderBudget, defaultProviderLimits } from '../providers/budget.js'
import { BENCHMARK_LIMIT, BenchmarkData, BenchmarkUpstreamError, benchmarkQuery } from '../benchmarks/coingecko.js'
import { registerMarketReferences } from '../tracking/market-references.js'
import { refreshPusd, refreshStablecoin } from '../fx/coingecko.js'
import { refreshUsdc } from '../fx/kraken.js'
import { registerMarketEvidence } from '../tracking/discovery.js'
import { registerHistoricalReplay } from '../replay/routes.js'
import { registerOwnerPreferences } from './simulations.js'
import { nextEcbRefresh, refreshEcb } from '../fx/ecb.js'
import { startPolymarketStream } from '../tracking/polymarket-stream.js'
import { setTimeout as delay } from 'node:timers/promises'
import { initializeTrackedAccounts, registerTrackingRoutes } from '../tracking/routes.js'
import { AccountIdentityResolver, IdentityInputError, verifyTrackedAccount } from '../providers/identity.js'
import { isSolanaWallet } from '../providers/solana/public-key.js'
import { acquisitionPolicy, governedVenue } from '../providers/acquisition.js'

/** The interactive sync route's run budget, under the server's 10 s `connectionTimeout`. */
const INTERACTIVE_SYNC_BUDGET_MS = 7_000
import { CONTINUATION_DELAY_MS, TrackingWorker } from '../tracking/worker.js'
import { registerDemoRoutes } from '../demo/workspace.js'
import { PolymarketAdapter } from '../providers/polymarket/adapter.js'
import { PolymarketCollateralReader } from '../providers/polymarket/collateral.js'
import type { KalshiTransport } from '../providers/kalshi/client.js'
import type { KalshiMarketDataService } from '../providers/kalshi/market-data.js'
import { ScenarioError } from '../scenarios/engine.js'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { ServerConfig } from '../config.js'
import type { Database } from '../db/client.js'
import {
  cashBalanceSnapshots,
  activityFactOccurrences,
  cashMovements,
  dataCoverage,
  events,
  fills,
  fxReferences,
  instruments,
  markets,
  sharedMarketObservations,
  portfolios,
  positionSnapshots,
  providerActivityFacts,
  providerAccounts,
  providerCredentials,
  settlements,
  sourceRecords,
  syncRuns,
  syncCheckpoints,
  accountTracking,
  users,
} from '../db/schema.js'
import { ProviderAdapterError } from '../providers/adapter.js'
import { createKalshiLive, kalshiCredentialSourceId } from '../providers/kalshi/live.js'
import { sealCredential } from '../providers/kalshi/credentials.js'
import { KalshiClient, kalshiSigner } from '../providers/kalshi/client.js'
import { ProviderRegistry, createProviderRegistry } from '../providers/registry.js'
import { PolymarketMarketDataService, PublicMarketError } from '../providers/polymarket/market-data.js'
import { CONTINUABLE_ERRORS, accountSyncStatus } from '../ingestion/status.js'
import { IngestionError, SyncAlreadyRunningError } from '../ingestion/errors.js'
import { IngestionService } from '../ingestion/sync.js'
import { matchesDevelopmentBearer } from './auth.js'
import { registerAccountingRoutes } from './accounting.js'

export interface AppOptions {
  config: ServerConfig
  database: Database
  registry?: ProviderRegistry
  marketData?: PolymarketMarketDataService
  identity?: AccountIdentityResolver
  kalshiMarketData?: KalshiMarketDataService
  kalshiTransport?: KalshiTransport
  jupiterMarkets?: JupiterPredictionService
  budget?: ProviderBudget
  /** CoinGecko benchmark data (tests inject one with a recorded transport). */
  benchmarks?: BenchmarkData
}

interface PageQuery {
  limit: number
  offset: number
}

interface SourcePageQuery extends PageQuery {
  providerAccountId?: string
}

interface PortfolioParams {
  portfolioId: string
}

interface AccountParams {
  accountId: string
}

interface MarketHistoryQuery {
  tokenId: string
  interval: string
  bucketSeconds?: number
  cursor?: string
}

declare module 'fastify' {
  interface FastifyRequest {
    principalId: string | null
  }
}

const uuidSchema = { type: 'string', format: 'uuid' }
const paginationQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    offset: { type: 'integer', minimum: 0, maximum: 100_000, default: 0 },
  },
}
const sourcePaginationQuerySchema = {
  ...paginationQuerySchema,
  properties: { ...paginationQuerySchema.properties, providerAccountId: uuidSchema },
}
const portfolioParamsSchema = {
  type: 'object',
  required: ['portfolioId'],
  additionalProperties: false,
  properties: { portfolioId: uuidSchema },
}
const accountParamsSchema = {
  type: 'object',
  required: ['accountId'],
  additionalProperties: false,
  properties: { accountId: uuidSchema },
}
const errorResponseSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'requestId'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        requestId: { type: 'string' },
      },
    },
  },
}
const marketCandidateSchema = {
  type: 'object',
  required: ['providerCode', 'eventId', 'eventIdentity', 'eventSlug', 'eventTitle', 'eventDescription', 'eventLifecycle', 'enrichmentStatus', 'enrichmentErrors', 'marketsTruncated', 'markets'],
  properties: {
    providerCode: { type: 'string', const: 'polymarket' },
    eventId: { type: ['string', 'null'] },
    eventIdentity: {
      type: 'object',
      required: ['kind', 'value'],
      properties: {
        kind: { type: 'string', enum: ['provider_event_id', 'slug_only', 'unavailable'] },
        value: { type: ['string', 'null'] },
      },
    },
    eventSlug: { type: ['string', 'null'] },
    eventTitle: { type: ['string', 'null'] },
    eventDescription: { type: ['string', 'null'] },
    eventLifecycle: { type: 'string' },
    enrichmentStatus: { type: 'string', enum: ['complete', 'partial', 'unavailable'] },
    enrichmentErrors: { type: 'array', items: { type: 'string' } },
    marketsTruncated: { type: 'boolean' },
    markets: {
      type: 'array',
      items: {
        type: 'object',
        required: ['providerMarketId', 'providerMarketSlug', 'conditionId', 'slug', 'url', 'title', 'version', 'lifecycle', 'description', 'resolutionSource', 'resolutionRules', 'endDate', 'updatedAt', 'negativeRisk', 'feeMetadata', 'outcomes'],
        properties: {
          providerMarketId: { type: 'string' },
          providerMarketSlug: { type: 'string' },
          conditionId: { type: 'string' },
          slug: { type: 'string' },
          url: { type: 'string', format: 'uri' },
          title: { type: 'string' },
          version: { type: ['string', 'null'] },
          lifecycle: { type: 'string' },
          description: { type: ['string', 'null'] },
          resolutionSource: { type: ['string', 'null'] },
          resolutionRules: { type: ['string', 'null'] },
          endDate: { type: ['string', 'null'], format: 'date-time' },
          updatedAt: { type: ['string', 'null'], format: 'date-time' },
          negativeRisk: { type: ['boolean', 'null'] },
          feeMetadata: {
            type: 'object',
            required: ['status', 'source', 'retrievedAt', 'enabled', 'rate', 'exponent', 'takerOnly', 'makerFeesCharged', 'rebateRate', 'rebateRateSemantics', 'amountUnit', 'historicalFeesAvailable'],
            properties: {
              status: { type: 'string', enum: ['fee_free', 'known', 'incomplete', 'unknown'] },
              source: { type: 'string', const: 'gamma_market' },
              retrievedAt: { type: 'string', format: 'date-time' },
              enabled: { type: ['boolean', 'null'] },
              rate: { type: ['string', 'null'] },
              exponent: { type: ['number', 'null'] },
              takerOnly: { type: ['boolean', 'null'] },
              makerFeesCharged: { type: ['boolean', 'null'] },
              rebateRate: { type: ['string', 'null'] },
              rebateRateSemantics: { type: ['string', 'null'], enum: ['market_level_fraction', null] },
              amountUnit: { type: 'string', const: 'USDC' },
              historicalFeesAvailable: { type: 'boolean', const: false },
            },
          },
          outcomes: {
            type: 'array',
            items: {
              type: 'object',
              required: ['assetId', 'assetIdType', 'positionId', 'clobTokenId', 'name', 'outcomeIndex', 'referencePrice'],
              properties: {
                assetId: { type: ['string', 'null'] },
                assetIdType: { type: 'string', enum: ['position_id', 'clob_token_id', 'unavailable'] },
                positionId: { type: ['string', 'null'] },
                clobTokenId: { type: ['string', 'null'] },
                name: { type: ['string', 'null'] },
                outcomeIndex: { type: 'integer' },
                referencePrice: {
                  type: 'object',
                  required: ['value', 'priceType', 'retrievedAt', 'sourceTimestamp', 'freshness'],
                  properties: {
                    value: { type: ['string', 'null'] },
                    priceType: { type: 'string', const: 'clob_midpoint' },
                    retrievedAt: { type: ['string', 'null'], format: 'date-time' },
                    sourceTimestamp: { type: 'null' },
                    freshness: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
}
const marketSearchResponseSchema = {
  type: 'object',
  required: ['providerCode', 'query', 'retrievedAt', 'items', 'pagination', 'enrichment'],
  properties: {
    providerCode: { type: 'string', const: 'polymarket' },
    query: { type: 'string' },
    retrievedAt: { type: 'string', format: 'date-time' },
    items: { type: 'array', items: marketCandidateSchema },
    pagination: {
      type: 'object',
      required: ['page', 'pageSize', 'hasMore', 'providerHasMore', 'totalResults', 'nextPage', 'continuationAvailable', 'truncated'],
      properties: {
        page: { type: 'integer' },
        pageSize: { type: 'integer' },
        hasMore: { type: 'boolean' },
        providerHasMore: { type: ['boolean', 'null'] },
        totalResults: { type: ['integer', 'null'] },
        nextPage: { type: ['integer', 'null'] },
        continuationAvailable: { type: 'boolean' },
        truncated: { type: 'boolean' },
      },
    },
    enrichment: {
      type: 'object',
      required: ['status', 'errors', 'marketsTruncated'],
      properties: {
        status: { type: 'string', enum: ['complete', 'partial'] },
        errors: { type: 'array', items: { type: 'string' } },
        marketsTruncated: { type: 'boolean' },
      },
    },
  },
}
const marketResolveResponseSchema = {
  type: 'object',
  required: ['providerCode', 'resolvedAs', 'sourceUrl', 'retrievedAt', 'item'],
  properties: {
    providerCode: { type: 'string', const: 'polymarket' },
    resolvedAs: { type: 'string', enum: ['event', 'market'] },
    sourceUrl: { type: 'string', format: 'uri' },
    retrievedAt: { type: 'string', format: 'date-time' },
    item: marketCandidateSchema,
  },
}
const priceHistoryResponseSchema = {
  type: 'object',
  required: ['providerCode', 'tokenId', 'interval', 'retrievedAt', 'items', 'nextCursor'],
  properties: {
    providerCode: { type: 'string', const: 'polymarket' },
    tokenId: { type: 'string' },
    interval: { type: 'string' },
    retrievedAt: { type: 'string', format: 'date-time' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['tokenId', 'price', 'priceType', 'observedAt', 'timestampBasis', 'resolutionSeconds'],
        properties: {
          tokenId: { type: 'string' },
          price: { type: 'string' },
          priceType: { type: 'string', const: 'provider_price_history' },
          observedAt: { type: 'string', format: 'date-time' },
          timestampBasis: { type: 'string', const: 'provider_observation' },
          resolutionSeconds: { type: 'integer' },
        },
      },
    },
    nextCursor: { type: ['string', 'null'] },
    invalidPointCount: { type: 'integer' },
    complete: { type: 'boolean' },
  },
}
const paginationResponseProperties = {
  pagination: {
    type: 'object',
    required: ['limit', 'offset', 'returned'],
    properties: {
      limit: { type: 'integer' },
      offset: { type: 'integer' },
      returned: { type: 'integer' },
    },
  },
}
const authSchema = { security: [{ bearerAuth: [] }] }

function paginatedSchema(itemProperties: Record<string, unknown>) {
  return {
    type: 'object',
    required: ['items', 'pagination'],
    properties: {
      items: { type: 'array', items: { type: 'object', properties: itemProperties } },
      ...paginationResponseProperties,
    },
  }
}

function pagination(limit: number, offset: number, returned: number) {
  return { limit, offset, returned }
}

function errorBody(requestId: string, code: string, message: string) {
  return { error: { code, message, requestId } }
}

/** Non-GET routes a public read-only demo may call: they compute and return results without storing anything. */
export const PUBLIC_DEMO_COMPUTATIONS = [
  /\/scenarios\/(baseline|baseline\/instruments|evaluate|evaluate-denominations|compare)$/,
  /\/denomination-scenarios\/(compare|:scenarioId\/draft)$/,
  /\/analytics\/(overlap|conditional-settlement)$/,
  /\/market-references\/aligned$/,
  /^\/v1\/simulations\/:collectionId\/replays\/evaluate$/,
]

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const kalshiLive = createKalshiLive(options.config, options.database, options.kalshiTransport)
  const hosted = options.config.nodeEnv === 'production' && options.config.authMode !== 'development'
  // Which venues' public accounts may be newly or continuously acquired here: the one policy every acquisition boundary uses.
  const acquisition = acquisitionPolicy({ hosted, publicDemo: options.config.authMode === 'public_demo', evaluation: options.config.accountAcquisitionEvaluation })
  const localMarketRuntime = options.config.nodeEnv === 'development' && ['127.0.0.1', '::1'].includes(options.config.host)
  const polygonRpc = (hosted || localMarketRuntime) && options.config.polymarketLiveEnabled ? options.config.polymarketPolygonRpc : undefined
  const hyperliquid = options.config.hyperliquidEvaluationAuthorized ? new HyperliquidOutcomes() : undefined
  const manifold = options.config.manifoldEvaluationAuthorized ? new ManifoldMarketData() : undefined
  const sourceConfig = options.config.marketAcquisition
  const budget = options.budget ?? new ProviderBudget(options.database, defaultProviderLimits)
  const benchmarks = options.benchmarks ?? (options.config.coingeckoBenchmarkKey ? new BenchmarkData(options.config.coingeckoBenchmarkKey,
    // The public read-only demo can't record the durable budget; the in-process limits still apply there.
    options.config.authMode === 'public_demo' ? {} : { budget }) : undefined)
  const prediction = sourceConfig?.prediction
    ? new PredictionClient(sourceConfig.prediction.key, new Set(sourceConfig.prediction.venues), fetch, Date.now, sourceConfig.prediction.walletAuthorized, budget) : undefined
  const predexon = sourceConfig?.predexon
    ? new PredexonClient({ apiKey: sourceConfig.predexon.key, permitted: new Set(sourceConfig.predexon.venues),
      walletPermitted: sourceConfig.predexon.walletAuthorized, budget }) : undefined
  const jupiterMarkets = options.jupiterMarkets ?? (options.config.jupiterPredictionKey
    ? new JupiterPredictionService(options.config.jupiterPredictionKey, fetch, budget) : undefined)
  const solanaTransactions = options.config.solanaIngestion ? new HeliusTransactions(options.config.solanaIngestion.heliusKey, budget) : undefined
  const router = new MarketRouter([...(predexon ? [new PredexonMarketSource(predexon)] : []), ...(prediction ? [prediction] : [])])
  const helius = options.config.heliusForecastKey ? new HeliusMintVerifier(options.config.heliusForecastKey) : undefined
  const dflowHelius = options.config.dflowMetadata?.heliusKey ? new HeliusMintVerifier(options.config.dflowMetadata.heliusKey) : undefined
  const hyperliquidAccounts = hyperliquid && options.config.hyperliquidAccountsAuthorized
    ? new HyperliquidAccountAdapter(options.database, hyperliquid) : undefined
  const jupiterWalletEnabled = !hosted && Boolean(helius || jupiterMarkets)
  const registry = options.registry ?? createProviderRegistry(kalshiLive?.adapter,
    // The public-wallet adapter reads Polymarket's Data API; a Polygon RPC only adds the wallet's pUSD balance stream.
    localMarketRuntime && options.config.polymarketLiveEnabled ? new PolymarketAdapter(undefined, polygonRpc ? new PolymarketCollateralReader(polygonRpc) : undefined) : undefined,
    jupiterWalletEnabled ? new JupiterAccountAdapter(options.database, helius ? new JupiterInventoryAdapter(options.database, helius) : undefined,
      jupiterMarkets, solanaTransactions) : undefined,
    options.config.dflowMetadata?.storage && options.config.dflowMetadata.walletInventory && dflowHelius
      ? new JupiterInventoryAdapter(options.database, dflowHelius, 'dflow') : undefined,
    hyperliquidAccounts)
  const ingestion = new IngestionService(options.database, registry)
  const predexonIngestion = predexon && sourceConfig?.predexon?.walletAuthorized
    ? new IngestionService(options.database, new ProviderRegistry([new PredexonInventoryAdapter(options.database, predexon)])) : undefined
  const liveAllowed = options.config.polymarketLiveEnabled === true
  // Polymarket wallets are offered only with on-chain verification: settlements, redemptions and conversions are
  // recorded only from the wallet's finalized Polygon ledger.
  const polymarketAccounts = liveAllowed && (Boolean(polygonRpc) || Boolean(options.registry))
  const marketData = options.marketData ?? new PolymarketMarketDataService()
  const app = Fastify({
    logger: {
      level: options.config.nodeEnv === 'test' ? 'silent' : 'info',
      redact: ['req.headers.authorization', 'headers.authorization'],
    },
    bodyLimit: 256_000,
    requestTimeout: 30_000,
    connectionTimeout: 10_000,
    trustProxy: false,
  })
  app.decorateRequest('principalId', null)
  if (profiling) {
    // Callback style, so the store entered here is the context Fastify continues the request in.
    app.addHook('onRequest', (_request, _reply, done) => { enterProfile(); done() })
    app.addHook('preSerialization', async (request, _reply, payload) => { (request as { serializeStarted?: number }).serializeStarted = performance.now(); return payload })
    app.addHook('onSend', async (request, reply, payload) => {
      const started = (request as { serializeStarted?: number }).serializeStarted
      if (started !== undefined) mark('serialize', performance.now() - started)
      const timing = serverTiming()
      if (timing) reply.header('server-timing', timing)
      return payload
    })
  }
  // Deterministic analytical reads are reused under the database snapshot they observed (see read-cache.ts).
  const v1 = (path: string) => '/v1/portfolios/:portfolioId' + path
  const reads = readCache({
    routes: new Map([
      ...['/analytics/performance', '/analytics/reporting-performance', '/analytics/allocation-history', '/analytics/exposure',
        '/analytics/denominations', '/analytics/settlement', '/analytics/resolved-positions', '/analytics/trade-research']
        .map((path) => [v1(path), 'always'] as const),
      // Reusable only when the response is fixed by its own cutoff (an authorized capture, or an explicit asOf).
      ...['/tracking/valuation', '/accounting/position-detail', '/accounting/instrument-catalog', '/accounting'].map((path) => [v1(path), 'opt_in'] as const),
    ]),
    clock: () => snapshotClock(options.database, false),
    // The pool has 10 connections; leave room for cheap reads (ownership, clocks, catalog) while analytics run. Beyond
    // 64 waiting computations a request is refused as busy (503, Retry-After) instead of queueing without bound.
    concurrency: 4,
    maxWaiting: 64,
  })
  app.decorate('readCacheStats', () => ({ ...reads.stats, entries: reads.responses.size, bytes: reads.responses.bytes,
    running: reads.gate.active, waiting: reads.gate.waiting, flights: reads.flights.size }))
  app.decorate('readCacheSettled', reads.settled)
  if (process.env.SCEVIA_READ_CACHE !== 'off') app.addHook('onSend', reads.store)
  app.addHook('onSend', compressResponse)

  await app.register(cors, {
    credentials: false,
    origin: (origin, callback) => callback(null, origin !== undefined && options.config.corsOrigins.includes(origin)),
  })
  await app.register(rateLimit, { global: true, max: options.config.requestsPerMinute ?? 100, timeWindow: '1 minute' })
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Scevia API',
        description: 'Read-only portfolio data API. Development bearer authentication is enabled only outside production.',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
        },
      },
    },
  })
  await app.register(swaggerUi, {
    routePrefix: '/docs',
    staticCSP: true,
    uiConfig: { docExpansion: 'list', deepLinking: false },
  })

  const webDist = options.config.webDistPath
  const reservedPath = /^\/(?:v1|api|docs|healthz|readyz)(?:\/|$)/
  if (webDist) {
    if (!(await stat(join(webDist, 'index.html'))).isFile()) throw new Error('Frontend build index is missing')
    await app.register(fastifyStatic, { root: webDist, wildcard: false, index: false, dotfiles: 'deny',
      globIgnore: ['.**', '**/.**', '**/*.map'], allowedPath: (path) => !reservedPath.test('/' + path.replace(/^\/+/, '')),
      setHeaders: (response, path) => {
        if (path.endsWith('.html')) response.header('Cache-Control', 'no-cache')
        else if (/[/\\]assets[/\\][^/\\]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(path)) {
          response.header('Cache-Control', 'public, max-age=31536000, immutable')
        }
      } })
  }
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0] ?? ''
    const acceptsHtml = request.headers.accept?.split(',').some((item) => {
      const [media, ...parameters] = item.trim().split(';')
      return media?.toLowerCase() === 'text/html' && !parameters.some((value) => /^q=0(?:\.0+)?$/i.test(value.trim()))
    })
    if (webDist && (request.method === 'GET' || request.method === 'HEAD') && acceptsHtml
      && !reservedPath.test(path) && /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(path)) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html')
    }
    return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
  })
  app.setErrorHandler<FastifyError & { validation?: unknown }>((error, request, reply) => {
    if (error.validation) {
      return reply.code(400).send(errorBody(request.id, 'invalid_request', 'The request did not match the API schema.'))
    }
    if (error.statusCode === 429) {
      return reply.code(429).send(errorBody(request.id, 'rate_limited', 'Too many requests.'))
    }
    request.log.error({ requestId: request.id, errorName: error.name, ...(profiling ? { errorMessage: error.message } : {}) }, 'request failed')
    return reply.code(500).send(errorBody(request.id, 'internal_error', 'The request could not be completed.'))
  })

  app.get('/v1/product-capabilities', async () => ({
    profile: options.config.deploymentProfile ?? 'local',
    readOnlyDemo: options.config.authMode === 'public_demo',
    portfolioModes: ['actual', 'paper', 'sample'],
    composition: {
      dimensions: allocationDimensions, bases: allocationBases, eventRegions, countryGrouping: 'excluded',
      positionCountUnit: 'dimensionless', cashGroupingDimensions: ['byVenue', 'byAccount', 'bySettlementAsset'],
      portfolioEvidenceRequired: ['marked_value', 'gross_acquisition_notional', 'fee_inclusive_basis', 'cash_inclusive'],
      classificationEvidenceRequired: ['byUnderlying', 'byRegion', 'byResolutionHorizon', 'bySubcategory', 'byContractType'],
    },
    paperSettlement: { verifiedStandardBinary: 'evidence_dependent', unsupportedRefundOrVoid: 'unsupported' },
    sample: { sourceConfigured: Boolean(options.config.demoDataset), providerSupport: '/v1/providers' },
    runtime: {
      continuousMarketTrackingConfigured: Boolean(options.config.tracking),
      continuousAccountTrackingConfigured: !hosted && Boolean(options.config.tracking),
      // Public-wallet venues whose account acquisition passed populated acceptance with financial reconciliation
      // (docs/ONBOARDING.md, provider matrix) and so may be offered to ordinary owners; `evaluation` only to a local
      // operator who opted in. A venue in neither list is not offered for automatic connection.
      accountAcquisition: { accepted: acquisition.accepted, evaluation: acquisition.evaluation },
      nativeMarketAcquisition: { polymarket: liveAllowed, kalshi: Boolean(kalshiLive),
        jupiter: Boolean(jupiterMarkets), hyperliquid: Boolean(hyperliquid), manifold: Boolean(manifold) },
      fxAcquisition: { ecb: Boolean(options.config.ecbReferenceAuthorized), krakenUsdc: Boolean(options.config.krakenFxAuthorized),
        coinGeckoPusd: Boolean(options.config.coingeckoPusdKey),
        coinGeckoJupUsd: Boolean(options.config.coingeckoJupUsdKey && (hosted || jupiterMarkets)) },
    },
    benchmarks: { provider: 'coingecko', enabled: Boolean(benchmarks), maxAssets: BENCHMARK_LIMIT },
  }))

  app.get('/healthz', {
    schema: {
      tags: ['operations'],
      summary: 'Check whether the API process is alive',
      response: { 200: { type: 'object', properties: { status: { type: 'string' } } } },
    },
  }, async () => ({ status: 'ok' }))

  app.get('/readyz', {
    schema: {
      tags: ['operations'],
      summary: 'Check whether the database is reachable',
      response: {
        200: { type: 'object', properties: { status: { type: 'string' } } },
        503: errorResponseSchema,
      },
    },
  }, async (_request, reply) => {
    try {
      await options.database.execute(sql`select 1`)
      return { status: 'ready' }
    } catch {
      return reply.code(503).send(errorBody(reply.request.id, 'database_unavailable', 'The database is unavailable.'))
    }
  })

  app.get('/v1/providers', {
    schema: {
      tags: ['providers'],
      summary: 'List provider adapters and their declared capabilities',
      response: {
        200: {
          type: 'object',
          properties: {
            storedMarketEvidence: { type: 'array', items: { type: 'object', properties: {
              venue: { type: 'string' }, source: { type: 'string' }, method: { type: 'string' },
              latestStoredAt: { type: 'string' },
            } } },
            acquisitionSources: { type: 'array', items: { type: 'object', properties: {
              venue: { type: 'string' }, acquisitionProvider: { type: 'string' }, enabled: { type: 'boolean' },
              authorization: { type: 'string' }, authentication: { type: 'string' }, observedCoverage: { type: 'string' },
              discovery: { type: 'boolean' }, currentReferences: { type: 'boolean' }, historicalObservations: { type: 'boolean' },
              onDemandRefresh: { type: 'boolean' }, walletEvidenceEnabled: { type: 'boolean' }, financialReconciliation: { type: 'boolean' },
              demo: { type: 'string' }, scenarioLab: { type: 'boolean' }, historicalReplay: { type: 'boolean' },
            } } },
            marketData: { type: 'array', items: { type: 'object', properties: {
              providerCode: { type: 'string' }, denomination: { type: 'string' }, enabled: { type: 'boolean' },
              families: { type: 'array', items: { type: 'string' } }, authorization: { type: 'string' },
              executionVenue: { type: 'string' }, acquisitionProvider: { type: 'string' }, quoteScope: { type: 'string' },
              canonicalRegistrationEnabled: { type: 'boolean' }, verifiedSettlement: { type: 'boolean' }, observedCoverage: { type: 'string' },
              discovery: { type: 'boolean' }, currentReferences: { type: 'boolean' }, historicalObservations: { type: 'boolean' },
              onDemandRefresh: { type: 'boolean' }, continuousTracking: { type: 'boolean' }, scenarioLab: { type: 'boolean' },
              historicalReplay: { type: 'boolean' }, actualAccountTracking: { type: 'boolean' }, financialReconciliation: { type: 'boolean' },
            } } },
            dflow: { type: 'object', properties: {
              providerCode: { type: 'string' }, denomination: { type: 'string' }, enabled: { type: 'boolean' },
              executionVenue: { type: 'string' }, acquisitionProvider: { type: 'string' }, quoteScope: { type: 'string' },
              authorization: { type: 'string' }, families: { type: 'array', items: { type: 'string' } }, discovery: { type: 'boolean' },
              currentReferences: { type: 'boolean' }, historicalObservations: { type: 'boolean' }, onDemandRefresh: { type: 'boolean' },
              canonicalRegistrationEnabled: { type: 'boolean' }, actualAccountTracking: { type: 'boolean' }, continuousTracking: { type: 'boolean' },
              financialReconciliation: { type: 'boolean' }, verifiedSettlement: { type: 'boolean' }, observedCoverage: { type: 'string' },
              scenarioLab: { type: 'boolean' }, historicalReplay: { type: 'boolean' },
            } },
            forecast: { type: 'object', additionalProperties: { type: 'string' } },
            jupiterPrediction: { type: 'object', additionalProperties: true },
            solanaIngestion: { type: 'object', additionalProperties: true },
            budgets: { type: 'array', items: { type: 'object', additionalProperties: true } },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  providerCode: { type: 'string' },
                  liveAccess: { type: 'string' },
                  accountAccess: { type: 'string' },
                  displayName: { type: 'string' },
                  adapterKind: { type: 'string' },
                  accountKinds: { type: 'array', items: { type: 'string' } },
                  operations: { type: 'object', additionalProperties: { type: 'string' } },
                  streams: {
                    type: 'array', items: {
                      type: 'object', required: ['name', 'entities', 'strategy', 'snapshotSemantics'],
                      properties: {
                        name: { type: 'string' },
                        entities: { type: 'array', items: { type: 'string' } },
                        referenceEntities: { type: 'array', items: { type: 'string' } },
                        auxiliaryEntities: { type: 'array', items: { type: 'string' } },
                        strategy: { type: 'string', enum: ['full_refresh', 'provider_checkpoint'] },
                        snapshotSemantics: { type: 'object', additionalProperties: { type: 'string', enum: ['complete', 'incremental'] } },
                      },
                    },
                  },
                  pagination: { type: 'string' },
                  incrementalSync: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
  }, async () => {
    const observation = sharedMarketObservations
    const recent = options.config.nodeEnv === 'development' ? await options.database.select({
      venue: markets.providerCode, source: observation.source, method: observation.method, latestStoredAt: observation.retrievedAt,
    }).from(observation).innerJoin(instruments, eq(instruments.id, observation.instrumentId))
      .innerJoin(markets, eq(markets.id, instruments.marketId)).orderBy(desc(observation.retrievedAt)).limit(200).catch(() => []) : []
    const seen = new Set<string>()
    const storedMarketEvidence = recent.filter((row) => {
      const key = JSON.stringify([row.venue, row.source, row.method])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }).map((row) => ({ ...row, latestStoredAt: row.latestStoredAt.toISOString() }))
    return { storedMarketEvidence, acquisitionSources: (['polymarket', 'kalshi'] as const).flatMap((venue) =>
    (['predexon', 'prediction'] as const).map((acquisitionProvider) => {
      const enabled = router.enabled(venue, acquisitionProvider)
      return { venue, acquisitionProvider, enabled, authorization: enabled ? hosted ? 'hosted_operator_authorized' : 'internal_evaluation_only' : 'disabled',
        authentication: 'not_checked_by_capability_endpoint', observedCoverage: 'unverified',
        discovery: true, currentReferences: true, historicalObservations: true, onDemandRefresh: true,
        walletEvidenceEnabled: venue === 'polymarket' && sourceConfig?.[acquisitionProvider]?.walletAuthorized === true, financialReconciliation: false,
        demo: 'eligible_canonical_capture', scenarioLab: true, historicalReplay: true }
    })), marketData: [
    { providerCode: 'hyperliquid', denomination: 'USDC', enabled: Boolean(hyperliquid), families: ['btc_usdc_perpetual_mark_touch', 'hype_usdc_perpetual_mark_touch'] },
    { providerCode: 'manifold', denomination: 'MANA', enabled: Boolean(manifold), families: ['virtual_binary_cpmm'] },
  ].map((source) => ({ ...source, authorization: source.enabled ? hosted ? 'hosted_operator_authorized' : 'internal_evaluation_only' : 'disabled',
    discovery: true, currentReferences: true, historicalObservations: true, onDemandRefresh: true,
    continuousTracking: source.enabled && Boolean(options.config.tracking), scenarioLab: true, historicalReplay: true,
    actualAccountTracking: source.providerCode === 'hyperliquid' && Boolean(hyperliquidAccounts), financialReconciliation: false,
  })), dflow: dflowCapabilities(options.config.dflowMetadata, Boolean(dflowHelius)), forecast: {
    venue: 'jupiter',
    discovery: options.config.jupiterForecastKey ? 'enabled' : 'disabled',
    identityVerification: helius ? 'enabled' : 'disabled',
    walletRegistration: helius ? 'enabled' : 'disabled',
    reportedInventory: helius ? 'partial_registered_mints' : 'disabled',
    currentReferences: options.config.jupiterForecastKey && helius ? 'conditional_no_live_quote_validated' : 'disabled',
    historicalObservations: 'unavailable', financialReconciliation: 'unavailable', settlement: 'unavailable',
    underlyingContext: options.config.coingeckoForecastKey ? 'enabled' : 'disabled',
    externalUse: 'unconfirmed',
  }, jupiterPrediction: {
    venue: 'jupiter', enabled: Boolean(jupiterMarkets), upstreams: ['polymarket', 'kalshi'], denomination: 'JUPUSD',
    authorization: jupiterMarkets ? hosted ? 'hosted_operator_authorized' : 'internal_evaluation_only' : 'disabled',
    discovery: Boolean(jupiterMarkets), canonicalRegistration: Boolean(jupiterMarkets),
    upstreamIdentity: 'instrument_upstream_references (exact condition and CLOB tokens, or exact Kalshi ticker); never merged into the upstream market',
    currentReferences: jupiterMarkets ? 'jupiter_orderbook book midpoint, jupiter_quote fallback' : 'disabled',
    historicalObservations: jupiterMarkets ? 'executions only: jupiter_trade_feed and chain-verified jupiter_chain_verified_fill; no market price archive' : 'disabled',
    walletTracking: jupiterWalletEnabled && jupiterMarkets ? 'positions, fills, payouts and lost positions from Jupiter history' : 'disabled',
    financialReconciliation: jupiterMarkets && solanaTransactions ? 'fills and payouts final only when matched to the finalized program instruction and exact JUPUSD transfer' : 'disabled',
    scenarioLab: Boolean(jupiterMarkets), historicalReplay: Boolean(jupiterMarkets),
  }, solanaIngestion: solanaIngestion ? { enabled: true, program: 'jupiter_prediction', commitment: 'finalized',
    decodes: ['buy_fill', 'sell_fill', 'payout_claimed', 'lost_position_closed'], ...await solanaIngestion.status().catch(() => ({ status: 'unavailable' })) }
    : { enabled: false, reason: solanaTransactions ? 'no_tracked_jupiter_wallets_or_tracking_disabled' : 'not_authorized' },
  budgets: await budget.usage().catch(() => []),
  items: registry.listCapabilities().map((item) => ({ ...item,
    accountAccess: item.providerCode === 'kalshi' ? kalshiLive?.connection ? 'read_only_key' : kalshiLive?.accountId ? 'credential_verification_required' : 'disabled' : undefined,
    liveAccess: item.providerCode === 'kalshi' ? kalshiLive ? 'authorized' : 'disabled' : item.providerCode === 'jupiter' ? options.config.jupiterForecastKey && helius || jupiterMarkets ? 'enabled' : 'disabled'
      : item.providerCode === 'polymarket' && polymarketAccounts ? 'enabled' : 'unavailable' })) }
  })

  app.get<{ Querystring: { q: string; limit: number; page: number } }>('/v1/market-data/search', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      tags: ['public market data'],
      summary: 'Search Polymarket events without a connected portfolio',
      querystring: {
        type: 'object', additionalProperties: false, required: ['q'],
        properties: {
          q: { type: 'string', minLength: 2, maxLength: 120 },
          limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
          page: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
        },
      },
      response: { 200: marketSearchResponseSchema, 400: errorResponseSchema, 502: errorResponseSchema, 503: errorResponseSchema },
    },
  }, async (request, reply) => {
    if (!liveAllowed && !options.marketData) {
      return reply.code(503).send(errorBody(request.id, 'provider_live_disabled', 'Live market access is disabled.'))
    }
    try {
      return await marketData.search(request.query.q, request.query.limit ?? 5, request.query.page ?? 1, request.raw.signal)
    } catch (error) {
      if (error instanceof PublicMarketError) {
        return reply.code(error.httpStatus).send(errorBody(request.id, error.code, 'Public market data is temporarily unavailable.'))
      }
      throw error
    }
  })

  app.post<{ Body: { url: string } }>('/v1/market-data/resolve', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      tags: ['public market data'],
      summary: 'Resolve a supported Polymarket event or market URL through trusted APIs',
      body: {
        type: 'object', additionalProperties: false, required: ['url'],
        properties: { url: { type: 'string', minLength: 1, maxLength: 2048 } },
      },
      response: { 200: marketResolveResponseSchema, 400: errorResponseSchema, 404: errorResponseSchema, 502: errorResponseSchema, 503: errorResponseSchema },
    },
  }, async (request, reply) => {
    if (!liveAllowed && !options.marketData) {
      return reply.code(503).send(errorBody(request.id, 'provider_live_disabled', 'Live market access is disabled.'))
    }
    try {
      return await marketData.resolve(request.body.url, request.raw.signal)
    } catch (error) {
      if (error instanceof PublicMarketError) {
        const message = error.httpStatus === 400 ? 'The URL is not a supported Polymarket link.' : 'Public market data is temporarily unavailable.'
        return reply.code(error.httpStatus).send(errorBody(request.id, error.code, message))
      }
      throw error
    }
  })

  app.get<{ Querystring: MarketHistoryQuery }>('/v1/market-data/prices-history', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      tags: ['public market data'],
      summary: 'Read bounded Polymarket outcome price history',
      querystring: {
        type: 'object', additionalProperties: false, required: ['tokenId'],
        properties: {
          tokenId: { type: 'string', pattern: '^\\d{1,100}$' },
          interval: { type: 'string', enum: ['max', 'all', '1m', '1w', '1d', '6h', '1h'], default: '1w' },
          bucketSeconds: { type: 'integer', minimum: 60, maximum: 86400 },
          cursor: { type: 'string', minLength: 1, maxLength: 4096 },
        },
      },
      response: { 200: priceHistoryResponseSchema, 400: errorResponseSchema, 502: errorResponseSchema, 503: errorResponseSchema },
    },
  }, async (request, reply) => {
    if (!liveAllowed && !options.marketData) {
      return reply.code(503).send(errorBody(request.id, 'provider_live_disabled', 'Live market access is disabled.'))
    }
    try {
      return await marketData.priceHistory({
        tokenId: request.query.tokenId,
        interval: request.query.interval ?? '1w',
        ...(request.query.bucketSeconds === undefined ? {} : { bucketSeconds: request.query.bucketSeconds }),
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      }, request.raw.signal)
    } catch (error) {
      if (error instanceof PublicMarketError) {
        return reply.code(error.httpStatus).send(errorBody(request.id, error.code, 'Public market data is temporarily unavailable.'))
      }
      throw error
    }
  })

  // Kalshi remains unavailable in production and in the default development server.
  const kalshiMarketData = options.config.nodeEnv === 'test' ? options.kalshiMarketData : kalshiLive?.marketData
  const trackingRuntime = { running: false, accountIds: [] as string[],
    stream: { status: 'disabled', heartbeatAt: null as string | null } }
  let reconcileTracking: ReturnType<typeof registerAccountingRoutes>
  let refreshMarketEvidence: ReturnType<typeof registerMarketEvidence>
  const outcomeProviders: OutcomeTrackingProvider[] = [
    ...(hyperliquid ? ['hyperliquid'] as const : []), ...(manifold ? ['manifold'] as const : []),
    ...(!liveAllowed && router.enabled('polymarket') ? ['polymarket'] as const : []),
    ...(!kalshiMarketData && router.enabled('kalshi') ? ['kalshi'] as const : []),
    ...(jupiterMarkets ? ['jupiter'] as const : []),
  ]
  const tracking = options.config.tracking
  let solanaIngestion: SolanaWalletIngestion | undefined
  if (tracking && (hosted || options.config.nodeEnv === 'development' && ['127.0.0.1', '::1'].includes(options.config.host))) {
    // Background enrollment follows the acquisition policy: an account of a venue that isn't accepted (or evaluated
    // locally) keeps its stored records but isn't read again.
    const outcomeWallets = [...(hyperliquidAccounts ? ['hyperliquid'] as const : []), ...(helius || jupiterMarkets ? ['jupiter'] as const : [])]
      .filter((venue) => acquisition.allows(venue))
    const refreshAccounts = () => hosted ? Promise.resolve([] as string[]) : initializeTrackedAccounts(options.database, options.config.devPrincipalId,
      undefined, polymarketAccounts && acquisition.allows('polymarket'), kalshiLive?.accountId, outcomeWallets, Boolean(jupiterMarkets), Boolean(kalshiLive?.connection))
    const accountIds = await refreshAccounts()
    trackingRuntime.accountIds = accountIds
    solanaIngestion = solanaTransactions && jupiterMarkets ? new SolanaWalletIngestion(options.database, solanaTransactions, accountIds) : undefined
    const worker = new TrackingWorker(options.database, { ...tracking, accountIds, ingestion,
      onMarketFailure: (details) => app.log.warn(details, 'Market tracking acquisition will retry'),
      outcomes: { providers: outcomeProviders, refresh: (provider, market, signal) => refreshMarketEvidence(provider, market, signal) },
      kalshi: options.config.kalshi?.environment === 'production' ? kalshiMarketData : undefined,
      polymarket: liveAllowed ? marketData : undefined,
      ctf: polygonRpc && options.config.polymarketResolutionRpcAuthorized ? new PolymarketCollateralReader(polygonRpc) : undefined })
    const stopping = new AbortController()
    const loop = async (run: (signal: AbortSignal) => Promise<unknown>, interval = 5000) => {
      while (!stopping.signal.aborted) {
        try { await run(stopping.signal) }
        catch (error) {
          const code = error instanceof Error && /^[a-z0-9_:.-]{1,80}$/i.test(error.message) ? error.message : 'unclassified'
          if (process.env.SCEVIA_TRACKING_DEBUG === '1') console.error(error)
          app.log.warn({ code }, 'Tracking worker will retry after a local processing failure')
        }
        await delay(interval, undefined, { signal: stopping.signal }).catch(() => undefined)
      }
    }
    let cursor: string | undefined
    const reconcile = async () => {
      const rows = await options.database.select({ id: portfolios.id }).from(portfolios)
        .where(and(hosted ? isNull(portfolios.archivedAt) : eq(portfolios.ownerId, options.config.devPrincipalId), eq(portfolios.simulationOnly, false), cursor ? gt(portfolios.id, cursor) : undefined))
        .orderBy(asc(portfolios.id)).limit(10)
      for (const row of rows) {
        if (stopping.signal.aborted) break
        cursor = row.id
        await reconcileTracking(row.id)
      }
      if (rows.length < 10) cursor = undefined
    }
    let running: Promise<unknown> | undefined
    app.addHook('onListen', async () => { trackingRuntime.running = true; running = Promise.all([
      loop((signal) => Promise.all(Array.from({ length: 3 }, () => worker.market(signal)))),
      loop(reconcile, 30_000),
      ...(liveAllowed && options.config.polymarketStreamAuthorized
        ? [startPolymarketStream(options.database, stopping.signal, trackingRuntime.stream)] : []),
      loop(async (signal) => {
        const eligible = await refreshAccounts()
        accountIds.splice(0, accountIds.length, ...eligible)
        return worker.account(signal)
      }),
      loop(() => worker.pruneObservations(tracking.retentionDays), 60_000),
      ...(solanaIngestion ? [
        loop((signal) => solanaIngestion!.backfill(signal), 10_000),
        loop((signal) => solanaIngestion!.retryFailures(signal), 60_000),
        ...(options.config.solanaIngestion?.stream ? [solanaIngestion.runStream(options.config.solanaIngestion.heliusKey, stopping.signal,
          (code) => app.log.warn({ code }, 'Solana finalized stream event'))] : []),
      ] : []),
      ...(jupiterMarkets && (!hosted || options.config.jupiterExecutionFeedAuthorized) ? [loop(async (signal) => {
        const feed = await collectJupiterTrades(options.database, jupiterMarkets, signal)
        const chain = hosted ? { inserted: 0 } : await projectChainExecutions(options.database)
        if (feed.inserted || chain.inserted) app.log.info({ feed, chain }, 'Jupiter executions recorded')
      }, 60_000)] : []),
    ]) })
    app.addHook('onClose', async () => { trackingRuntime.running = false; stopping.abort(); await running })
  }
  const pusdKey = options.config.coingeckoPusdKey
  const jupUsdKey = options.config.coingeckoJupUsdKey
  if ((options.config.ecbReferenceAuthorized || options.config.krakenFxAuthorized || pusdKey || jupUsdKey) && (hosted || options.config.nodeEnv === 'development' && ['127.0.0.1', '::1'].includes(options.config.host))) {
    const stop = new AbortController()
    let task: Promise<void> | undefined
    const collect = async () => {
      let ecbDueAt = 0
      while (!stop.signal.aborted) {
        const updates = await Promise.allSettled([
          ...(options.config.ecbReferenceAuthorized && Date.now() >= ecbDueAt ? [refreshEcb(options.database, stop.signal).then((latestDate) => {
            ecbDueAt = nextEcbRefresh(new Date(), latestDate)
          })] : []),
          ...(pusdKey ? [budget.reserve('coingecko').then(() => refreshPusd(options.database, pusdKey, stop.signal))] : []),
          ...(jupUsdKey && (hosted || jupiterMarkets) ? [budget.reserve('coingecko').then(() => refreshStablecoin(options.database, 'JUPUSD', jupUsdKey, stop.signal))] : []),
          ...(options.config.krakenFxAuthorized ? [refreshUsdc(options.database, stop.signal)] : []),
        ])
        if (options.config.fxReferenceRetentionDays) {
          const cutoff = new Date(Date.now() - options.config.fxReferenceRetentionDays * 86_400_000)
          try { await options.database.delete(fxReferences).where(lt(fxReferences.observedAt, cutoff)) }
          catch { app.log.warn('Reporting reference retention sweep was unavailable') }
        }
        if (updates.some((result) => result.status === 'rejected')) app.log.warn('A reporting reference source was unavailable')
        await delay(3_600_000, undefined, { signal: stop.signal }).catch(() => undefined)
      }
    }
    app.addHook('onListen', async () => { task = collect() })
    app.addHook('onClose', async () => { stop.abort(); await task })
  }
  app.get<{ Querystring: { marketTicker?: string; eventTicker?: string; cursor?: string; status?: 'open' | 'closed' | 'settled' } }>('/v1/market-catalog/kalshi', {
    schema: { tags: ['public market data'], querystring: { type: 'object', additionalProperties: false, properties: {
      marketTicker: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9_.-]{0,127}$' },
      eventTicker: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9_.-]{0,127}$' }, cursor: { type: 'string', maxLength: 4000 },
      status: { type: 'string', enum: ['open', 'closed', 'settled'] },
    } } },
  }, async (request, reply) => {
    if (!kalshiMarketData) return reply.code(503).send(errorBody(request.id, 'kalshi_live_disabled', 'Kalshi live access is disabled.'))
    const { marketTicker, eventTicker, cursor, status } = request.query
    try {
      if (marketTicker) return { provider: 'kalshi', items: [await kalshiMarketData.lookup(marketTicker, request.raw.signal)], nextCursor: null, partial: false }
      return await kalshiMarketData.list(eventTicker, cursor, request.raw.signal, status)
    } catch { return reply.code(502).send(errorBody(request.id, 'kalshi_catalog_unavailable', 'Kalshi market evidence is unavailable.')) }
  })
  app.get<{ Querystring: { q: string; lifecycle?: string; cursor?: string; limit?: number } }>('/v1/market-catalog/kalshi/search', {
    schema: { tags: ['public market data'], querystring: { type: 'object', required: ['q'], additionalProperties: false,
      properties: { q: { type: 'string', minLength: 2, maxLength: 80 },
        lifecycle: { enum: ['open', 'closed', 'resolved', 'unknown'] }, cursor: { type: 'string', maxLength: 160 },
        limit: { type: 'integer', minimum: 1, maximum: 50 } } } },
  }, async (request, reply) => {
    if (!kalshiMarketData) return reply.code(503).send(errorBody(request.id, 'kalshi_live_disabled', 'Kalshi live access is disabled.'))
    const { q, lifecycle, cursor, limit = 20 } = request.query
    const namespace = options.config.kalshi?.environment === 'demo' ? 'demo' : 'production'
    const rows = await options.database.select({ marketTicker: markets.externalId, title: markets.title, lifecycle: markets.lifecycle,
      eventTicker: events.externalId, expectedResolutionAt: events.resolvesAt }).from(markets).innerJoin(events, eq(markets.eventId, events.id))
      .where(and(eq(markets.providerCode, 'kalshi'), sql`${markets.externalId} not like 'simulation:%'`,
        namespace === 'demo' ? sql`${markets.externalId} like 'demo:%'` : sql`${markets.externalId} not like 'demo:%'`,
        lifecycle ? eq(markets.lifecycle, lifecycle) : undefined,
        cursor ? sql`${markets.externalId} > ${cursor}` : undefined,
        sql`(strpos(lower(${markets.title}), lower(${q.trim()})) > 0 OR strpos(lower(${events.name}), lower(${q.trim()})) > 0
          OR strpos(lower(${markets.externalId}), lower(${q.trim()})) > 0)`))
      .orderBy(markets.externalId).limit(limit + 1)
    const items = rows.slice(0, limit)
    return { provider: 'kalshi', scope: 'locally_captured_catalog', items, quoteAvailability: 'lookup_required',
      nextCursor: rows.length > limit ? items.at(-1)!.marketTicker : null }
  })
  app.get<{ Querystring: { marketTicker: string; side: 'yes' | 'no'; from: number; through: number; minutes: number } }>('/v1/market-catalog/kalshi/history', {
    schema: { tags: ['public market data'], querystring: { type: 'object', required: ['marketTicker', 'side', 'from', 'through', 'minutes'],
      additionalProperties: false, properties: { marketTicker: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9_.-]{0,127}$' },
        side: { enum: ['yes', 'no'] }, from: { type: 'integer' }, through: { type: 'integer' }, minutes: { type: 'integer', enum: [1, 60, 1440] } } } },
  }, async (request, reply) => {
    if (!kalshiMarketData) return reply.code(503).send(errorBody(request.id, 'kalshi_live_disabled', 'Kalshi live access is disabled.'))
    try { return await kalshiMarketData.historicalPrices(request.query, request.raw.signal) }
    catch (error) {
      if (error instanceof ProviderAdapterError && error.code === 'kalshi_history_range_invalid') return reply.code(422).send(errorBody(request.id, error.code, 'Invalid archival range.'))
      return reply.code(502).send(errorBody(request.id, 'kalshi_history_unavailable', 'Kalshi archive evidence is unavailable.'))
    }
  })
  app.post<{ Body: { url: string } }>('/v1/market-catalog/kalshi/resolve', {
    schema: { tags: ['public market data'], body: { type: 'object', required: ['url'], additionalProperties: false,
      properties: { url: { type: 'string', minLength: 1, maxLength: 2048 } } } },
  }, async (request, reply) => {
    if (!kalshiMarketData) return reply.code(503).send(errorBody(request.id, 'kalshi_live_disabled', 'Kalshi live access is disabled.'))
    try { return await kalshiMarketData.resolve(request.body.url, request.raw.signal) }
    catch (error) {
      if (error instanceof ProviderAdapterError && error.code === 'kalshi_invalid_market_link') return reply.code(400).send(errorBody(request.id, error.code, 'Unsupported Kalshi link.'))
      return reply.code(502).send(errorBody(request.id, 'kalshi_catalog_unavailable', 'Kalshi market evidence is unavailable.'))
    }
  })

  const externalAuth = options.config.externalAuth
  if (options.config.authMode === 'external' && !externalAuth) throw new Error('External authentication configuration is missing')
  const externalVerificationKey = externalAuth ? await importSPKI(await readFile(externalAuth.publicKeyFile, 'utf8'), 'RS256') : null
  await app.register(async (privateApi) => {
    privateApi.addHook('preHandler', async (request, reply) => {
      if (options.config.authMode === 'public_demo') {
        // Read-only public demo: reads, plus computations that persist nothing (scenario previews and evaluations,
        // aligned references and analytical what-ifs). Every other write is refused.
        if (!['GET', 'HEAD'].includes(request.method) && !(request.method === 'POST' && PUBLIC_DEMO_COMPUTATIONS.some((pattern) => pattern.test(request.routeOptions.url ?? '')))) {
          return reply.code(403).send(errorBody(request.id, 'read_only_demo', 'This public demo is read-only.'))
        }
        request.principalId = options.config.publicDemoPrincipalId!
        return
      }
      if (externalAuth && externalVerificationKey) {
        const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/i.exec(request.headers.authorization ?? '')?.[1]
        const claims = token ? await jwtVerify(token, externalVerificationKey, { algorithms: ['RS256'],
          issuer: externalAuth.issuer, audience: externalAuth.audience,
          requiredClaims: ['sub', 'exp', 'iat'], maxTokenAge: '1h' }).then(({ payload }) => payload, () => null) : null
        if (!claims?.sub || claims.sub.length > 512) return reply.code(401).send(errorBody(request.id, 'unauthorized', 'A valid access token is required.'))
        const subject = JSON.stringify([externalAuth.issuer, claims.sub])
        const [user] = await options.database.select({ id: users.id }).from(users).where(eq(users.authSubject, subject)).limit(1)
        if (!user) return reply.code(403).send(errorBody(request.id, 'owner_not_provisioned', 'This owner has not been provisioned.'))
        request.principalId = user.id
        return
      }
      if (options.config.nodeEnv === 'production' || !options.config.devAuthToken || !options.config.devPrincipalId) {
        return reply.code(503).send(errorBody(request.id, 'authentication_unavailable', 'Authentication is not configured.'))
      }
      if (!matchesDevelopmentBearer(request.headers.authorization, options.config.devAuthToken)) {
        return reply.code(401).send(errorBody(request.id, 'unauthorized', 'A valid bearer token is required.'))
      }
      request.principalId = options.config.devPrincipalId
    })

    if (process.env.SCEVIA_READ_CACHE !== 'off') reads.register(privateApi)
    registerOwnerPreferences(privateApi, options.database)
    registerNotifications(privateApi, options.database)
    registerDFlowRoutes(privateApi, { database: options.database, access: options.config.dflowMetadata, verifier: dflowHelius })
    registerJupiterActivity(privateApi, options.database, options.config.jupiterForecastKey && helius
      ? new JupiterForecastService(options.config.jupiterForecastKey) : undefined, helius)
    registerHistoricalReplay(privateApi, options.database, options.config.historicalReplayMaxDays)
    registerMarketReferences(privateApi, options.database,
      options.config.kalshi?.environment === 'production' || options.config.nodeEnv === 'test' ? kalshiMarketData : undefined,
      liveAllowed || options.marketData ? marketData : undefined, manifold, hyperliquid, router)
    refreshMarketEvidence = registerMarketEvidence(privateApi, options.database,
      options.config.kalshi?.environment === 'production' || options.config.nodeEnv === 'test' ? kalshiMarketData : undefined,
      liveAllowed || options.marketData ? marketData : undefined,
      options.config.jupiterForecastKey ? new JupiterForecastService(options.config.jupiterForecastKey) : undefined,
      helius, options.config.coingeckoForecastKey, manifold, hyperliquid, options.config.coingeckoHyperliquidKey, router,
      jupiterMarkets, liveAllowed || options.marketData ? marketData : undefined)
    privateApi.get('/market-evidence/sources/prediction/matches', async (request, reply) => {
      const query = z.object({ q: z.string().trim().min(2).max(100) }).strict().safeParse(request.query)
      if (!query.success) return reply.code(422).send({ error: { code: 'invalid_market_match_scope' } })
      if (!prediction?.enabled('kalshi') || !prediction.enabled('polymarket')) return reply.code(503).send({ error: { code: 'market_source_disabled' } })
      try { return await prediction.matches(query.data.q, AbortSignal.timeout(12_000)) }
      catch { return reply.code(502).send({ error: { code: 'market_match_unavailable' } }) }
    })
    privateApi.get('/market-evidence/sources/prediction/trades', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (request, reply) => {
      const query = z.object({ venue: z.enum(['polymarket', 'kalshi']), market: z.string().min(1).max(128),
        from: z.iso.datetime({ offset: true }), through: z.iso.datetime({ offset: true }), cursor: z.string().max(2048).optional() })
        .strict().safeParse(request.query)
      if (!query.success) return reply.code(422).send({ error: { code: 'invalid_trade_scope' } })
      const { venue, market, from, through, cursor } = query.data
      if (!prediction?.enabled(venue)) return reply.code(503).send({ error: { code: 'market_source_disabled' } })
      try { return await prediction.trades(venue, market, from, through, cursor, AbortSignal.timeout(12_000)) }
      catch (error) {
        const invalid = error instanceof RangeError || error instanceof z.ZodError
        return reply.code(invalid ? 422 : 502).send({ error: { code: invalid ? 'invalid_trade_scope' : 'market_trades_unavailable' } })
      }
    })
    privateApi.get('/provider-accounts/:accountId/prediction-evidence', async (request, reply) => {
      const scope = z.object({ accountId: z.uuid() }).safeParse(request.params)
      const query = z.object({ kind: z.enum(['positions', 'activity']), offset: z.coerce.number().int().min(0).max(10_000).default(0) })
        .strict().safeParse(request.query)
      if (!scope.success || !query.success) return reply.code(422).send({ error: { code: 'invalid_wallet_evidence_scope' } })
      const [account] = await options.database.select({ address: providerAccounts.externalAccountId }).from(providerAccounts)
        .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
        .where(and(eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false),
          eq(providerAccounts.id, scope.data.accountId), eq(providerAccounts.providerCode, 'polymarket'),
          eq(providerAccounts.kind, 'public_wallet'))).limit(1)
      if (!account) return reply.code(404).send({ error: { code: 'not_found' } })
      if (!prediction || !sourceConfig?.prediction?.walletAuthorized) return reply.code(503).send({ error: { code: 'market_source_disabled' } })
      try { return await prediction.walletEvidence(account.address, query.data.kind, query.data.offset, AbortSignal.timeout(12_000)) }
      catch { return reply.code(502).send({ error: { code: 'wallet_evidence_unavailable' } }) }
    })
    privateApi.get('/provider-accounts/:accountId/predexon-evidence', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (request, reply) => {
      const params = z.object({ accountId: z.uuid() }).safeParse(request.params)
      const query = z.object({ kind: z.enum(['trades', 'activity']), from: z.iso.datetime({ offset: true }),
        through: z.iso.datetime({ offset: true }), cursor: z.string().max(1024).optional() }).strict().safeParse(request.query)
      if (!params.success || !query.success || Date.parse(query.data.through) > Date.now()
        || Date.parse(query.data.from) >= Date.parse(query.data.through)
        || Date.parse(query.data.through) - Date.parse(query.data.from) > 7 * 86_400_000) {
        return reply.code(422).send({ error: { code: 'invalid_wallet_evidence_scope' } })
      }
      const [account] = await options.database.select({ address: providerAccounts.externalAccountId }).from(providerAccounts)
        .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
        .where(and(eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false),
          eq(providerAccounts.id, params.data.accountId), eq(providerAccounts.providerCode, 'polymarket'),
          eq(providerAccounts.kind, 'public_wallet'), isNull(providerAccounts.disabledAt), isNull(portfolios.archivedAt))).limit(1)
      if (!account) return reply.code(404).send({ error: { code: 'not_found' } })
      if (!predexon || !sourceConfig?.predexon?.walletAuthorized) return reply.code(503).send({ error: { code: 'market_source_disabled' } })
      const { kind, from, through, cursor } = query.data
      const range = { from, through, ...(cursor ? { cursor } : {}) }
      try {
        const signal = AbortSignal.timeout(12_000)
        const evidence = kind === 'trades' ? await predexon.walletTrades(account.address, range, signal)
          : await predexon.walletActivity(account.address, range, signal)
        return { source: 'predexon', scope: 'provider_reported_candidates', ...evidence }
      } catch { return reply.code(502).send({ error: { code: 'wallet_evidence_unavailable' } }) }
    })
    registerTrackingRoutes(privateApi, options.database, (portfolioId) => reconcileTracking(portfolioId), () => trackingRuntime)
    const sampleCategory = approvedSampleCategories(options.config.demoDataset)
    registerMarketDetail(privateApi, options.database, sampleCategory)
    registerResearchExample(privateApi, options.database, sampleCategory)
    registerEventRelationships(privateApi, options.database, options.config.nodeEnv !== 'production'
      ? options.config.devPrincipalId : undefined)
    registerDemoRoutes(privateApi, options.database, options.config.demoDataset, { refresh: refreshMarketEvidence, hyperliquid: Boolean(hyperliquid), manifold: Boolean(manifold),
      kalshi: Boolean(kalshiMarketData) || router.enabled('kalshi'), polymarket: Boolean(liveAllowed || options.marketData) || router.enabled('polymarket'),
      jupiter: Boolean(jupiterMarkets || options.config.jupiterForecastKey && helius) })
    reconcileTracking = registerAccountingRoutes(privateApi, options.database, liveAllowed || options.marketData || kalshiMarketData ? async (url, type, assetId) => {
      try {
        if (type === 'kalshi_outcome') {
          if (!kalshiMarketData) throw new ScenarioError('kalshi_live_disabled')
          return await kalshiMarketData.resolve(url, AbortSignal.timeout(8000), assetId)
        }
        if (!liveAllowed && !options.marketData) throw new ScenarioError('provider_live_disabled')
        return await marketData.resolve(url)
      }
      catch (error) {
        if (error instanceof PublicMarketError || error instanceof ProviderAdapterError) throw new ScenarioError(error.code)
        throw error
      }
    } : undefined, options.config.coingeckoUnderlyingKey ? { coingecko: { proKey: options.config.coingeckoUnderlyingKey }, budget } : undefined, refreshMarketEvidence, options.config.authMode === 'public_demo' && options.config.publicDemoCapturedValuation, benchmarks)
    if (options.config.coingeckoUnderlyingKey) registerUnderlyingMappings(privateApi, options.database)
    registerReviewedEventClassifications(privateApi, options.database)

    // Benchmark asset search: public CoinGecko listings, shared by every viewer. No query lists suggestions.
    privateApi.get('/benchmarks/search', { config: { rateLimit: { max: 60, timeWindow: '1 minute', hook: 'preHandler' } } }, async (request, reply) => {
      if (!benchmarks) return reply.code(404).send(errorBody(request.id, 'benchmarks_disabled', 'Benchmarks are not available.'))
      const raw = (request.query as { q?: unknown }).q
      const q = raw === undefined || raw === '' ? null : benchmarkQuery.safeParse(raw)
      if (q && !q.success) return reply.code(422).send(errorBody(request.id, 'invalid_benchmark_query', 'Search with 1 to 50 characters.'))
      try {
        return { items: q ? await benchmarks.search(q.data!) : await benchmarks.suggestions(), suggestions: !q }
      } catch (error) {
        if (error instanceof BenchmarkUpstreamError) {
          if (error.retryAfterSeconds) reply.header('retry-after', String(Math.ceil(error.retryAfterSeconds)))
          return reply.code(error.retryable ? 503 : 502).send(errorBody(request.id, error.code, 'Asset search is temporarily unavailable.'))
        }
        throw error
      }
    })

    privateApi.get('/portfolios', {
      schema: {
        ...authSchema,
        tags: ['portfolios'],
        summary: 'List portfolios belonging to the authenticated principal',
        response: {
          200: {
            type: 'object',
            properties: {
              items: { type: 'array', items: { type: 'object', properties: {
                id: uuidSchema,
                name: { type: 'string' },
                createdAt: { type: 'string', format: 'date-time' },
                providerAccountCount: { type: 'integer' },
                mode: { enum: ['actual', 'demo', 'fixture', 'paper'] }, archivedAt: { type: ['string', 'null'], format: 'date-time' },
                paperSource: { anyOf: [{ type: 'null' }, { type: 'object', properties: { scenarioId: uuidSchema,
                  scenarioRevision: { type: 'integer' }, kind: { enum: ['single', 'bundle'] } } }] },
                capabilities: { type: 'object', properties: {
                  financialRecords: { enum: ['manual_and_connected', 'hypothetical_paper', 'managed_simulation', 'fixture', 'read_only'] },
                  sourceConnection: { enum: ['subject_to_provider_eligibility', 'unavailable'] },
                  archiveRestore: { type: 'boolean' },
                } },
              } } },
            },
          },
        },
      },
    }, async (request) => {
      const rows = await options.database.select({
        id: portfolios.id,
        name: portfolios.name,
        createdAt: portfolios.createdAt,
        archivedAt: portfolios.archivedAt,
        paperSource: sql<unknown>`${portfolios.paper}->'source'`,
        isPaper: sql<boolean>`${portfolios.paper} is not null`,
        demoKind: sql<string | null>`${portfolios.demo}->'dataset'->>'evidenceKind'`,
      }).from(portfolios).where(and(eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false))).orderBy(portfolios.createdAt)
      const items = await Promise.all(rows.map(async ({ demoKind, isPaper, ...portfolio }) => {
        const [accountCount] = await options.database.select({ count: sql<number>`count(*)::int`,
          fixtures: sql<boolean>`coalesce(bool_or(${providerAccounts.kind} = 'fixture'), false)` })
          .from(providerAccounts).where(eq(providerAccounts.portfolioId, portfolio.id))
        const mode = isPaper ? 'paper' : demoKind === 'fixture' || accountCount?.fixtures ? 'fixture' : demoKind ? 'demo' : 'actual'
        return { ...portfolio, providerAccountCount: accountCount?.count ?? 0, mode, capabilities: {
          financialRecords: portfolio.archivedAt ? 'read_only' : mode === 'paper' ? 'hypothetical_paper'
            : mode === 'demo' ? 'managed_simulation' : mode === 'fixture' ? 'fixture' : 'manual_and_connected',
          sourceConnection: mode === 'actual' && !portfolio.archivedAt ? 'subject_to_provider_eligibility' : 'unavailable',
          archiveRestore: mode === 'actual' || mode === 'paper',
        } }
      }))
      return { items }
    })

    privateApi.post('/portfolios/paper', async (request, reply) => {
      const body = paperCreation.safeParse(request.body)
      if (!body.success || Date.parse(body.data.inception) > Date.now()) {
        return reply.code(422).send({ error: { code: 'invalid_paper_portfolio' } })
      }
      const result = await createPaperPortfolio(options.database, request.principalId!, body.data)
      return result ? reply.code(201).send(result) : reply.code(409).send({ error: { code: 'paper_creation_conflict' } })
    })

    privateApi.post<{ Body: { name: string; id?: string } }>('/portfolios', {
      schema: {
        ...authSchema,
        tags: ['portfolios'],
        summary: 'Create a portfolio for the authenticated development principal',
        body: {
          type: 'object', additionalProperties: false, required: ['name'],
          // `id` (optional, client-generated) makes the request idempotent: repeating it returns the same portfolio.
          properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, id: uuidSchema },
        },
        response: {
          201: {
            type: 'object', required: ['id', 'name', 'createdAt'],
            properties: { id: uuidSchema, name: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, alreadyCreated: { type: 'boolean' } },
          },
          200: {
            type: 'object', required: ['id', 'name', 'createdAt'],
            properties: { id: uuidSchema, name: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, alreadyCreated: { type: 'boolean' } },
          },
          400: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const name = request.body.name.trim()
      if (name.length === 0) return reply.code(400).send(errorBody(request.id, 'invalid_portfolio_name', 'Portfolio name cannot be blank.'))
      await options.database.insert(users).values({
        id: request.principalId!,
        authSubject: `development:${request.principalId!}`,
      }).onConflictDoNothing()
      const fields = { id: portfolios.id, name: portfolios.name, createdAt: portfolios.createdAt }
      const requested = request.body.id?.toLowerCase()
      const [portfolio] = await options.database.insert(portfolios).values({ ownerId: request.principalId!, name, ...(requested ? { id: requested } : {}) })
        .onConflictDoNothing({ target: portfolios.id }).returning(fields)
      if (portfolio) return reply.code(201).send({ ...portfolio, alreadyCreated: false })
      // A repeated request (its response was lost): the same owner's portfolio, never another owner's id.
      const [existing] = requested ? await options.database.select(fields).from(portfolios).where(and(eq(portfolios.id, requested),
        eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false), isNull(portfolios.demo), isNull(portfolios.paper))).limit(1) : []
      if (!existing) return reply.code(409).send(errorBody(request.id, 'portfolio_id_conflict', 'Choose another portfolio id.'))
      return reply.code(200).send({ ...existing, alreadyCreated: true })
    })

    privateApi.patch('/portfolios/:portfolioId/accounts/:accountId', async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid(), accountId: z.uuid() }).safeParse(request.params)
      const body = z.object({ label: z.string().trim().min(1).max(100) }).strict().safeParse(request.body)
      if (!params.success || !body.success) return reply.code(422).send(errorBody(request.id, 'invalid_account_update', 'Enter a valid account label.'))
      const result = await options.database.transaction(async (tx) => {
        const [portfolio] = await tx.select({ id: portfolios.id }).from(portfolios)
          .where(and(eq(portfolios.id, params.data.portfolioId), eq(portfolios.ownerId, request.principalId!),
            eq(portfolios.simulationOnly, false), isNull(portfolios.demo))).for('update').limit(1)
        if (!portfolio) return null
        const [account] = await tx.update(providerAccounts).set({ label: body.data.label })
          .where(and(eq(providerAccounts.id, params.data.accountId), eq(providerAccounts.portfolioId, portfolio.id)))
          .returning({ id: providerAccounts.id, label: providerAccounts.label })
        return account
      })
      return result ?? reply.code(404).send(errorBody(request.id, 'not_found', 'The requested account was not found.'))
    })

    privateApi.patch('/portfolios/:portfolioId', async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      const body = z.object({ name: z.string().trim().min(1).max(120) }).strict().safeParse(request.body)
      if (!params.success || !body.success) return reply.code(422).send(errorBody(request.id, 'invalid_portfolio_update', 'Enter a valid portfolio name.'))
      const [portfolio] = await options.database.update(portfolios).set({ name: body.data.name })
        .where(and(eq(portfolios.id, params.data.portfolioId), eq(portfolios.ownerId, request.principalId!),
          eq(portfolios.simulationOnly, false), isNull(portfolios.demo)))
        .returning({ id: portfolios.id, name: portfolios.name })
      return portfolio ?? reply.code(404).send(errorBody(request.id, 'not_found', 'The requested portfolio was not found.'))
    })

    for (const action of ['archive', 'restore'] as const) privateApi.post('/portfolios/:portfolioId/' + action, async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      if (!params.success) return reply.code(422).send({ error: { code: 'invalid_portfolio_id' } })
      const [row] = await options.database.update(portfolios)
        .set({ archivedAt: action === 'archive' ? sql`coalesce(${portfolios.archivedAt}, now())` : null })
        .where(and(eq(portfolios.id, params.data.portfolioId), eq(portfolios.ownerId, request.principalId!),
          eq(portfolios.simulationOnly, false), isNull(portfolios.demo)))
        .returning({ id: portfolios.id, archivedAt: portfolios.archivedAt })
      return row ?? reply.code(404).send({ error: { code: 'not_found' } })
    })

    // Identifies the public trading account behind a username, profile link or address, for the owner to confirm
    // before anything is registered. Owner-only (the public demo refuses every non-computation POST), and offered only
    // for venues whose account tracking this environment authorizes.
    const identity = options.identity ?? new AccountIdentityResolver()
    // Registration re-checks the account against the venue's directory (see `verifyTrackedAccount`). Tests that don't
    // exercise identity inject no resolver and skip the directory, which is never reached from a test.
    const registrationIdentity = options.identity ?? (options.config.nodeEnv === 'test' ? null : identity)
    const IDENTITY_TEXT: Record<string, string> = {
      invalid_account_input: 'Enter a username, a profile link or a public address.',
      invalid_profile_url: 'That link isn’t a profile on this venue.',
      vault_not_supported: 'This is a vault, not a personal trading account.',
      agent_wallet_not_trading_account: 'This is an API (agent) wallet. Add the account it trades for.',
      polymarket_login_wallet: 'This is a login wallet. Add its trading account instead.',
      hyperliquid_account_missing: 'Hyperliquid has no account at this address.',
    }
    /** Sends 422 for a refused account, 429/503 when the directory didn't answer, and returns true; false when the
     *  account may be tracked. (A boolean, not the reply: a Fastify reply is thenable and would resolve to undefined.) */
    const refuseRegistration = async (venue: 'polymarket' | 'hyperliquid', address: string, request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
      if (!registrationIdentity) return false
      try { await verifyTrackedAccount(registrationIdentity, venue, address); return false }
      catch (error) {
        if (error instanceof IdentityInputError) {
          void reply.code(422).send(errorBody(request.id, error.message, IDENTITY_TEXT[error.message] ?? 'This account can’t be tracked.'))
          return true
        }
        const code = error instanceof Error && error.message === 'identity_lookup_rate_limited' ? error.message : 'identity_verification_unavailable'
        request.log.warn({ code, venue }, 'Account verification failed')
        void reply.code(code === 'identity_lookup_rate_limited' ? 429 : 503).send(errorBody(request.id, code, 'The venue couldn’t confirm this account. Nothing was added; try again.'))
        return true
      }
    }
    /** Refuses acquiring a venue's public accounts where the acquisition policy doesn't allow it; returns true when refused. */
    const refuseUnaccepted = (venue: string, request: FastifyRequest, reply: FastifyReply) => {
      if (!governedVenue(venue) || acquisition.allows(venue)) return false
      void reply.code(403).send(errorBody(request.id, 'account_acquisition_not_accepted', 'Reading this venue’s accounts isn’t available here.'))
      return true
    }
    privateApi.post('/account-lookup', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
      const body = z.object({ venue: z.enum(['polymarket', 'hyperliquid']), query: z.string().trim().min(1).max(300) }).strict().safeParse(request.body)
      if (!body.success) return reply.code(422).send(errorBody(request.id, 'invalid_account_input', 'Enter a username, profile link or address.'))
      if (options.config.authMode === 'public_demo' || !acquisition.allows(body.data.venue) || (body.data.venue === 'polymarket' ? !polymarketAccounts : !hyperliquidAccounts)) {
        return reply.code(422).send(errorBody(request.id, 'account_lookup_unavailable', 'Account tracking for this venue isn’t available here.'))
      }
      try {
        return body.data.venue === 'polymarket' ? await identity.polymarketLookup(body.data.query) : await identity.hyperliquidLookup(body.data.query)
      } catch (error) {
        if (error instanceof IdentityInputError) return reply.code(422).send(errorBody(request.id, error.message, IDENTITY_TEXT[error.message] ?? 'Check the username, profile link or address.'))
        const code = error instanceof Error && /^identity_lookup_[a-z_]+$/.test(error.message) ? error.message : 'identity_lookup_unavailable'
        request.log.warn({ code, kind: error instanceof Error ? error.name : 'unknown', cause: error instanceof Error && error.cause instanceof Error ? error.cause.message.slice(0, 80) : undefined }, 'Account lookup failed')
        return reply.code(code === 'identity_lookup_rate_limited' ? 429 : 502).send(errorBody(request.id, code, 'The venue’s public directory didn’t answer. Try again, or enter the address.'))
      }
    })

    privateApi.post<{ Params: PortfolioParams; Body: { walletAddress: string; label?: string } }>(
      '/portfolios/:portfolioId/sources/polymarket',
      {
        schema: {
          ...authSchema,
          tags: ['provider accounts'],
          summary: 'Register a Polymarket public account wallet for read-only tracking',
          params: portfolioParamsSchema,
          body: {
            type: 'object', additionalProperties: false, required: ['walletAddress'],
            properties: {
              walletAddress: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
              label: { type: 'string', minLength: 1, maxLength: 100 },
            },
          },
          response: {
            201: {
              type: 'object', required: ['id', 'providerCode', 'label', 'kind', 'createdAt', 'alreadyRegistered'],
              properties: {
                id: uuidSchema,
                providerCode: { type: 'string', const: 'polymarket' },
                label: { type: 'string' },
                kind: { type: 'string', const: 'public_wallet' },
                createdAt: { type: 'string', format: 'date-time' },
                alreadyRegistered: { type: 'boolean' },
              },
            },
            200: { type: 'object', additionalProperties: true },
            400: errorResponseSchema,
            404: errorResponseSchema,
            422: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
        if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
        if (portfolio.archivedAt) return reply.code(409).send(errorBody(request.id, 'portfolio_archived', 'Restore the portfolio before connecting a source.'))
        if (portfolio.isPaper) return reply.code(422).send(errorBody(request.id, 'paper_connection_forbidden', 'Paper portfolios use virtual funding accounts.'))
        if (portfolio.isDemo) return reply.code(422).send(errorBody(request.id, 'demo_connection_forbidden', 'Demo workspaces only use simulated accounts.'))
        if (refuseUnaccepted('polymarket', request, reply)) return reply
        if (!polymarketAccounts) return reply.code(422).send(errorBody(request.id, 'provider_adapter_unavailable', 'Polymarket tracking is unavailable.'))
        try {
          registry.get('polymarket')
        } catch (error) {
          if (error instanceof ProviderAdapterError) {
            return reply.code(422).send(errorBody(request.id, 'provider_adapter_unavailable', 'Polymarket tracking is unavailable.'))
          }
          throw error
        }
        const walletAddress = request.body.walletAddress.toLowerCase()
        if (/^0x0{40}$/.test(walletAddress)) {
          return reply.code(400).send(errorBody(request.id, 'invalid_wallet_address', 'Enter a Polymarket account wallet address.'))
        }
        if (await refuseRegistration('polymarket', walletAddress, request, reply)) return reply
        const label = request.body.label?.trim() || `Polymarket ${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)}`
        const [created] = await options.database.insert(providerAccounts).values({
          portfolioId: portfolio.id,
          providerCode: 'polymarket',
          externalAccountId: walletAddress,
          label,
          kind: 'public_wallet',
        }).onConflictDoNothing().returning({
          id: providerAccounts.id,
          providerCode: providerAccounts.providerCode,
          label: providerAccounts.label,
          kind: providerAccounts.kind,
          createdAt: providerAccounts.createdAt,
        })
        if (created) return reply.code(201).send({ ...created, alreadyRegistered: false })
        const [existing] = await options.database.select({
          id: providerAccounts.id,
          providerCode: providerAccounts.providerCode,
          label: providerAccounts.label,
          kind: providerAccounts.kind,
          createdAt: providerAccounts.createdAt,
        }).from(providerAccounts).where(and(
          eq(providerAccounts.portfolioId, portfolio.id),
          eq(providerAccounts.providerCode, 'polymarket'),
          eq(providerAccounts.externalAccountId, walletAddress),
        )).limit(1)
        if (!existing) throw new Error('provider_account_registration_failed')
        return reply.code(200).send({ ...existing, alreadyRegistered: true })
      },
    )

    // A Kalshi account, connected with the owner's own read-only API key. The key is verified with Kalshi before anything
    // is stored: only a key whose scopes are read-only, on the primary account, is accepted. The private key is sealed
    // at rest, never logged, and never returned; disconnecting the account deletes it.
    privateApi.post<{ Params: PortfolioParams }>('/portfolios/:portfolioId/sources/kalshi', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      const body = z.object({ keyId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/), privateKey: z.string().min(64).max(16_384),
        label: z.string().trim().min(1).max(100).default('Kalshi') }).strict().safeParse(request.body)
      if (!params.success) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      if (!body.success) return reply.code(422).send(errorBody(request.id, 'invalid_kalshi_key', 'Enter the API key ID and its private key.'))
      if (options.config.authMode === 'public_demo' || !kalshiLive?.connection) {
        return reply.code(422).send(errorBody(request.id, 'kalshi_connection_unavailable', 'Kalshi accounts can’t be connected here.'))
      }
      const portfolio = await getOwnedPortfolio(options.database, params.data.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      if (portfolio.archivedAt) return reply.code(409).send(errorBody(request.id, 'portfolio_archived', 'Restore the portfolio before connecting a source.'))
      if (portfolio.isPaper || portfolio.isDemo) return reply.code(422).send(errorBody(request.id, 'demo_connection_forbidden', 'Only a real portfolio can connect an account.'))
      const { environment, credentialKey, transport } = kalshiLive.connection
      const material = Buffer.from(body.data.privateKey.trim() + '\n', 'utf8')
      try {
        let sign: (message: string) => string
        let sourceId: string
        try {
          sign = kalshiSigner(material.toString('utf8'))
          sourceId = kalshiCredentialSourceId(environment, body.data.keyId, material)
        } catch {
          return reply.code(422).send(errorBody(request.id, 'invalid_kalshi_key', 'That private key couldn’t be read. Paste the whole key file Kalshi gave you.'))
        }
        // Kalshi itself confirms the key and its scopes; nothing is stored unless it is read-only.
        try {
          await new KalshiClient(transport, environment, { id: body.data.keyId, sign, primaryOnly: true }).verifyReadOnly(AbortSignal.timeout(8000))
        } catch (error) {
          const code = error instanceof ProviderAdapterError ? error.code : 'kalshi_transport_error'
          if (code === 'kalshi_read_scope_unverified') return reply.code(422).send(errorBody(request.id, code, 'This key can do more than read. Create a read-only key in Kalshi and connect that.'))
          if (code === 'kalshi_account_scope_unverified') return reply.code(422).send(errorBody(request.id, code, 'This key belongs to a subaccount. Use a read-only key of your main account.'))
          if (code === 'kalshi_http_401' || code === 'kalshi_http_403') return reply.code(422).send(errorBody(request.id, 'kalshi_key_rejected', 'Kalshi didn’t accept this key. Check the key ID and private key.'))
          request.log.warn({ code }, 'Kalshi key verification unavailable')
          return reply.code(503).send(errorBody(request.id, 'kalshi_verification_unavailable', 'Kalshi didn’t answer. Nothing was added; try again.'))
        }
        const fields = { id: providerAccounts.id, providerCode: providerAccounts.providerCode, label: providerAccounts.label, kind: providerAccounts.kind, createdAt: providerAccounts.createdAt }
        const result = await options.database.transaction(async (tx) => {
          const [created] = await tx.insert(providerAccounts).values({ portfolioId: portfolio.id, providerCode: 'kalshi', externalAccountId: sourceId,
            label: body.data.label, kind: 'authenticated_account' }).onConflictDoNothing().returning(fields)
          const account = created ?? (await tx.select(fields).from(providerAccounts).where(and(eq(providerAccounts.portfolioId, portfolio.id),
            eq(providerAccounts.providerCode, 'kalshi'), eq(providerAccounts.externalAccountId, sourceId))).limit(1))[0]
          if (!account || account.kind !== 'authenticated_account') throw new Error('provider_account_registration_failed')
          const sealed = sealCredential(credentialKey, account.id, sourceId, body.data.keyId, material)
          const values = { keyId: body.data.keyId, ...sealed, scopes: ['read'], verifiedAt: new Date() }
          await tx.insert(providerCredentials).values({ accountId: account.id, ...values })
            .onConflictDoUpdate({ target: providerCredentials.accountId, set: values })
          // Connecting again with a verified key reconnects a disconnected account.
          if (!created) await tx.update(providerAccounts).set({ disabledAt: null, disconnectedAt: null }).where(eq(providerAccounts.id, account.id))
          await tx.insert(accountTracking).values(['current', 'history'].map((scope) => ({ accountId: account.id, scope }))).onConflictDoNothing()
          return { account, created: Boolean(created) }
        })
        return reply.code(result.created ? 201 : 200).send({ ...result.account, alreadyRegistered: !result.created })
      } finally {
        material.fill(0)
      }
    })

    privateApi.post<{ Params: PortfolioParams }>('/portfolios/:portfolioId/sources/hyperliquid', async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      const body = z.object({ walletAddress: hyperliquidAccountAddress, label: z.string().trim().min(1).max(100).default('Hyperliquid outcomes') })
        .strict().safeParse(request.body)
      if (!params.success || !body.success || /^0x0{40}$/.test(body.data.walletAddress)) {
        return reply.code(422).send(errorBody(request.id, 'invalid_wallet_address', 'Enter a Hyperliquid wallet address.'))
      }
      const portfolio = await getOwnedPortfolio(options.database, params.data.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      if (!hyperliquidAccounts || portfolio.archivedAt || portfolio.isDemo || portfolio.isPaper) return reply.code(422).send(errorBody(request.id, 'hyperliquid_wallet_tracking_unavailable', 'Hyperliquid requires an authorized actual workspace.'))
      if (refuseUnaccepted('hyperliquid', request, reply)) return reply
      const { walletAddress, label } = body.data
      if (await refuseRegistration('hyperliquid', walletAddress, request, reply)) return reply
      const fields = { id: providerAccounts.id, providerCode: providerAccounts.providerCode, label: providerAccounts.label, kind: providerAccounts.kind }
      const [created] = await options.database.insert(providerAccounts).values({ portfolioId: params.data.portfolioId, providerCode: 'hyperliquid',
        externalAccountId: walletAddress, label, kind: 'public_wallet' }).onConflictDoNothing().returning(fields)
      if (created) return reply.code(201).send({ ...created, alreadyRegistered: false })
      const [existing] = await options.database.select(fields).from(providerAccounts).where(and(eq(providerAccounts.portfolioId, params.data.portfolioId),
        eq(providerAccounts.providerCode, 'hyperliquid'), eq(providerAccounts.externalAccountId, walletAddress))).limit(1)
      return { ...existing, alreadyRegistered: true }
    })

    privateApi.post<{ Params: PortfolioParams }>('/portfolios/:portfolioId/sources/jupiter', async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      const body = z.object({ walletAddress: solanaAddress, label: z.string().trim().min(1).max(100).default('Jupiter') })
        .strict().safeParse(request.body)
      // A wallet is an on-curve public key; a token account or other program-derived address can't hold its positions.
      if (!params.success || !body.success || /^1+$/.test(body.data.walletAddress) || !isSolanaWallet(body.data.walletAddress)) {
        return reply.code(422).send(errorBody(request.id, 'invalid_wallet_address', 'Enter a Solana wallet address.'))
      }
      const [portfolio] = await options.database.select({ id: portfolios.id, isDemo: portfolios.demo, isPaper: portfolios.paper, archivedAt: portfolios.archivedAt })
        .from(portfolios).where(and(eq(portfolios.id, params.data.portfolioId),
          eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, false))).limit(1)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      if (!jupiterWalletEnabled || portfolio.archivedAt || portfolio.isDemo || portfolio.isPaper) {
        return reply.code(422).send(errorBody(request.id, 'jupiter_wallet_tracking_unavailable', 'Jupiter wallet tracking requires an authorized actual workspace.'))
      }
      if (refuseUnaccepted('jupiter', request, reply)) return reply
      const { walletAddress, label } = body.data
      const fields = { id: providerAccounts.id, providerCode: providerAccounts.providerCode, label: providerAccounts.label, kind: providerAccounts.kind }
      const [created] = await options.database.insert(providerAccounts).values({
        portfolioId: portfolio.id, providerCode: 'jupiter', externalAccountId: walletAddress, label, kind: 'public_wallet',
      }).onConflictDoNothing().returning(fields)
      if (created) return reply.code(201).send({ ...created, alreadyRegistered: false })
      const [existing] = await options.database.select(fields).from(providerAccounts).where(and(
        eq(providerAccounts.portfolioId, portfolio.id), eq(providerAccounts.providerCode, 'jupiter'),
        eq(providerAccounts.externalAccountId, walletAddress),
      )).limit(1)
      return { ...existing, alreadyRegistered: true }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: SourcePageQuery }>('/portfolios/:portfolioId/positions', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List the latest provider-reported or reconstructed position snapshots',
        params: portfolioParamsSchema,
        querystring: sourcePaginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            sourceLabel: { type: 'string' },
            eventId: uuidSchema,
            eventName: { type: 'string' },
            marketId: uuidSchema,
            marketTitle: { type: 'string' },
            instrumentId: uuidSchema,
            outcomeName: { type: 'string' },
            outcomeType: { type: 'string' },
            quantity: { type: 'string' },
            averageCostPrice: { type: ['string', 'null'] },
            markPrice: { type: ['string', 'null'] },
            markAt: { type: ['string', 'null'], format: 'date-time' },
            settlementAssetCode: { type: ['string', 'null'] },
            reconciliationStatus: { type: 'string' },
            origin: { type: 'string' },
            observedAt: { type: 'string', format: 'date-time' },
            retrievedAt: { type: 'string', format: 'date-time' },
            positionState: { type: 'string', enum: ['provider_reported_positive', 'provider_reported_zero', 'provider_confirmed_closed', 'provider_reported_redeemable', 'not_seen_in_latest_successful_refresh', 'latest_refresh_incomplete', 'unknown'] },
            observationStatus: { type: 'string', enum: ['observed_in_latest_successful_refresh', 'not_seen_in_latest_successful_refresh', 'latest_attempt_incomplete', 'unknown'] },
            lastSuccessfulSyncAt: { type: ['string', 'null'], format: 'date-time' },
            latestAttemptAt: { type: ['string', 'null'], format: 'date-time' },
            latestAttemptStatus: { type: ['string', 'null'] },
            providerStatus: { type: ['string', 'null'] },
            redeemable: { type: ['boolean', 'null'] },
            mergeable: { type: ['boolean', 'null'] },
            archived: { type: ['boolean', 'null'] },
            providerReported: {
              type: 'object',
              properties: {
                currentValue: { type: ['string', 'null'] },
                realizedPnl: { type: ['string', 'null'] },
                unrealizedPnl: { type: ['string', 'null'] },
                totalPnl: { type: ['string', 'null'] },
                entryCost: { type: ['string', 'null'] },
                entryFees: { type: ['string', 'null'] },
                totalCost: { type: ['string', 'null'] },
                totalSize: { type: ['string', 'null'] },
                percentPnl: { type: ['string', 'null'] },
              },
            },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const positionRows = await options.database.selectDistinctOn(
        [positionSnapshots.providerAccountId, positionSnapshots.instrumentId],
        {
          id: positionSnapshots.id,
          syncRunId: positionSnapshots.syncRunId,
          providerAccountId: providerAccounts.id,
          providerCode: providerAccounts.providerCode,
          sourceLabel: providerAccounts.label,
          eventId: events.id,
          eventName: events.name,
          marketId: markets.id,
          marketTitle: markets.title,
          instrumentId: instruments.id,
          outcomeName: instruments.outcomeName,
          outcomeType: instruments.outcomeType,
          quantity: positionSnapshots.quantity,
          averageCostPrice: positionSnapshots.averageCostPrice,
          markPrice: positionSnapshots.markPrice,
          markAt: positionSnapshots.markAt,
          settlementAssetCode: positionSnapshots.settlementAssetCode,
          reconciliationStatus: positionSnapshots.reconciliationStatus,
          origin: positionSnapshots.origin,
          observedAt: positionSnapshots.observedAt,
          retrievedAt: positionSnapshots.ingestedAt,
          providerStatus: positionSnapshots.providerStatus,
          redeemable: positionSnapshots.redeemable,
          mergeable: positionSnapshots.mergeable,
          archived: positionSnapshots.archived,
          lastSuccessfulRunId: dataCoverage.lastSuccessfulRunId,
          lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
          latestAttemptAt: dataCoverage.lastAttemptAt,
          latestAttemptStatus: dataCoverage.lastAttemptStatus,
          providerReported: {
            currentValue: positionSnapshots.providerCurrentValue,
            realizedPnl: positionSnapshots.providerRealizedPnl,
            unrealizedPnl: positionSnapshots.providerUnrealizedPnl,
            totalPnl: positionSnapshots.providerTotalPnl,
            entryCost: positionSnapshots.providerEntryCost,
            entryFees: positionSnapshots.providerEntryFees,
            totalCost: positionSnapshots.providerTotalCost,
            totalSize: positionSnapshots.providerTotalSize,
            percentPnl: positionSnapshots.providerPercentPnl,
          },
        },
      ).from(positionSnapshots)
        .innerJoin(providerAccounts, eq(positionSnapshots.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .innerJoin(instruments, eq(positionSnapshots.instrumentId, instruments.id))
        .innerJoin(markets, eq(instruments.marketId, markets.id))
        .innerJoin(events, eq(markets.eventId, events.id))
        .innerJoin(sourceRecords, eq(positionSnapshots.sourceRecordId, sourceRecords.id))
        .leftJoin(dataCoverage, and(
          eq(dataCoverage.providerAccountId, positionSnapshots.providerAccountId),
          eq(dataCoverage.entityType, 'positions'),
        ))
        .where(and(
          eq(portfolios.id, portfolio.id),
          eq(portfolios.ownerId, request.principalId!),
          eq(positionSnapshots.isCurrent, true),
          request.query.providerAccountId ? eq(providerAccounts.id, request.query.providerAccountId) : undefined,
        ))
        .orderBy(positionSnapshots.providerAccountId, positionSnapshots.instrumentId)
        .limit(limit)
        .offset(offset)
      const items = positionRows.map((position) => {
        const latestAttemptIncomplete = position.latestAttemptAt !== null
          && (position.lastSuccessfulSyncAt === null || position.latestAttemptAt > position.lastSuccessfulSyncAt)
          && position.latestAttemptStatus !== 'complete'
        const observationStatus = latestAttemptIncomplete
          ? 'latest_attempt_incomplete'
          : position.lastSuccessfulRunId === null
            ? 'unknown'
            : position.syncRunId === position.lastSuccessfulRunId
              ? 'observed_in_latest_successful_refresh'
              : 'not_seen_in_latest_successful_refresh'
        const positionState = observationStatus === 'latest_attempt_incomplete'
          ? 'latest_refresh_incomplete'
          : observationStatus === 'not_seen_in_latest_successful_refresh'
            ? 'not_seen_in_latest_successful_refresh'
            : observationStatus === 'unknown'
              ? 'unknown'
              : position.providerStatus?.toUpperCase() === 'CLOSED'
                ? 'provider_confirmed_closed'
                : position.redeemable === true || ['REDEEMABLE', 'REDEEMABLE_LOST'].includes(position.providerStatus?.toUpperCase() ?? '')
                  ? 'provider_reported_redeemable'
                  : new Decimal(position.quantity).isZero()
                    ? 'provider_reported_zero'
                    : 'provider_reported_positive'
        return {
          ...position,
          positionState,
          observationStatus,
          lastSuccessfulSyncAt: position.lastSuccessfulSyncAt,
          latestAttemptAt: position.latestAttemptAt,
          latestAttemptStatus: position.latestAttemptStatus,
        }
      })
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: SourcePageQuery }>('/portfolios/:portfolioId/fills', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List fills with source fee availability and market metadata',
        params: portfolioParamsSchema,
        querystring: sourcePaginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            externalId: { type: 'string' },
            identityKind: { type: 'string', enum: ['provider_native', 'source_fingerprint'] },
            eventName: { type: 'string' },
            marketTitle: { type: 'string' },
            outcomeName: { type: 'string' },
            direction: { type: 'string' },
            occurredAt: { type: 'string', format: 'date-time' },
            quantity: { type: 'string' },
            price: { type: 'string' },
            verifiedNotional: { type: ['string', 'null'] },
            feeAmount: { type: ['string', 'null'] },
            feeStatus: { type: 'string' },
            settlementAssetCode: { type: 'string' },
            finality: { type: 'string' },
            retrievedAt: { type: 'string', format: 'date-time' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        id: fills.id,
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        externalId: fills.externalId,
        identityKind: fills.identityKind,
        eventName: events.name,
        marketTitle: markets.title,
        outcomeName: instruments.outcomeName,
        direction: fills.direction,
        occurredAt: fills.occurredAt,
        quantity: fills.quantity,
        price: fills.price,
        verifiedNotional: fills.verifiedNotional,
        feeAmount: fills.feeAmount,
        feeStatus: fills.feeStatus,
        settlementAssetCode: fills.settlementAssetCode,
        finality: fills.finality,
        retrievedAt: sourceRecords.retrievedAt,
      }).from(fills)
        .innerJoin(providerAccounts, eq(fills.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .innerJoin(instruments, eq(fills.instrumentId, instruments.id))
        .innerJoin(markets, eq(instruments.marketId, markets.id))
        .innerJoin(events, eq(markets.eventId, events.id))
        .innerJoin(sourceRecords, eq(fills.sourceRecordId, sourceRecords.id))
        .where(and(
          eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!),
          request.query.providerAccountId ? eq(providerAccounts.id, request.query.providerAccountId) : undefined,
        ))
        .orderBy(desc(fills.occurredAt), desc(fills.id))
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: SourcePageQuery }>('/portfolios/:portfolioId/cash-movements', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List signed deposits, withdrawals, transfers, and adjustments',
        params: portfolioParamsSchema,
        querystring: sourcePaginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            externalId: { type: 'string' },
            movementKind: { type: 'string' },
            occurredAt: { type: 'string', format: 'date-time' },
            signedAmount: { type: 'string' },
            assetCode: { type: 'string' },
            feeAmount: { type: ['string', 'null'] },
            feeStatus: { type: 'string' },
            retrievedAt: { type: 'string', format: 'date-time' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        id: cashMovements.id,
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        externalId: cashMovements.externalId,
        movementKind: cashMovements.movementKind,
        occurredAt: cashMovements.occurredAt,
        signedAmount: cashMovements.signedAmount,
        assetCode: cashMovements.assetCode,
        feeAmount: cashMovements.feeAmount,
        feeStatus: cashMovements.feeStatus,
        retrievedAt: sourceRecords.retrievedAt,
      }).from(cashMovements)
        .innerJoin(providerAccounts, eq(cashMovements.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .innerJoin(sourceRecords, eq(cashMovements.sourceRecordId, sourceRecords.id))
        .where(and(
          eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!),
          request.query.providerAccountId ? eq(providerAccounts.id, request.query.providerAccountId) : undefined,
        ))
        .orderBy(desc(cashMovements.occurredAt), desc(cashMovements.id))
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: SourcePageQuery & { syncRunId?: string } }>('/portfolios/:portfolioId/activity-facts', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List provider activity that has not been reconciled to canonical financial records',
        params: portfolioParamsSchema,
        querystring: { ...sourcePaginationQuerySchema, properties: { ...sourcePaginationQuerySchema.properties, syncRunId: uuidSchema } },
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            observationsInRun: { type: ['integer', 'null'] },
            activityType: { type: 'string' },
            identityKind: { type: 'string', enum: ['provider_native', 'source_fingerprint'] },
            sourceEndpoint: { type: 'string', enum: ['activity', 'trades', 'positions'] },
            occurredAt: { type: ['string', 'null'], format: 'date-time' },
            transactionHash: { type: ['string', 'null'] },
            externalMarketId: { type: ['string', 'null'] },
            externalInstrumentId: { type: ['string', 'null'] },
            side: { type: ['string', 'null'] },
            quantity: { type: ['string', 'null'] },
            amount: { type: ['string', 'null'] },
            assetCode: { type: ['string', 'null'] },
            price: { type: ['string', 'null'] },
            classification: { type: 'string', enum: ['unreconciled', 'unresolved', 'overlap_candidate'] },
            resolutionReason: { type: ['string', 'null'] },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const run = request.query.syncRunId
      const occurrence = run ? sql<number>`(select observations from ${activityFactOccurrences}
        where ${activityFactOccurrences.activityFactId} = ${providerActivityFacts.id}
        and ${activityFactOccurrences.syncRunId} = ${run})` : sql<null>`null`
      const items = await options.database.select({
        id: providerActivityFacts.id,
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        identityKind: providerActivityFacts.identityKind,
        sourceEndpoint: providerActivityFacts.sourceEndpoint,
        observationsInRun: occurrence.as('observations_in_run'),
        activityType: providerActivityFacts.activityType,
        occurredAt: providerActivityFacts.occurredAt,
        transactionHash: providerActivityFacts.transactionHash,
        externalMarketId: providerActivityFacts.externalMarketId,
        externalInstrumentId: providerActivityFacts.externalInstrumentId,
        side: providerActivityFacts.side,
        quantity: providerActivityFacts.quantity,
        amount: providerActivityFacts.amount,
        assetCode: providerActivityFacts.assetCode,
        price: providerActivityFacts.price,
        classification: providerActivityFacts.classification,
        resolutionReason: providerActivityFacts.resolutionReason,
      }).from(providerActivityFacts)
        .innerJoin(providerAccounts, eq(providerActivityFacts.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .where(and(
          eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!),
          run ? sql`${occurrence} is not null` : undefined,
          request.query.providerAccountId ? eq(providerAccounts.id, request.query.providerAccountId) : undefined,
        ))
        .orderBy(desc(providerActivityFacts.occurredAt), desc(providerActivityFacts.id))
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: PageQuery }>('/portfolios/:portfolioId/settlements', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List realized settlement records and reported fee coverage',
        params: portfolioParamsSchema,
        querystring: paginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            externalId: { type: 'string' },
            marketTitle: { type: 'string' },
            outcomeName: { type: 'string' },
            settledAt: { type: 'string', format: 'date-time' },
            quantity: { type: 'string' },
            payoutAmount: { type: 'string' },
            assetCode: { type: 'string' },
            feeAmount: { type: ['string', 'null'] },
            feeStatus: { type: 'string' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        id: settlements.id,
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        externalId: settlements.externalId,
        marketTitle: markets.title,
        outcomeName: instruments.outcomeName,
        settledAt: settlements.settledAt,
        quantity: settlements.quantity,
        payoutAmount: settlements.payoutAmount,
        assetCode: settlements.assetCode,
        feeAmount: settlements.feeAmount,
        feeStatus: settlements.feeStatus,
      }).from(settlements)
        .innerJoin(providerAccounts, eq(settlements.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .innerJoin(instruments, eq(settlements.instrumentId, instruments.id))
        .innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(and(eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!)))
        .orderBy(desc(settlements.settledAt), desc(settlements.id))
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: PageQuery }>('/portfolios/:portfolioId/cash-balances', {
      schema: {
        ...authSchema,
        tags: ['portfolio data'],
        summary: 'List the latest available cash balance per account and asset',
        params: portfolioParamsSchema,
        querystring: paginationQuerySchema,
        response: {
          200: paginatedSchema({
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            label: { type: 'string' },
            balance: { type: 'string' },
            assetCode: { type: 'string' },
            observedAt: { type: 'string', format: 'date-time' },
            retrievedAt: { type: 'string', format: 'date-time' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.selectDistinctOn(
        [cashBalanceSnapshots.providerAccountId, cashBalanceSnapshots.assetCode],
        {
          providerAccountId: providerAccounts.id,
          providerCode: providerAccounts.providerCode,
          label: providerAccounts.label,
          balance: cashBalanceSnapshots.balance,
          assetCode: cashBalanceSnapshots.assetCode,
          observedAt: cashBalanceSnapshots.observedAt,
          retrievedAt: cashBalanceSnapshots.ingestedAt,
        },
      ).from(cashBalanceSnapshots)
        .innerJoin(providerAccounts, eq(cashBalanceSnapshots.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .innerJoin(sourceRecords, eq(cashBalanceSnapshots.sourceRecordId, sourceRecords.id))
        .where(and(eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!), eq(cashBalanceSnapshots.isCurrent, true)))
        .orderBy(cashBalanceSnapshots.providerAccountId, cashBalanceSnapshots.assetCode)
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: PageQuery }>('/portfolios/:portfolioId/sources', {
      schema: {
        ...authSchema,
        tags: ['portfolios'],
        summary: 'List connected data sources without exposing provider account identifiers',
        params: portfolioParamsSchema,
        querystring: paginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerCode: { type: 'string' },
            label: { type: 'string' },
            kind: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' },
            disabledAt: { type: ['string', 'null'], format: 'date-time' },
            disconnectedAt: { type: ['string', 'null'], format: 'date-time' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        id: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        label: providerAccounts.label,
        kind: providerAccounts.kind,
        createdAt: providerAccounts.createdAt,
        disabledAt: providerAccounts.disabledAt,
        disconnectedAt: providerAccounts.disconnectedAt,
      }).from(providerAccounts)
        .where(eq(providerAccounts.portfolioId, portfolio.id))
        .orderBy(providerAccounts.createdAt)
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: SourcePageQuery }>('/portfolios/:portfolioId/coverage', {
      schema: {
        ...authSchema,
        tags: ['data coverage'],
        summary: 'Show available, partial, and unsupported data by source',
        params: portfolioParamsSchema,
        querystring: sourcePaginationQuerySchema,
        response: {
          200: paginatedSchema({
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            sourceLabel: { type: 'string' },
            entityType: { type: 'string' },
            status: { type: 'string' },
            reasonCode: { type: ['string', 'null'] },
            observedRecordStart: { type: ['string', 'null'], format: 'date-time' },
            observedRecordEnd: { type: ['string', 'null'], format: 'date-time' },
            coverageStart: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'Earliest reported coverage bound; together with coverageEnd this is an envelope and does not prove continuous history.',
            },
            coverageEnd: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'Latest reported coverage bound; together with coverageStart this is an envelope and does not prove continuous history.',
            },
            sourceAsOf: { type: ['string', 'null'], format: 'date-time' },
            snapshotAsOf: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'As-of watermark of the latest complete position or cash snapshot published for this entity.',
            },
            lastAttemptAt: { type: ['string', 'null'], format: 'date-time' },
            lastAttemptStatus: { type: ['string', 'null'] },
            lastAttemptCoverageStatus: { type: ['string', 'null'] },
            lastAttemptReasonCode: { type: ['string', 'null'] },
            lastSuccessfulSyncAt: { type: ['string', 'null'], format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        sourceLabel: providerAccounts.label,
        entityType: dataCoverage.entityType,
        status: dataCoverage.status,
        reasonCode: dataCoverage.reasonCode,
        observedRecordStart: dataCoverage.observedRecordStart,
        observedRecordEnd: dataCoverage.observedRecordEnd,
        coverageStart: dataCoverage.coverageStart,
        coverageEnd: dataCoverage.coverageEnd,
        sourceAsOf: dataCoverage.sourceAsOf,
        snapshotAsOf: dataCoverage.snapshotAsOf,
        lastAttemptAt: dataCoverage.lastAttemptAt,
        lastAttemptStatus: dataCoverage.lastAttemptStatus,
        lastAttemptCoverageStatus: dataCoverage.lastAttemptCoverageStatus,
        lastAttemptReasonCode: dataCoverage.lastAttemptReasonCode,
        lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
        updatedAt: dataCoverage.updatedAt,
      }).from(dataCoverage)
        .innerJoin(providerAccounts, eq(dataCoverage.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .where(and(
          eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!),
          request.query.providerAccountId ? eq(providerAccounts.id, request.query.providerAccountId) : undefined,
        ))
        .orderBy(providerAccounts.providerCode, dataCoverage.entityType)
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    privateApi.get<{ Params: PortfolioParams } & { Querystring: PageQuery }>('/portfolios/:portfolioId/sync-runs', {
      schema: {
        ...authSchema,
        tags: ['synchronization'],
        summary: 'List recent synchronization runs for a portfolio',
        params: portfolioParamsSchema,
        querystring: paginationQuerySchema,
        response: {
          200: paginatedSchema({
            id: uuidSchema,
            providerAccountId: uuidSchema,
            providerCode: { type: 'string' },
            syncName: { type: 'string' },
            status: { type: 'string' },
            startedAt: { type: 'string', format: 'date-time' },
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
            pagesRead: { type: 'integer' },
            recordsSeen: { type: 'integer' },
            recordsRejected: { type: 'integer' },
            rowsReceived: { type: 'integer' },
            sourceRowsRetained: { type: 'integer' },
            invalidRecords: { type: 'integer' },
            recordsPersisted: { type: 'integer' },
            exactDuplicates: { type: 'integer' },
            unresolvedRecords: { type: 'integer' },
            overlapCandidates: { type: 'integer' },
            excludedRecords: { type: 'integer' },
            cursorAtStart: { type: ['string', 'null'] },
            cursorAtEnd: { type: ['string', 'null'] },
            checkpointAtStart: { type: ['string', 'null'] },
            checkpointAtEnd: { type: ['string', 'null'] },
            positionSnapshotComplete: { type: 'boolean' },
            cashBalanceSnapshotComplete: { type: 'boolean' },
            errorCode: { type: ['string', 'null'] },
          }),
          404: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const portfolio = await getOwnedPortfolio(options.database, request.params.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const { limit, offset } = request.query
      const items = await options.database.select({
        id: syncRuns.id,
        providerAccountId: providerAccounts.id,
        providerCode: providerAccounts.providerCode,
        syncName: syncRuns.syncName,
        status: syncRuns.status,
        startedAt: syncRuns.startedAt,
        finishedAt: syncRuns.finishedAt,
        pagesRead: syncRuns.pagesRead,
        recordsSeen: syncRuns.recordsSeen,
        recordsRejected: syncRuns.recordsRejected,
        rowsReceived: syncRuns.rowsReceived,
        sourceRowsRetained: syncRuns.sourceRowsRetained,
        invalidRecords: syncRuns.invalidRecords,
        recordsPersisted: syncRuns.recordsPersisted,
        exactDuplicates: syncRuns.exactDuplicates,
        unresolvedRecords: syncRuns.unresolvedRecords,
        overlapCandidates: syncRuns.overlapCandidates,
        excludedRecords: syncRuns.excludedRecords,
        cursorAtStart: syncRuns.cursorAtStart,
        cursorAtEnd: syncRuns.cursorAtEnd,
        checkpointAtStart: syncRuns.checkpointAtStart,
        checkpointAtEnd: syncRuns.checkpointAtEnd,
        positionSnapshotComplete: syncRuns.positionSnapshotComplete,
        cashBalanceSnapshotComplete: syncRuns.cashBalanceSnapshotComplete,
        errorCode: syncRuns.errorCode,
      }).from(syncRuns)
        .innerJoin(providerAccounts, eq(syncRuns.providerAccountId, providerAccounts.id))
        .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
        .where(and(eq(portfolios.id, portfolio.id), eq(portfolios.ownerId, request.principalId!)))
        .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
        .limit(limit)
        .offset(offset)
      return { items, pagination: pagination(limit, offset, items.length) }
    })

    // Each account's synchronization state from its stream checkpoints (the authoritative latest outcome of every
    // stream, with its resume point), the live account lease and the background tracker's enrollment. One request,
    // bounded queries, no history scan.
    privateApi.get<{ Params: PortfolioParams }>('/portfolios/:portfolioId/account-sync', async (request, reply) => {
      const params = z.object({ portfolioId: z.uuid() }).safeParse(request.params)
      if (!params.success) return reply.code(422).send(errorBody(request.id, 'invalid_portfolio_id', 'Invalid portfolio.'))
      const portfolio = await getOwnedPortfolio(options.database, params.data.portfolioId, request.principalId!)
      if (!portfolio) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      const accounts = await options.database.select({ id: providerAccounts.id, providerCode: providerAccounts.providerCode, kind: providerAccounts.kind,
        disabledAt: providerAccounts.disabledAt }).from(providerAccounts)
        .where(and(eq(providerAccounts.portfolioId, portfolio.id), inArray(providerAccounts.kind, ['public_wallet', 'authenticated_account'])))
        .orderBy(asc(providerAccounts.id)).limit(200)
      const ids = accounts.map((a) => a.id)
      const [checkpoints, tracked, stored, coverage] = ids.length ? await Promise.all([
        options.database.select({ account: syncCheckpoints.providerAccountId, syncName: syncCheckpoints.syncName, status: syncCheckpoints.status,
          cursor: syncCheckpoints.cursor, lastCompletedAt: syncCheckpoints.lastCompletedAt, lastErrorCode: syncCheckpoints.lastErrorCode,
          leaseToken: syncCheckpoints.leaseToken, leaseExpiresAt: syncCheckpoints.leaseExpiresAt })
          .from(syncCheckpoints).where(inArray(syncCheckpoints.providerAccountId, ids)).limit(4000),
        options.database.select({ account: accountTracking.accountId, nextAttemptAt: accountTracking.nextAttemptAt, failures: accountTracking.failures })
          .from(accountTracking).where(inArray(accountTracking.accountId, ids)),
        options.database.select({ account: sourceRecords.providerAccountId, records: sql<number>`count(*)::int` })
          .from(sourceRecords).where(inArray(sourceRecords.providerAccountId, ids)).groupBy(sourceRecords.providerAccountId),
        options.database.select({ account: dataCoverage.providerAccountId, entity: dataCoverage.entityType, status: dataCoverage.status, reasonCode: dataCoverage.reasonCode })
          .from(dataCoverage).where(and(inArray(dataCoverage.providerAccountId, ids), inArray(dataCoverage.entityType, ['fills', 'positions']))),
      ]) : [[], [], [], []]
      const now = new Date()
      return { asOf: now.toISOString(), items: accounts.map((account) => {
        let streams: { name: string; kind: 'current' | 'history' }[] | null = null
        try {
          streams = registry.get(account.providerCode).capabilities.streams.map((stream) => ({ name: stream.name,
            kind: stream.current === true || stream.snapshotSemantics.positions !== undefined || stream.snapshotSemantics.cash_balances !== undefined ? 'current' as const : 'history' as const }))
        } catch { /* adapter not available here: report the stored checkpoints only */ }
        const own = checkpoints.filter((row) => row.account === account.id)
        const scopes = tracked.filter((row) => row.account === account.id)
        const next = scopes.map((row) => row.nextAttemptAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null
        return { accountId: account.id, providerCode: account.providerCode, paused: account.disabledAt !== null,
          recordsStored: stored.find((row) => row.account === account.id)?.records ?? 0,
          ...accountSyncStatus({ now, lock: own.find((row) => row.syncName === 'portfolio-history'), checkpoints: own, streams,
            fills: coverage.find((row) => row.account === account.id && row.entity === 'fills'),
            positions: coverage.find((row) => row.account === account.id && row.entity === 'positions'),
            continuation: { enrolled: scopes.length > 0 && account.disabledAt === null, workerRunning: trackingRuntime.running && trackingRuntime.accountIds.includes(account.id),
              nextAttemptAt: next, failures: Math.max(0, ...scopes.map((row) => row.failures)) } }) }
      }) }
    })

    privateApi.post<{ Params: AccountParams; Querystring: { scope?: 'all' | 'current' | 'history'; source?: 'native' | 'predexon' } }>('/provider-accounts/:accountId/sync', {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        ...authSchema,
        tags: ['synchronization'],
        summary: 'Run a bounded read-only synchronization for an owned provider account',
        params: accountParamsSchema,
        querystring: { type: 'object', properties: { scope: { type: 'string', enum: ['all', 'current', 'history'] }, source: { type: 'string', enum: ['native', 'predexon'] } } },
        response: {
          200: {
            type: 'object',
            required: ['providerAccountId', 'status', 'streams', 'startedAt', 'finishedAt'],
            properties: {
              providerAccountId: uuidSchema,
              status: { type: 'string', enum: ['complete', 'partial', 'failed'] },
              streams: {
                type: 'array', items: {
                  type: 'object',
                  required: ['streamName', 'status', 'pagesRead', 'recordsSeen', 'rowsReceived', 'sourceRowsRetained', 'invalidRecords', 'recordsPersisted', 'exactDuplicates', 'unresolvedRecords', 'overlapCandidates', 'excludedRecords', 'errorCode', 'runId'],
                  properties: {
                    streamName: { type: 'string' },
                    status: { type: 'string', enum: ['complete', 'partial', 'failed'] },
                    pagesRead: { type: 'integer' },
                    recordsSeen: { type: 'integer' },
                    rowsReceived: { type: 'integer' },
                    sourceRowsRetained: { type: 'integer' },
                    invalidRecords: { type: 'integer' },
                    recordsPersisted: { type: 'integer' },
                    exactDuplicates: { type: 'integer' },
                    unresolvedRecords: { type: 'integer' },
                    overlapCandidates: { type: 'integer' },
                    excludedRecords: { type: 'integer' },
                    errorCode: { type: ['string', 'null'] },
                    runId: uuidSchema,
                  },
                },
              },
              startedAt: { type: 'string', format: 'date-time' },
              finishedAt: { type: 'string', format: 'date-time' },
            },
          },
          404: errorResponseSchema,
          409: errorResponseSchema,
          422: errorResponseSchema,
          502: errorResponseSchema,
        },
      },
    }, async (request, reply) => {
      const account = await getOwnedProviderAccount(options.database, request.params.accountId, request.principalId!)
      if (!account) return reply.code(404).send(errorBody(request.id, 'not_found', 'The requested resource was not found.'))
      // Ongoing acquisition follows the same policy as new acquisition; stored records stay readable either way.
      if (account.kind === 'public_wallet' && refuseUnaccepted(account.providerCode, request, reply)) return reply
      try {
        const viaPredexon = request.query.source === 'predexon'
        if (viaPredexon && (account.providerCode !== 'polymarket' || account.kind !== 'public_wallet' || !predexonIngestion
          || request.query.scope === 'history')) return reply.code(422).send(errorBody(request.id, 'provider_live_disabled', 'Predexon inventory synchronization is disabled for this scope.'))
        if ((account.providerCode === 'polymarket' && !viaPredexon && !liveAllowed && !options.registry)
          || (account.providerCode === 'kalshi' && account.id !== kalshiLive?.accountId && !kalshiLive?.connection
            && !(options.registry && options.config.nodeEnv === 'test'))) {
          return reply.code(422).send(errorBody(request.id, 'provider_live_disabled', 'Live account synchronization is disabled.'))
        }
        // An interactive read must answer before the server's 10 s connection timeout: it stops at its checkpoints
        // and reports partial; the next run (or background tracking) continues from there.
        const result = viaPredexon ? await predexonIngestion!.syncProviderAccount(account.id, request.query.scope)
          : await ingestion.syncProviderAccount(account.id, request.query.scope, { budgetMs: INTERACTIVE_SYNC_BUDGET_MS })
        if (result.status === 'failed') {
          const errors = new Set(result.streams.map((stream) => stream.errorCode))
          const kalshiSetupError = account.providerCode === 'kalshi' && ['kalshi_read_scope_unverified', 'kalshi_account_scope_unverified',
            'kalshi_account_binding_mismatch', 'kalshi_credential_unavailable', 'kalshi_credential_source_mismatch'].find((code) => errors.has(code))
          if (kalshiSetupError) return reply.code(422).send(errorBody(request.id, kalshiSetupError, 'Reconnect this Kalshi account with a read-only API key.'))
          return reply.code(502).send(errorBody(request.id, 'sync_failed', 'All synchronization streams failed.'))
        }
        // A read cut by its own budget continues in the background shortly, rather than at the next regular interval.
        if (!viaPredexon && result.streams.some((stream) => stream.errorCode !== null && CONTINUABLE_ERRORS.has(stream.errorCode))) {
          await options.database.update(accountTracking).set({ nextAttemptAt: new Date(Date.now() + CONTINUATION_DELAY_MS) })
            .where(and(eq(accountTracking.accountId, account.id), isNull(accountTracking.leaseToken), gt(accountTracking.nextAttemptAt, new Date(Date.now() + CONTINUATION_DELAY_MS))))
            .catch(() => undefined)
        }
        return reply.code(200).send(result)
      } catch (error) {
        if (error instanceof SyncAlreadyRunningError) {
          return reply.code(409).send(errorBody(request.id, error.code, 'A synchronization is already running for this account.'))
        }
        if (error instanceof ProviderAdapterError) {
          return reply.code(422).send(errorBody(request.id, error.code, 'This provider account cannot be synchronized by an available adapter.'))
        }
        if (error instanceof IngestionError) {
          if (error.code === 'provider_account_disabled') {
            return reply.code(409).send(errorBody(request.id, error.code, 'The provider account is disabled.'))
          }
          return reply.code(409).send(errorBody(request.id, error.code, 'The synchronization could not be started.'))
        }
        throw error
      }
    })
  }, { prefix: '/v1' })

  return app
}

async function getOwnedPortfolio(database: Database, portfolioId: string, ownerId: string) {
  const [portfolio] = await database.select({ id: portfolios.id, name: portfolios.name, archivedAt: portfolios.archivedAt, isPaper: sql<boolean>`${portfolios.paper} is not null`, isDemo: sql<boolean>`${portfolios.demo} is not null` })
    .from(portfolios)
    .where(and(eq(portfolios.id, portfolioId), eq(portfolios.ownerId, ownerId), eq(portfolios.simulationOnly, false)))
    .limit(1)
  return portfolio
}

async function getOwnedProviderAccount(database: Database, accountId: string, ownerId: string) {
  const [account] = await database.select({ id: providerAccounts.id, providerCode: providerAccounts.providerCode, kind: providerAccounts.kind })
    .from(providerAccounts)
    .innerJoin(portfolios, eq(providerAccounts.portfolioId, portfolios.id))
    .where(and(
      eq(providerAccounts.id, accountId),
      eq(portfolios.ownerId, ownerId), isNull(portfolios.archivedAt),
    ))
    .limit(1)
  return account
}
