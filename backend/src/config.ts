import 'dotenv/config'
import { X509Certificate } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { AggregatedVenue, MarketSource } from './providers/prediction/client.js'
import { providerCredential } from './providers/credentials.js'
import type { CoinGeckoAccess } from './fx/coingecko.js'
import { z } from 'zod'

const databaseEnvironmentSchema = z.object({
  DATABASE_URL: z.string().url(),
  DB_SSL: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
})

const serverEnvironmentSchema = z.object({
  KALSHI_PUBLIC_DATA_AUTHORIZED: z.enum(['YES', 'NO']).default('NO'),
  KALSHI_ACCOUNT_DATA_AUTHORIZED: z.enum(['YES', 'NO']).default('NO'),
  KALSHI_ENVIRONMENT: z.enum(['demo', 'production']).default('demo'),
  POLYMARKET_POLYGON_RPC_AUTHORIZED: z.enum(['YES', 'NO']).default('NO'),
  POLYMARKET_LIVE_DATA_AUTHORIZED: z.enum(['YES', 'NO']).default('NO'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  AUTH_MODE: z.enum(['development', 'external', 'public_demo']).default('development'),
  // public_demo: an unauthenticated, read-only hosted demo. Every visitor reads one pre-provisioned owner's Sample.
  // The public Sample is valued at its authorized capture (one stable cutoff for every view); NO restores request time.
  PUBLIC_DEMO_CAPTURED_VALUATION: z.enum(['YES', 'NO']).default('YES'),
  PUBLIC_DEMO_PRINCIPAL_ID: z.uuid().optional(),
  DEPLOYMENT_PROFILE: z.enum(['local', 'hosted_demo', 'production']).default('local'),
  DEV_AUTH_TOKEN: z.string().optional(),
  DEV_PRINCIPAL_ID: z.string().uuid().default('00000000-0000-4000-8000-000000000001'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  // Requests per client per minute. Production keeps 100; local development defaults to 600 (one reader's pages fan out).
  REQUESTS_PER_MINUTE: z.coerce.number().int().min(10).max(10_000).optional(),
  WEB_DIST_PATH: z.string().refine(isAbsolute, 'WEB_DIST_PATH must be absolute').optional(),
})

export interface DatabaseConfig {
  url: string
  ssl: boolean
  sslCa?: string
}

export interface KalshiConfig {
  environment: 'demo' | 'production'
  publicAuthorized: boolean
  accountAuthorized: boolean
  binding?: { accountId: string; portfolioId: string; keyId: string; keyFile: string }
  /** Owners may connect their own read-only API keys (sealed with `credentialKey`). */
  connection?: { credentialKey: Buffer }
}

export interface ServerConfig extends DatabaseConfig {
  webDistPath?: string
  kalshi?: KalshiConfig
  tracking?: { accountIds: string[]; marketIntervalMs: number; accountIntervalMs: number; retentionDays: number }
  demoDataset?: { path: string; cacheMs: number; allowFixture: boolean }
  polymarketLiveEnabled?: boolean
  polymarketPolygonRpc?: URL
  ecbReferenceAuthorized?: boolean
  historicalReplayMaxDays?: number
  krakenFxAuthorized?: boolean
  jupiterForecastKey?: string
  /** General Jupiter Prediction markets (Polymarket- and Kalshi-intermediated). Forecast keeps its own gate. */
  jupiterPredictionKey?: string
  jupiterExecutionFeedAuthorized?: boolean
  /** Finalized Helius transaction ingestion for the Jupiter Prediction program and registered Solana scopes. */
  solanaIngestion?: { heliusKey: string; stream: boolean }
  coingeckoUnderlyingKey?: string
  heliusForecastKey?: string
  manifoldEvaluationAuthorized?: boolean
  hyperliquidEvaluationAuthorized?: boolean
  hyperliquidAccountsAuthorized?: boolean
  /** Local development only: public-wallet venues offered for acquisition evaluation before their acceptance has
   *  passed (`ACCOUNT_ACQUISITION_EVALUATION=polymarket,hyperliquid`). Never offered to ordinary users. */
  accountAcquisitionEvaluation?: ('polymarket' | 'hyperliquid' | 'jupiter')[]
  marketAcquisition?: Partial<Record<MarketSource, { key: string; venues: AggregatedVenue[]; walletAuthorized: boolean }>>
  coingeckoForecastKey?: string
  coingeckoHyperliquidKey?: string
  dflowMetadata?: { storage: boolean; walletInventory: boolean; heliusKey?: string }
  coingeckoPusdKey?: CoinGeckoAccess
  coingeckoJupUsdKey?: CoinGeckoAccess
  /** Public CoinGecko asset search and price history for portfolio benchmarks (shared, not owner data). */
  coingeckoBenchmarkKey?: CoinGeckoAccess
  fxReferenceRetentionDays?: number
  polymarketResolutionRpcAuthorized?: boolean
  polymarketStreamAuthorized?: boolean
  nodeEnv: 'development' | 'test' | 'production'
  host: string
  port: number
  authMode: 'development' | 'external' | 'public_demo'
  /** The owner every public-demo visitor reads as (read-only). */
  publicDemoPrincipalId?: string
  publicDemoCapturedValuation?: boolean
  deploymentProfile?: 'local' | 'hosted_demo' | 'production'
  externalAuth?: { issuer: string; audience: string; publicKeyFile: string }
  devAuthToken?: string
  devPrincipalId: string
  corsOrigins: string[]
  requestsPerMinute?: number
}

export function loadDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  const parsed = databaseEnvironmentSchema.parse(env)
  const url = new URL(parsed.DATABASE_URL)
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('DATABASE_URL must use PostgreSQL')
  // pg merges connection-string parameters after the explicit TLS object.
  if (parsed.DB_SSL && [...url.searchParams.keys()].some((key) => /^ssl|^uselibpqcompat$/i.test(key))) {
    throw new Error('Use DB_SSL and trusted CA configuration without TLS overrides in DATABASE_URL')
  }
  const sslCa = env.DB_SSL_CA_PEM
  if (sslCa !== undefined) {
    if (!parsed.DB_SSL) throw new Error('DB_SSL_CA_PEM requires DB_SSL=true')
    try {
      if (!new X509Certificate(sslCa).ca) throw new Error('Not a CA certificate')
    } catch {
      throw new Error('DB_SSL_CA_PEM must contain a trusted CA certificate in PEM format')
    }
  }
  return { url: parsed.DATABASE_URL, ssl: parsed.DB_SSL, ...(sslCa === undefined ? {} : { sslCa }) }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const database = loadDatabaseConfig(env)
  const parsed = serverEnvironmentSchema.parse(env)

  if (parsed.NODE_ENV === 'production' && parsed.AUTH_MODE === 'development') throw new Error('Development authentication is disabled in production')
  const hosted = parsed.DEPLOYMENT_PROFILE !== 'local'
  if (hosted !== (parsed.NODE_ENV === 'production') || hosted !== (parsed.AUTH_MODE !== 'development')) {
    throw new Error('Hosted deployment requires production runtime and external authentication')
  }
  const publicDemo = parsed.AUTH_MODE === 'public_demo'
  if (publicDemo && (parsed.DEPLOYMENT_PROFILE !== 'hosted_demo' || !parsed.PUBLIC_DEMO_PRINCIPAL_ID)) {
    throw new Error('The public read-only demo requires DEPLOYMENT_PROFILE=hosted_demo and PUBLIC_DEMO_PRINCIPAL_ID')
  }
  if (hosted && parsed.DEV_AUTH_TOKEN !== undefined) throw new Error('Remove development credentials from hosted deployment')
  if (!hosted && (parsed.DEV_AUTH_TOKEN === undefined || Buffer.byteLength(parsed.DEV_AUTH_TOKEN, 'utf8') < 32)) {
    throw new Error('DEV_AUTH_TOKEN must contain at least 32 bytes')
  }
  const externalAuth = hosted && !publicDemo ? z.object({
    EXTERNAL_AUTH_ISSUER: z.url({ protocol: /^https$/ }).max(512),
    EXTERNAL_AUTH_AUDIENCE: z.string().min(1).max(200),
    EXTERNAL_AUTH_PUBLIC_KEY_FILE: z.string().refine(isAbsolute),
  }).parse(env) : null
  if (parsed.NODE_ENV === 'production' && !database.ssl) {
    throw new Error('DB_SSL=true is required in production')
  }
  if (parsed.NODE_ENV === 'production' && env.CORS_ORIGINS === undefined) {
    throw new Error('CORS_ORIGINS must be configured in production')
  }

  const corsOrigins = parsed.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
  if (corsOrigins.includes('*')) throw new Error('Wildcard CORS is not allowed')
  if (parsed.NODE_ENV === 'production' && corsOrigins.length === 0) {
    throw new Error('CORS_ORIGINS must be configured in production')
  }

  const localDevelopment = parsed.NODE_ENV === 'development' && ['127.0.0.1', '::1'].includes(parsed.HOST)
  if (!hosted && !['127.0.0.1', '::1', 'localhost'].includes(parsed.HOST)) throw new Error('Development authentication requires a loopback host')
  const allows = (local: string, deployment: string) => (localDevelopment && env[local] === 'YES') || (hosted && env[deployment] === 'YES')
  const hostedWorker = hosted && env.HOSTED_MARKET_TRACKING_AUTHORIZED === 'YES'
  const hostedJupiter = hosted && env.HOSTED_JUPITER_POLYMARKET_AUTHORIZED === 'YES'
    && env.HOSTED_JUPITER_KALSHI_AUTHORIZED === 'YES'
  const hostedSample = parsed.DEPLOYMENT_PROFILE === 'hosted_demo' && env.HOSTED_SAMPLE_DATA_AUTHORIZED === 'YES'
  if (hostedSample && !env.DEMO_DATASET_PATH?.startsWith('/')) throw new Error('Authorized hosted Sample requires an absolute dataset path')
  const kalshi: KalshiConfig = {
    environment: parsed.KALSHI_ENVIRONMENT,
    publicAuthorized: allows('KALSHI_PUBLIC_DATA_AUTHORIZED', 'HOSTED_KALSHI_MARKET_DATA_AUTHORIZED'),
    accountAuthorized: localDevelopment && parsed.KALSHI_ACCOUNT_DATA_AUTHORIZED === 'YES',
  }
  if (hosted && kalshi.publicAuthorized && kalshi.environment !== 'production') throw new Error('Hosted Kalshi catalog requires KALSHI_ENVIRONMENT=production')
  // Owner-connected read-only keys need the server's credential key (32 bytes, base64), kept outside the database.
  if (kalshi.publicAuthorized && (localDevelopment || hosted && env.HOSTED_KALSHI_ACCOUNT_CONNECTION_AUTHORIZED === 'YES') && env.CREDENTIAL_ENCRYPTION_KEY) {
    const credentialKey = Buffer.from(env.CREDENTIAL_ENCRYPTION_KEY, 'base64')
    if (credentialKey.length !== 32) throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 bytes, base64-encoded')
    kalshi.connection = { credentialKey }
  }
  if (kalshi.accountAuthorized) {
    if (!kalshi.publicAuthorized) throw new Error('Kalshi account ingestion requires separate public catalog authorization')
    kalshi.binding = z.object({
      accountId: z.uuid(), portfolioId: z.uuid(), keyId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      keyFile: z.string().startsWith('/'),
    }).parse({ accountId: env.KALSHI_PROVIDER_ACCOUNT_ID, portfolioId: env.KALSHI_PORTFOLIO_ID,
      keyId: env.KALSHI_KEY_ID, keyFile: env.KALSHI_PRIVATE_KEY_FILE })
  }
  let polymarketPolygonRpc: URL | undefined
  const polymarketLive = allows('POLYMARKET_LIVE_DATA_AUTHORIZED', 'HOSTED_POLYMARKET_MARKET_DATA_AUTHORIZED')
    || parsed.NODE_ENV === 'development' && parsed.HOST === 'localhost' && parsed.POLYMARKET_LIVE_DATA_AUTHORIZED === 'YES'
  if (polymarketLive && allows('POLYMARKET_POLYGON_RPC_AUTHORIZED', 'HOSTED_POLYGON_RPC_AUTHORIZED')) {
    try {
      polymarketPolygonRpc = new URL(env.POLYMARKET_POLYGON_RPC_URL ?? '')
      if (polymarketPolygonRpc.protocol !== 'https:' || polymarketPolygonRpc.username || polymarketPolygonRpc.password
        || polymarketPolygonRpc.hash) throw new Error('invalid endpoint')
    } catch { throw new Error('Configure a valid HTTPS Polygon RPC endpoint for authorized Polymarket balance reads') }
  }
  const jupiterForecast = localDevelopment && env.JUPITER_FORECAST_DATA_AUTHORIZED === 'YES'
  const jupiterKey = z.string().min(1).max(256).safeParse(providerCredential('jupiter', env)).data
  const heliusKey = z.string().min(1).max(256).safeParse(providerCredential('helius', env)).data
  if (jupiterForecast && (!jupiterKey || !heliusKey)) throw new Error('Configure JUPITER_API_KEY and HELIUS_API_KEY for approved Forecast access')
  const cgProKey = providerCredential('coingecko', env)
  const hyperliquid = allows('HYPERLIQUID_OUTCOMES_EVALUATION_AUTHORIZED', 'HOSTED_HYPERLIQUID_MARKET_DATA_AUTHORIZED')
  const marketAcquisition: NonNullable<ServerConfig['marketAcquisition']> = {}
  if (localDevelopment || hosted) {
    for (const source of ['predexon', 'prediction'] as const) {
      const prefix = source.toUpperCase()
      const venues = (['polymarket', 'kalshi'] as const).filter((venue) => allows(prefix + '_' + venue.toUpperCase() + '_MARKET_EVALUATION_AUTHORIZED', 'HOSTED_' + prefix + '_' + venue.toUpperCase() + '_MARKET_DATA_AUTHORIZED'))
      const walletAuthorized = localDevelopment && env[prefix + '_POLYMARKET_WALLET_EVALUATION_AUTHORIZED'] === 'YES'
      if (!venues.length && !walletAuthorized) continue
      const key = providerCredential(source, env)
      if (!key) throw new Error('Configure the approved ' + source + ' API credential')
      marketAcquisition[source] = { key, venues, walletAuthorized }
    }
  }
  const authorizedCoinGecko = () => cgProKey ? { proKey: z.string().max(256).parse(cgProKey) }
    : z.string().min(1).max(256).parse(env.COINGECKO_DEMO_API_KEY)
  return {
    ...database,
    marketAcquisition,
    // Public, keyless account reads: on wherever Hyperliquid market data is; a hosted deployment authorizes them separately.
    hyperliquidAccountsAuthorized: hyperliquid && (localDevelopment || env.HOSTED_HYPERLIQUID_ACCOUNT_DATA_AUTHORIZED === 'YES'),
    accountAcquisitionEvaluation: localDevelopment ? (env.ACCOUNT_ACQUISITION_EVALUATION ?? '').split(',').map((v) => v.trim())
      .filter((v): v is 'polymarket' | 'hyperliquid' | 'jupiter' => ['polymarket', 'hyperliquid', 'jupiter'].includes(v)) : [],
    ...(polymarketPolygonRpc ? { polymarketPolygonRpc,
      polymarketResolutionRpcAuthorized: allows('POLYMARKET_CTF_RESOLUTION_AUTHORIZED', 'HOSTED_POLYMARKET_CTF_RESOLUTION_AUTHORIZED') } : {}),
    kalshi,
    ecbReferenceAuthorized: allows('ECB_FX_REFERENCE_AUTHORIZED', 'HOSTED_ECB_FX_AUTHORIZED'),
    ...((localDevelopment || hostedWorker) && env.FX_REFERENCE_RETENTION_DAYS ? { fxReferenceRetentionDays:
      z.coerce.number().int().min(1).max(366).parse(env.FX_REFERENCE_RETENTION_DAYS) } : {}),
    ...(allows('COINGECKO_PUSD_REFERENCE_AUTHORIZED', 'HOSTED_COINGECKO_PUSD_FX_AUTHORIZED') ? {
      coingeckoPusdKey: authorizedCoinGecko(),
    } : {}),
    ...(allows('COINGECKO_PUSD_REFERENCE_AUTHORIZED', 'HOSTED_COINGECKO_JUPUSD_FX_AUTHORIZED') ? {
      coingeckoJupUsdKey: authorizedCoinGecko(),
    } : {}),
    ...(allows('COINGECKO_BENCHMARK_AUTHORIZED', 'HOSTED_COINGECKO_BENCHMARK_AUTHORIZED') ? {
      coingeckoBenchmarkKey: authorizedCoinGecko(),
    } : {}),
    jupiterExecutionFeedAuthorized: hosted ? hostedJupiter && env.HOSTED_JUPITER_EXECUTION_FEED_AUTHORIZED === 'YES' : localDevelopment,
    historicalReplayMaxDays: z.coerce.number().int().min(1).max(365).parse(env.HISTORICAL_REPLAY_MAX_DAYS ?? '365'),
    ...(cgProKey && jupiterForecast && env.COINGECKO_FORECAST_CONTEXT_AUTHORIZED === 'YES' ? { coingeckoForecastKey: cgProKey } : {}),
    ...(cgProKey && hyperliquid && allows('COINGECKO_HYPERLIQUID_CONTEXT_AUTHORIZED', 'HOSTED_COINGECKO_HYPERLIQUID_CONTEXT_AUTHORIZED') ? { coingeckoHyperliquidKey: cgProKey } : {}),
    ...(jupiterForecast && jupiterKey && heliusKey ? { jupiterForecastKey: jupiterKey, heliusForecastKey: heliusKey } : {}),
    ...((hostedJupiter || localDevelopment && env.JUPITER_PREDICTION_DATA_AUTHORIZED === 'YES') ? { jupiterPredictionKey: z.string().min(1).max(256).parse(jupiterKey) } : {}),
    ...(localDevelopment && env.SOLANA_TRANSACTION_INGESTION_AUTHORIZED === 'YES' ? { solanaIngestion: {
      heliusKey: z.string().min(1).max(256).parse(heliusKey), stream: env.SOLANA_FINALIZED_STREAM_AUTHORIZED === 'YES' } } : {}),
    ...(localDevelopment && cgProKey && env.COINGECKO_UNDERLYING_CONTEXT_AUTHORIZED === 'YES' ? { coingeckoUnderlyingKey: cgProKey } : {}),
    ...(localDevelopment && env.DFLOW_KALSHI_METADATA_EVALUATION_AUTHORIZED === 'YES' ? { dflowMetadata: {
      storage: env.DFLOW_KALSHI_METADATA_STORAGE_AUTHORIZED === 'YES',
      walletInventory: env.DFLOW_SOLANA_WALLET_INVENTORY_AUTHORIZED === 'YES',
      ...(heliusKey ? { heliusKey } : {}),
    } } : {}),
    hyperliquidEvaluationAuthorized: hyperliquid,
    manifoldEvaluationAuthorized: allows('MANIFOLD_INTERNAL_EVALUATION_AUTHORIZED', 'HOSTED_MANIFOLD_MARKET_DATA_AUTHORIZED'),
    krakenFxAuthorized: allows('KRAKEN_USDC_REFERENCE_AUTHORIZED', 'HOSTED_KRAKEN_USDC_FX_AUTHORIZED'),
    polymarketStreamAuthorized: allows('POLYMARKET_MARKET_STREAM_AUTHORIZED', 'HOSTED_POLYMARKET_MARKET_STREAM_AUTHORIZED'),
    ...((hostedWorker || localDevelopment && env.CONTINUOUS_TRACKING_ENABLED === 'YES') ? { tracking: {
      accountIds: hosted ? [] : z.array(z.uuid()).max(20).parse((env.TRACKED_PROVIDER_ACCOUNT_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean)),
      retentionDays: z.coerce.number().int().min(1).max(366).parse(env.MARKET_TRACKING_RETENTION_DAYS),
      marketIntervalMs: z.coerce.number().int().min(60_000).max(3_600_000).parse(env.MARKET_TRACKING_INTERVAL_MS ?? '300000'),
      accountIntervalMs: z.coerce.number().int().min(300_000).max(3_600_000).parse(env.ACCOUNT_TRACKING_INTERVAL_MS ?? '900000'),
    } } : {}),
    ...((hostedSample || localDevelopment && env.DEMO_CAPTURE_AUTHORIZED === 'YES') && env.DEMO_DATASET_PATH?.startsWith('/') ? {
      demoDataset: { path: env.DEMO_DATASET_PATH, allowFixture: false,
        cacheMs: z.coerce.number().int().min(1000).max(3_600_000).parse(env.DEMO_DATASET_CACHE_MS ?? '60000') },
    } : {}),
    nodeEnv: parsed.NODE_ENV,
    polymarketLiveEnabled: polymarketLive,
    host: parsed.HOST,
    port: parsed.PORT,
    authMode: parsed.AUTH_MODE,
    ...(publicDemo ? { publicDemoPrincipalId: parsed.PUBLIC_DEMO_PRINCIPAL_ID!, publicDemoCapturedValuation: parsed.PUBLIC_DEMO_CAPTURED_VALUATION === 'YES' } : {}),
    deploymentProfile: parsed.DEPLOYMENT_PROFILE,
    ...(parsed.DEV_AUTH_TOKEN ? { devAuthToken: parsed.DEV_AUTH_TOKEN } : {}),
    ...(externalAuth ? { externalAuth: { issuer: externalAuth.EXTERNAL_AUTH_ISSUER, audience: externalAuth.EXTERNAL_AUTH_AUDIENCE,
      publicKeyFile: externalAuth.EXTERNAL_AUTH_PUBLIC_KEY_FILE } } : {}),
    devPrincipalId: parsed.DEV_PRINCIPAL_ID,
    corsOrigins,
    requestsPerMinute: parsed.REQUESTS_PER_MINUTE ?? (parsed.NODE_ENV === 'production' ? 100 : 600),
    ...(parsed.WEB_DIST_PATH ? { webDistPath: parsed.WEB_DIST_PATH } : {}),
  }
}
