import { BenchmarkData } from '../src/benchmarks/coingecko.js'
import { archivePusd, refreshPusd } from '../src/fx/coingecko.js'
import { polygonPusd } from '../src/providers/polymarket/collateral.js'
import { refreshUsdc } from '../src/fx/kraken.js'
import { loadFx, selectRate, storeReferences } from '../src/fx/reference.js'
import { refreshEcb } from '../src/fx/ecb.js'
import { sharedTrackingEvidence } from '../src/tracking/evidence.js'
import { nextTime, TrackingWorker } from '../src/tracking/worker.js'
import { initializeTrackedAccounts } from '../src/tracking/routes.js'
import { kalshiMarketChoice } from '../src/providers/kalshi/market-data.js'
import { kalshiCredentialSourceId } from '../src/providers/kalshi/live.js'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KalshiAdapter } from '../src/providers/kalshi/adapter.js'
import { KalshiClient } from '../src/providers/kalshi/client.js'
import { KalshiMarketDataService } from '../src/providers/kalshi/market-data.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { snapshotClock } from '../src/http/read-cache.js'
import { harness as readCacheHarness, json } from './read-cache-harness.js'
import { and, count, eq, sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { createDatabase, type Database } from '../src/db/client.js'
import { runMigrations } from '../src/db/migrate.js'
import {
  accountTracking, marketInstrumentMappings, marketResearch, marketLifecycleEvidence, marketTracking, sharedMarketObservations,
  activityFactOccurrences,
  cashMovements,
  reviewedBinaryRules,
  financialImportBatches,
  events,
  fills,
  instruments,
  markets,
  portfolios,
  portfolioAccountingDecisions,
  positionSnapshots,
  priceObservations,
  providerActivityFacts,
  providerAccounts,
  sourceRecordRevisions,
  sourceRecords,
  syncCheckpoints,
  syncRuns,
  users,
  dataCoverage,
  markets as marketTable,
  cashBalanceSnapshots,
  reviewedSettlementConstraints,
} from '../src/db/schema.js'
import { loadConfig } from '../src/config.js'
import { matchesDevelopmentBearer } from '../src/http/auth.js'
import { buildApp } from '../src/http/app.js'
import { IngestionService } from '../src/ingestion/sync.js'
import { IngestionError, SyncAlreadyRunningError } from '../src/ingestion/errors.js'
import { ProviderAdapterError, type ProviderAdapter, type ProviderPage } from '../src/providers/adapter.js'
import { MultiOutcomeFixtureAdapter } from '../src/providers/fixtures/multi-outcome-adapter.js'
import { MULTI_OUTCOME_ACCOUNT_ID, SNAPSHOT_ACCOUNT_ID } from '../src/providers/fixtures/data.js'
import { ProviderRegistry, providerRegistry } from '../src/providers/registry.js'
import { PolymarketAdapter } from '../src/providers/polymarket/adapter.js'
import { PolymarketHttpClient } from '../src/providers/polymarket/http.js'
import { PolymarketMarketDataService } from '../src/providers/polymarket/market-data.js'
import { assertSafeTestDatabaseUrl } from '../scripts/safety.js'
import type { CoverageEntity, EntityCoverageReport, NormalizedRecord, ProviderCapabilities } from '../src/domain/model.js'
import type { ServerConfig } from '../src/config.js'

const OPERATOR = 'operator-token-for-tests-0123456789abcdef'
const OWNER_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_OWNER_ID = '00000000-0000-4000-8000-000000000002'
const PORTFOLIO_ID = '00000000-0000-4000-8000-000000000101'
const OTHER_PORTFOLIO_ID = '00000000-0000-4000-8000-000000000102'
const MULTI_ACCOUNT_ROW_ID = '00000000-0000-4000-8000-000000000201'
const SNAPSHOT_ACCOUNT_ROW_ID = '00000000-0000-4000-8000-000000000202'
const OTHER_ACCOUNT_ROW_ID = '00000000-0000-4000-8000-000000000203'
const TOKEN = 'a-local-test-token-with-more-than-thirty-two-bytes'
const RUNNING_SYNC_NAME = 'portfolio-history'
const ALL_ENTITIES: CoverageEntity[] = [
  'markets', 'fills', 'activity', 'cash_movements', 'settlements', 'positions', 'cash_balances', 'prices',
]
const COMPLETE_COVERAGE = Object.fromEntries(ALL_ENTITIES.map((entity) => [entity, {
  status: 'complete',
  coverageStart: '2026-11-24T00:00:00Z',
  coverageEnd: '2026-11-24T00:00:00Z',
  sourceAsOf: '2026-11-24T00:00:00Z',
  reasonCode: null,
}])) as Record<CoverageEntity, EntityCoverageReport>

let pool: Pool
let database: Database
let openApps: Array<{ close: () => Promise<void> }> = []

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('TEST_DATABASE_URL is required for the backend test process')
  assertSafeTestDatabaseUrl(url)
  pool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 5_000 })
  await pool.query('DROP SCHEMA IF EXISTS scevia CASCADE')
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE')
  await pool.end()
  const created = createDatabase({ url, ssl: false }, process.env.SCEVIA_PGLITE_HARNESS === '1' ? 7 : 8)
  database = created.database
  pool = created.pool
  await runMigrations(database)
})

beforeEach(async () => {
  await pool.query(`TRUNCATE TABLE
    scevia.fx_references,
    scevia.users,
    scevia.portfolios,
    scevia.provider_accounts,
    scevia.events,
    scevia.markets,
    scevia.instruments,
    scevia.event_relationships,
    scevia.source_records,
    scevia.source_record_revisions,
    scevia.fills,
    scevia.cash_movements,
    scevia.provider_activity_facts,
    scevia.settlements,
    scevia.position_snapshots,
    scevia.cash_balance_snapshots,
    scevia.price_observations,
    scevia.sync_runs,
    scevia.sync_checkpoints,
    scevia.data_coverage
    RESTART IDENTITY CASCADE`)
  await seedOwnershipData()
})

afterEach(async () => {
  await Promise.all(openApps.map((app) => app.close()))
  openApps = []
})

afterAll(async () => {
  await pool.end()
})

describe('migrations and canonical persistence', () => {
  it('evaluates, freezes and compares an independently funded historical replay using the canonical ledger', async () => {
    const app = await createTestApp()
    const another = await buildApp({ database, config: { ...testConfig(), devPrincipalId: OTHER_OWNER_ID } })
    openApps.push(another)
    const headers = { authorization: `Bearer ${TOKEN}` }
    const request = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers, ...(payload ? { payload } : {}) })
    const collection = (await request('POST', '/v1/simulations')).json().collection.id
    const root = '/v1/simulations/' + collection + '/replays'
    const at = (day: number) => '2025-01-0' + day + 'T12:00:00.000Z'
    const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'replay-test-event', name: 'Replay fixture event' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: 'kalshi', externalId: 'REPLAY-TEST',
      eventId: event!.id, title: 'Replay fixture market', settlementAssetCode: 'USD' }).returning()
    const [yes] = await database.insert(instruments).values(['yes', 'no'].map((outcome) => ({ marketId: market!.id,
      externalId: 'REPLAY-TEST:' + outcome, outcomeName: outcome, outcomeType: outcome, settlementAssetCode: 'USD' }))).returning()
    await database.insert(marketLifecycleEvidence).values({ revision: 'replay-lifecycle', marketId: market!.id,
      lifecycle: 'open', retrievedAt: new Date(at(5)), tradingOpensAt: new Date(at(1)), tradingClosesAt: new Date(at(6)) })
    const marks = [['0.4', 2], ['0.3', 3], ['0.6', 4]] as const
    await database.insert(sharedMarketObservations).values(marks.map(([price, day]) => ({
      instrumentId: yes!.id, price, asset: 'USD', method: 'historical_close', source: 'fixture',
      revision: 'replay-mark-' + day, retrievedAt: new Date(at(5)), observedAt: new Date(at(day)), effectiveAt: new Date(at(day)),
    })))
    const configuration = {
      version: 1, from: at(1), through: at(5),
      buckets: [{ id: 'virtual', venue: 'kalshi', asset: 'USD', capital: '100' }],
      positions: [{ id: 'buy', bucket: 'virtual', instrumentId: yes!.id,
        entry: { at: at(2), execution: { mode: 'reference' }, size: { mode: 'quantity', value: '50' }, fee: { mode: 'fixed', amount: '1' } },
        exits: [{ at: at(4), quantity: '50', execution: { mode: 'reference' }, fee: { mode: 'fixed', amount: '1' } }] }],
    }
    const evaluated = await request('POST', root + '/evaluate?detail=full', configuration)
    expect(evaluated.statusCode, evaluated.body).toBe(200)
    const preview = evaluated.json()
    expect(preview.result).toMatchObject({ status: 'evaluated', funding: { status: 'funded', buckets: [{ closingCash: '108', minimumKnownCash: '79', minimumKnownCashAt: at(2),
      reporting: { currency: 'USD', capital: '100', closingCash: '108', minimumKnownCash: '79', knownAdditionalCapital: '0' } }] },
      summary: { starting: '100', ending: '108', investmentGain: '8', totalReturn: '0.08', twr: '0.08', maximumDrawdown: '-0.06',
        fees: { reportingValue: '2' } } })
    expect(preview.result.history.find((point: { asOf: string }) => point.asOf === at(2))).toMatchObject({
      completeValue: '99', cash: [{ value: '79' }], positions: [{ quantity: '50', value: '20' }],
    })
    const saved = await request('POST', root, { name: 'Original', previewToken: preview.previewToken })
    expect(saved.statusCode, saved.body).toBe(201)
    const id = saved.json().id
    expect((await another.inject({ method: 'GET', url: root + '/' + id, headers })).statusCode).toBe(404)
    const duplicate = await request('POST', root + '/' + id + '/duplicate', { name: 'Copy' })
    expect(duplicate.statusCode).toBe(201)
    expect((await request('POST', root + '/compare', { replayIds: [id, duplicate.json().id] })).json().compatible).toBe(true)
    const compact = (await request('GET', root + '/' + id)).json().result
    expect(compact.history[0]).not.toHaveProperty('cash')
    expect(compact).not.toHaveProperty('schedule')
    const snapshot = (await request('GET', root + '/' + id + '?at=' + encodeURIComponent(at(2)))).json().snapshot
    expect(snapshot).toMatchObject({ cash: [{ value: '79' }], positions: [{ quantity: '50', reference: { price: '0.4' } }] })
    const compactPoint = compact.history.find((point: { asOf: string }) => point.asOf === at(2))
    expect(compactPoint).toMatchObject({ completeValue: '99', referenceQuality: {
      valuationQuality: 'observed_references', oldestObservationAt: at(2), observedReferenceCount: 1,
    } })
    expect(snapshot).toMatchObject(compactPoint)
    const detailed = (await request('GET', root + '/' + id + '?detail=full')).json().result
    expect(detailed.history.find((point: { asOf: string }) => point.asOf === at(2))).toMatchObject(compactPoint)

    await database.update(sharedMarketObservations).set({ source: 'alternate-fixture', method: 'historical_sample',
      revision: 'replay-alternate-source' }).where(eq(sharedMarketObservations.revision, 'replay-mark-3'))
    const alternateConfiguration = { ...configuration, positions: [{ ...configuration.positions[0]!,
      entry: { ...configuration.positions[0]!.entry, at: at(3) } }] }
    const alternate = (await request('POST', root + '/evaluate', alternateConfiguration)).json()
    const alternateSaved = (await request('POST', root, { name: 'Other execution time', previewToken: alternate.previewToken })).json()
    const aligned = (await request('POST', root + '/compare', { replayIds: [id, alternateSaved.id] })).json()
    expect(aligned.compatible).toBe(true)
    expect(aligned.evidenceQualifications.marketSourcePoints).toBeGreaterThan(0)
    expect(aligned.items.map((item: { normalized: Array<{ asOf: string }> }) => item.normalized.map((point) => point.asOf)))
      .toEqual([aligned.grid, aligned.grid])
    expect(aligned.grid).not.toContain(at(3))
    expect(aligned.items[0].normalized[0]).toMatchObject({ referenceQuality: { marketPriceCoverage: 'not_required' } })
    await database.update(sharedMarketObservations).set({ price: '0.7', revision: 'replay-refreshed' })
      .where(eq(sharedMarketObservations.revision, 'replay-mark-4'))
    expect((await request('GET', root + '/' + id)).json().result.summary.ending).toBe('108')
    const refreshed = (await request('POST', root + '/evaluate', configuration)).json()
    expect(refreshed.result.summary.ending).toBe('113')
    const accepted = await request('PATCH', root + '/' + id, { revision: 1, previewToken: refreshed.previewToken })
    expect(accepted.json()).toMatchObject({ revision: 2, result: { summary: { ending: '113' } } })
    expect((await request('PATCH', root + '/' + id, { revision: 1, name: 'Stale' })).statusCode).toBe(409)
    const changed = (await request('POST', root + '/compare', { replayIds: [id, duplicate.json().id] })).json()
    expect(changed).toMatchObject({ compatible: false, dimensions: { sharedEvidence: false } })
    expect(changed.sharedEvidenceChanges.length).toBeGreaterThan(0)
    const originalClock = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(originalClock + 16 * 60 * 1000)
    try {
      expect((await request('PATCH', root + '/' + id, { revision: 2, previewToken: preview.previewToken })).statusCode).toBe(409)
    } finally { clock.mockRestore() }
    expect((await request('POST', root + '/evaluate', { ...configuration, mode: 'knowledge' })).json().result).toMatchObject({
      status: 'partial', summary: { ending: null, twr: null },
    })
    expect((await request('DELETE', root + '/' + id + '?revision=2')).statusCode).toBe(204)
    expect((await request('GET', root)).json().items).toHaveLength(2)
  })

  it('discovers an untracked V2 market and keeps mapped research leases and simulations owner scoped', async () => {
    const condition = '0x' + 'a'.repeat(64)
    const transport = vi.fn(async (input: URL | string) => {
      if (new URL(input).pathname.endsWith('/prices-history')) return Response.json({ data: [
        { timestamp: 1767139200, price: '0.35', resolution_seconds: 86400 },
        { timestamp: 1767312000, price: '0.4', resolution_seconds: 86400 },
      ] })
      if (new URL(input).pathname === '/books') return Response.json([
        { market: condition, asset_id: '333', timestamp: String(Date.now()), bids: [{ price: '0.44', size: '8' }], asks: [{ price: '0.46', size: '9' }] },
        { market: condition, asset_id: '444', timestamp: String(Date.now()), bids: [{ price: '0.54', size: '8' }], asks: [{ price: '0.56', size: '9' }] },
      ])
      if (new URL(input).pathname === '/midpoints') return Response.json({ 333: '0.45', 444: '0.55' })
      return Response.json([{ conditionId: condition, version: 'v2', negRisk: false, active: true,
        question: 'Untracked market', acceptingOrdersTimestamp: '2025-12-01T09:00:00Z',
        endDate: '2026-02-01T00:00:00Z', events: [{ id: 'native-event', title: 'Discovery event' }],
        clobTokenIds: ['333', '444'], positionIds: ['111', '222'], outcomes: ['Yes', 'No'] }])
    })
    const marketData = new PolymarketMarketDataService(new PolymarketHttpClient(transport as typeof fetch))
    const app = await buildApp({ database, marketData, config: testConfig() })
    const other = await buildApp({ database, marketData, config: { ...testConfig(), devPrincipalId: OTHER_OWNER_ID } })
    openApps.push(app, other)
    const headers = { authorization: `Bearer ${TOKEN}` }
    const register = (server: typeof app) => server.inject({ method: 'POST', url: '/v1/market-evidence', headers,
      payload: { provider: 'polymarket', market: condition, follow: true } })
    const first = await register(app)
    expect(first.json()).toMatchObject({ status: 'identified', quoteAvailability: 'observed' })
    const shared = first.json()
    const [window] = await database.select().from(marketLifecycleEvidence).where(eq(marketLifecycleEvidence.marketId, shared.marketId))
    expect(window).toMatchObject({ tradingOpensAt: new Date('2025-12-01T09:00:00Z'), tradingClosesAt: null,
      expectedResolutionAt: new Date('2026-02-01T00:00:00Z') })
    expect((await register(other)).json().marketId).toBe(shared.marketId)
    const reference = await app.inject({ method: 'GET', url: '/v1/market-references?instruments=' + shared.outcomes[0].id, headers })
    expect(reference.json().references[0]).toMatchObject({ asset: 'PUSD', availability: 'recent_reference' })
    expect((await app.inject({ method: 'GET', url: '/v1/market-references?instruments=' + shared.outcomes[0].id,
      headers: { ...headers, 'if-none-match': reference.headers.etag! } })).statusCode).toBe(304)
    const backfill = () => app.inject({ method: 'POST', url: '/v1/market-references/history', headers, payload: {
      instrumentId: shared.outcomes[0].id, from: '2026-01-01T00:00:00Z', through: '2026-01-04T00:00:00Z',
    } })
    expect((await backfill()).json()).toMatchObject({ cached: false, coverage: 'observations_only',
      openingReference: { observedAt: '2025-12-31T00:00:00.000Z', price: '0.350000000000000000' },
      observationRange: { earliestReturned: '2026-01-02T00:00:00.000Z', continuityEstablished: false },
      observations: [{ method: 'historical_sample', observedAt: '2026-01-02T00:00:00.000Z' }] })
    const requests = transport.mock.calls.length
    expect((await backfill()).json()).toMatchObject({ cached: true })
    expect(transport.mock.calls).toHaveLength(requests)
    expect(await database.select().from(marketResearch)).toHaveLength(2)
    expect(await database.select().from(marketInstrumentMappings)).toEqual(expect.arrayContaining([
      expect.objectContaining({ subscriptionToken: '333', asset: 'PUSD', generation: 'v2', instrumentId: shared.outcomes.find((row: { nativePosition: string }) => row.nativePosition === '111').id }),
    ]))
    expect((await app.inject({ method: 'DELETE', url: '/v1/market-evidence/' + shared.marketId + '/follow', headers })).statusCode).toBe(204)
    expect(await database.select().from(marketResearch)).toHaveLength(1)
    const collection = (await app.inject({ method: 'POST', url: '/v1/simulations', headers })).json().collection.id
    const root = '/v1/simulations/' + collection + '/scenarios'
    const source = { mode: 'scratch', asOf: new Date().toISOString(), asset: 'PUSD', catalog: [shared.outcomes[0].id],
      buckets: [{ id: 'virtual', venue: 'polymarket', account: 'virtual', cash: '50' }] }
    const preview = await app.inject({ method: 'POST', url: root + '/baseline', headers, payload: source })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().instruments[0].mark).not.toBeNull()
    const saved = await app.inject({ method: 'POST', url: root, headers,
      payload: { name: 'Independent', source, baselineToken: preview.json().baselineToken, input: {} } })
    expect(saved.statusCode, saved.body).toBe(201)
    expect((await other.inject({ method: 'GET', url: root + '/' + saved.json().id, headers })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/v1/portfolios', headers })).json().items.map((row: { id: string }) => row.id)).not.toContain(collection)
    await database.delete(portfolios).where(eq(portfolios.id, PORTFOLIO_ID))
    expect((await app.inject({ method: 'GET', url: root + '/' + saved.json().id, headers })).statusCode).toBe(200)
  })

  it('stores committed Kraken USDC/USD references and excludes the open candle', async () => {
    const time = Math.floor(Date.now() / 1000 / 3600) * 3600
    const candle = (at: number, rate: string) => [at, rate, rate, rate, rate, rate, '1', 4]
    await refreshUsdc(database, new AbortController().signal, async (input) => {
      expect(new URL(String(input)).searchParams.get('pair')).toBe('USDCUSD')
      return Response.json({ error: [], result: { USDCUSD: [candle(time - 3600, '0.997'), candle(time, '1.025')], last: time } })
    })
    const app = await createTestApp()
    const response = await app.inject({ method: 'GET', url: '/v1/fx/reference?base=USDC&currency=USD',
      headers: { authorization: `Bearer ${TOKEN}` } })
    expect(response.json()).toMatchObject({ rate: '0.997',
      legs: [{ source: 'kraken_usdc_usd_ohlc', observedAt: new Date(time * 1000).toISOString() }] })
  })

  it('loads annual FX using selected observations and exact financial cutoffs', async () => {
    await database.execute(sql`
      insert into scevia.fx_references (base, quote, rate, source, methodology, observed_at, retrieved_at, revision)
      select base, quote, rate, 'annual_fixture', methodology, clock, '2026-01-02'::timestamptz, base || quote || clock::text
      from (values ('USDC', 'USD', 0.99, 'stablecoin_market_reference'), ('EUR', 'USD', 1.25, 'fiat_reference'),
        ('GBP', 'MYR', 5.8, 'fiat_reference')) as pairs(base, quote, rate, methodology)
      cross join generate_series('2025-01-01'::timestamptz, '2026-01-01'::timestamptz, '1 hour') as clock
    `)
    const from = '2025-01-01T04:30:00.000Z'
    const through = '2026-01-01T00:00:00.000Z'
    const flow = '2025-07-04T12:30:00.000Z'
    const scope = { assets: ['USDC'], currency: 'EUR', cutoffs: [flow] }
    const rows = await loadFx(database, from, through, { ...scope, mode: 'retrospective' })
    expect(rows.length).toBeLessThan(740)
    expect(rows.length).toBeGreaterThan(730)
    expect(rows.some((row) => row.base === 'GBP')).toBe(false)
    expect(selectRate(rows, 'USDC', 'EUR', from, { mode: 'retrospective' })).toMatchObject({ rate: '0.792',
      legs: [expect.objectContaining({ observedAt: '2025-01-01T04:00:00.000Z' }), expect.anything()] })
    expect(selectRate(rows, 'USDC', 'EUR', flow, { mode: 'retrospective' })).toMatchObject({
      legs: [expect.objectContaining({ observedAt: '2025-07-04T12:00:00.000Z' }), expect.anything()] })
    expect(await loadFx(database, from, through, scope)).toHaveLength(0)
  })

  it('qualifies exact Polygon pUSD quotes and falls back when a preferred source is missing', async () => {
    const timestamp = Math.floor(Date.now() / 1000) - 10
    const signal = new AbortController().signal
    const payload = { usd: 0.97, usd_24h_vol: 20000, last_updated_at: timestamp }
    await expect(refreshPusd(database, 'fixture', signal, async () => Response.json({ pusd: payload }))).rejects.toThrow()
    await refreshPusd(database, 'fixture', signal, async (input) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/api/v3/simple/token_price/polygon-pos')
      expect(url.searchParams.get('contract_addresses')).toBe(polygonPusd)
      return Response.json({ [polygonPusd]: payload })
    })
    const then = Date.parse('2025-01-01T00:00:00Z')
    await archivePusd(database, 'fixture', signal, async (input) => {
      expect(new URL(String(input)).pathname).toBe('/api/v3/coins/polygon-pos/contract/' + polygonPusd + '/market_chart')
      return Response.json({ prices: [[then, 0.92], [then + 3_600_000, 0.5]], total_volumes: [[then, 5000]] })
    })
    const historical = '2025-01-01T04:00:00.000Z'
    const scope = { assets: ['PUSD'], currency: 'USD', mode: 'retrospective' as const }
    const archive = await loadFx(database, historical, historical, scope)
    expect(selectRate(archive, 'PUSD', 'USD', historical, scope)).toMatchObject({ rate: '0.92',
      legs: [{ source: 'coingecko_polygon_pusd_usd_daily', tokenIdentity: { contract: polygonPusd } }] })
    expect(selectRate(archive, 'PUSD', 'USD', historical).rate).toBeNull()
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const set = (stablecoinSource: string) => app.inject({ method: 'PUT', url: '/v1/preferences/reporting', headers,
      payload: { currency: 'USD', stablecoinSource } })
    expect((await set('different_source')).statusCode).toBe(422)
    expect((await set('coingecko_polygon_pusd_usd_daily')).json()).toMatchObject({ stablecoinSource: 'coingecko_polygon_pusd_usd' })
    expect((await set('kraken_usdc_usd_ohlc')).statusCode).toBe(200)
    const read = await app.inject({ method: 'GET', url: '/v1/fx/reference?base=PUSD&currency=USD', headers })
    expect(read.json()).toMatchObject({ rate: '0.97', fallback: true, legs: [{ source: 'coingecko_polygon_pusd_usd',
      tokenIdentity: { chain: 'polygon-pos', contract: polygonPusd, quoteBasis: 'vendor_aggregated_fiat_usd' } }] })
  })

  it('uses late historical FX consistently for accounting history and consolidated performance', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const csv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,coverage_through',
      'import,annual,cash,2025-01-01T00:00:00Z,,opening_cash,,USD,,,100,,,',
      'import,annual,inventory,2025-01-01T00:00:00Z,,opening_inventory,,USD,,,,,,',
      'import,annual,history,2025-01-01T00:00:00Z,,history_complete,,USD,,,,,,2025-01-04T00:00:00Z',
    ].join('\n')
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const { batchId, reviewRevision } = preview.json()
    const confirmed = await app.inject({ method: 'POST', url: prefix + '/imports/' + batchId + '/confirm?reviewRevision=' + reviewRevision, headers })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    await storeReferences(database, [{ base: 'USD', quote: 'SGD', rate: '1.3', source: 'historical_fixture',
      observedAt: '2025-01-01T01:00:00Z', retrievedAt: '2025-07-10T02:00:00Z', methodology: 'fiat_reference' }])
    const history = await app.inject({ method: 'GET', url: prefix + '/accounting/history?currency=SGD&from=2025-01-01&through=2025-01-02', headers })
    const query = new URLSearchParams({ currency: 'SGD', from: '2025-01-01T23:59:59.999Z', asOf: '2025-01-02T23:59:59.999Z' })
    const analytics = await app.inject({ method: 'GET', url: prefix + '/analytics/reporting-performance?' + query, headers })
    expect(history.statusCode, history.body).toBe(200)
    expect(analytics.statusCode, analytics.body).toBe(200)
    expect(history.json().points.at(-1).reporting.completeValue).toBe('130')
    expect(analytics.json()).toMatchObject({ evidenceMode: 'retrospective', ending: { completeValue: '130' }, twr: '0' })
    const strict = await app.inject({ method: 'GET', url: prefix + '/analytics/reporting-performance?' + query + '&evidenceMode=knowledge', headers })
    expect(strict.json()).toMatchObject({ financialKnowledge: 'conservative_current_evidence_only', ending: { completeValue: null }, twr: null })
    const single = () => app.inject({ method: 'GET', url: prefix + '/analytics/performance?' + query
      + '&asset=USD&accounts=annual&evidenceMode=knowledge', headers })
    expect((await single()).json()).toMatchObject({ error: { code: 'financial_knowledge_time_unavailable' } })

    await database.update(financialImportBatches).set({ confirmedAt: new Date('2025-01-01T03:00:00Z') })
      .where(eq(financialImportBatches.id, batchId))
    const known = await single()
    expect(known.statusCode, known.body).toBe(200)
    const current = await app.inject({ method: 'GET', url: prefix + '/tracking/valuation', headers })
    // A runtime without the tracking worker says so: nothing here keeps quotes current, so a client may sweep.
    const readiness = await app.inject({ method: 'GET', url: prefix + '/tracking/readiness', headers })
    expect(readiness.statusCode, readiness.body).toBe(200)
    expect(readiness.json()).toMatchObject({ clock: 'request_time', tracker: { running: false } })
    await database.insert(providerAccounts).values({ portfolioId: PORTFOLIO_ID, providerCode: 'polymarket', label: 'Unsynchronized',
      kind: 'public_wallet', externalAccountId: '0x' + 'c'.repeat(40) })
    const partial = await app.inject({ method: 'GET', url: prefix + '/tracking/valuation', headers })
    expect(current.json().reporting).toMatchObject({ completeValue: '100' })
    expect(partial.json().reporting).toMatchObject({ completeValue: null, knownSubtotal: '100', coverage: 'partial_or_unavailable' })
    await database.insert(portfolioAccountingDecisions).values({ portfolioId: PORTFOLIO_ID,
      recordKey: 'import:' + batchId + ':2', revision: 1, decision: { membership: 'excluded' } })
    expect((await single()).json()).toMatchObject({ error: { code: 'financial_knowledge_time_unavailable' } })
  })

  // Issue #19: a platform's current value is the tracking valuation's complete account values at its cutoff. A carried
  // reference stays a reference value, a missing mark leaves the account unvalued, and nothing is filled in.
  const trackedAccounts = async (marks: Record<string, string | null>, staleY = false) => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const now = Date.now(), at = (ms: number) => new Date(ms).toISOString()
    const row = (account: string, id: string, t: string, type: string, rest: string) => `import,${account},${id},${t},,${type},${rest}`
    const accounts = { a1: 'X', a2: 'Y', a3: 'Z' }
    const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,coverage_through',
      ...Object.entries(accounts).flatMap(([a, i]) => [
        row(a, 'c', '2025-01-01T00:00:00Z', 'opening_cash', ',USD,,,100,,,'), row(a, 'i', '2025-01-01T00:00:00Z', 'opening_inventory', ',USD,,,,,,'),
        row(a, 'h', '2025-01-01T00:00:00Z', 'history_complete', `,USD,,,,,,${at(now + 60_000)}`),
        row(a, 'b', '2025-01-01T01:00:00Z', 'buy', `${i},USD,10,0.4,,0,USD,`),
        ...(marks[i] == null ? [] : [row(a, 'm', i === 'Y' && staleY ? '2025-01-01T02:00:00Z' : at(now - 60_000), 'mark', `${i},USD,,${marks[i]},,,,`)]),
      ]),
    ].join('\n')
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const { batchId, reviewRevision } = preview.json()
    expect((await app.inject({ method: 'POST', url: prefix + '/imports/' + batchId + '/confirm?reviewRevision=' + reviewRevision, headers })).statusCode).toBe(200)
    const v = (await app.inject({ method: 'GET', url: prefix + '/tracking/valuation', headers })).json()
    return { v, account: (a: string) => v.cash.find((c: { account: string }) => c.account === a) }
  }

  it('values every account of a platform at current eligible marks and reconciles the reporting value (Issue #19)', async () => {
    const { v, account } = await trackedAccounts({ X: '0.5', Y: '0.3', Z: '0.4' })
    expect([account('a1').portfolioValue, account('a2').portfolioValue, account('a3').portfolioValue]).toEqual(['101', '99', '100'])
    expect(v.holdings.map((h: { markStatus: string }) => h.markStatus)).toEqual(['estimated', 'estimated', 'estimated']) // an imported mark is a current estimate
    // The platform value Overview shows (the sum of its accounts) is the tracking response's complete value.
    expect(v.reporting.completeValue).toBe('300')
  })

  it('keeps a carried reference and a missing mark out of the current platform value (Issue #19)', async () => {
    const { v, account } = await trackedAccounts({ X: '0.5', Y: '0.3', Z: null }, true)
    expect(account('a1').portfolioValue).toBe('101') // current eligible mark
    expect(account('a2')).toMatchObject({ portfolioValue: null, referencePortfolioValue: '99' }) // carried forward: a reference, not current value
    expect(account('a3')).toMatchObject({ portfolioValue: null, referencePortfolioValue: null }) // no mark at all
    expect(v.holdings.map((h: { markStatus: string }) => h.markStatus)).toEqual(['estimated', 'stale', 'unavailable'])
    expect(v.reporting).toMatchObject({ completeValue: null, coverage: 'partial_or_unavailable' })
  })

  it('loads daily FX once and keeps stablecoin assumptions, eligibility and fiat cross rates explicit', async () => {
    const date = new Date().toISOString().slice(0, 10)
    const ecb = async () => new Response(`<Cube time='${date}'><Cube currency='USD' rate='1.25'/><Cube currency='SGD' rate='1.5'/></Cube>`)
    await refreshEcb(database, new AbortController().signal, ecb)
    await refreshEcb(database, new AbortController().signal, ecb)
    const { rows: [daily] } = await database.execute<{ count: number }>(sql`
      select count(*)::int from scevia.fx_references where source = 'ecb_euro_reference'
    `)
    expect(daily?.count).toBe(2)
    const now = new Date().toISOString()
    await storeReferences(database, [{ base: 'USDC', quote: 'USD', rate: '0.98', source: 'approved_fixture',
      methodology: 'stablecoin_market_reference', observedAt: now, retrievedAt: now }])
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const rate = (base: string, currency: string, asOf?: string) => app.inject({ method: 'GET', headers,
      url: '/v1/fx/reference?' + new URLSearchParams({ base, currency, ...(asOf ? { asOf } : {}) }) })
    expect((await rate('USD', 'USD')).json()).toMatchObject({ rate: '1', availability: 'identity', legs: [] })
    expect((await rate('USD', 'SGD')).json()).toMatchObject({ rate: '1.2', legs: [expect.any(Object), expect.any(Object)] })
    expect((await rate('USDC', 'SGD')).json()).toMatchObject({ rate: '1.176' })
    expect((await rate('PUSD', 'USD')).json()).toMatchObject({ availability: 'missing', rate: null })
    expect((await rate('USDC', 'USD', new Date(Date.parse(now) - 1000).toISOString())).json())
      .toMatchObject({ availability: 'missing', rate: null })
    const preference = await app.inject({ method: 'PUT', url: '/v1/preferences/reporting', headers, payload: { currency: 'SGD' } })
    expect(preference.json()).toMatchObject({ currency: 'SGD' })
    const collection = (await app.inject({ method: 'POST', url: '/v1/simulations', headers })).json().collection.id
    const root = '/v1/simulations/' + collection + '/scenarios'
    const preview = await app.inject({ method: 'POST', url: root + '/baseline', headers, payload: {
      mode: 'scratch', asOf: now, asset: 'USDC',
      buckets: [{ id: 'virtual', venue: 'polymarket', account: 'virtual', cash: '100' }],
    } })
    expect(preview.json()).toMatchObject({ reportingBasis: { currency: 'SGD', reference: { rate: '1.176' } } })
    const saved = await app.inject({ method: 'POST', url: root, headers, payload: { name: 'Frozen FX',
      source: preview.json().baselineSource, baselineToken: preview.json().baselineToken, input: {} } })
    expect(saved.statusCode, saved.body).toBe(201)
    expect(saved.json().baseline.reportingBasis.reference.rate).toBe('1.176')
    const usd = await app.inject({ method: 'POST', url: root + '/baseline', headers, payload: {
      mode: 'scratch', asOf: now, asset: 'USD', buckets: [{ id: 'virtual', venue: 'kalshi', account: 'virtual', cash: '100' }],
    } })
    const bundle = { reportingCurrency: 'SGD', components: [usd, preview].map((item) => ({
      baselineToken: item.json().baselineToken, input: {},
    })) }
    const evaluation = await app.inject({ method: 'POST', url: root + '/evaluate-denominations', headers, payload: bundle })
    expect(evaluation.json()).toMatchObject({ reporting: { currency: 'SGD', endingValue: '237.6' },
      fundingTransfers: false, jointSettlement: { status: 'no_open_exposure', currency: 'SGD' } })
    const stored = await app.inject({ method: 'POST', url: root + '/denomination-scenarios', headers,
      payload: { ...bundle, name: 'Frozen mixed', previewDigest: evaluation.json().previewDigest } })
    expect(stored.statusCode, stored.body).toBe(201)
    await app.inject({ method: 'PUT', url: '/v1/preferences/reporting', headers, payload: { currency: 'GBP' } })
    const savedSingle = await app.inject({ method: 'GET', url: root + '/' + saved.json().id, headers })
    expect(savedSingle.json()).toMatchObject({ baseline: { reportingBasis: { currency: 'SGD', reference: { rate: '1.176' } } } })
    const read = await app.inject({ method: 'GET', url: root + '/denomination-scenarios/' + stored.json().id, headers })
    expect(read.json()).toMatchObject({ result: { reporting: { currency: 'SGD', endingValue: '237.6' } } })
    // Reopening for editing pins each saved frozen baseline as a draft (no recapture) and keeps the saved input.
    const draft = await app.inject({ method: 'POST', url: root + '/denomination-scenarios/' + stored.json().id + '/draft', headers, payload: {} })
    expect(draft.statusCode, draft.body).toBe(200)
    expect(draft.json()).toMatchObject({ id: stored.json().id, revision: stored.json().revision, components: [
      { asset: 'USD', baseline: { asOf: usd.json().asOf, baselineToken: expect.any(String) } },
      { asset: 'USDC', baseline: { asOf: preview.json().asOf, reportingBasis: { currency: 'SGD' } } }] })
    const reopened = await app.inject({ method: 'POST', url: root + '/evaluate-denominations', headers, payload: { reportingCurrency: 'SGD',
      components: draft.json().components.map((c: { baseline: { baselineToken: string }; input: unknown }) => ({ baselineToken: c.baseline.baselineToken, input: c.input })) } })
    expect(reopened.json()).toMatchObject({ reporting: { currency: 'SGD', endingValue: '237.6' } })
    expect((await app.inject({ method: 'POST', url: root + '/denomination-scenarios/' + crypto.randomUUID() + '/draft', headers, payload: {} })).statusCode).toBe(404)
    const renamed = await app.inject({ method: 'PATCH', url: root + '/denomination-scenarios/' + stored.json().id, headers, payload: { revision: stored.json().revision, name: 'Renamed mixed' } })
    expect(renamed.json()).toMatchObject({ name: 'Renamed mixed', revision: stored.json().revision + 1 })
    expect((await app.inject({ method: 'GET', url: root + '/denomination-scenarios/' + stored.json().id, headers })).json())
      .toMatchObject({ name: 'Renamed mixed', result: { reporting: { endingValue: '237.6' } } })
    const staleRename = await app.inject({ method: 'PATCH', url: root + '/denomination-scenarios/' + stored.json().id, headers, payload: { revision: stored.json().revision, name: 'Again' } })
    expect(staleRename.statusCode).toBe(409)

  })

  it('polls a shared market once and revalues owned mapped portfolios without synchronizing account history', async () => {
    const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'TRACK-EVENT', name: 'Tracking' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: 'kalshi', externalId: 'TRACK-MARKET',
      eventId: event!.id, title: 'Tracking', settlementAssetCode: 'USD' }).returning()
    const [leg] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'TRACK-MARKET:yes',
      outcomeName: 'Yes', outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
    const app = await createTestApp()
    const other = await buildApp({ database, config: { ...testConfig(), devPrincipalId: OTHER_OWNER_ID } })
    openApps.push(other)
    const headers = { authorization: `Bearer ${TOKEN}` }
    const roots = ['/v1/portfolios/' + PORTFOLIO_ID, '/v1/portfolios/' + OTHER_PORTFOLIO_ID]
    const setup = async (server: typeof app, root: string) => {
      expect((await server.inject({ method: 'PUT', url: root + '/tracking/markets', headers, payload: { markets: [market!.id] } })).statusCode).toBe(200)
      const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,coverage_through,canonical_instrument_id',
        'kalshi,tracked,opening,2026-01-01T00:00:00Z,,opening_cash,,USD,,,100,,,,',
        'kalshi,tracked,inventory,2026-01-01T00:00:00Z,,opening_inventory,,USD,,,,,,,',
        `kalshi,tracked,buy,2026-01-02T00:00:00Z,,buy,${leg!.id},USD,10,0.4,,0,USD,,${leg!.id}`,
      ].join('\n')
      const response = await server.inject({ method: 'POST', url: root + '/imports/preview', headers, payload: { csv } })
      expect(response.statusCode, response.body).toBe(200)
      const batch = response.json()
      expect((await server.inject({ method: 'POST', headers,
        url: root + '/imports/' + batch.batchId + '/confirm?reviewRevision=' + batch.reviewRevision })).statusCode).toBe(200)
    }
    await setup(app, roots[0]!)
    await setup(other, roots[1]!)
    expect((await app.inject({ method: 'GET', url: roots[1] + '/tracking', headers })).statusCode).toBe(404)
    for (const [index, server] of [app, other].entries()) {
      const tracking = roots[index] + '/tracking'
      expect((await server.inject({ method: 'POST', url: tracking + '/reconcile', headers })).statusCode).toBe(200)
      expect((await server.inject({ method: 'PUT', url: tracking + '/markets', headers, payload: { markets: [] } })).statusCode).toBe(200)
      expect((await server.inject({ method: 'GET', url: tracking, headers })).json()).toMatchObject({ markets: [],
        holdingsMarkets: [{ marketId: market!.id }] })
    }
    let quoteAt = '2026-01-03T00:00:00.000Z'
    let price = '0.6'
    const lookup = vi.fn(async () => {
      const item = kalshiMarketChoice({ ticker: 'TRACK-MARKET', event_ticker: 'TRACK-EVENT', title: 'Tracking',
        status: 'active', market_type: 'binary', notional_value_dollars: '1' }, quoteAt)
      return { ...item, outcomes: item.outcomes.map((outcome) => ({ ...outcome,
        quote: { value: price, retrievedAt: quoteAt, observedAt: null, provenance: 'provider_book_midpoint' } })) }
    })
    const syncProviderAccount = vi.fn()
    const workerOptions = { kalshi: { lookup }, accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000,
      ingestion: { syncProviderAccount } }
    const worker = new TrackingWorker(database, workerOptions)
    const restarted = new TrackingWorker(database, workerOptions)
    const signal = new AbortController().signal
    const due = () => database.update(marketTracking).set({ nextAttemptAt: new Date(0) })
    await due()
    expect((await Promise.all([worker.market(signal), restarted.market(signal)])).sort()).toEqual([false, true])
    expect(lookup).toHaveBeenCalledTimes(1)
    await due()
    await worker.market(signal)
    quoteAt = '2026-01-02T23:00:00.000Z'
    price = '0.5'
    await due()
    await restarted.market(signal)
    expect(await database.select().from(sharedMarketObservations)).toHaveLength(2)
    for (const [index, server] of [app, other].entries()) {
      const response = await server.inject({ method: 'GET', url: roots[index] + '/accounting?view=detail&asOf=2026-01-03T00:05:00Z', headers })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json().cash).toContainEqual(expect.objectContaining({ balance: '96', portfolioValue: '102' }))
      // The same book quote an hour later is a last-known observation, not a current mark: value is unavailable, not zero.
      const expired = await server.inject({ method: 'GET', url: roots[index] + '/accounting?view=detail&asOf=2026-01-03T01:00:00Z', headers })
      expect(expired.json().cash).toContainEqual(expect.objectContaining({ balance: '96', portfolioValue: null }))
    }
    expect(syncProviderAccount).not.toHaveBeenCalled()
    lookup.mockRejectedValueOnce(new Error('fixture_outage'))
    await due()
    await restarted.market(signal)
    const [job] = await database.select().from(marketTracking)
    expect(job).toMatchObject({ failures: 1, leaseToken: null })
    expect(await restarted.market(signal)).toBe(false)
    await due()
    await restarted.market(signal)
    expect((await database.select().from(marketTracking))[0]?.failures).toBe(0)
    const url = roots[0] + '/tracking/valuation'
    const firstValue = await app.inject({ method: 'GET', url, headers })
    expect(firstValue.statusCode, firstValue.body).toBe(200)
    const firstRevision = firstValue.json()
    const timed = performance.now()

    const workspace = await app.inject({ method: 'GET', url: url + '?asset=USD', headers })
    expect(workspace.statusCode, workspace.body).toBe(200)
    expect(workspace.json()).toMatchObject({ financialRevision: firstRevision.financialRevision,
      exposure: { reportedExposure: { portfolioNav: null } } })
    if (process.env.TRACKING_BENCHMARK === 'YES') process.stdout.write(JSON.stringify({
      fixtureWorkspaceMs: Math.round(performance.now() - timed),
    }) + '\n')
    const coherent304 = await app.inject({ method: 'GET', url: url + '?asset=USD',
      headers: { ...headers, 'if-none-match': workspace.headers.etag! } })
    expect(coherent304.statusCode).toBe(304)
    const conditional = await app.inject({ method: 'GET', url, headers: { ...headers, 'if-none-match': firstValue.headers.etag! } })
    expect(conditional.statusCode).toBe(304)
    quoteAt = new Date().toISOString()
    price = '0.7'
    await due()
    await restarted.market(signal)
    const updated = (await app.inject({ method: 'GET', url, headers })).json()
    expect(updated.financialRevision).toBe(firstRevision.financialRevision)
    expect(updated.marketRevision).not.toBe(firstRevision.marketRevision)
    expect(updated.cash).toContainEqual(expect.objectContaining({ portfolioValue: '103', balance: '96' }))
    const fixtureRate = async (rate: string, offset: number) => {
      const time = new Date(Date.now() - offset).toISOString()
      await storeReferences(database, [{ base: 'USD', quote: 'SGD', rate, source: 'reference_fixture',
        methodology: 'fiat_reference', observedAt: time, retrievedAt: time }])
    }
    await fixtureRate('1.2', 5000)
    const convertedUrl = url + '?currency=SGD'
    const firstFx = (await app.inject({ method: 'GET', url: convertedUrl, headers })).json()
    expect(firstFx.reporting).toMatchObject({ completeValue: '123.6', fundsTransferable: false })
    expect(firstFx.cash).toContainEqual(expect.objectContaining({ balance: '96', reporting: { balance: '115.2', portfolioValue: '123.6' } }))
    expect(firstFx.holdings).toContainEqual(expect.objectContaining({ marketValue: '7', reporting: { value: '8.4', basis: '4.8', unrealized: '3.6' } }))
    await fixtureRate('1.3', 1000)
    const secondFx = (await app.inject({ method: 'GET', url: convertedUrl, headers })).json()
    expect(secondFx).toMatchObject({ reporting: { completeValue: '133.9' }, financialRevision: firstFx.financialRevision,
      marketRevision: firstFx.marketRevision })
    expect(secondFx.cash).toContainEqual(expect.objectContaining({ balance: '96', reporting: { balance: '124.8', portfolioValue: '133.9' } }))
    expect(secondFx.fxRevision).not.toBe(firstFx.fxRevision)
    expect(secondFx.revision).not.toBe(firstFx.revision)

    const replayed = (await app.inject({ method: 'GET', url: roots[0] + '/accounting?view=detail', headers })).json()
    const nativeFields = (rows: { reporting: unknown }[]) => rows.map(({ reporting: _reporting, ...row }) => row)
    expect(nativeFields(updated.cash)).toEqual(replayed.cash)
    expect(nativeFields(updated.holdings)).toEqual(replayed.holdings)
    const open = (await app.inject({ method: 'GET', url: roots[0] + '/accounting/records', headers })).json()
    const trade = open.items.find((row: { original: { id: string } }) => row.original.id === 'buy')
    const changes = { changes: [{ key: trade.key, action: 'exclude' }] }
    const proposal = await app.inject({ method: 'POST', url: roots[0] + '/accounting/adjustments/preview', headers, payload: changes })
    expect(proposal.statusCode, proposal.body).toBe(200)
    expect((await app.inject({ method: 'POST', url: roots[0] + '/accounting/adjustments/confirm', headers,
      payload: { ...changes, revision: proposal.json().revision } })).statusCode).toBe(200)
    const corrected = (await app.inject({ method: 'GET', url, headers })).json()
    expect(corrected.financialRevision).not.toBe(updated.financialRevision)
    expect(corrected.cash).toContainEqual(expect.objectContaining({ balance: '100' }))
    expect((await app.inject({ method: 'POST', url: roots[0] + '/tracking/reconcile', headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: roots[0] + '/tracking', headers })).json().holdingsMarkets).toEqual([])
    const storedAt = '2026-01-01T00:00:00Z'
    await pool.query(`insert into scevia.shared_market_observations
      (instrument_id, asset, method, price, retrieved_at, effective_at, source, revision)
      select $1, 'USD', 'book_midpoint', 0.5, tick, tick, 'fixture', 'fixture:' || tick::text
      from generate_series($2::timestamptz, '2026-04-01T00:00:00Z'::timestamptz, interval '5 minutes') tick`, [leg!.id, storedAt])
    const batch = { batchId: 'fixture', row: 1, observation: { venue: 'kalshi', account: 'fixture', id: 'buy', asset: 'USD',
      type: 'buy' as const, instrument: leg!.id, canonicalInstrumentId: leg!.id, timestamp: storedAt.replace('Z', '.000Z'),
      sequence: null, quantity: '1', amount: null, fee: '0', feeAsset: 'USD', price: '0.4' } }
    const flows = Array.from({ length: 42 }, (_, index) => ({ ...batch, row: 2 + index, observation: {
      ...batch.observation, id: 'flow:' + index, type: 'deposit' as const,
      timestamp: new Date(Date.UTC(2026, 2, 3 + Math.floor(index / 2), index % 2 ? 12 : 13, 3)).toISOString(),
      instrument: null, amount: '1',
    } }))
    for (const [days, from] of [[30, '2026-03-02'], [90, '2026-01-01'], [180, '2025-10-03'], [365, '2025-04-01']] as const) {
      const started = performance.now()
      const history = await sharedTrackingEvidence(database, [batch, ...flows], '2026-04-01T00:00:00.000Z', from + 'T00:00:00.000Z')
      if (process.env.TRACKING_BENCHMARK === 'YES') process.stdout.write(JSON.stringify({
        fixtureObservations: 25921, days, projected: history.evidence.length, queryMs: Math.round(performance.now() - started),
      }) + '\n')
      expect(history.truncated).toBe(false)
      expect(history.evidence.length).toBeLessThan(150)
      const fullStart = performance.now()
      const analytics = await other.inject({ method: 'GET', headers, url: roots[1] + '/analytics/performance?'
        + new URLSearchParams({ asset: 'USD', accounts: 'tracked', from: from + 'T00:00:00Z', asOf: '2026-04-01T00:00:00Z' }) })
      expect(analytics.statusCode, analytics.body).toBe(200)
      if (process.env.TRACKING_BENCHMARK === 'YES') process.stdout.write(JSON.stringify({
        fixtureAnalyticsDays: days, responseMs: Math.round(performance.now() - fullStart),
      }) + '\n')
      expect(history.evidence).toContainEqual(expect.objectContaining({ observation: expect.objectContaining({
        timestamp: (from < '2026-01-01' ? '2026-01-01T23:55:00.000Z' : from + 'T00:00:00.000Z'),
      }) }))
    }

  })

  it('builds a scratch scenario in an empty workspace with independent virtual capital', async () => {
    const [workspace] = await database.insert(portfolios).values({ ownerId: OWNER_ID, name: 'Empty user workspace' }).returning()
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const root = '/v1/portfolios/' + workspace!.id + '/scenarios'
    const preview = await app.inject({ method: 'POST', url: root + '/baseline', headers, payload: {
      mode: 'scratch', asset: 'USD', asOf: '2026-01-01T00:00:00Z',
      buckets: [{ id: 'virtual', account: 'virtual', venue: 'kalshi', cash: '50' }],
      local: [{ id: 'local:test-outcome', mark: '0.4' }],
    } })
    expect(preview.statusCode, preview.body).toBe(200)
    const evaluated = await app.inject({ method: 'POST', url: root + '/evaluate', headers, payload: {
      baselineToken: preview.json().baselineToken, input: { operations: [{ bucket: 'virtual', instrument: 'local:test-outcome',
        kind: 'buy', amount: '10', price: '0.4', fee: { mode: 'fixed', value: '0' } }] },
    } })
    expect(evaluated.statusCode, evaluated.body).toBe(200)
    expect(evaluated.json()).toMatchObject({ funding: [{ endingCash: '46' }] })
    expect(await database.select().from(providerAccounts).where(eq(providerAccounts.portfolioId, workspace!.id))).toEqual([])
  })

  it('keeps a healthy account-history interval separate from the retry ceiling', () => {
    const now = new Date(0)
    expect(nextTime(now, 4 * 3_600_000, 0, 0).getTime()).toBe(4 * 3_600_000)
    expect(nextTime(now, 4 * 3_600_000, 1, 0.9).getTime()).toBe(3_600_000)
  })

  it('schedules only locally approved, enabled account sources and resumes an expired job lease', async () => {
    const [first, foreign] = await database.insert(providerAccounts).values([
      { portfolioId: PORTFOLIO_ID, providerCode: 'polymarket', kind: 'public_wallet', label: 'Approved', externalAccountId: 'wallet-a' },
      { portfolioId: OTHER_PORTFOLIO_ID, providerCode: 'polymarket', kind: 'public_wallet', label: 'Other', externalAccountId: 'wallet-b' },
    ]).returning()
    expect(await initializeTrackedAccounts(database, OWNER_ID, [first!.id, foreign!.id], true)).toEqual([first!.id])
    const syncProviderAccount = vi.fn(async () => ({ status: 'complete' as const, providerAccountId: first!.id,
      streams: [], startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }))
    const opts = { accountIds: [first!.id], marketIntervalMs: 300_000, accountIntervalMs: 300_000, ingestion: { syncProviderAccount } }
    const signal = new AbortController().signal
    const worker = new TrackingWorker(database, opts)
    await database.update(accountTracking).set({ nextAttemptAt: new Date(0), leaseUntil: new Date(1) })
    expect(await worker.account(signal)).toBe(true)
    expect(await new TrackingWorker(database, opts).account(signal)).toBe(true)
    expect(syncProviderAccount.mock.calls).toEqual([[first!.id, 'current'], [first!.id, 'history']])
    await database.update(providerAccounts).set({ disabledAt: new Date() }).where(eq(providerAccounts.id, first!.id))
    await database.update(accountTracking).set({ nextAttemptAt: new Date(0) })
    expect(await worker.account(signal)).toBe(false)
  })

  it('settles an owned captured demo from shared verified lifecycle evidence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'scevia-tracked-demo-'))
    try {
      const path = join(directory, 'fixture-capture.json')
      const capturedAt = '2026-01-03T00:00:00.000Z'
      const tradeAt = '2026-01-02T00:00:00.000Z'
      const closedAt = '2026-01-04T00:00:00.000Z'
      const resolvedAt = '2026-01-05T00:00:00.000Z'
      const verifiedAt = '2026-01-06T00:00:00.000Z'
      const market = { provider: 'kalshi', asset: 'USD', nativeMarket: 'FIXTURE-TRACK', nativeEvent: 'FIXTURE-EVENT',
        title: 'Fixture tracked market', eventTitle: 'Fixture event', category: null, lifecycle: 'open', resolvesAt: null,
        retrievedAt: capturedAt, source: 'authorized_capture',
        outcomes: [{ instrument: 'FIXTURE-TRACK:yes', name: 'YES' }, { instrument: 'FIXTURE-TRACK:no', name: 'NO' }] }
      await writeFile(path, JSON.stringify({ evidenceKind: 'authorized_capture', capturedAt, markets: [market, { ...market, nativeMarket: 'FIXTURE-STALE',
        outcomes: [{ instrument: 'FIXTURE-STALE:yes', name: 'YES' }, { instrument: 'FIXTURE-STALE:no', name: 'NO' }] }],
        capital: [{ provider: 'kalshi', asset: 'USD', amount: '100', openedAt: '2026-01-01T00:00:00.000Z' }],
        quotes: [{ provider: 'kalshi', nativeMarket: market.nativeMarket, instrument: 'FIXTURE-TRACK:yes', price: '0.4',
          method: 'historical_close', source: 'authorized_capture', observedAt: tradeAt, retrievedAt: capturedAt },
        { provider: 'kalshi', nativeMarket: 'FIXTURE-STALE', instrument: 'FIXTURE-STALE:yes', price: '0.4',
          method: 'historical_close', source: 'authorized_capture', observedAt: tradeAt, retrievedAt: capturedAt }],
        trades: [{ id: 'buy', quoteIndex: 0, quantity: '10', direction: 'buy', assumedFee: '0' }, { id: 'stale', quoteIndex: 1, quantity: '5', direction: 'buy', assumedFee: '0' }],
      }))
      const app = await buildApp({ database, config: { ...testConfig(), demoDataset: { path, cacheMs: 1000, allowFixture: true } } })
      openApps.push(app)
      const headers = { authorization: `Bearer ${TOKEN}` }
      const created = await app.inject({ method: 'POST', url: '/v1/demo', headers, payload: {} })
      expect(created.statusCode, created.body).toBe(200)
      const sample = await app.inject({ method: 'POST', url: '/v1/sample', headers, payload: {} })
      expect(sample.statusCode, sample.body).toBe(200)
      expect(sample.json().portfolioId).toBe(created.json().portfolioId)
      expect((await app.inject({ method: 'GET', url: '/v1/sample', headers })).json().revision).toBe(created.json().revision)
      const [captureMarket] = await database.select().from(markets)
        .where(eq(markets.externalId, 'simulation:' + created.json().revision + ':' + market.nativeMarket))
      const captureDetail = await app.inject({ method: 'GET', url: '/v1/markets/' + captureMarket!.id, headers })
      expect(captureDetail.statusCode, captureDetail.body).toBe(200)
      expect(captureDetail.json()).toMatchObject({ identity: { kind: 'sample_capture', nativeId: market.nativeMarket } })
      const [canonicalEvent] = await database.select().from(events)
        .where(and(eq(events.providerCode, 'kalshi'), eq(events.externalId, market.nativeEvent)))
      const [canonicalMarket] = await database.select().from(markets)
        .where(and(eq(markets.providerCode, 'kalshi'), eq(markets.externalId, market.nativeMarket)))
      const capturedOutcome = captureDetail.json().outcomes[0]
      const nativeInstrument = capturedOutcome.externalId.split(':').slice(2).join(':')
      const [canonicalOutcome] = await database.select().from(instruments)
        .where(and(eq(instruments.marketId, canonicalMarket!.id), eq(instruments.externalId, nativeInstrument)))
      const linkedDetail = await app.inject({ method: 'GET', url: '/v1/markets/' + captureMarket!.id, headers })
      expect(linkedDetail.json()).toMatchObject({ canonicalEventId: canonicalEvent!.id, canonicalMarketId: canonicalMarket!.id,
        outcomes: expect.arrayContaining([expect.objectContaining({ id: capturedOutcome.id, canonicalInstrumentId: canonicalOutcome!.id })]) })
      const otherOwner = await buildApp({ database, config: { ...testConfig(), devPrincipalId: OTHER_OWNER_ID } })
      openApps.push(otherOwner)
      expect((await otherOwner.inject({ method: 'GET', url: '/v1/markets/' + captureMarket!.id, headers })).statusCode).toBe(404)
      const root = '/v1/portfolios/' + created.json().portfolioId
      expect((await app.inject({ method: 'POST', url: root + '/tracking/reconcile', headers })).statusCode).toBe(200)
      expect((await app.inject({ method: 'GET', url: root + '/tracking', headers })).json().holdingsMarkets)
        .toContainEqual(expect.objectContaining({ nativeMarket: market.nativeMarket }))
      const lookup = vi.fn().mockResolvedValueOnce({ marketTicker: market.nativeMarket, eventTicker: market.nativeEvent,
        establishedPayoutUnit: '1', lifecycle: 'closed', retrievedAt: closedAt, resolution: null })
        .mockResolvedValueOnce({ marketTicker: market.nativeMarket, eventTicker: market.nativeEvent,
          establishedPayoutUnit: '1', lifecycle: 'resolved', retrievedAt: resolvedAt, resolution: null })
        .mockResolvedValueOnce({ marketTicker: market.nativeMarket, eventTicker: market.nativeEvent,
          establishedPayoutUnit: '1', lifecycle: 'resolved', retrievedAt: verifiedAt,
          resolution: { knownAt: resolvedAt, winningInstrument: 'FIXTURE-TRACK:yes', unitPayout: '1' } })
      const worker = new TrackingWorker(database, { kalshi: { lookup }, accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000,
        ingestion: { syncProviderAccount: vi.fn() } })
      const [watched] = await database.select({ id: markets.id }).from(markets)
        .where(eq(markets.externalId, market.nativeMarket))
      await database.update(marketTracking).set({ nextAttemptAt: new Date('2099-01-01T00:00:00Z') })
      const poll = async () => {
        await database.update(marketTracking).set({ nextAttemptAt: new Date(0) }).where(eq(marketTracking.marketId, watched!.id))
        expect(await worker.market(new AbortController().signal)).toBe(true)
      }
      const state = async (asOf: string) => (await app.inject({ method: 'GET', url: root + '/accounting?view=detail&asOf=' + asOf, headers })).json()
      await poll()
      expect((await state(closedAt)).cash[0].balance).toBe('94')
      await poll()
      expect((await state(resolvedAt)).cash[0]).toMatchObject({ balance: null, historyCoverage: 'outside_declared_interval' })
      await poll()
      expect((await state(resolvedAt)).cash[0]).toMatchObject({ balance: null, historyCoverage: 'outside_declared_interval' })
      expect((await state(verifiedAt)).cash[0]).toMatchObject({ balance: '104', realized: '6', historyCoverage: 'outside_declared_interval' })
      const journal = await database.select().from(marketLifecycleEvidence).where(eq(marketLifecycleEvidence.marketId, watched!.id))
      expect(journal).toHaveLength(3)
      const calibration = await app.inject({ method: 'GET', headers, url: root + '/analytics/resolved-positions?'
        + new URLSearchParams({ asset: 'USD', from: tradeAt, asOf: verifiedAt }) })
      expect(calibration.json()).toMatchObject({ eligibleCount: 1, calibration: { sampleCount: 1, brierScore: '0.36' },
        items: expect.arrayContaining([expect.objectContaining({ selectedOutcomeOccurred: true, grossPayout: '10' })]) })
      const demo = (await app.inject({ method: 'GET', url: '/v1/demo', headers })).json()
      expect(demo.trackingCoverage).toEqual(expect.arrayContaining([
        expect.objectContaining({ nativeMarket: 'FIXTURE-TRACK', lifecycleThrough: verifiedAt, resolutionObservedAt: verifiedAt }),
        expect.objectContaining({ nativeMarket: 'FIXTURE-STALE', lifecycleThrough: capturedAt, resolutionStatus: 'pending' }),
      ]))
      await database.insert(marketLifecycleEvidence).values({ marketId: watched!.id, revision: 'manual-fixture-conflict',
        lifecycle: 'resolved', retrievedAt: new Date('2026-01-07T00:00:00Z'), conflict: true,
        resolution: { knownAt: verifiedAt, winningInstrument: 'FIXTURE-TRACK:no', unitPayout: '1' } })
      expect((await app.inject({ method: 'GET', url: '/v1/demo', headers })).json().trackingCoverage)
        .toContainEqual(expect.objectContaining({ nativeMarket: 'FIXTURE-TRACK', resolutionStatus: 'conflict' }))
      expect((await state(closedAt)).cash[0].balance).toBe('94')
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('replays a versioned demo capture and isolates user corrections, scenarios and resets', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'scevia-demo-'))
    try {
      const path = join(directory, 'dataset.json')
      const capturedAt = '2026-11-26T02:00:00Z'
      const start = '2026-11-24T02:00:00Z'
      const tradeAt = '2026-11-25T02:00:00Z'
      const dataset = {
        evidenceKind: 'fixture', capturedAt,
        capital: [{ provider: 'kalshi', asset: 'USD', openedAt: start, amount: '100' },
          { provider: 'polymarket', asset: 'PUSD', openedAt: start, amount: '50' }],
        markets: [
          { provider: 'kalshi', asset: 'USD', nativeMarket: 'SAMPLE-OPEN', nativeEvent: 'EVENT-A', title: 'Reference open market',
            eventTitle: 'Event A', category: null, lifecycle: 'open', resolvesAt: null, retrievedAt: capturedAt, source: 'authorized_capture',
            outcomes: [{ instrument: 'SAMPLE-OPEN:yes', name: 'YES' }, { instrument: 'SAMPLE-OPEN:no', name: 'NO' }] },
          { provider: 'polymarket', asset: 'PUSD', nativeMarket: 'PM-CONDITION', nativeEvent: 'EVENT-PM', title: 'Separate native denomination',
            eventTitle: 'Event Polymarket', category: 'Test', lifecycle: 'open', resolvesAt: null, retrievedAt: capturedAt,
            source: 'authorized_capture', outcomes: [{ instrument: 'PM-YES', name: 'YES' }, { instrument: 'PM-NO', name: 'NO' }] },
          { provider: 'kalshi', asset: 'USD', nativeMarket: 'SAMPLE-CLOSED', nativeEvent: 'EVENT-B', title: 'Reference resolved market',
            eventTitle: 'Event B', category: null, lifecycle: 'resolved', resolvesAt: capturedAt, retrievedAt: capturedAt, source: 'authorized_capture',
            outcomes: [{ instrument: 'CLOSED:YES', name: 'YES' }, { instrument: 'CLOSED:NO', name: 'NO' }],
            resolution: { knownAt: capturedAt, winningInstrument: 'CLOSED:YES', unitPayout: '1' } },
        ],
        quotes: [
          { provider: 'kalshi', nativeMarket: 'SAMPLE-OPEN', instrument: 'SAMPLE-OPEN:yes', price: '0.4',
            method: 'historical_close', source: 'kalshi_candlesticks', observedAt: tradeAt, retrievedAt: capturedAt },
          { provider: 'kalshi', nativeMarket: 'SAMPLE-CLOSED', instrument: 'CLOSED:YES', price: '0.25',
            method: 'historical_close', source: 'kalshi_candlesticks', observedAt: tradeAt, retrievedAt: capturedAt },
          { provider: 'kalshi', nativeMarket: 'SAMPLE-OPEN', instrument: 'SAMPLE-OPEN:yes', price: '0.7',
            method: 'book_midpoint', source: 'kalshi_book', observedAt: null, retrievedAt: capturedAt },
          { provider: 'polymarket', nativeMarket: 'PM-CONDITION', instrument: 'PM-NO', price: '0.25',
            method: 'historical_close', source: 'polymarket_clob', observedAt: tradeAt, retrievedAt: capturedAt },
          { provider: 'polymarket', nativeMarket: 'PM-CONDITION', instrument: 'PM-NO', price: '0.5',
            method: 'book_midpoint', source: 'polymarket_clob', observedAt: null, retrievedAt: capturedAt },
        ],
        trades: [{ id: 'open', quoteIndex: 0, quantity: '10', direction: 'buy', assumedFee: '1' },
          { id: 'resolved', quoteIndex: 1, quantity: '4', direction: 'buy', assumedFee: '0' },
          { id: 'polymarket', quoteIndex: 3, quantity: '10', direction: 'buy', assumedFee: '0' }],
      }
      await writeFile(path, JSON.stringify(dataset))
      const kalshiMarketData = new KalshiMarketDataService(new KalshiClient(async () => Response.json({ market: {
        ticker: 'SAMPLE-OPEN', event_ticker: 'EVENT-A', title: 'Reference open market', status: 'active',
        market_type: 'binary', notional_value_dollars: '1', last_price_dollars: '0.71',
      } })))
      const app = await buildApp({ database, kalshiMarketData, config: { ...testConfig(), demoDataset: { path, cacheMs: 10_000, allowFixture: true } } })
      const other = await buildApp({ database, config: { ...testConfig(), devPrincipalId: OTHER_OWNER_ID,
        demoDataset: { path, cacheMs: 10_000, allowFixture: true } } })
      const disabled = await createTestApp()
      openApps.push(app, other)
      const headers = { authorization: `Bearer ${TOKEN}` }
      const demo = (server: typeof app, method: 'GET' | 'POST', payload?: object) =>
        server.inject({ method, url: '/v1/demo', headers, ...(payload ? { payload } : {}) })
      expect((await demo(disabled, 'GET')).json()).toMatchObject({ status: 'unavailable' })
      const created = await demo(app, 'POST')
      expect(created.statusCode, created.body).toBe(200)
      const { portfolioId, revision } = created.json()
      expect(created.json()).toMatchObject({ mode: 'fixture', capturedAt: new Date(capturedAt).toISOString(), transactions: 'hypothetical' })
      // The captured catalog category is kept on the revision's own copy, where category analytics read it.
      const copies = await database.select({ external: markets.externalId, category: markets.category }).from(markets)
        .where(sql`${markets.externalId} like ${'simulation:' + revision + ':%'}`)
      expect(Object.fromEntries(copies.map((row) => [row.external.split(':').slice(2).join(':'), row.category])))
        .toEqual({ 'SAMPLE-OPEN': null, 'PM-CONDITION': 'Test', 'SAMPLE-CLOSED': null })
      expect((await demo(app, 'POST')).json().portfolioId).toBe(portfolioId)
      const otherId = (await demo(other, 'POST')).json().portfolioId
      expect(otherId).not.toBe(portfolioId)
      const root = '/v1/portfolios/' + portfolioId
      const get = (suffix: string) => app.inject({ method: 'GET', url: root + suffix, headers })
      const post = (suffix: string, payload: object) => app.inject({ method: 'POST', url: root + suffix, headers, payload })
      expect((await other.inject({ method: 'GET', url: root + '/accounting', headers })).statusCode).toBe(404)
      expect((await post('/sources/polymarket', { walletAddress: '0x1111111111111111111111111111111111111111', label: 'Wallet' })).statusCode).toBe(422)
      {
        // Reviewed facts live on the native market; the Demo's simulation copy inherits them by exact identity.
        const stressApp = await buildApp({ database, config: { ...testConfig(), coingeckoUnderlyingKey: 'fixture-pro-key',
          demoDataset: { path, cacheMs: 10_000, allowFixture: true } } })
        openApps.push(stressApp)
        const nativeBinary = async (provider: string, external: string, asset: string, outcomes: [string, string]) => {
          const [event] = await database.insert(events).values({ providerCode: provider, externalId: 'native-' + external, name: external })
            .onConflictDoNothing().returning()
          const [market] = await database.insert(markets).values({ providerCode: provider, externalId: external, eventId: event!.id,
            title: external, settlementAssetCode: asset, lifecycle: 'open' }).returning()
          await database.insert(instruments).values(outcomes.map((leg, index) => ({ marketId: market!.id, externalId: leg,
            outcomeName: leg, outcomeType: index ? 'no' : 'yes', settlementAssetCode: asset })))
          return market!.id
        }
        const nativeOpen = await nativeBinary('kalshi', 'SAMPLE-OPEN', 'USD', ['SAMPLE-OPEN:yes', 'SAMPLE-OPEN:no'])
        const nativePm = await nativeBinary('polymarket', 'PM-CONDITION', 'PUSD', ['PM-YES', 'PM-NO'])
        for (const marketId of [nativeOpen, nativePm]) {
          const rule = await stressApp.inject({ method: 'PUT', url: '/v1/reviewed-binary-rules', headers, payload: { marketId, evidence: 'Reviewed binary fixture text' } })
          expect(rule.statusCode, rule.body).toBe(200)
          const mapped = await stressApp.inject({ method: 'PUT', url: '/v1/underlying-mappings', headers, payload: { marketId, underlying: 'solana',
            condition: 'close_at_or_above', threshold: marketId === nativeOpen ? '200' : '150', referenceId: 'SOL-USD', observationStartsAt: null,
            observationEndsAt: '2099-12-31T00:00:00Z', settlementSource: 'Fixture index', yesOutcome: 'condition_true', evidence: 'Fixture rule text reviewed.' } })
          expect(mapped.statusCode, mapped.body).toBe(200)
        }
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ solana: { usd: 180, last_updated_at: Math.floor(Date.now() / 1000) - 30 } })))
        try {
          const run = await stressApp.inject({ method: 'POST', url: root + '/analytics/underlying-stress', headers, payload: { underlying: 'solana',
            scenarios: [{ label: 'between', terminal: '170', path: 'monotonic' }] } })
          expect(run.statusCode, run.body).toBe(200)
          const body = run.json()
          expect(body.assets).toEqual(['PUSD', 'USD'])
          const [pusd, usd] = body.buckets
          // 170 ≥ 150: PM-CONDITION YES wins, so the held PM-NO pays 0; 170 < 200: SAMPLE-OPEN NO wins, so YES pays 0.
          expect(pusd.scenarios[0].determinations).toContainEqual({ market: expect.any(String), nativeMarket: nativePm, outcome: 'yes', reason: 'terminal_vs_threshold' })
          expect(pusd.scenarios[0].settlement).toMatchObject({ status: 'exact', worst: { payout: '0' }, best: { payout: '0' } })
          expect(usd.scenarios[0].settlement).toMatchObject({ status: 'exact', worst: { payout: '0' } })
          expect(usd.exposureByUnderlying).toMatchObject({ positions: 1 })
          expect(body.consolidated[0]).toMatchObject({ currency: 'USD', financialIncomplete: [] })
        } finally { vi.unstubAllGlobals() }
      }
      const first = (await get('/accounting?view=detail&asOf=' + capturedAt)).json()
      const cashByAsset = (rows: Array<{ asset: string }>, asset: string) => rows.find((row) => row.asset === asset) as
        { asset: string; account: string; balance: string; portfolioValue: string }
      expect(cashByAsset(first.cash, 'USD')).toMatchObject({ balance: '98', portfolioValue: '105', knownRealized: '3' })
      expect(cashByAsset(first.cash, 'PUSD')).toMatchObject({ balance: '47.5', portfolioValue: '52.5' })
      expect(cashByAsset((await get('/accounting?view=detail&asOf=' + tradeAt)).json().cash, 'USD')).toMatchObject({ portfolioValue: '99', knownRealized: '0' })
      const performance = async (asOf: string, gain: string, twr: string) => {
        const query = new URLSearchParams({ from: start, asOf, asset: 'USD', accounts: cashByAsset(first.cash, 'USD').account })
        const response = await get('/analytics/performance?' + query)
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json()).toMatchObject({ bridge: { netInvestmentGain: { value: gain } }, returns: { twr: { value: twr } } })
      }
      await performance(capturedAt, '5', '0.05')
      const records = (await get('/accounting/records')).json()
      const fill = records.items.find((row: { original: { id: string } }) => row.original.id === 'simulation:trade:open')
      expect(fill.acquisition).toBe('demo')
      const edits = { changes: [{ key: fill.key, action: 'correct', correction: { quantity: '12' } }] }
      const preview = await post('/accounting/adjustments/preview', edits)
      expect(preview.statusCode, preview.body).toBe(200)
      expect((await post('/accounting/adjustments/confirm', { ...edits, revision: preview.json().revision })).statusCode).toBe(200)
      const after = (await get('/accounting?view=detail&asOf=' + capturedAt)).json()
      expect(cashByAsset(after.cash, 'USD')).toMatchObject({ balance: '97.2', portfolioValue: '105.6' })
      expect(after.holdings).toContainEqual(expect.objectContaining({ quantity: '12', basis: '5.8' }))
      const source = { mode: 'actual', asset: 'USD', asOf: capturedAt, accounts: [cashByAsset(after.cash, 'USD').account] }
      expect((await get('/analytics/denominations?asOf=' + capturedAt + '&assumedUsdPerPusd=0.97')).json())
        .toMatchObject({ conversionAvailability: 'indicative', indicativeUsd: { value: '156.525', fundsTransferable: false } })
      expect((await get('/analytics/denominations?asOf=' + capturedAt)).json())
        .toMatchObject({ conversionAvailability: 'assumption_required', indicativeUsd: null })
      const baseline = await post('/scenarios/baseline', { ...source, publicOutcomes: [
        { url: 'https://kalshi.com/markets/SAMPLE-OPEN', assetIdType: 'kalshi_outcome', assetId: 'SAMPLE-OPEN:yes' },
      ] })
      expect(baseline.statusCode, baseline.body).toBe(200)
      expect(baseline.json().instruments).toHaveLength(1)
      expect(baseline.json().instrumentAliases['kalshi:SAMPLE-OPEN:yes']).toBe(baseline.json().holdings[0].instrument)
      const scenario = await post('/scenarios', { name: 'Demo alternative', source: baseline.json().baselineSource,
        baselineToken: baseline.json().baselineToken, input: {} })
      expect(scenario.statusCode, scenario.body).toBe(201)
      expect((await post('/scenarios/evaluate', { scenarioId: scenario.json().id })).statusCode).toBe(200)
      const pusd = await post('/scenarios/baseline', { mode: 'actual', asOf: capturedAt, asset: 'PUSD', accounts: [cashByAsset(after.cash, 'PUSD').account] })
      expect(pusd.statusCode, pusd.body).toBe(200)
      const mixed = { components: [{ baselineToken: baseline.json().baselineToken, input: {} },
        { baselineToken: pusd.json().baselineToken, input: {} }], assumedUsdPerUnit: { PUSD: '0.97' } }
      const mixedResult = await post('/scenarios/evaluate-denominations', mixed)
      expect(mixedResult.statusCode, mixedResult.body).toBe(200)
      expect(mixedResult.json().indicativeUsd.value).toBe('156.525')
      const saved = await post('/scenarios/denomination-scenarios', { ...mixed, name: 'Demo mixed',
        previewDigest: mixedResult.json().previewDigest })
      expect(saved.statusCode, saved.body).toBe(201)
      // A saved scenario can be re-expressed in another reporting currency at its own frozen cutoff; nothing saved changes.
      const savedPath = '/v1/portfolios/' + portfolioId + '/scenarios/denomination-scenarios/' + saved.json().id
      const inEur = await app.inject({ method: 'GET', url: savedPath + '?currency=EUR', headers })
      expect(inEur.statusCode, inEur.body).toBe(200)
      expect(inEur.json()).toMatchObject({ expressedIn: 'EUR', revision: 1 })
      const asSaved = await app.inject({ method: 'GET', url: savedPath, headers })
      expect(asSaved.json().expressedIn).toBeUndefined()
      expect(asSaved.json().revision).toBe(1)
      expect((await app.inject({ method: 'GET', url: savedPath + '?currency=XYZ', headers })).statusCode).toBe(422)
      const rebasePath = '/scenarios/denomination-scenarios/' + saved.json().id + '/rebase'
      const reviewed = await post(rebasePath, { revision: 1, asOf: '2026-11-26T03:00:00Z' })
      expect(reviewed.statusCode, reviewed.body).toBe(200)
      expect(reviewed.json().previewToken).toEqual(expect.any(String))
      const rebased = await post(rebasePath, { revision: 1, previewToken: reviewed.json().previewToken })
      expect(rebased.statusCode, rebased.body).toBe(200)
      expect(rebased.json().revision).toBe(2)
      expect((await post(rebasePath, { revision: 1, previewToken: reviewed.json().previewToken })).statusCode).toBe(409)

      const refreshedAt = '2026-11-26T03:00:00Z'
      await writeFile(path, JSON.stringify({ ...dataset, capturedAt: refreshedAt, quotes: [...dataset.quotes,
        { ...dataset.quotes[2], price: '0.8', retrievedAt: refreshedAt }] }))
      const refreshApp = await buildApp({ database, config: { ...testConfig(), demoDataset: { path, cacheMs: 10_000, allowFixture: true } } })
      openApps.push(refreshApp)
      const refresh = await refreshApp.inject({ method: 'POST', url: '/v1/demo/refresh', headers, payload: { portfolioId, revision } })
      expect(refresh.statusCode, refresh.body).toBe(200)
      expect(refresh.json().revision).not.toBe(revision)
      expect(refresh.json().catalogRevision).toBe(revision)
      const [originalMarket] = await database.select().from(markets).where(eq(markets.externalId, 'simulation:' + revision + ':SAMPLE-OPEN'))
      const detail = await refreshApp.inject({ method: 'GET', url: '/v1/markets/' + originalMarket!.id, headers })
      expect(detail.statusCode, detail.body).toBe(200)
      expect(detail.json()).toMatchObject({ identity: { kind: 'sample_capture', nativeId: 'SAMPLE-OPEN' } })
      const eventDetail = await refreshApp.inject({ method: 'GET', url: '/v1/market-events/' + originalMarket!.eventId, headers })
      expect(eventDetail.statusCode, eventDetail.body).toBe(200)
      const holdingId = detail.json().outcomes.find((row: { outcomeType: string }) => row.outcomeType === 'yes').id
      const positionDetail = await refreshApp.inject({ method: 'GET', url: root + '/accounting/position-detail?'
        + new URLSearchParams({ instrumentId: holdingId, asOf: refreshedAt }), headers })
      expect(positionDetail.statusCode, positionDetail.body).toBe(200)
      expect(positionDetail.json()).toMatchObject({ mode: 'sample', context: 'historical_reconstruction',
        holdings: [{ instrument: holdingId, quantity: '12', basis: '5.8' }],
        transactions: { items: expect.arrayContaining([expect.objectContaining({ observation: expect.objectContaining({ type: 'buy', quantity: '12' }) })]) } })
      // Batch reads give the same catalog identity and event name as the per-item routes, under the same owner checks.
      const catalog = await refreshApp.inject({ method: 'GET', url: root + '/accounting/instrument-catalog?'
        + new URLSearchParams({ instruments: [holdingId, '00000000-0000-4000-8000-0000000000ff'].join(','), asOf: refreshedAt }), headers })
      expect(catalog.statusCode, catalog.body).toBe(200)
      expect(catalog.json().items).toEqual([{ instrumentId: holdingId, ...positionDetail.json().catalog }])
      const names = await refreshApp.inject({ method: 'GET', url: '/v1/market-events/names?ids=' + originalMarket!.eventId, headers })
      expect(names.statusCode, names.body).toBe(200)
      expect(names.json().items).toEqual([expect.objectContaining({ id: originalMarket!.eventId, name: eventDetail.json().event.name,
        marketCount: eventDetail.json().markets.length })])
      expect((await refreshApp.inject({ method: 'GET', url: '/v1/market-events/names?ids=not-a-uuid', headers })).statusCode).toBe(422)
      // Batched details are each exactly the per-item detail (same snapshot, same cutoff, same owner checks).
      const missingId = '00000000-0000-4000-8000-0000000000fe'
      const marketsAt = await refreshApp.inject({ method: 'GET', url: '/v1/markets/details?' + new URLSearchParams({ ids: [originalMarket!.id, missingId].join(','), asOf: refreshedAt }), headers })
      expect(marketsAt.statusCode, marketsAt.body).toBe(200)
      expect(marketsAt.json().items).toEqual([
        { id: originalMarket!.id, status: 'available', detail: (await refreshApp.inject({ method: 'GET', url: '/v1/markets/' + originalMarket!.id + '?asOf=' + refreshedAt, headers })).json() },
        { id: missingId, status: 'not_found' }])
      const eventsAt = await refreshApp.inject({ method: 'GET', url: '/v1/market-events/details?ids=' + [originalMarket!.eventId, missingId].join(','), headers })
      expect(eventsAt.statusCode, eventsAt.body).toBe(200)
      expect(eventsAt.json().items).toEqual([{ id: originalMarket!.eventId, status: 'available', detail: eventDetail.json() }, { id: missingId, status: 'not_found' }])
      for (const owner of [other]) {
        const single = await owner.inject({ method: 'GET', url: '/v1/market-events/' + originalMarket!.eventId, headers })
        const batch = (await owner.inject({ method: 'GET', url: '/v1/market-events/details?ids=' + originalMarket!.eventId, headers })).json().items[0]
        expect(batch.status).toBe(single.statusCode === 200 ? 'available' : 'not_found')
        const market = await owner.inject({ method: 'GET', url: '/v1/markets/' + originalMarket!.id, headers })
        expect((await owner.inject({ method: 'GET', url: '/v1/markets/details?ids=' + originalMarket!.id, headers })).json().items[0].status)
          .toBe(market.statusCode === 200 ? 'available' : 'not_found')
      }
      for (const bad of ['ids=not-a-uuid', 'ids=' + Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(','), 'ids=' + missingId + '&extra=1']) {
        expect((await refreshApp.inject({ method: 'GET', url: '/v1/markets/details?' + bad, headers })).statusCode).toBe(422)
        expect((await refreshApp.inject({ method: 'GET', url: '/v1/market-events/details?' + bad, headers })).statusCode).toBe(422)
      }


      const updated = (await get('/accounting?view=detail&asOf=' + refreshedAt)).json()
      expect(cashByAsset(updated.cash, 'USD')).toMatchObject({ balance: '97.2', portfolioValue: '106.8' })
      await performance(refreshedAt, '6.8', '0.068')
      expect(updated.holdings).toContainEqual(expect.objectContaining({ quantity: '12', basis: '5.8' }))
      const oldOwner = await other.inject({ method: 'GET', url: '/v1/portfolios/' + otherId + '/accounting?view=detail&asOf=' + capturedAt, headers })
      expect(cashByAsset(oldOwner.json().cash, 'USD').portfolioValue).toBe('105')
      const lifecycleRefresh = async (lifecycle: 'open' | 'closed' | 'resolved', time: string, currentRevision: string,
        winningInstrument: string | null = 'SAMPLE-OPEN:yes', conflict = false) => {
        const resolution = lifecycle === 'resolved' && winningInstrument ? {
          knownAt: '2026-11-26T04:30:00Z', winningInstrument, unitPayout: '1',
        } : undefined
        await writeFile(path, JSON.stringify({ ...dataset, capturedAt: time, markets: dataset.markets.map((row, index) =>
          index === 0 ? { ...row, lifecycle, retrievedAt: time, resolvesAt: '2026-11-26T04:30:00Z',
            tradingClosesAt: '2026-11-26T04:00:00Z', ...(resolution ? { resolution } : {}) } : row) }))
        const server = await buildApp({ database, config: { ...testConfig(), demoDataset: { path, cacheMs: 10_000, allowFixture: true } } })
        openApps.push(server)
        const apply = (revision: string) => server.inject({ method: 'POST', url: '/v1/demo/refresh', headers, payload: { portfolioId, revision } })
        const result = await apply(currentRevision)
        if (conflict) {
          expect(result.statusCode, result.body).toBe(409)
          expect(result.json()).toMatchObject({ error: { code: 'demo_resolution_conflict' } })
          return currentRevision
        }
        expect(result.statusCode, result.body).toBe(200)
        expect(result.json().markets[0].latestRetrievedAt).toBe(new Date(time).toISOString())
        expect(result.json().markets[0].lifecycle).toBe(lifecycle)
        expect((await apply(result.json().revision)).json().revision).toBe(result.json().revision)
        return result.json().revision
      }
      const metadataOnly = await lifecycleRefresh('open', '2026-11-26T03:15:00Z', refresh.json().revision)
      const observedAgain = await lifecycleRefresh('open', '2026-11-26T03:25:00Z', metadataOnly)
      const [stored] = await database.select({ demo: portfolios.demo }).from(portfolios).where(eq(portfolios.id, portfolioId))
      expect(stored?.demo?.priorMarkets).toHaveLength(1)
      expect(stored?.demo?.dataset.markets[0]).toMatchObject({ retrievedAt: '2026-11-26T03:15:00.000Z',
        tradingClosesAt: '2026-11-26T04:00:00.000Z' })
      const afterClose = await lifecycleRefresh('closed', '2026-11-26T04:00:00Z', observedAgain)
      const cashAt = async (asOf: string) => cashByAsset((await get('/accounting?view=detail&asOf=' + asOf)).json().cash, 'USD')
      expect((await cashAt('2026-11-26T04:20:00Z')).balance).toBe('97.2')
      const unverifiedAt = '2026-11-26T04:45:00Z'
      const unverified = await lifecycleRefresh('resolved', unverifiedAt, afterClose, null)
      expect(await cashAt(unverifiedAt)).toMatchObject({ historyCoverage: 'declared_with_unresolved_evidence', balance: null })
      const unverifiedQuery = new URLSearchParams({ from: start, asOf: unverifiedAt, asset: 'USD', accounts: cashByAsset(first.cash, 'USD').account })
      expect((await get('/analytics/performance?' + unverifiedQuery)).json()).toMatchObject({ returns: { twr: { value: null } } })
      const afterResolution = await lifecycleRefresh('resolved', '2026-11-26T05:00:00Z', unverified)
      await lifecycleRefresh('resolved', '2026-11-26T05:10:00Z', afterResolution, 'SAMPLE-OPEN:no', true)
      expect(await cashAt('2026-11-26T05:00:00Z')).toMatchObject({ balance: '109.2', knownRealized: '9.2', historyCoverage: 'simulated_ledger_complete' })
      expect(await cashAt('2026-11-26T05:05:00Z')).toMatchObject({ historyCoverage: 'outside_declared_interval' })
      await performance('2026-11-26T05:00:00Z', '9.2', '0.092')
      const correct = async (action: string, quantity?: string) => {
        const changes = { changes: [{ key: fill.key, action, ...(quantity ? { correction: { quantity } } : {}) }] }
        const update = await post('/accounting/adjustments/preview', changes)
        expect(update.statusCode, update.body).toBe(200)
        expect((await post('/accounting/adjustments/confirm', { ...changes, revision: update.json().revision })).statusCode).toBe(200)
      }
      await correct('correct', '20')
      expect(await cashAt('2026-11-26T05:00:00Z')).toMatchObject({ balance: '114', knownRealized: '14' })
      await performance('2026-11-26T05:00:00Z', '14', '0.14')
      await correct('correct', '10')
      expect(await cashAt('2026-11-26T05:00:00Z')).toMatchObject({ balance: '108', knownRealized: '8' })
      await correct('exclude')
      expect((await cashAt('2026-11-26T05:00:00Z')).balance).toBe('103')
      await performance('2026-11-26T05:00:00Z', '3', '0.03')
      await correct('restore')
      expect((await cashAt('2026-11-26T05:00:00Z')).balance).toBe('108')
      expect((await get('/scenarios/denomination-scenarios/' + saved.json().id)).json().result.indicativeUsd.value).toBe('156.525')
      const clean = await demo(refreshApp, 'POST', { resetFromPortfolioId: portfolioId })
      expect(clean.json()).toMatchObject({ status: 'available' })
      expect(clean.json().portfolioId).not.toBe(portfolioId)
      expect((await demo(refreshApp, 'POST', { resetFromPortfolioId: portfolioId })).statusCode).toBe(409)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('recognizes realized P&L at the posting time in an hourly Net P&L series', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const portfolio = await app.inject({ method: 'POST', url: '/v1/portfolios', headers, payload: { name: 'Intraday net' } })
    const base = '/v1/portfolios/' + portfolio.json().id
    // Basis $40 (100 at 0.40), worth $50 at the period start, sold at noon for $60: realized +20, unrealized −10, net +10.
    const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset',
      'independent,local,cash,2026-11-24T00:00:00Z,,opening_cash,,USD,,,100,,',
      'independent,local,inventory,2026-11-24T00:00:00Z,,opening_inventory,,USD,,,,,',
      'independent,local,entry,2026-11-24T10:00:00Z,,buy,intraday:yes,USD,100,0.40,,0,',
      'independent,local,mark,2026-11-24T17:00:00Z,,mark,intraday:yes,USD,,0.50,,,',
      'independent,local,exit-1,2026-11-25T12:00:00Z,,sell,intraday:yes,USD,40,0.60,,0,',
      'independent,local,exit-2,2026-11-25T12:30:00Z,,sell,intraday:yes,USD,60,0.60,,0,'].join('\n')
    const preview = await app.inject({ method: 'POST', url: base + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const { batchId, reviewRevision } = preview.json()
    expect((await app.inject({ method: 'POST', url: base + '/imports/' + batchId + '/confirm?reviewRevision=' + reviewRevision, headers })).statusCode).toBe(200)
    // A trailing 24 hours that crosses UTC midnight.
    const query = new URLSearchParams({ from: '2026-11-24T18:00:00.000Z', asOf: '2026-11-25T18:00:00.000Z', asset: 'USD', currency: 'USD', translation: 'cutoff',
      view: 'summary', valuationEvidenceMode: 'retrospective', netSeries: 'daily' })
    const response = await app.inject({ method: 'GET', url: base + '/analytics/position-episodes?' + query, headers })
    expect(response.statusCode, response.body).toBe(200)
    const trading = response.json().tradingRealized
    expect(trading).toMatchObject({ amount: '20', unrealizedChange: '-10', net: '10' })
    const points = trading.netPoints as Array<{ at: string; amount: string | null }>
    const value = (at: string) => points.find((point) => point.at === at)?.amount
    expect(points).toHaveLength(26)
    expect(value('2026-11-24T23:59:59.999Z')).toBe('0')
    expect(value('2026-11-25T11:59:59.999Z')).toBe('0')
    // Both exits (one partial) land in the 12:00 hour: realized +20 against the −10 unrealized change, never −10 alone.
    expect(value('2026-11-25T12:59:59.999Z')).toBe('10')
    expect(value('2026-11-25T17:59:59.999Z')).toBe('10')
    expect(points.at(-1)).toEqual({ at: '2026-11-25T18:00:00.000Z', amount: trading.net })
  })

  it('requires only reporting rates for the native buckets present', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const asOf = '2026-11-26T02:00:00Z'
    for (const [assets, rate, value] of [
      [['USD'], '', '100'], [['USD', 'USDC'], '&assumedUsdPerUsdc=0.98', '198'],
      [['USD', 'PUSD'], '&assumedUsdPerPusd=0.97', '197'],
      [['USD', 'USDC', 'PUSD'], '&assumedUsdPerPusd=0.97', null],
      [['USD', 'USDC', 'PUSD'], '&assumedUsdPerPusd=0.97&assumedUsdPerUsdc=0.98', '295'],
    ] as const) {
      const portfolio = await app.inject({ method: 'POST', url: '/v1/portfolios', headers, payload: { name: assets.join(' ') } })
      const base = '/v1/portfolios/' + portfolio.json().id
      const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset',
        ...assets.flatMap((asset) => [
          `independent,local,open-${asset},${asOf},,opening_cash,,${asset},,,100,,`,
          `independent,local,inventory-${asset},${asOf},,opening_inventory,,${asset},,,,,`,
        ])].join('\n')
      const preview = await app.inject({ method: 'POST', url: base + '/imports/preview', headers, payload: { csv } })
      expect(preview.statusCode, preview.body).toBe(200)
      const { batchId, reviewRevision } = preview.json()
      const confirmed = await app.inject({ method: 'POST', url: base + '/imports/' + batchId + '/confirm?reviewRevision=' + reviewRevision, headers })
      expect(confirmed.statusCode, confirmed.body).toBe(200)
      const result = (await app.inject({ method: 'GET', url: base + '/analytics/denominations?asOf=' + asOf + rate, headers })).json()
      expect(result.indicativeUsd?.value ?? null).toBe(value)
      expect(result.conversionAvailability).toBe(value === null ? 'assumption_required' : 'indicative')
    }
  })

  it('binds development Kalshi credentials and values signed inventory with a qualified book mark', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'scevia-kalshi-'))
    try {
      const keyFile = join(directory, 'signer.pem')
      const { privateKey } = generateKeyPairSync('ed25519')
      const pem = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }))
      await writeFile(keyFile, pem, { mode: 0o600 })
      const externalId = kalshiCredentialSourceId('demo', 'test-key', pem)
      let quantity: string | null = '-2.5'
      let revision = new Date(Date.now() - 5000).toISOString()
      let interrupted = false
      let failedDepositState = 'pending'
      let settledAt = '2026-11-22T01:00:00Z'
      const [account, other] = await database.insert(providerAccounts).values([
        { portfolioId: PORTFOLIO_ID, providerCode: 'kalshi', externalAccountId: externalId, kind: 'authenticated_account', label: 'Authorized source' },
        { portfolioId: OTHER_PORTFOLIO_ID, providerCode: 'kalshi', externalAccountId: externalId, kind: 'authenticated_account', label: 'Other tenant' },
      ]).returning()
      const calls: string[] = []
      const app = await buildApp({ database, config: { ...testConfig(), nodeEnv: 'development',
        kalshi: { environment: 'demo', publicAuthorized: true, accountAuthorized: true,
          binding: { accountId: account!.id, portfolioId: PORTFOLIO_ID, keyId: 'test-key', keyFile } } },
        kalshiTransport: async (url, init) => {
          const path = url.pathname.replace('/trade-api/v2', '')
          calls.push(path)
          expect(url.origin).toBe('https://external-api.demo.kalshi.co')
          const signed = new Headers(init.headers).has('kalshi-access-key')
          if (path === '/api_keys') {
            expect(signed).toBe(true)
            return Response.json({ api_keys: [{ api_key_id: 'test-key', scopes: ['read'], subaccount: 0 }] })
          }
          if (path === '/portfolio/balance') {
            expect(signed).toBe(true)
            expect(url.searchParams.get('exchange_index')).toBe('0')
            return Response.json({ balance: 1050, updated_ts: Math.floor(Date.now() / 1000) })
          }
          if (path === '/portfolio/positions') {
            expect(signed).toBe(true)
            if (url.searchParams.has('cursor')) return Response.json({}, { status: 400 })
            return Response.json({ market_positions: quantity === null ? [] : [{ ticker: 'KX-BOOK', exchange_index: 0, position_fp: quantity,
              market_exposure_dollars: '1.25', last_updated_ts: revision }], cursor: interrupted ? 'second' : '' })
          }
          if (path === '/markets/KX-BOOK') {
            expect(signed).toBe(false)
            return Response.json({ market: { ticker: 'KX-BOOK', event_ticker: 'KX-EVENT', title: 'Book example',
              market_type: 'binary', status: 'active', notional_value_dollars: '1', yes_bid_dollars: '0.30',
              yes_ask_dollars: '0.50', yes_bid_size_fp: '10', yes_ask_size_fp: '10' } })
          }
          if (path === '/historical/cutoff') return Response.json({ trades_created_ts: '2026-01-01T00:00:00Z',
            market_settled_ts: '2026-01-01T00:00:00Z' })
          if (path === '/portfolio/fills') {
            const base = { exchange_index: 0, subaccount_number: 0, side: 'yes',
              market_ticker: 'KX-RESOLVED', action: 'buy', outcome_side: 'yes', book_side: 'bid',
              yes_price_dollars: '0.40', no_price_dollars: '0.60', fee_cost: '1' }
            return Response.json({ fills: [
              { ...base, fill_id: 'verified-buy', count_fp: '100', created_time: '2026-11-21T01:00:00Z' },
              { ...base, fill_id: 'fractional-buy', market_ticker: 'KX-FRACTION', count_fp: '2.5',
                fee_cost: '0.10', created_time: '2026-11-23T01:00:00Z' },
              { ...base, fill_id: 'fractional-sale', market_ticker: 'KX-FRACTION', count_fp: '1', action: 'sell',
                book_side: 'ask', outcome_side: 'no', yes_price_dollars: '0.60', no_price_dollars: '0.40',
                fee_cost: '0.02', created_time: '2026-11-24T01:00:00Z' },
            ] })
          }
          if (path === '/historical/fills') return Response.json({ fills: [] })
          if (path === '/markets') return Response.json({ markets: [] })
          if (path === '/markets/KX-RESOLVED' || path === '/markets/KX-FRACTION') return Response.json({ market: {
            ticker: path.split('/').at(-1), event_ticker: 'KX-RESULT', title: 'Resolved example', market_type: 'binary',
            status: 'finalized', result: 'yes', notional_value_dollars: '1', settlement_value_dollars: '1',
          } })
          if (path === '/portfolio/settlements') {
            const base = { exchange_index: 0, market_result: 'yes', no_count_fp: '0', fee_cost: '1' }
            return Response.json({ settlements: [
              { ...base, ticker: 'KX-RESOLVED', yes_count_fp: '100', revenue: 10000, settled_time: settledAt },
              { ...base, ticker: 'KX-FRACTION', yes_count_fp: '1.5', revenue: 150, settled_time: '2026-11-25T01:00:00Z' },
            ] })
          }
          if (path === '/portfolio/deposits') return Response.json({ deposits: [
            { id: 'approved', status: 'applied', type: 'ach', amount_cents: 10000, fee_cents: 0, created_ts: 1795132800, finalized_ts: 1795132900 },
            { id: 'failed', status: failedDepositState, type: 'ach', amount_cents: 50000, fee_cents: 0,
              created_ts: 1795132800, finalized_ts: failedDepositState === 'failed' ? 1795132900 : null },
          ] })
          if (path === '/portfolio/withdrawals') return Response.json({ withdrawals: [] })
          if (path === '/portfolio/credit_history') return Response.json({ credits: [{ credit_id: 'unlinked-credit',
            amount_dollars: '100', type: 'credit', status: 'applied', created_time: '2026-11-22T01:00:00Z' }] })
          if (path === '/historical/positions') return Response.json({ market_positions: [] })
          throw new Error('Unexpected Kalshi path')
        } })
      openApps.push(app)
      const headers = { authorization: `Bearer ${TOKEN}` }
      let requestAddress = 1
      const sync = (id: string, scope = 'current') => app.inject({ method: 'POST', url: '/v1/provider-accounts/' + id + '/sync?scope=' + scope,
        headers, remoteAddress: '127.0.0.' + requestAddress++ })
      expect((await sync(other!.id)).statusCode).toBe(404)
      expect(calls).toEqual([])
      const response = await sync(account!.id)
      expect(response.statusCode, response.body).toBe(200)
      expect(calls).toEqual(['/api_keys', '/portfolio/balance', '/portfolio/positions', '/markets/KX-BOOK'])
      expect(await database.select().from(positionSnapshots).where(eq(positionSnapshots.providerAccountId, account!.id)))
        .toEqual(expect.arrayContaining([expect.objectContaining({ quantity: '2.500000000000000000', averageCostPrice: '0.500000000000000000', markPrice: '0.600000000000000000' })]))
      expect(await database.select().from(priceObservations).where(eq(priceObservations.providerAccountId, account!.id)))
        .toMatchObject([{ price: '0.600000000000000000', priceKind: 'kalshi_retrieved_book_midpoint' }])
      const exposure = await app.inject({ method: 'GET', url: '/v1/portfolios/' + PORTFOLIO_ID + '/analytics/exposure?asset=USD&venue=kalshi&asOf=' + encodeURIComponent(new Date().toISOString()), headers })
      expect(exposure.statusCode, exposure.body).toBe(200)
      expect(exposure.json().reportedExposure).toMatchObject({ knownCashSubtotal: '10.5', knownPositionSubtotal: '1.5',
        knownCombinedSubtotal: '12', portfolioNav: null, eventAllocation: { denominator: '1.5' } })
      expect(exposure.json().reportedExposure.rows).toEqual(expect.arrayContaining([expect.objectContaining({ observedMarketValue: '1.5', providerCoverage: 'partial' })]))
      const scenarios = '/v1/portfolios/' + PORTFOLIO_ID + '/scenarios'
      const preview = await app.inject({ method: 'POST', url: scenarios + '/baseline', headers,
        payload: { mode: 'actual', accounts: [account!.id], venue: 'kalshi', asset: 'USD', asOf: new Date().toISOString(),
          useReportedKalshiSnapshot: true } })
      expect(preview.statusCode, preview.body).toBe(200)
      const baseline = preview.json()
      expect(baseline.buckets).toMatchObject([{ cash: '10.5', inventoryComplete: false, cashObservation: { sourceRecordId: expect.any(String) } }])
      expect(baseline.holdings).toMatchObject([{ quantity: '2.5', basis: null, quantityObservation: { sourceRecordId: expect.any(String) } }])
      const evaluation = await app.inject({ method: 'POST', url: scenarios + '/evaluate', headers, payload: {
        baselineToken: baseline.baselineToken, input: { operations: [{ bucket: baseline.buckets[0].id,
          instrument: baseline.holdings[0].instrument, kind: 'sell', amount: '1', price: '0.6', fee: { mode: 'excluded' } }] },
      } })
      expect(evaluation.statusCode, evaluation.body).toBe(200)
      expect(evaluation.json()).toMatchObject({ status: 'partial', funding: [{ endingCash: '11.1' }],
        availability: { quantities: 'partial', basis: 'partial', valuation: 'partial' },
        positions: [{ quantity: '1.5', value: '0.9' }], bridge: { endingValue: null } })
      expect(await database.select().from(fills).where(eq(fills.providerAccountId, account!.id))).toEqual([])
      const currentLegs = async () => {
        const data = await database.select({ id: positionSnapshots.externalId, quantity: positionSnapshots.quantity }).from(positionSnapshots)
          .where(and(eq(positionSnapshots.providerAccountId, account!.id), eq(positionSnapshots.isCurrent, true)))
        return Object.fromEntries(data.map((row) => [row.id.split(':').at(-1), Number(row.quantity)]))
      }
      expect(await currentLegs()).toEqual({ yes: 0, no: 2.5 })
      const held = (await database.select().from(positionSnapshots).where(eq(positionSnapshots.providerAccountId, account!.id)))
        .find((row) => Number(row.quantity) === 2.5)!
      const mark = new Date(Date.now() + 1000)
      await database.insert(sharedMarketObservations).values({ instrumentId: held.instrumentId, asset: 'USD', method: 'book_midpoint',
        price: '0.8', effectiveAt: mark, retrievedAt: mark, source: 'kalshi_book', revision: 'shared-reported' })
      const repriced = await app.inject({ method: 'GET',
        url: '/v1/portfolios/' + PORTFOLIO_ID + '/analytics/exposure?asset=USD&venue=kalshi&asOf=' + encodeURIComponent(mark.toISOString()), headers })
      expect(repriced.json().reportedExposure).toMatchObject({ knownPositionSubtotal: '2', portfolioNav: null })

      const prior = revision
      revision = new Date(Date.parse(revision) + 1000).toISOString()
      quantity = '3'
      interrupted = true
      expect((await sync(account!.id)).json().status).toBe('partial')
      expect(await currentLegs()).toEqual({ yes: 0, no: 2.5 })
      interrupted = false
      expect((await sync(account!.id)).statusCode).toBe(200)
      expect(await currentLegs()).toEqual({ yes: 3, no: 0 })
      quantity = '-4'
      const latest = revision
      revision = prior
      await sync(account!.id)
      expect(await currentLegs()).toEqual({ yes: 3, no: 0 })
      revision = new Date(Date.parse(latest) + 1000).toISOString()
      await sync(account!.id)
      expect(await currentLegs()).toEqual({ yes: 0, no: 4 })
      quantity = null
      await sync(account!.id)
      expect(await currentLegs()).toEqual({ yes: 0, no: 4 })
      quantity = '0'
      revision = new Date(Date.parse(revision) + 1000).toISOString()
      await sync(account!.id)
      expect(await currentLegs()).toEqual({ yes: 0, no: 0 })
      expect((await sync(account!.id, 'history')).statusCode).toBe(200)
      const root = '/v1/portfolios/' + PORTFOLIO_ID
      const listed = await app.inject({ method: 'GET', url: root + '/accounting/records?account=' + account!.id, headers })
      const candidate = listed.json().items.find((row: { originalReason: string }) => row.originalReason === 'kalshi_final_cash_requires_account_attribution')
      expect(candidate).toBeDefined()
      const change = { changes: [{ key: candidate.key, action: 'include' }] }
      const cashPreview = await app.inject({ method: 'POST', url: root + '/accounting/adjustments/preview', headers, payload: change })
      expect(cashPreview.statusCode, cashPreview.body).toBe(200)
      const confirm = await app.inject({ method: 'POST', url: root + '/accounting/adjustments/confirm', headers,
        payload: { ...change, revision: cashPreview.json().revision } })
      expect(confirm.statusCode, confirm.body).toBe(200)
      const snapshot = (asOf?: string) => app.inject({ method: 'GET', url: root + '/accounting?view=detail'
        + (asOf ? '&asOf=' + encodeURIComponent(asOf) : ''), headers })
      const accounting = await snapshot('2026-11-22T02:00:00Z')
      expect(accounting.statusCode, accounting.body).toBe(200)
      expect(accounting.json().cash).toEqual(expect.arrayContaining([expect.objectContaining({ account: account!.id,
        knownDelta: '159', knownRealized: '59' })]))
      expect(accounting.json().holdings).toEqual(expect.arrayContaining([expect.objectContaining({ account: account!.id, quantity: '0', pending: '0' })]))
      const afterSale = await snapshot('2026-11-24T02:00:00Z')
      expect(afterSale.json().holdings).toEqual(expect.arrayContaining([expect.objectContaining({ account: account!.id,
        quantity: '1.5', basis: '0.66' })]))
      expect(afterSale.json().cash).toEqual(expect.arrayContaining([expect.objectContaining({ knownDelta: '158.48', knownRealized: '59.14' })]))
      failedDepositState = 'failed'
      expect((await sync(account!.id, 'history')).statusCode).toBe(200)
      const afterPayout = await snapshot()
      expect(afterPayout.json().cash).toEqual(expect.arrayContaining([expect.objectContaining({ knownDelta: '159.98', knownRealized: '59.98' })]))
      settledAt = '2026-11-22T02:00:00Z'
      await sync(account!.id, 'history')
      const conflict = await database.select().from(providerActivityFacts).where(and(eq(providerActivityFacts.providerAccountId, account!.id),
        eq(providerActivityFacts.activityType, 'KALSHI_SETTLEMENT_TIME_CONFLICT')))
      expect(conflict).toHaveLength(2)
      expect((await snapshot()).json().cash).toEqual(expect.arrayContaining([expect.objectContaining({ knownDelta: '159.98' })]))

      const beforeReplacement = calls.length
      const replacement = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
      await writeFile(keyFile, replacement, { mode: 0o600 })
      const refused = await sync(account!.id)
      expect(refused.statusCode).toBe(422)
      expect(refused.json().error.code).toBe('kalshi_credential_source_mismatch')
      expect(calls).toHaveLength(beforeReplacement)

    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('reconciles Kalshi fixture fills and Polymarket imports in separate denominations', async () => {
    const nativeMarket = { ticker: 'KX-FIXTURE', event_ticker: 'KX-EVENT', title: 'Synthetic fixture?', market_type: 'binary',
      status: 'active', last_price_dollars: '0.4', notional_value_dollars: '1' }
    const fill = { fill_id: 'fixture-fill', market_ticker: nativeMarket.ticker, action: 'buy', side: 'no', outcome_side: 'no',
      count_fp: '2.5', yes_price_dollars: '0.6', no_price_dollars: '0.4', fee_cost: '0.1', created_time: '2026-11-25T01:00:00Z' }
    const sale = { ...fill, fill_id: 'fixture-maker-exit', action: 'sell', outcome_side: 'yes', book_side: 'bid',
      is_taker: false, count_fp: '1', yes_price_dollars: '0.4', no_price_dollars: '0.6', fee_cost: '0.01', created_time: '2026-11-25T02:00:00Z' }
    let includeSale = false
    let emptyPositions = false
    let interruptPositions = false
    const seen: string[] = []
    const client = new KalshiClient(async (url, request) => {
      expect(request.method).toBe('GET')
      seen.push(url.pathname)
      const path = url.pathname.replace('/trade-api/v2', '')
      if (path === '/markets') return Response.json({ markets: [nativeMarket], cursor: '' })
      if (path === '/markets/KX-FIXTURE') return Response.json({ market: nativeMarket })
      if (path === '/portfolio/fills' || path === '/historical/fills') return Response.json({ fills: includeSale ? [fill, sale] : [fill], cursor: '' })
      if (path === '/historical/positions') return Response.json({ market_positions: [{ ticker: nativeMarket.ticker,
        position_fp: '0', market_exposure_dollars: '0', last_updated_ts: '2026-11-20T00:00:00Z' }], cursor: '' })
      if (path === '/portfolio/positions' && interruptPositions && url.searchParams.get('settlement_status') === 'unsettled') {
        return url.searchParams.has('cursor') ? Response.json({}, { status: 400 }) : Response.json({ market_positions: [], cursor: 'next-position' })
      }
      if (path === '/portfolio/positions') return Response.json({ market_positions: emptyPositions || url.searchParams.get('settlement_status') === 'settled' ? [] :
        [{ ticker: nativeMarket.ticker, position_fp: '-2.5', market_exposure_dollars: '1' }], cursor: '' })
      if (path === '/portfolio/balance') return Response.json({ balance: 9890, updated_ts: 1795568400 })
      if (path === '/portfolio/settlements') return Response.json({ settlements: [], cursor: '' })
      if (path === '/portfolio/deposits') return Response.json({ deposits: [{ id: 'pending-cash', status: 'pending', type: 'ach',
        amount_cents: 250, fee_cents: 0, created_ts: 1795568400 }], cursor: '' })
      if (path === '/portfolio/withdrawals') return Response.json({ withdrawals: [], cursor: '' })
      if (path === '/portfolio/credit_history') return Response.json({ credits: [], cursor: '' })
      throw new Error('Unexpected fixture endpoint')
    })
    const app = await buildApp({ config: testConfig(), database, registry: new ProviderRegistry([new KalshiAdapter(() => client)]),
      kalshiMarketData: new KalshiMarketDataService(client) })
    openApps.push(app)
    const headers = { authorization: `Bearer ${TOKEN}` }
    const fresh = await app.inject({ method: 'POST', url: '/v1/portfolios', headers, payload: { name: 'Two denominations' } })
    const portfolioId = fresh.json().id
    expect(fresh.statusCode).toBe(201)
    const [account] = await database.insert(providerAccounts).values({ portfolioId, providerCode: 'kalshi', externalAccountId: 'kalshi-fixture',
      label: 'Kalshi fixture', kind: 'fixture' }).returning()
    const prefix = '/v1/portfolios/' + portfolioId
    const sync = () => app.inject({ method: 'POST', url: '/v1/provider-accounts/' + account!.id + '/sync', headers })
    const first = await sync()
    expect(first.statusCode, first.body).toBe(200)
    expect(seen).toContain('/trade-api/v2/historical/fills')
    expect(seen).toContain('/trade-api/v2/historical/positions')
    expect(await database.select().from(providerActivityFacts).where(eq(providerActivityFacts.providerAccountId, account!.id)))
      .toEqual(expect.arrayContaining([expect.objectContaining({ activityType: 'HISTORICAL_POSITION' }),
        expect.objectContaining({ activityType: 'CASH_STATUS_OBSERVATION', amount: '2.500000000000000000' })]))
    expect(await database.select().from(fills).where(eq(fills.providerAccountId, account!.id))).toHaveLength(1)
    const current = await app.inject({ method: 'GET', url: prefix + '/positions', headers })
    expect(current.json().items).toMatchObject([{ quantity: '2.500000000000000000' }])
    interruptPositions = true
    const interrupted = await sync()
    expect(interrupted.json().status).toBe('partial')
    expect((await app.inject({ method: 'GET', url: prefix + '/positions', headers })).json().items).toMatchObject([{ quantity: '2.500000000000000000' }])
    interruptPositions = false
    emptyPositions = true
    expect((await sync()).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: prefix + '/positions', headers })).json().items).toEqual([])
    expect(await database.select().from(positionSnapshots).where(and(eq(positionSnapshots.providerAccountId, account!.id),
      eq(positionSnapshots.isCurrent, true)))).toEqual([])
    const catalog = await app.inject({ method: 'POST', url: '/v1/market-catalog/kalshi/resolve', payload: { url: 'https://kalshi.com/events/KX-EVENT' } })
    expect(catalog.json()).toMatchObject({ items: [{ eventTicker: 'KX-EVENT', outcomes: [{ side: 'yes' }, { side: 'no' }] }] })
    const explorer = await app.inject({ method: 'GET', url: '/v1/market-catalog?provider=kalshi&event=KX-EVENT&status=all', headers })
    expect(explorer.statusCode, explorer.body).toBe(200)
    expect(explorer.json()).toMatchObject({ pages: [{ source: 'kalshi_public_market_api',
      items: [{ nativeMarket: 'KX-FIXTURE', nativeEvent: 'KX-EVENT', outcomes: [{ side: 'yes' }, { side: 'no' }],
        classification: { region: { value: 'Unclassified', provenance: 'insufficient_geographic_evidence' } } }],
    }] })

    const expanded = await app.inject({ method: 'POST', url: '/v1/market-catalog/resolve', headers,
      payload: { url: 'https://kalshi.com/events/KX-EVENT' } })
    expect(expanded.json()).toMatchObject({ status: 'event_choices', eventIdentity: 'KX-EVENT' })
    const [canonicalEvent] = await database.select().from(events)
      .where(and(eq(events.providerCode, 'kalshi'), eq(events.externalId, 'KX-EVENT')))
    expect((await app.inject({ url: '/v1/market-events/' + canonicalEvent!.id, headers })).json().navigation)
      .toMatchObject({ kind: 'event', url: 'https://kalshi.com/events/KX-EVENT', source: 'kalshi_public_api' })
    const { bindCatalogLink } = await import('../src/tracking/catalog-navigation.js')
    await bindCatalogLink(database, { provider: 'kalshi', kind: 'event', nativeId: 'KX-EVENT', url: 'https://kalshi.com/events/OTHER' })
    expect((await app.inject({ url: '/v1/market-events/' + canonicalEvent!.id, headers })).json().navigation.url)
      .toBe('https://kalshi.com/events/KX-EVENT')
    const [no] = await database.select().from(instruments).where(eq(instruments.externalId, 'KX-FIXTURE:no'))
    const [observedFill] = await database.select().from(fills).where(eq(fills.providerAccountId, account!.id))
    const mappedImport = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: {
      csv: 'id,time,market,side,action,lots,price,fee\nfixture-fill,2026-11-25T01:00:00Z,KX-FIXTURE,no,buy,2.5,0.4,0.1',
      providerAccountId: account!.id, sourceLinks: { 'fixture-fill': observedFill!.sourceRecordId },
      kalshiMapping: { format: 'kalshi_activity', account: 'mapped', activity: 'fill', units: 'dollars',
        columns: { id: 'id', timestamp: 'time', ticker: 'market', side: 'side', action: 'action', quantity: 'lots', price: 'price', fee: 'fee' } },
    } })
    expect(mappedImport.statusCode, mappedImport.body).toBe(200)
    expect(mappedImport.json()).toMatchObject({ rows: [{ id: 'fixture-fill', instrument: no!.id }] })
    const markAt = new Date().toISOString()
    const csv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,canonical_instrument_id',
      `kalshi,${account!.id},opening,2026-11-24T00:00:00Z,,opening_cash,,USD,,,100,,,`,
      `kalshi,${account!.id},inventory,2026-11-24T00:00:00Z,,opening_inventory,,USD,,,,,,`,
      `kalshi,${account!.id},mark,${markAt},,mark,${no!.id},USD,,0.6,,,,${no!.id}`,
      'polymarket,independent,opening,2026-11-24T00:00:00Z,,opening_cash,,USDC,,,50,,,',
      'polymarket,independent,inventory,2026-11-24T00:00:00Z,,opening_inventory,,USDC,,,,,,',
    ].join('\n')
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const review = preview.json()
    const confirmed = await app.inject({ method: 'POST', url: prefix + '/imports/' + review.batchId + '/confirm?reviewRevision=' + review.reviewRevision, headers })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const asOf = new Date(Date.now() + 1000).toISOString()
    const denominations = prefix + '/analytics/denominations?asOf=' + encodeURIComponent(asOf)
    const native = await app.inject({ method: 'GET', url: denominations, headers })
    expect(native.json()).toMatchObject({ groups: [{ asset: 'USD', value: '100.4' }, { asset: 'USDC', value: '50' }], indicativeUsd: null })
    const reporting = await app.inject({ method: 'GET', url: denominations + '&assumedUsdPerUsdc=0.98', headers })
    expect(reporting.json().indicativeUsd).toMatchObject({ value: '149.4', methodology: 'user_assumed_rate', fundsTransferable: false })
    const risk = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?asset=USD&venue=kalshi&asOf=' + encodeURIComponent(asOf), headers })
    expect(risk.json()).toMatchObject({ exposure: { instruments: [{ quantity: '2.5', basis: '1.1' }] },
      eventRelationshipContext: { availability: 'no_reviewed_relationships', payoffBasis: 'reviewed_contract_constraints', items: [] },
      settlement: { result: { status: 'unavailable' } } })
    const scenario = await app.inject({ method: 'POST', url: prefix + '/scenarios/evaluate', headers, payload: {
      source: { mode: 'actual', accounts: [account!.id], venue: 'kalshi', asOf, asset: 'USD' },
      input: { operations: [{ bucket: JSON.stringify(['kalshi', account!.id]), instrument: no!.id, kind: 'sell', amount: '1',
        price: '0.6', fee: { mode: 'excluded' } }] },
    } })
    expect(scenario.statusCode, scenario.body).toBe(200)
    expect(scenario.json()).toMatchObject({ hypotheticalRealized: '0.16', bridge: { startingValue: '100.4', endingValue: '100.4' } })
    const publicScenario = await app.inject({ method: 'POST', url: prefix + '/scenarios/evaluate', headers, payload: {
      source: { mode: 'scratch', asset: 'USD', asOf, buckets: [{ id: 'usd', account: 'scratch', venue: 'kalshi', cash: '10' }],
        publicOutcomes: [{ url: 'https://kalshi.com/markets/KX-FIXTURE', assetId: 'KX-FIXTURE:no',
          assetIdType: 'kalshi_outcome', captureCurrentQuote: true }] },
      input: { operations: [{ bucket: 'usd', instrument: 'kalshi:KX-FIXTURE:no', kind: 'buy', amount: '1', price: '0.6', fee: { mode: 'excluded' } }] },
    } })
    expect(publicScenario.statusCode, publicScenario.body).toBe(200)
    expect(publicScenario.json()).toMatchObject({ positions: [{ instrument: no!.id, value: '0.6' }], bridge: { endingValue: '10' } })
    includeSale = true
    expect((await sync()).statusCode).toBe(200)
    const roleResearch = await app.inject({ method: 'GET', headers, url: prefix + '/analytics/trade-research?'
      + new URLSearchParams({ asset: 'USD', accounts: account!.id, from: '2026-11-25T00:00:00Z',
        asOf: '2026-11-25T05:00:00Z', liquidityRole: 'maker', groupBy: 'liquidityRole' }) })
    expect(roleResearch.statusCode, roleResearch.body).toBe(200)
    expect(roleResearch.json()).toMatchObject({ sampleCount: 1, liquidityRoleCoverage: { maker: 1, taker: 0, unknown: 0 },
      groups: [{ id: 'maker', knownNetRealized: '0.15' }], items: [{ liquidityRole: 'maker', realized: '0.15' }] })

  })

  it('returns authorized performance and reviewed settlement risk from persisted accounting evidence', async () => {
    await new IngestionService(database, providerRegistry).syncProviderAccount(SNAPSHOT_ACCOUNT_ROW_ID)
    const legs = await database.select({ id: instruments.id, external: instruments.externalId, market: instruments.marketId })
      .from(instruments)
    const yes = legs.find((row) => row.external === 'leg-river-yes')!
    const no = legs.find((row) => row.external === 'leg-river-no')!
    await database.insert(reviewedBinaryRules).values({ marketId: yes.market, yesInstrumentId: yes.id, noInstrumentId: no.id,
      assetCode: 'USDC', evidence: 'Reviewed deterministic fixture binary rules', reviewedAt: new Date('2026-11-01T00:00:00Z') })
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const csv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,coverage_through,canonical_instrument_id',
      'isolated,performance,cash,2026-11-01T00:00:00Z,,opening_cash,,USD,,,1000,,,,',
      'isolated,performance,inventory,2026-11-01T00:00:00Z,,opening_inventory,,USD,,,,,,,',
      'isolated,performance,history,2026-11-01T00:00:00Z,,history_complete,,USD,,,,,,2026-11-09T00:00:00Z,',
      'isolated,performance,growth1,2026-11-02T00:00:00Z,,reward,,USD,,,100,,,,',
      'isolated,performance,deposit,2026-11-03T00:00:00Z,,deposit,,USD,,,1000,,,,',
      'isolated,performance,growth2,2026-11-04T00:00:00Z,,reward,,USD,,,105,,,,',
      'isolated,risk,cash,2026-11-01T00:00:00Z,,opening_cash,,USDC,,,0,,,,',
      'isolated,risk,inventory,2026-11-01T00:00:00Z,,opening_inventory,,USDC,,,,,,,',
      `isolated,risk,open-y,2026-11-01T00:00:00Z,,opening_position,${yes.id},USDC,100,,60,,,,${yes.id}`,
      `isolated,risk,open-n,2026-11-01T00:00:00Z,,opening_position,${no.id},USDC,80,,32,,,,${no.id}`,
      `isolated,risk,mark-y,2026-11-04T00:00:00Z,,mark,${yes.id},USDC,,0.6,,,,,${yes.id}`,
      `isolated,risk,mark-n,2026-11-04T00:00:00Z,,mark,${no.id},USDC,,0.4,,,,,${no.id}`,
      'second-venue,risk,other-cash,2026-11-01T00:00:00Z,,opening_cash,,USD,,,100,,,,',
      `isolated,unmapped,local-holding,2026-11-01T00:00:00Z,,opening_position,${yes.id},USDC,100,,60,,,,`,
      `isolated,unmapped,local-mark,2026-11-04T00:00:00Z,,mark,${yes.id},USDC,,0.6,,,,,`,
    ].join('\n')
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const review = preview.json()
    const confirm = await app.inject({ method: 'POST', url: prefix + '/imports/' + review.batchId + '/confirm?reviewRevision=' + review.reviewRevision, headers })
    expect(confirm.statusCode, confirm.body).toBe(200)
    const from = '2026-11-01T00:00:00Z'
    const asOf = '2026-11-04T00:00:00Z'
    const perfQuery = new URLSearchParams({ asset: 'USD', from, asOf, accounts: 'performance' })
    const perf = await app.inject({ method: 'GET', url: prefix + '/analytics/performance?' + perfQuery, headers })
    expect(perf.statusCode, perf.body).toBe(200)
    expect(perf.json()).toMatchObject({ returns: { twr: { value: '0.155' } }, bridge: { netInvestmentGain: { value: '205' } } })
    const riskQuery = new URLSearchParams({ asset: 'USDC', asOf, accounts: 'risk', venue: 'isolated' })
    const risk = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + riskQuery, headers })
    expect(risk.statusCode, risk.body).toBe(200)
    expect(risk.json().settlement.result).toMatchObject({ reference: '92', worst: { payout: '80' }, best: { payout: '100' } })
    expect(risk.json().settlement.result).toMatchObject({ status: 'exact', basis: 'mathematical_model',
      best: { contributions: expect.arrayContaining([{ market: yes.market, venue: 'isolated', account: 'risk',
        instrument: yes.id, payout: '100', changeFromReference: '40' }]) },
      events: [{ outcomes: [{ jointlyFeasible: true }, { jointlyFeasible: true }] }] })
    const combined = new URLSearchParams({ asset: 'USDC', asOf, accounts: 'risk' })
    const combinedRisk = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + combined, headers })
    const combinedPerf = await app.inject({ method: 'GET', url: prefix + '/analytics/performance?' + combined + '&from=' + encodeURIComponent(from), headers })
    expect(combinedRisk.statusCode, combinedRisk.body).toBe(200)
    expect(combinedPerf.statusCode, combinedPerf.body).toBe(200)
    expect(combinedPerf.json().ending.value).toBeNull()
    expect(combinedRisk.json()).toMatchObject({ allocationBases: { cashInclusive: { denominator: null, availability: 'unavailable' } },
      settlement: { cashInclusive: null } })
    expect(combinedRisk.json().allocationBases.cashInclusive.rows).toContainEqual({ id: 'cash', kind: 'cash', value: '0', weight: null })

    const local = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' +
      new URLSearchParams({ asset: 'USDC', asOf, accounts: 'unmapped' }), headers })
    expect(local.statusCode, local.body).toBe(200)
    expect(local.json()).toMatchObject({ exposure: { instruments: [{ instrument: yes.id, market: null, event: null }] },
      allocation: { byInstrument: { denominator: '60' }, byMarket: { denominator: null },
        byEvent: { denominator: null, concentration: null, mappingCoverage: { unmappedKnownValue: '60', unmappedHoldings: 1 } } },
      settlement: { result: { status: 'unavailable', reason: 'no_supported_groups' } } })
    const conditional = await app.inject({ method: 'POST', url: prefix + '/analytics/conditional-settlement', headers,
      payload: { venue: 'isolated', account: 'risk', asOf, asset: 'USDC', yes: yes.id, no: no.id, unitPayout: '2' } })
    expect(conditional.statusCode, conditional.body).toBe(200)
    expect(conditional.json()).toMatchObject({
      scope: 'user_declared_contract_known_selected_quantities', result: { worst: { payout: '160' }, best: { payout: '200' } },
    })
    const assets = await app.inject({ method: 'GET', url: prefix + '/analytics/scope', headers })
    expect(assets.json().accounts).toContainEqual(expect.objectContaining({ id: 'risk', assets: ['USDC'] }))
    const beforeMark = new URLSearchParams({ asset: 'USDC', asOf: '2026-11-03T00:00:00Z', accounts: 'risk' })
    const historicalRisk = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + beforeMark, headers })
    expect(historicalRisk.json().settlement.result).toMatchObject({ reference: null, worst: { payout: '80', changeFromReference: null } })
    const sampled = new URLSearchParams(perfQuery)
    sampled.set('sampling', 'monthly')
    const monthly = await app.inject({ method: 'GET', url: prefix + '/analytics/performance?' + sampled, headers })
    expect(monthly.json().returns).toEqual(perf.json().returns)
    expect(monthly.json().periodicReturns).toEqual(perf.json().periodicReturns)
    expect(monthly.json().periodicReturns.monthly).toMatchObject([{ partial: true, knownNetExternalFlows: '1000',
      twr: { value: '0.155', quality: 'reconstructed_selected_value' } }])
    expect(risk.json()).toMatchObject({ catalogRevision: expect.any(String), snapshotRevision: expect.any(String),
      settlementEvidenceRevision: expect.any(String), context: { coverageRevision: expect.any(String),
        accountIdentities: [{ venue: 'isolated', account: 'risk', knownAssets: ['USDC'], selectedAssetEvidence: 'observed' }] } })
    expect(monthly.json().history).toHaveLength(2)
    const recordPage = await app.inject({ method: 'GET', url: prefix + '/accounting/records?search=growth2', headers })
    const change = { changes: [{ key: recordPage.json().items[0].key, action: 'exclude' }] }
    const adjustment = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: change })
    expect(adjustment.statusCode).toBe(200)
    const applied = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers,
      payload: { ...change, revision: adjustment.json().revision } })
    expect(applied.statusCode).toBe(200)
    const revised = await app.inject({ method: 'GET', url: prefix + '/analytics/performance?' + perfQuery, headers })
    expect(revised.json()).toMatchObject({ context: { accountingScope: 'user_selected' }, returns: { twr: { value: '0.1' } } })
    expect(revised.json().context.evidenceRevision).not.toBe(perf.json().context.evidenceRevision)
    const scenarioUrl = prefix + '/scenarios'
    const frozenSource = { mode: 'actual', asset: 'USDC', asOf, accounts: ['risk'], venue: 'isolated' }
    const draft = await app.inject({ method: 'POST', url: scenarioUrl + '/baseline', headers, payload: frozenSource })
    expect(draft.statusCode, draft.body).toBe(200)
    const baselineToken = draft.json().baselineToken
    const frozen = await app.inject({ method: 'POST', url: scenarioUrl, headers, payload: { name: 'Frozen',
      source: { mode: 'actual', asset: 'USDC', asOf, accounts: ['risk'], venue: 'isolated' }, input: {} } })
    expect(frozen.statusCode, frozen.body).toBe(201)
    const frozenId = frozen.json().id
    const withIndependentCapital = await app.inject({ method: 'POST', url: scenarioUrl + '/evaluate', headers, payload: {
      scenarioId: frozenId, input: {
        hypotheticalBuckets: [{ id: 'hypothetical:new', account: 'new', venue: 'abstract', asset: 'USDC', startingCapital: '1000' }],
        operations: [{ bucket: 'hypothetical:new', instrument: yes.id, kind: 'buy', amount: '10', price: '0.6', fee: { mode: 'excluded' } }],
      },
    } })
    expect(withIndependentCapital.statusCode, withIndependentCapital.body).toBe(200)
    expect(withIndependentCapital.json()).toMatchObject({ funding: [
      { actualOrScratchStartingCash: '0', endingCash: '0' }, { hypotheticalStartingCapital: '1000', endingCash: '994' },
    ] })
    const unchangedScenario = await app.inject({ method: 'GET', url: scenarioUrl + '/' + frozenId, headers })
    expect(unchangedScenario.json().baseline.buckets).toHaveLength(1)
    const mappedRows = await app.inject({ method: 'GET', url: prefix + '/accounting/records?search=open-y', headers })
    const mappedEdit = { changes: [{ key: mappedRows.json().items[0].key, action: 'correct', correction: { quantity: '110' } }] }
    const mappedPreview = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: mappedEdit })
    expect(mappedPreview.statusCode, mappedPreview.body).toBe(200)
    const mappedConfirm = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers,
      payload: { ...mappedEdit, revision: mappedPreview.json().revision } })
    expect(mappedConfirm.statusCode, mappedConfirm.body).toBe(200)
    const correctedRisk = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + riskQuery, headers })
    expect(correctedRisk.json().settlement.result).toMatchObject({ status: 'exact', best: { payout: '110' } })
    expect(correctedRisk.json().context.evidenceRevision).not.toBe(risk.json().context.evidenceRevision)
    const draftEval = async (token: string, input = {}) => app.inject({ method: 'POST', url: scenarioUrl + '/evaluate', headers,
      payload: { baselineToken: token, input } })
    for (const changes of [{}, { funding: [{ bucket: JSON.stringify(['isolated', 'risk']), added: '5' }] }]) {
      const result = await draftEval(baselineToken, changes)
      expect(result.statusCode, result.body).toBe(200)
      expect(result.json().settlement.verified.result).toMatchObject({ best: { payout: '100' } })
    }
    const draftExtension = await app.inject({ method: 'POST', url: scenarioUrl + '/baseline/instruments', headers,
      payload: { baselineToken, local: [{ id: 'local:new', mark: '0.2' }] } })
    expect(draftExtension.statusCode, draftExtension.body).toBe(200)
    expect(draftExtension.json().holdings).toEqual(draft.json().holdings)
    const extendedToken = draftExtension.json().baselineToken
    const savedDraft = await app.inject({ method: 'POST', url: scenarioUrl, headers, payload: {
      baselineToken: extendedToken, name: 'Reviewed baseline', input: {}, source: draftExtension.json().baselineSource,
    } })
    expect(savedDraft.statusCode, savedDraft.body).toBe(201)
    expect(savedDraft.json().baseline.holdings).toEqual(draft.json().holdings)
    const ownerPortfolio = await app.inject({ method: 'POST', url: '/v1/portfolios', headers, payload: { name: 'Separate context' } })
    const wrongTokenPortfolio = await app.inject({ method: 'POST', url: '/v1/portfolios/' + ownerPortfolio.json().id + '/scenarios/evaluate',
      headers, payload: { baselineToken, input: {} } })
    expect(wrongTokenPortfolio.json()).toMatchObject({ error: { code: 'baseline_preview_unavailable' } })
    expect((await draftEval('0'.repeat(64))).json()).toMatchObject({ error: { code: 'baseline_preview_unavailable' } })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
    try {
      expect((await draftEval(baselineToken)).json()).toMatchObject({ error: { code: 'baseline_preview_expired' } })
    } finally { clock.mockRestore() }
    const fixedResult = await app.inject({ method: 'POST', url: scenarioUrl + '/evaluate', headers, payload: { scenarioId: frozenId } })
    expect(fixedResult.statusCode, fixedResult.body).toBe(200)
    expect(fixedResult.json().settlement.verified.result).toMatchObject({ best: { payout: '100' } })
    const previewRebase = await app.inject({ method: 'POST', url: scenarioUrl + '/' + frozenId + '/rebase', headers,
      payload: { asOf, revision: 1 } })
    expect(previewRebase.statusCode, previewRebase.body).toBe(200)
    expect(previewRebase.json()).toMatchObject({ changed: true, result: { settlement: { verified: { result: { best: { payout: '110' } } } } } })
    const rebased = await app.inject({ method: 'POST', url: scenarioUrl + '/' + frozenId + '/rebase', headers,
      payload: { asOf, revision: 1, previewToken: previewRebase.json().previewToken } })
    expect(rebased.statusCode, rebased.body).toBe(200)
    expect(rebased.json().revision).toBe(2)
    const markRecords = await app.inject({ method: 'GET', url: prefix + '/accounting/records?search=mark-y', headers })
    const changeMark = { changes: [{ key: markRecords.json().items[0].key, action: 'correct', correction: { price: '0.65' } }] }
    const markPreview = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: changeMark })
    expect(markPreview.statusCode, markPreview.body).toBe(200)
    const markSaved = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers,
      payload: { ...changeMark, revision: markPreview.json().revision } })
    expect(markSaved.statusCode, markSaved.body).toBe(200)
    const fresh = await app.inject({ method: 'POST', url: scenarioUrl, headers, payload: { name: 'New holding marks', source: frozenSource, input: {} } })
    expect(fresh.statusCode, fresh.body).toBe(201)
    const comparable = await app.inject({ method: 'POST', url: scenarioUrl + '/compare', headers,
      payload: { scenarioIds: [frozenId, fresh.json().id] } })
    expect(comparable.json()).toMatchObject({ compatibility: { sameFinancialBaseline: true, sameActualValuationReferences: false } })
    const originalRules = await database.select().from(reviewedBinaryRules)
    const bucket = JSON.stringify(['isolated', 'risk'])
    const sell = { bucket, instrument: yes.id, kind: 'sell', amount: '100', price: '0.6', fee: { mode: 'excluded' } }
    const toClose = await app.inject({ method: 'POST', url: scenarioUrl, headers, payload: { name: 'Sell held shares',
      source: { mode: 'actual', asset: 'USDC', asOf, accounts: ['risk'], venue: 'isolated' },
      input: { operations: [sell] } } })
    expect(toClose.statusCode, toClose.body).toBe(201)
    const reduce = { changes: [{ ...mappedEdit.changes[0], correction: { quantity: '50' } }] }
    const reducePreview = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: reduce })
    const reduced = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers,
      payload: { ...reduce, revision: reducePreview.json().revision } })
    expect(reduced.statusCode, reduced.body).toBe(200)
    const rebaseUrl = scenarioUrl + '/' + toClose.json().id + '/rebase'
    const conflict = await app.inject({ method: 'POST', url: rebaseUrl, headers, payload: { asOf, revision: 1 } })
    expect(conflict.json()).toMatchObject({ limitation: 'short_sale_unsupported', conflicts: [{ operationIndex: 0, reason: 'short_sale_unsupported' }],
      changes: { holdings: [{ before: { quantity: '110' }, after: { quantity: '50' } }] } })
    const resolution = { operations: [{ ...sell, amount: '40' }] }
    const rejectedConfirmation = await app.inject({ method: 'POST', url: rebaseUrl, headers,
      payload: { asOf, revision: 1, input: resolution, previewToken: conflict.json().previewToken } })
    expect(rejectedConfirmation.statusCode).toBe(409)
    const resolvedPreview = await app.inject({ method: 'POST', url: rebaseUrl, headers, payload: { asOf, revision: 1, input: resolution } })
    expect(resolvedPreview.json()).toMatchObject({ conflicts: [], result: { operations: [{ proposedQuantity: '10' }] } })
    const resolvedConfirmation = await app.inject({ method: 'POST', url: rebaseUrl, headers,
      payload: { asOf, revision: 1, input: resolution, previewToken: resolvedPreview.json().previewToken } })
    expect(resolvedConfirmation.statusCode, resolvedConfirmation.body).toBe(200)
    expect(resolvedConfirmation.json()).toMatchObject({ revision: 2, input: { operations: [{ amount: '40' }] } })
    expect(await database.select().from(reviewedBinaryRules)).toEqual(originalRules)
    const actualAfterRebase = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + riskQuery, headers })
    expect(actualAfterRebase.json().exposure.instruments).toContainEqual(expect.objectContaining({ instrument: yes.id, quantity: '50' }))
    const remove = { changes: [{ key: mappedRows.json().items[0].key, action: 'exclude' }] }
    const removePreview = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: remove })
    const removed = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers,
      payload: { ...remove, revision: removePreview.json().revision } })
    expect(removed.statusCode, removed.body).toBe(200)
    const afterClose = await app.inject({ method: 'POST', url: rebaseUrl, headers, payload: { asOf, revision: 2 } })
    expect(afterClose.json()).toMatchObject({ changes: { holdings: [{ before: { quantity: '50' }, after: null }] },
      candidate: { instruments: expect.arrayContaining([expect.objectContaining({ id: yes.id })]) },
      conflicts: [{ reason: 'short_sale_unsupported' }] })
    const denied = await app.inject({ method: 'GET', url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/analytics/exposure?` + riskQuery, headers })
    expect(denied.statusCode).toBe(404)
    riskQuery.set('accounts', 'missing')
    const wrongAccount = await app.inject({ method: 'GET', url: prefix + '/analytics/exposure?' + riskQuery, headers })
    expect(wrongAccount.statusCode).toBe(422)
  })

  it('freezes an explicitly selected outcome from a supported public link', async () => {
    const requests: string[] = []
    let noQuote = '0.4'
    const marketData = new PolymarketMarketDataService(new PolymarketHttpClient(async (url) => {
      requests.push(String(url))
      const info = { id: 'm', slug: 'market-fixture', conditionId: 'condition', question: 'Fixture question?',
        version: 'v1', outcomes: ['Yes', 'No'], clobTokenIds: ['101', '102'], active: true,
        feesEnabled: true, feeSchedule: { rate: '0.05', exponent: 1, takerOnly: true } }
      return new Response(JSON.stringify(String(url).includes('markets/slug') ? info : { '101': '0.6', '102': noQuote }),
        { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const app = await buildApp({ config: testConfig(), database, marketData })
    openApps.push(app)
    const headers = { authorization: `Bearer ${TOKEN}` }
    const url = `/v1/portfolios/${PORTFOLIO_ID}/scenarios`
    const response = await app.inject({ method: 'POST', url, headers, payload: {
      name: 'Public outcome', source: { mode: 'scratch', asOf: '2026-11-01T00:00:00Z', asset: 'USDC',
        buckets: [{ id: 'a', venue: 'polymarket', account: 'a', cash: '100' }],
        publicOutcomes: [{ url: 'https://polymarket.com/market/market-fixture', assetIdType: 'clob_token_id', assetId: '102' }] },
      input: { marks: [{ instrument: 'polymarket:clob_token_id:102', price: '0.4' }],
        operations: [{ bucket: 'a', instrument: 'polymarket:clob_token_id:102', kind: 'buy', amount: '10', price: '0.4', fee: { mode: 'provider', role: 'taker' } }] },
    } })
    expect(response.statusCode, response.body).toBe(201)
    expect(response.json().baseline.instruments).toMatchObject([{ id: 'polymarket:clob_token_id:102', outcome: 'No',
      mark: null, settlementAsset: 'USDC', feeSchedule: { rate: '0.05' } }])
    const roundTrips = requests.length
    const evaluated = await app.inject({ method: 'POST', url: url + '/evaluate', headers, payload: { scenarioId: response.json().id } })
    expect(evaluated.statusCode, evaluated.body).toBe(200)
    expect(evaluated.json()).toMatchObject({ bridge: { endingValue: '99.88', unexplained: '0' },
      operations: [{ feeAmount: '0.12' }], settlement: { verified: { unsupported: [expect.any(String)] } } })
    expect(requests.length).toBe(roundTrips)
    const [event] = await database.insert(events).values({ providerCode: 'polymarket', externalId: 'test-public-event', name: 'Public event' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: 'polymarket', externalId: 'condition',
      eventId: event!.id, title: 'Public fixture', lifecycle: 'open', settlementAssetCode: 'USDC' }).returning()
    const canonical = await database.insert(instruments).values([
      { marketId: market!.id, externalId: '101', outcomeName: 'Yes' }, { marketId: market!.id, externalId: '102', outcomeName: 'No' },
    ]).returning()
    const source = { mode: 'scratch', asOf: '2026-11-01T00:00:00Z', asset: 'USDC', catalog: canonical.map((row) => row.id),
      buckets: [{ id: 'a', venue: 'polymarket', account: 'a', cash: '100' }],
      publicOutcomes: ['101', '102'].map((assetId) => ({ url: 'https://polymarket.com/market/market-fixture',
        assetIdType: 'clob_token_id', assetId, captureCurrentQuote: true })) }
    const preview = await app.inject({ method: 'POST', url: url + '/baseline', headers, payload: source })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().instruments).toHaveLength(2)
    expect(preview.json().instrumentAliases).toMatchObject({ 'polymarket:clob_token_id:102': canonical[1]!.id })
    expect(preview.json().instruments).toContainEqual(expect.objectContaining({ id: canonical[1]!.id, mark: '0.4', markSource: 'assumed_current_quote' }))
    const beforeSave = requests.length
    noQuote = '0.42'
    const unsaved = await app.inject({ method: 'POST', url: url + '/evaluate', headers,
      payload: { baselineToken: preview.json().baselineToken, input: { operations: [{ bucket: 'a',
        instrument: 'polymarket:clob_token_id:102', kind: 'buy', amount: '5', price: '0.4', fee: { mode: 'excluded' } }] } } })
    expect(unsaved.statusCode, unsaved.body).toBe(200)
    expect(unsaved.json().positions[0]).toMatchObject({ mark: '0.4', value: '2' })
    expect(requests.length).toBe(beforeSave)
    const conditional = await app.inject({ method: 'POST', url, headers, payload: { name: 'Captured', source,
      baselineToken: preview.json().baselineToken, input: { operations: [{ bucket: 'a', instrument: 'polymarket:clob_token_id:102',
        kind: 'buy', amount: '5', price: '0.4', fee: { mode: 'excluded' } }],
        rules: [{ id: 'conditional-market', yes: 'polymarket:clob_token_id:101', no: canonical[1]!.id, asset: 'USDC' }] } } })
    expect(conditional.statusCode, conditional.body).toBe(201)
    expect(requests.length).toBe(beforeSave)
    const mixed = await app.inject({ method: 'POST', url: url + '/evaluate', headers, payload: { scenarioId: conditional.json().id } })
    expect(mixed.statusCode, mixed.body).toBe(200)
    expect(mixed.json()).toMatchObject({ valuationBasis: 'mixed_current_quote_assumption',
      operations: [{ instrument: canonical[1]!.id }], settlement: {
        verified: { result: { status: 'unavailable' } }, conditional: { result: { best: { payout: '5' } } },
      } })
    const mismatch = await app.inject({ method: 'POST', url: url + '/evaluate', headers, payload: {
      source: { ...source, publicOutcomes: [], buckets: [{ id: 'a', venue: 'kalshi', account: 'a', cash: '100' }] },
      input: { operations: [{ bucket: 'a', instrument: canonical[0]!.id, kind: 'buy', amount: '5', price: '0.4', fee: { mode: 'excluded' } }] },
    } })
    expect(mismatch.json()).toMatchObject({ error: { code: 'instrument_venue_mismatch' } })
  })

  it('combines frozen denomination evaluations without letting one venue fund another', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const url = `/v1/portfolios/${PORTFOLIO_ID}/scenarios`
    const asOf = '2026-11-01T00:00:00Z'
    const part = async (asset: string, venue: string, quantity: string) => {
      const key = 'local:' + venue
      const preview = await app.inject({ method: 'POST', url: url + '/baseline', headers, payload: {
        asset, asOf, mode: 'scratch', buckets: [{ id: venue, account: venue, venue, cash: '100' }],
        local: [{ id: key, mark: '0.40' }],
      } })
      expect(preview.statusCode, preview.body).toBe(200)
      return { baselineToken: preview.json().baselineToken, input: { operations: [{
        bucket: venue, instrument: key, kind: 'buy', amount: quantity, price: '0.40', fee: { mode: 'fixed', value: '1' },
      }] } }
    }
    const usd = await part('USD', 'kalshi', '100')
    const usdc = await part('USDC', 'polymarket', '50')
    const evaluate = (components: unknown[]) => app.inject({ method: 'POST', url: url + '/evaluate-denominations', headers,
      payload: { components, assumedUsdPerUnit: { USDC: '0.98' } } })
    const result = await evaluate([usd, usdc])
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json()).toMatchObject({ indicativeUsd: { value: '196.02' }, fundingTransfers: false,
      components: [{ asset: 'USD', funding: [{ endingCash: '59' }] }, { asset: 'USDC', funding: [{ endingCash: '79' }] }] })
    const underfunded = await evaluate([usd, await part('USDC', 'polymarket', '300')])
    expect(underfunded.json()).toMatchObject({ indicativeUsd: null,
      components: [{ asset: 'USD', additionalCapitalRequired: '0' }, { asset: 'USDC', additionalCapitalRequired: '21' }] })
    const path = url + '/denomination-scenarios'
    const bundle = { components: [usd, usdc], assumedUsdPerUnit: { USDC: '0.98' }, name: 'Cross-platform',
      previewDigest: result.json().previewDigest }
    const saved = await app.inject({ method: 'POST', url: path, headers, payload: bundle })
    expect(saved.statusCode, saved.body).toBe(201)
    const { id } = saved.json()
    const secondApp = await createTestApp()
    const resumed = await secondApp.inject({ method: 'GET', url: path + '/' + id, headers })
    expect(resumed.json().result.indicativeUsd.value).toBe('196.02')
    const duplicate = await secondApp.inject({ method: 'POST', url: path + '/' + id + '/duplicate', headers, payload: { name: 'Duplicate' } })
    expect(duplicate.statusCode, duplicate.body).toBe(201)
    const comparison = await app.inject({ method: 'POST', url: path + '/compare', headers,
      payload: { scenarioIds: [id, duplicate.json().id] } })
    expect(comparison.json()).toMatchObject({ compatibleAssets: true, sameReportingAssumptions: true })
    const changed = await app.inject({ method: 'POST', url: path + '/' + id + '/instruments', headers,
      payload: { asset: 'USD', revision: 1, local: [{ id: 'local:extension', mark: '0.55' }] } })
    expect(changed.statusCode, changed.body).toBe(200)
    const remove = (revision: number) => app.inject({ method: 'POST', url: path + '/' + id + '/delete', headers, payload: { revision } })
    expect((await remove(1)).statusCode).toBe(409)
    expect((await remove(2)).statusCode).toBe(204)

  })

  it('persists isolated scratch scenarios with explicit revisions and unsaved evaluation', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const url = `/v1/portfolios/${PORTFOLIO_ID}/scenarios`
    const asOf = '2026-11-01T00:00:00Z'
    const payload = { name: 'Scratch', source: { mode: 'scratch', asset: 'USD', asOf,
      buckets: [{ id: 'a', venue: 'local', account: 'a', cash: '100' }], local: [{ id: 'local:yes', mark: '0.6' }] },
    input: { operations: [{ bucket: 'a', instrument: 'local:yes', kind: 'buy', amount: '100', price: '0.6', fee: { mode: 'fixed', value: '1' } }] } }
    const created = await app.inject({ method: 'POST', url, headers, payload })
    expect(created.statusCode, created.body).toBe(201)
    const { id } = created.json()
    const evaluated = await app.inject({ method: 'POST', url: url + '/evaluate', headers, payload: { scenarioId: id } })
    expect(evaluated.statusCode, evaluated.body).toBe(200)
    expect(evaluated.json()).toMatchObject({ status: 'calculated', bridge: { endingValue: '99' }, funding: [{ endingCash: '39' }] })
    const rename = await app.inject({ method: 'PATCH', url: url + '/' + id, headers, payload: { name: 'Alternative', revision: 1 } })
    expect(rename.statusCode, rename.body).toBe(200)
    expect(rename.json()).toMatchObject({ name: 'Alternative', revision: 2 })
    const stale = await app.inject({ method: 'PATCH', url: url + '/' + id, headers, payload: { name: 'Old', revision: 1 } })
    expect(stale.statusCode).toBe(409)
    const duplicate = await app.inject({ method: 'POST', url: url + '/' + id + '/duplicate', headers, payload: { name: 'Copy' } })
    expect(duplicate.statusCode, duplicate.body).toBe(201)
    const comparison = await app.inject({ method: 'POST', url: url + '/compare', headers, payload: { scenarioIds: [id, duplicate.json().id] } })
    expect(comparison.statusCode, comparison.body).toBe(200)
    expect(comparison.json()).toMatchObject({ compatibility: { sameAsset: true, sameBaseline: true } })
    const rejected = await app.inject({ method: 'GET', url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/scenarios/${id}`, headers })
    expect(rejected.statusCode).toBe(404)
    const extended = await app.inject({ method: 'POST', url: url + '/' + id + '/instruments', headers,
      payload: { revision: 2, local: [{ id: 'local:no', mark: '0.4' }] } })
    expect(extended.statusCode, extended.body).toBe(200)
    expect(extended.json()).toMatchObject({ revision: 3, baseline: { buckets: [{ cash: '100' }],
      instruments: [{ id: 'local:yes' }, { id: 'local:no' }] } })
    const differentCatalog = await app.inject({ method: 'POST', url: url + '/compare', headers, payload: { scenarioIds: [id, duplicate.json().id] } })
    expect(differentCatalog.json()).toMatchObject({ compatibility: { sameBaseline: false, sameFinancialBaseline: true, sameAccountScope: true } })
    const alternate = async (value: string) => app.inject({ method: 'POST', url, headers, payload: { ...payload,
      input: { operations: [{ ...payload.input.operations[0], fee: { mode: 'rate', value } }] } } })
    const onePercent = await alternate('0.01')
    const fivePercent = await alternate('0.05')
    expect(onePercent.statusCode, onePercent.body).toBe(201)
    expect(fivePercent.statusCode, fivePercent.body).toBe(201)
    const rates = await app.inject({ method: 'POST', url: url + '/compare', headers,
      payload: { scenarioIds: [onePercent.json().id, fivePercent.json().id] } })
    expect(rates.json()).toMatchObject({ compatibility: { sameFeeMethodology: true, sameFeeAssumptions: false } })
    const deleted = await app.inject({ method: 'POST', url: url + '/' + id + '/delete', headers, payload: { revision: 3 } })
    expect(deleted.statusCode, deleted.body).toBe(204)
  })

  it('loads 30 independent reviewed markets through the authorized exposure API', async () => {
    const marketsToCreate = Array.from({ length: 30 }, (_, index) => 'depth-' + index)
    const eventRows = await database.insert(events).values(marketsToCreate.map((externalId) => ({
      providerCode: 'scale-fixture', externalId, name: externalId,
    }))).returning()
    const marketRows = await database.insert(markets).values(eventRows.map((event) => ({
      providerCode: 'scale-fixture', externalId: event.externalId, eventId: event.id, title: event.name, lifecycle: 'open',
    }))).returning()
    const outcomes = await database.insert(instruments).values(marketRows.flatMap((market) => ['yes', 'no'].map((outcome) => ({
      marketId: market.id, externalId: outcome, outcomeName: outcome,
    })))).returning()
    await database.insert(reviewedBinaryRules).values(marketRows.map((market) => ({
      marketId: market.id, yesInstrumentId: outcomes.find((row) => row.marketId === market.id && row.externalId === 'yes')!.id,
      noInstrumentId: outcomes.find((row) => row.marketId === market.id && row.externalId === 'no')!.id,
      assetCode: 'USD', evidence: 'Reviewed independent synthetic rule', reviewedAt: new Date('2026-11-01T00:00:00Z'),
    })))
    const csv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,canonical_instrument_id',
      'scale-fixture,large,inventory,2026-11-01T00:00:00Z,,opening_inventory,,USD,,,,,,',
      ...outcomes.flatMap((row, i) => [
        `scale-fixture,large,basis-${i},2026-11-01T00:00:00Z,,opening_position,${row.id},USD,${row.externalId === 'yes' ? 100 : 80},,10,,,${row.id}`,
        `scale-fixture,large,mark-${i},2026-11-01T01:00:00Z,,mark,${row.id},USD,,${row.externalId === 'yes' ? '0.6' : '0.4'},,,,`,
      ]),
    ].join('\n')
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
    expect(preview.statusCode, preview.body).toBe(200)
    const { batchId, reviewRevision } = preview.json()
    const confirmed = await app.inject({ method: 'POST', url: prefix + '/imports/' + batchId + '/confirm?reviewRevision=' + reviewRevision, headers })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const exposure = await app.inject({ method: 'GET',
      url: prefix + '/analytics/exposure?' + new URLSearchParams({ asset: 'USD', accounts: 'large', asOf: '2026-11-01T02:00:00Z' }), headers })
    expect(exposure.statusCode, exposure.body).toBe(200)
    expect(exposure.json().settlement.result).toMatchObject({ status: 'exact', feasibleCountExact: '1073741824',
      reference: '2760', downside: '360', worst: { payout: '2400' }, best: { payout: '3000' } })
  })

  it('previews and confirms owned financial CSV batches idempotently', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const header = 'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset'
    const cash = 'fixture,import,open,2026-11-25T00:00:00Z,,opening_cash,,USDC,,,0,,'
    const deposit = 'fixture,import,deposit,2026-11-25T01:00:00Z,,deposit,,USDC,,,40,,'
    const preview = (rows: string[], replaces?: string) => app.inject({
      method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv: [header, ...rows].join('\n'), replaces },
    })
    const first = await preview([cash, deposit])
    expect(first.statusCode).toBe(200)
    const batch = first.json().batchId
    expect((await preview([deposit, cash])).json().batchId).toBe(batch)
    expect((await preview([cash, 'invalid'])).statusCode).toBe(422)
    const read = () => app.inject({ method: 'GET', url: prefix + '/accounting?asOf=2026-11-25T02:00:00Z', headers })
    expect((await read()).json().events).toEqual([])
    const confirm = () => app.inject({ method: 'POST', url: prefix + '/imports/' + batch + '/confirm?reviewRevision=' + first.json().reviewRevision, headers })
    const confirmed = await confirm()
    expect(confirmed.statusCode).toBe(200)
    expect((await confirm()).json()).toEqual(confirmed.json())
    expect((await read()).json().events).toHaveLength(2)
    const revised = await preview([cash, deposit.replace(',40,,', ',45,,')], batch)
    expect(revised.statusCode).toBe(200)
    const replace = () => app.inject({
      method: 'POST', url: prefix + '/imports/' + revised.json().batchId + '/confirm?replaces=' + batch + '&reviewRevision=' + revised.json().reviewRevision, headers,
    })
    const replaced = await replace()
    expect(replaced.statusCode).toBe(200)
    expect((await replace()).json()).toEqual(replaced.json())
    expect((await read()).json().cash).toMatchObject([{ knownDelta: '45' }])
    const history = await app.inject({
      method: 'GET', url: prefix + '/accounting/history?from=2026-11-24&through=2026-11-25', headers,
    })
    expect(history.statusCode).toBe(200)
    expect(history.json().points).toMatchObject([
      { asOf: '2026-11-24T23:59:59.999Z', balances: [] },
      { asOf: '2026-11-25T23:59:59.999Z', balances: [{ knownDelta: '45' }] },
    ])
    const unauthorized = await app.inject({
      method: 'POST', url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/imports/${batch}/confirm`, headers,
    })
    expect(unauthorized.statusCode).toBe(404)
  })

  it('a commit between the cache key and the computation never stores a result under the earlier snapshot', async () => {
    const table = sql.raw('read_cache_probe_' + process.pid)
    await database.execute(sql`create table if not exists ${table} (v integer not null)`)
    onTestFinished(async () => { await database.execute(sql`drop table if exists ${table}`) })
    await database.execute(sql`delete from ${table}`)
    await database.execute(sql`insert into ${table} (v) values (1)`)
    let writeFirst = false, writeDuring = false
    const read = async () => {
      if (writeFirst) { writeFirst = false; await database.execute(sql`update ${table} set v = v + 1`) }
      const value = await database.transaction(async (tx) => {
        const rows = await tx.execute(sql`select v from ${table}`) as unknown as { rows: { v: number }[] }
        return rows.rows[0].v
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
      if (writeDuring) { writeDuring = false; await database.execute(sql`update ${table} set v = v + 10`) }
      return { v: value }
    }
    const h = await readCacheHarness(read, { clock: () => snapshotClock(database, false) })
    expect(json(await h.get('/r/1').done)).toEqual({ v: 1 })
    expect(json(await h.get('/r/1').done)).toEqual({ v: 1 })
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ stored: 1, hits: 1 })
    // A commit after the key was taken and before the handler read: the response (v = 2) is returned but not stored.
    await database.execute(sql`update ${table} set v = v`)
    writeFirst = true
    expect(json(await h.get('/r/1').done)).toEqual({ v: 2 })
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ stored: 1, invalidated: 1 })
    // A commit after the handler read and before it finished: the stale response (v = 2) is not stored either.
    writeDuring = true
    expect(json(await h.get('/r/1').done)).toEqual({ v: 2 })
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ stored: 1, invalidated: 2 })
    // The next read observes the committed value, and only that one is reused.
    expect(json(await h.get('/r/1').done)).toEqual({ v: 12 })
    expect(json(await h.get('/r/1').done)).toEqual({ v: 12 })
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ stored: 2, hits: 2 })
  })

  it('reuses explicit-cutoff reads under the database snapshot and never after a committed write', async () => {
    const app = await createTestApp()
    const stats = () => (app as unknown as { readCacheStats: () => { hits: number; misses: number; stored: number } }).readCacheStats()
    // Results are validated against their snapshot after the response; wait for that before reading the counters.
    const settle = () => (app as unknown as { readCacheSettled: () => Promise<void> }).readCacheSettled()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const header = 'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset'
    const rows = ['fixture,import,open,2026-11-25T00:00:00Z,,opening_cash,,USDC,,,0,,', 'fixture,import,deposit,2026-11-25T01:00:00Z,,deposit,,USDC,,,40,,']
    const read = (asOf = '2026-11-25T02:00:00Z') => app.inject({ method: 'GET', url: prefix + '/accounting?asOf=' + asOf, headers })
    const first = await read()
    expect(first.statusCode).toBe(200)
    await settle()
    const before = stats()
    const again = await read()
    expect(again.body).toBe(first.body)
    expect(stats().hits).toBe(before.hits + 1)
    // Another cutoff or another owner is never served this result.
    expect((await read('2026-11-25T03:00:00Z')).statusCode).toBe(200)
    await settle()
    expect(stats().hits).toBe(before.hits + 1)
    expect((await app.inject({ method: 'GET', url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/accounting?asOf=2026-11-25T02:00:00Z`, headers })).statusCode).toBe(404)
    // A committed write produces a new snapshot: the next read is recomputed and shows it.
    const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv: [header, ...rows].join('\n') } })
    const confirmed = await app.inject({ method: 'POST', url: prefix + '/imports/' + preview.json().batchId + '/confirm?reviewRevision=' + preview.json().reviewRevision, headers })
    expect(confirmed.statusCode).toBe(200)
    const after = await read()
    expect(after.json().events).toHaveLength(2)
    expect(first.json().events).toEqual([])
    // Concurrent identical reads share one computation.
    const misses = stats().misses
    const shared = await Promise.all([read('2026-11-25T04:00:00Z'), read('2026-11-25T04:00:00Z'), read('2026-11-25T04:00:00Z')])
    expect(new Set(shared.map((r) => r.body)).size).toBe(1)
    expect(stats().misses).toBe(misses + 1)
    // Request-time reads (no explicit cutoff) are never stored.
    await settle()
    const stored = stats().stored
    await app.inject({ method: 'GET', url: prefix + '/accounting', headers })
    await settle()
    expect(stats().stored).toBe(stored)
  })

  it('persists portfolio decisions, freezes filtered selections, and restores the reference valuation', async () => {
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: prefix + path, headers, payload })
    const get = (path: string) => app.inject({ method: 'GET', url: prefix + path, headers })
    const newAccount = await post('/accounting/accounts', { venue: 'fixture-multisided', label: 'Independent import' })
    expect(newAccount.statusCode).toBe(201)
    const account = newAccount.json().id
    const csv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset',
      'fixture-multisided,local,cash,2026-11-25T00:00:00Z,,opening_cash,,USD,,,0,,',
      'fixture-multisided,local,inventory,2026-11-25T00:00:00Z,,opening_inventory,,USD,,,,,',
      'fixture-multisided,local,funding,2026-11-25T01:00:00Z,,deposit,,USD,,,1000,,',
      'fixture-multisided,local,buy-a,2026-11-25T02:00:00Z,,buy,yes,USD,100,0.4,,0,',
      'fixture-multisided,local,buy-b,2026-11-25T03:00:00Z,,buy,yes,USD,100,0.6,,0,',
      'fixture-multisided,local,duplicate-b,2026-11-25T03:00:00Z,,buy,yes,USD,100,0.6,,0,',
      'fixture-multisided,local,sale,2026-11-25T04:00:00Z,,sell,yes,USD,80,0.75,,0,',
      'fixture-multisided,local,mark,2026-11-25T05:00:00Z,,mark,yes,USD,,0.55,,,',
    ].join('\n')
    const preview = await post('/imports/preview', { csv, providerAccountId: account })
    expect(preview.statusCode).toBe(200)
    const batch = preview.json().batchId
    expect((await post('/imports/' + batch + '/confirm?reviewRevision=' + preview.json().reviewRevision, {})).statusCode).toBe(200)
    const rows = (await get('/accounting/records?account=' + account + '&type=buy')).json().items
    const first = rows.find((row: { original: { id: string } }) => row.original.id === 'buy-a')
    const duplicate = rows.find((row: { original: { id: string } }) => row.original.id === 'duplicate-b')
    const preferred = rows.find((row: { original: { id: string } }) => row.original.id === 'buy-b')
    expect(duplicate.potentialOverlap.count).toBe(1)
    const choose = async (request: object) => {
      const result = await post('/accounting/adjustments/preview', request)
      expect(result.statusCode).toBe(200)
      return post('/accounting/adjustments/confirm', { ...request, revision: result.json().revision })
    }
    expect((await choose({ changes: [{ key: duplicate.key, action: 'duplicate', duplicateOf: preferred.key }] })).statusCode).toBe(200)
    const state = async () => (await get('/accounting?asOf=2026-11-25T06:00:00Z')).json()
    expect((await state()).cash).toContainEqual(expect.objectContaining({ account, balance: '960', realized: '20', portfolioValue: '1026' }))
    const bulk = { selection: { batchId: batch, type: 'buy', action: 'exclude', except: [preferred.key, duplicate.key] } }
    expect((await choose(bulk)).statusCode).toBe(200)
    const selected = await state()
    expect(selected.portfolioScope).toBe('user_selected')
    expect(selected.holdings).toContainEqual(expect.objectContaining({ account, quantity: '20', basis: '12', unrealized: '-1' }))
    expect(selected.cash).toContainEqual(expect.objectContaining({ account, balance: '1000', realized: '12', portfolioValue: '1011', fullAccountValue: null }))
    expect((await choose({ changes: [{ key: first.key, action: 'restore' }] })).statusCode).toBe(200)
    expect((await state()).cash).toContainEqual(expect.objectContaining({ account, portfolioValue: '1026' }))
    const adjustment = { changes: [{ key: first.key, action: 'correct', correction: { price: '0.45' } }] }
    const stale = await post('/accounting/adjustments/preview', adjustment)
    expect(stale.statusCode).toBe(200)
    const manual = { accountId: account, clientId: '00000000-0000-4000-8000-000000000912',
      event: { type: 'reward', timestamp: '2026-11-25T05:30:00Z', asset: 'USD', amount: '1' } }
    const reviewedCsv = [
      'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset',
      'fixture-multisided,local,bonus,2026-11-25T05:40:00Z,,reward,,USD,,,2,,',
    ].join('\n')
    const importPreview = await post('/imports/preview', { csv: reviewedCsv, providerAccountId: account })
    expect(importPreview.statusCode).toBe(200)
    const added = await post('/accounting/manual-records', manual)
    expect(added.statusCode).toBe(200)
    expect((await post('/accounting/manual-records', manual)).json()).toEqual(added.json())
    expect((await post('/accounting/adjustments/confirm', { ...adjustment, revision: stale.json().revision })).statusCode).toBe(409)
    const importPath = '/imports/' + importPreview.json().batchId + '/confirm'
    expect((await post(importPath, {})).json()).toMatchObject({ error: { code: 'import_preview_stale' } })
    const importRefreshed = await post('/imports/preview', { csv: reviewedCsv, providerAccountId: account })
    expect(importRefreshed.json().batchId).toBe(importPreview.json().batchId)
    expect((await post(importPath + '?reviewRevision=' + importRefreshed.json().reviewRevision, {})).statusCode).toBe(200)
    expect((await choose(adjustment)).statusCode).toBe(200)
    const revised = (await get('/accounting/records?key=' + encodeURIComponent(first.key))).json().items[0]
    expect(revised.original.price).toBe('0.4')
    expect(revised.effective.observation.price).toBe('0.45')
    expect((await choose({ changes: [{ key: first.key, action: 'exclude' }] })).statusCode).toBe(200)
    expect((await choose({ changes: [{ key: first.key, action: 'restore' }] })).statusCode).toBe(200)
    expect((await get('/accounting/records?key=' + encodeURIComponent(first.key))).json().items[0]
      .effective.observation.price).toBe('0.45')
    const beforeRewards = async () => (await get('/accounting?asOf=2026-11-25T05:15:00Z')).json()
    const correctedState = await beforeRewards()
    expect(correctedState.holdings).toContainEqual(expect.objectContaining({
      account, quantity: '120', basis: '63', averageCost: '0.525', marketValue: '66', unrealized: '3',
    }))
    expect(correctedState.cash).toContainEqual(expect.objectContaining({
      account, balance: '955', realized: '18', portfolioValue: '1021',
    }))
    const timestamp = '2026-11-25T02:15:00.000Z'
    const quantityPatch = { key: first.key, action: 'correct', correction: { quantity: '120', timestamp } }
    expect((await choose({ changes: [quantityPatch] })).statusCode).toBe(200)
    expect((await choose({ changes: [{ key: first.key, action: 'exclude' }] })).statusCode).toBe(200)
    const filters = { account, inclusion: 'excluded', from: timestamp, through: timestamp }
    const filtered = (await get('/accounting/records?' + new URLSearchParams(filters))).json()
    expect(filtered.items).toEqual([expect.objectContaining({ key: first.key, effective: null,
      original: expect.objectContaining({ price: '0.4', quantity: '100' }),
      adjusted: expect.objectContaining({ price: '0.45', quantity: '120', timestamp }),
    })])
    expect((await choose({ selection: { ...filters, action: 'restore' } })).statusCode).toBe(200)
    expect((await get('/accounting/records?key=' + encodeURIComponent(first.key))).json().items[0])
      .toMatchObject({ effective: { observation: { price: '0.45', quantity: '120', timestamp } } })
    const reset = await choose({ changes: [{ key: first.key, action: 'reset_correction' }] })
    expect(reset.statusCode).toBe(200)
    expect((await get('/accounting/records?key=' + encodeURIComponent(first.key))).json().items[0])
      .toMatchObject({ adjusted: { price: '0.4', quantity: '100', timestamp: '2026-11-25T02:00:00.000Z' } })
    expect((await beforeRewards()).cash).toContainEqual(expect.objectContaining({ account, portfolioValue: '1026' }))
    expect((await choose(adjustment)).statusCode).toBe(200)
    expect((await choose({ changes: [{ key: preferred.key, action: 'exclude' }] })).statusCode).toBe(200)
    const broken = (await get('/accounting/records?key=' + encodeURIComponent(duplicate.key))).json().items[0]
    expect(broken).toMatchObject({ inclusion: 'unresolved', duplicateLinkStatus: 'review_required' })
    expect((await state()).discrepancies).toContainEqual(expect.objectContaining({ reason: 'duplicate_relationship_requires_review' }))
    expect((await choose({ changes: [{ key: preferred.key, action: 'restore' }] })).statusCode).toBe(200)
    expect((await choose({ changes: [{ key: preferred.key, action: 'correct', correction: { price: '0.61' } }] })).statusCode).toBe(200)
    expect((await get('/accounting/records?key=' + encodeURIComponent(duplicate.key))).json().items[0])
      .toMatchObject({ inclusion: 'unresolved', duplicateLinkStatus: 'target_revised' })
    const cycle = await post('/accounting/adjustments/preview', { changes: [{ key: preferred.key, action: 'duplicate', duplicateOf: duplicate.key }] })
    expect(cycle.statusCode).toBe(422)
    expect((await choose({ changes: [{ key: preferred.key, action: 'reset_correction' }] })).statusCode).toBe(200)
    const [header, ...body] = csv.split('\n')
    const reordered = [header, ...body.map((line) => line.includes(',buy-a,') ? line.replace(',0.4,', ',0.45,') : line).reverse()].join('\n')
    const replacement = await post('/imports/preview', { csv: reordered, providerAccountId: account, replaces: batch })
    expect(replacement.statusCode).toBe(200)
    expect(replacement.json().replacementDecisions).toContainEqual(expect.objectContaining({ from: first.key, status: 'correction_incorporated' }))
    expect(replacement.json().replacementDecisions).toContainEqual(expect.objectContaining({ from: duplicate.key, status: 'carried' }))
    const replacementPath = '/imports/' + replacement.json().batchId + '/confirm?replaces=' + batch
    expect((await post(replacementPath, {})).statusCode).toBe(409)
    expect((await post(replacementPath + '&reviewRevision=' + replacement.json().reviewRevision, {})).statusCode).toBe(200)
    const afterReplacement = (await get('/accounting/records?batchId=' + replacement.json().batchId)).json().items
    expect(afterReplacement).toContainEqual(expect.objectContaining({ original: expect.objectContaining({ id: 'duplicate-b' }),
      duplicateLinkStatus: 'selected', inclusion: 'excluded' }))
    expect((await app.inject({ method: 'POST', url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/accounting/adjustments/preview`,
      headers, payload: adjustment })).statusCode).toBe(404)
  })

  it('handles 526 filtered records and hundreds of manual records without using CSV batch capacity', async () => {
    await new IngestionService(database, providerRegistry).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: prefix + path, headers, payload })
    const created = await post('/accounting/accounts', { venue: 'fixture-multisided', label: 'Scale test' })
    const account = created.json().id
    const now = new Date()
    await database.insert(financialImportBatches).values(Array.from({ length: 250 }, (_, index) => ({
      portfolioId: PORTFOLIO_ID, associatedAccountId: account, contentHash: 'scale-manual-' + index,
      manual: true, confirmedAt: now, expiresAt: now, observations: [{
        venue: 'fixture-multisided', account, id: 'manual-' + index, type: 'reward' as const,
        timestamp: '2026-11-01T00:00:00.000Z', asset: 'USD', amount: '1',
        instrument: null, quantity: null, price: null, fee: null, feeAsset: null, sequence: null,
      }],
    })))
    const csvHeader = 'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset'
    const lines = Array.from({ length: 526 }, (_, index) =>
      `fixture-multisided,local,large-${index},2026-11-02T00:00:00Z,,buy,yes,USD,1,0.25,,0,`)
    for (const group of [lines, ['fixture-multisided,local,bonus-scale,2026-11-03T00:00:00Z,,reward,,USD,,,1,,']]) {
      const preview = await post('/imports/preview', { providerAccountId: account, csv: [csvHeader, ...group].join('\n') })
      expect(preview.statusCode).toBe(200)
      expect((await post('/imports/' + preview.json().batchId + '/confirm?reviewRevision=' + preview.json().reviewRevision, {})).statusCode).toBe(200)
    }
    const manual = await post('/accounting/manual-records', { accountId: account, clientId: '00000000-0000-4000-8000-000000000913',
      event: { type: 'reward', timestamp: '2026-11-04T00:00:00Z', asset: 'USD', amount: '1' } })
    expect(manual.statusCode).toBe(200)
    const filters = { source: 'import', venue: 'fixture-multisided', type: 'buy', from: '2026-11-01T00:00:00Z',
      through: '2026-11-15T23:59:59Z', duplicates: 'yes' }
    const page = await app.inject({ method: 'GET', url: prefix + '/accounting/records?' + new URLSearchParams(filters), headers })
    expect(page.json()).toMatchObject({ total: 526, limit: 50 })
    const request = { selection: { ...filters, action: 'exclude', except: [page.json().items[0].key] } }
    const preview = await post('/accounting/adjustments/preview', request)
    expect(preview.json().affected).toBe(525)
    const confirmation = { ...request, revision: preview.json().revision }
    expect((await post('/accounting/adjustments/confirm', confirmation)).json()).toEqual({ applied: 525 })
    expect((await post('/accounting/adjustments/confirm', confirmation)).json()).toEqual({ applied: 525 })
    const summary = await app.inject({ method: 'GET', url: prefix + '/accounting?view=summary', headers })
    expect(summary.json().holdings).toContainEqual(expect.objectContaining({ account, quantity: '1' }))
    expect(summary.json().ledger).toBeUndefined()
  })

  it('replays synchronized provider evidence and coalesces an explicitly linked CSV observation', async () => {
    await new IngestionService(database, providerRegistry).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const app = await createTestApp()
    const headers = { authorization: `Bearer ${TOKEN}` }
    const prefix = `/v1/portfolios/${PORTFOLIO_ID}`
    const read = () => app.inject({ method: 'GET', url: prefix + '/accounting?asOf=2026-11-25T02:00:00Z', headers })
    const initial = await read()
    expect(initial.statusCode).toBe(200)
    const before = initial.json()
    expect(before.status).toBe('partial')
    const fill = before.events.find((event: { id: string }) => event.id === 'fill:fill-multi-001')
    expect(fill).toMatchObject({ quantity: '12.000000000000000001', account: MULTI_ACCOUNT_ROW_ID, fee: null })
    expect(before.ledger.filter((entry: { eventId: string }) => entry.eventId === fill.economicId)).toHaveLength(1)
    expect(before.snapshots.positions).toContainEqual(expect.objectContaining({
      account: MULTI_ACCOUNT_ROW_ID, quantity: '12.000000000000000001', knownQuantity: '12.000000000000000001',
      status: 'observed_components_match',
    }))
    expect(before.snapshots.cash).toContainEqual(expect.objectContaining({ status: 'not_comparable' }))
    const header = 'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset'
    const csv = [header, `fixture-multisided,local,csv-trade,2026-11-20T12:30:00Z,,buy,${fill.instrument},USD,12.000000000000000001,0.234567890123456789,,,`].join('\n')
    const create = (providerAccountId: string, sourceLinks?: Record<string, string>) => app.inject({
      method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv, providerAccountId, sourceLinks },
    })
    expect((await create('00000000-0000-4000-8000-000000000999')).statusCode).toBe(404)
    const preview = await create(MULTI_ACCOUNT_ROW_ID, { 'csv-trade': fill.sources[0].sourceRecordId })
    expect(preview.statusCode).toBe(200)
    const confirm = (batch: { batchId: string; reviewRevision: string }) => app.inject({ method: 'POST', url: prefix + '/imports/' + batch.batchId + '/confirm?reviewRevision=' + batch.reviewRevision, headers })
    expect((await confirm(preview.json())).statusCode).toBe(200)
    const overlap = await create(MULTI_ACCOUNT_ROW_ID)
    expect(overlap.statusCode).toBe(200)
    expect((await confirm(overlap.json())).statusCode).toBe(200)
    const after = (await read()).json()
    expect(after.events.find((event: { economicId: string }) => event.economicId === fill.economicId).sources).toHaveLength(2)
    expect(after.ledger).toEqual(before.ledger)
    expect(after.discrepancies).toContainEqual(expect.objectContaining({ reason: 'cross_source_overlap_unresolved' }))
    const records = (await app.inject({ method: 'GET', url: prefix + '/accounting/records', headers })).json().items
    const pending = records.find((item: { originalReason: string }) => item.originalReason === 'cross_source_overlap_unresolved')
    const providerFill = records.find((item: { original: { id: string }; acquisition: string }) =>
      item.acquisition === 'provider' && item.original.id === 'fill:fill-multi-001')
    const adjust = async (changes: Array<{ key: string; action: string }>) => {
      const proposal = await app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/preview', headers, payload: { changes } })
      expect(proposal.statusCode).toBe(200)
      return app.inject({ method: 'POST', url: prefix + '/accounting/adjustments/confirm', headers, payload: { changes, revision: proposal.json().revision } })
    }
    expect((await adjust([{ key: pending.key, action: 'include' }, { key: providerFill.key, action: 'exclude' }])).statusCode).toBe(200)
    await new IngestionService(database, providerRegistry).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const selected = (await read()).json()
    expect(selected.portfolioScope).toBe('user_selected')
    expect(selected.events).toContainEqual(expect.objectContaining({ authority: 'user_accepted', quantity: '12.000000000000000001' }))
    const decisionRows = (await app.inject({ method: 'GET', url: prefix + '/accounting/records?inclusion=excluded', headers })).json().items
    expect(decisionRows).toContainEqual(expect.objectContaining({ key: providerFill.key, acquisition: 'provider', inclusion: 'excluded' }))

    const gapCsv = [header, 'fixture-multisided,local,,2026-11-10T12:30:00Z,,reward,,USD,,,4,,'].join('\n')
    const supplement = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers,
      payload: { csv: gapCsv, providerAccountId: MULTI_ACCOUNT_ROW_ID, acceptUnlinked: true } })
    expect(supplement.statusCode).toBe(200)
    expect((await confirm(supplement.json())).statusCode).toBe(200)
    expect((await read()).json().events).toContainEqual(expect.objectContaining({ type: 'reward', amount: '4',
      account: MULTI_ACCOUNT_ROW_ID, authority: 'user_accepted' }))
    const original = new MultiOutcomeFixtureAdapter()
    const correction: ProviderAdapter = {
      capabilities: original.capabilities,
      fetchPage: (request) => original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) =>
        record.kind !== 'fill' || record.externalId !== 'fill-multi-001' ? record :
          { ...record, quantity: '13', rawPayload: { ...record.rawPayload, quantity: '13' } }),
    }
    await new IngestionService(database, new ProviderRegistry([correction])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const revised = (await app.inject({ method: 'GET', url: prefix + '/accounting/records?key=' + encodeURIComponent(providerFill.key), headers })).json().items
    expect(revised).toContainEqual(expect.objectContaining({ key: providerFill.key, inclusion: 'excluded', revisionChanged: true }))

  })

  it('applies a clean migration set and rejects inconsistent fee values', async () => {
    const ingestion = new IngestionService(database, providerRegistry)
    const result = await ingestion.syncProviderAccount({
      id: MULTI_ACCOUNT_ROW_ID,
      providerCode: 'fixture-multisided',
      externalAccountId: MULTI_OUTCOME_ACCOUNT_ID,
    })
    expect(result.status).toBe('complete')
    expect(result.streams.map((stream) => stream.streamName)).toEqual(['activity', 'account-state'])
    const streamRuns = await database.select({ syncName: syncRuns.syncName, checkpointAtEnd: syncRuns.checkpointAtEnd })
      .from(syncRuns).where(eq(syncRuns.providerAccountId, MULTI_ACCOUNT_ROW_ID))
    expect(streamRuns.find((run) => run.syncName === 'activity')?.checkpointAtEnd).toBe('activity-through-page-2')
    expect(streamRuns.find((run) => run.syncName === 'account-state')?.checkpointAtEnd).toBeNull()
    const fill = await database.select({ price: fills.price, feeAmount: fills.feeAmount, feeStatus: fills.feeStatus })
      .from(fills).where(eq(fills.externalId, 'fill-multi-001')).then((rows) => rows[0])
    expect(fill?.price).toBe('0.234567890123456789')
    expect(fill?.feeAmount).toBeNull()
    expect(fill?.feeStatus).toBe('unavailable')
    await expect(pool.query("UPDATE scevia.fills SET fee_amount = NULL WHERE external_id = 'fill-multi-002'")).rejects.toThrow()
  })

  it('ingests Polymarket records into PostgreSQL and exposes only authorized normalized facts', async () => {
    const wallet = '0x1234567890abcdef1234567890abcdef12345678'
    let omitPositions = false
    let failSync = false
    let currentOnlyScenario = false
    let interruptSecondPage = true
    const openCursors: Array<string | null> = []
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (failSync) return new Response(null, { status: 403 })
      if (currentOnlyScenario) {
        if (!url.pathname.endsWith('/v2/positions') || url.searchParams.get('status') !== 'OPEN') {
          throw new Error('Current scope must not call historical endpoints')
        }
        const cursor = url.searchParams.get('cursor')
        openCursors.push(cursor)
        if (cursor && interruptSecondPage) return new Response(null, { status: 403 })
        const token = cursor ? '402' : '401'
        return new Response(JSON.stringify({
          data: [{ proxy_wallet: wallet, condition_id: 'current-' + token, token_id: token,
            opposite_token_id: token + '0', title: 'Current holding ' + token, outcome: 'Yes',
            opposite_outcome: 'No', current_size: '1', status: 'OPEN' }],
          pagination: { next_cursor: cursor ? null : 'open-page-2' },
        }), { headers: { 'content-type': 'application/json' } })
      }
      if (url.pathname.endsWith('/v2/positions')) {
        if (omitPositions) {
          return new Response(JSON.stringify({ data: [], pagination: { next_cursor: null } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          data: url.searchParams.get('status') === 'OPEN' ? [{
            proxy_wallet: wallet,
            condition_id: 'condition-a',
            token_id: '101',
            opposite_token_id: '102',
            event_id: 'event-a',
            event_slug: 'event-a',
            title: 'Will the test condition happen?',
            outcome: 'Yes',
            opposite_outcome: 'No',
            current_size: '4.500000000000000001',
            avg_price: '0.25',
            current_price: '0.4',
            current_value: '1.8',
            entry_cost_usdc: '1.125',
            entry_fees_usdc: '0',
            total_cost_usdc: '1.125',
            total_size: '4.5',
            realized_pnl: '0',
            unrealized_pnl: '0.675',
            total_pnl: '0.675',
            percent_pnl: '60',
            status: 'OPEN',
            redeemable: false,
            mergeable: false,
            archived: false,
          }, {
            proxy_wallet: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            condition_id: 'condition-other',
            token_id: '999',
            current_size: '9',
          }] : [],
          pagination: { next_cursor: null },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.pathname.endsWith('/v2/trades')) {
        const ambiguous = { proxy_wallet: wallet, transaction_hash: '0xno-id', condition_id: 'condition-a',
          token_id: '101', side: 'BUY', size: '2', price: '0.25', timestamp: 1795564600 }
        const later = url.searchParams.has('cursor')
        return new Response(JSON.stringify({
          data: later ? [ambiguous] : [{
            proxy_wallet: wallet,
            id: 'native-fill',
            transaction_hash: '0xabc123',
            condition_id: 'condition-a',
            token_id: '101',
            side: 'BUY',
            size: '4.500000000000000001',
            price: '0.25',
            timestamp: 1795564800,
            title: 'Will the test condition happen?',
            event_id: 'event-a',
          }, {
            proxy_wallet: wallet,
            transaction_hash: '0xmissing-meta',
            condition_id: 'condition-a',
            token_id: '999',
            side: 'SELL',
            size: '2.5',
            price: '0.3',
            timestamp: 1795564700,
          }, ambiguous],
          pagination: { next_cursor: later ? null : 'trade-page-2' },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.pathname.endsWith('/v2/tokens')) {
        const requested = new Set((url.searchParams.get('token_id') ?? '').split(','))
        const tokens = [
          { token_id: '101', opposite_token_id: '102', condition_id: 'condition-a', title: 'Will the test condition happen?', outcome: 'Yes', outcome_index: 0, event_id: 'event-a', event_slug: 'event-a', module: 'v1' },
          { token_id: '102', opposite_token_id: '101', condition_id: 'condition-a', title: 'Will the test condition happen?', outcome: 'No', outcome_index: 1, event_id: 'event-a', event_slug: 'event-a', module: 'v1' },
        ]
        return new Response(JSON.stringify({ data: tokens.filter((token) => requested.has(token.token_id)) }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.pathname.endsWith('/v2/activity')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'native-deposit', type: 'DEPOSIT', transaction_hash: '0xdeposit', proxy_wallet: wallet, timestamp: 1795564800, usdc_size: '10.25' },
            { type: 'REDEEM', transaction_hash: '0xredeem', proxy_wallet: wallet, timestamp: 1795564900, condition_id: 'condition-a', token_id: '101', size: '1', usdc_size: '1' },
          ],
          pagination: { next_cursor: null },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`Unexpected Polymarket API request: ${url.pathname}`)
    }
    const app = await buildApp({
      config: testConfig(),
      database,
      registry: new ProviderRegistry([new PolymarketAdapter(new PolymarketHttpClient(fetcher))]),
    })
    openApps.push(app)
    const auth = { authorization: `Bearer ${TOKEN}` }
    const source = await app.inject({
      method: 'POST',
      url: `/v1/portfolios/${PORTFOLIO_ID}/sources/polymarket`,
      headers: auth,
      payload: { walletAddress: wallet },
    })
    expect(source.statusCode).toBe(201)
    const accountId = source.json().id as string
    const first = await app.inject({ method: 'POST', url: `/v1/provider-accounts/${accountId}/sync`, headers: auth })
    const second = await app.inject({ method: 'POST', url: `/v1/provider-accounts/${accountId}/sync`, headers: auth })

    expect(first.statusCode).toBe(200)
    expect(first.json().status).toBe('partial')
    expect(second.statusCode).toBe(200)
    expect(second.json().status).toBe('partial')
    const firstStreams = first.json().streams as Array<Record<string, unknown>>
    const secondStreams = second.json().streams as Array<Record<string, unknown>>
    expect(firstStreams.find((stream) => stream.streamName === 'positions')).toMatchObject({
      rowsReceived: 2, sourceRowsRetained: 1, excludedRecords: 1,
    })
    expect(firstStreams.find((stream) => stream.streamName === 'trades')).toMatchObject({
      rowsReceived: 4, sourceRowsRetained: 4, unresolvedRecords: 3,
    })
    expect((secondStreams.find((stream) => stream.streamName === 'trades')?.exactDuplicates as number)).toBeGreaterThan(0)
    expect(await database.select({ id: fills.id }).from(fills)).toHaveLength(1)
    expect(await database.select({ id: cashMovements.id }).from(cashMovements)).toHaveLength(1)
    expect(await database.select({ id: providerActivityFacts.id }).from(providerActivityFacts)).toHaveLength(3)
    const [fill] = await database.select({ quantity: fills.quantity, feeAmount: fills.feeAmount, feeStatus: fills.feeStatus }).from(fills)
    expect(fill).toEqual({ quantity: '4.500000000000000001', feeAmount: null, feeStatus: 'unavailable' })

    const positionsResponse = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions`,
      headers: auth,
    })
    const factsResponse = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/activity-facts`,
      headers: auth,
    })
    const hiddenFacts = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/activity-facts`,
      headers: auth,
    })
    expect(positionsResponse.statusCode).toBe(200)
    const sourceScopedPositions = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions?providerAccountId=${encodeURIComponent(accountId)}`,
      headers: auth,
    })
    expect(sourceScopedPositions.statusCode).toBe(200)
    expect(sourceScopedPositions.json().items.every((item: { providerAccountId: string }) => item.providerAccountId === accountId)).toBe(true)
    expect(positionsResponse.json().items[0]).toMatchObject({
      providerStatus: 'OPEN',
      providerReported: { currentValue: '1.800000000000000000' },
    })
    expect(factsResponse.statusCode).toBe(200)
    expect(factsResponse.json().items[0]).toMatchObject({ activityType: 'REDEEM', classification: 'unreconciled' })
    expect(factsResponse.json().items[1]).toMatchObject({
      activityType: 'TRADE_UNRESOLVED',
      sourceEndpoint: 'trades',
      classification: 'unresolved',
      resolutionReason: 'token_metadata_missing',
      quantity: '2.500000000000000000',
      price: '0.300000000000000000',
    })
    expect(factsResponse.body).not.toContain('rawPayload')
    expect(hiddenFacts.statusCode).toBe(404)

    const observedAttempts = await database.select({ observations: activityFactOccurrences.observations }).from(activityFactOccurrences)
    expect(observedAttempts.map((row) => row.observations).sort()).toEqual([1, 1, 1, 1, 2, 2])
    const tradeRun = firstStreams.find((stream) => stream.streamName === 'trades')?.runId
    const runEvidence = await app.inject({
      method: 'GET', url: `/v1/portfolios/${PORTFOLIO_ID}/activity-facts?providerAccountId=${accountId}&syncRunId=${tradeRun}`, headers: auth,
    })
    expect(runEvidence.statusCode).toBe(200)
    expect(runEvidence.json().items).toHaveLength(2)
    expect(runEvidence.json().items).toContainEqual(expect.objectContaining({
      resolutionReason: 'trade_identity_ambiguous', observationsInRun: 2,
    }))
    const unresolved = await app.inject({ method: 'GET', url: `/v1/portfolios/${PORTFOLIO_ID}/accounting/records?source=provider&type=TRADE_UNRESOLVED&search=0xno-id`, headers: auth })
    expect(unresolved.statusCode).toBe(200)
    expect(unresolved.json().items).toContainEqual(expect.objectContaining({
      inclusion: 'unresolved', original: expect.objectContaining({ quantity: '2', price: '0.25' }),
      providerActivity: expect.objectContaining({ type: 'TRADE_UNRESOLVED', transactionHash: '0xno-id', largestObservedRunCount: 2 }),
    }))


    omitPositions = true
    const emptyRefresh = await app.inject({ method: 'POST', url: `/v1/provider-accounts/${accountId}/sync?scope=current`, headers: auth })
    expect(emptyRefresh.statusCode).toBe(200)
    expect(emptyRefresh.json().status).toBe('complete')
    expect(emptyRefresh.json().streams.map((stream: { streamName: string }) => stream.streamName)).toEqual(['positions'])
    const stalePositionRead = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions?providerAccountId=${encodeURIComponent(accountId)}`,
      headers: auth,
    })
    expect(stalePositionRead.statusCode).toBe(200)
    expect(stalePositionRead.json().items[0]).toMatchObject({
      quantity: '4.500000000000000001',
      observationStatus: 'not_seen_in_latest_successful_refresh',
      positionState: 'not_seen_in_latest_successful_refresh',
    })
    currentOnlyScenario = true
    const refreshCurrent = () => app.inject({ method: 'POST', url: `/v1/provider-accounts/${accountId}/sync?scope=current`, headers: auth })
    expect((await refreshCurrent()).json().status).toBe('partial')
    interruptSecondPage = false
    expect((await refreshCurrent()).json().status).toBe('complete')
    expect(openCursors).toEqual([null, 'open-page-2', null, 'open-page-2'])
    const refreshed = await app.inject({
      method: 'GET', url: `/v1/portfolios/${PORTFOLIO_ID}/positions?providerAccountId=${accountId}`, headers: auth,
    })
    expect(refreshed.json().items.filter((item: { observationStatus: string }) =>
      item.observationStatus === 'observed_in_latest_successful_refresh')).toHaveLength(2)
    currentOnlyScenario = false
    failSync = true
    const failureApp = await buildApp({
      config: testConfig(), database,
      registry: new ProviderRegistry([new PolymarketAdapter(new PolymarketHttpClient(fetcher))]),
    })
    openApps.push(failureApp)
    const failure = await failureApp.inject({ method: 'POST', url: `/v1/provider-accounts/${accountId}/sync`, headers: auth })
    expect(failure.statusCode).toBe(502)
    expect(failure.body).toContain('sync_failed')

    const kalshiId = '00000000-0000-4000-8000-000000000299'
    await addProviderAccount('kalshi', 'native-kalshi-fixture', kalshiId)
    const secondVenue = new KalshiClient(async (url) => {
      if (url.pathname.endsWith('/balance')) return Response.json({ balance_dollars: '125.50', updated_ts: 1795568400 })
      if (url.pathname.endsWith('/positions')) return Response.json({ market_positions: [], cursor: '' })
      throw new Error('Unexpected fixture endpoint')
    })
    const mixedApp = await buildApp({ config: testConfig(), database,
      registry: new ProviderRegistry([new PolymarketAdapter(new PolymarketHttpClient(fetcher)), new KalshiAdapter(() => secondVenue)]) })
    openApps.push(mixedApp)
    const mixedSync = await mixedApp.inject({ method: 'POST', url: '/v1/provider-accounts/' + kalshiId + '/sync?scope=current', headers: auth })
    expect(mixedSync.statusCode, mixedSync.body).toBe(200)
    const mixedCoverage = await mixedApp.inject({ method: 'GET', url: `/v1/portfolios/${PORTFOLIO_ID}/coverage`, headers: auth })
    expect(mixedCoverage.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerCode: 'polymarket', entityType: 'fills' }),
      expect.objectContaining({ providerCode: 'kalshi', entityType: 'cash_balances', status: 'complete' }),
    ]))

  })

  it('keeps provider events distinct and stores varying outcome and settlement values', async () => {
    const ingestion = new IngestionService(database, providerRegistry)
    await ingestion.syncProviderAccount({ id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID })
    await ingestion.syncProviderAccount({ id: SNAPSHOT_ACCOUNT_ROW_ID, providerCode: 'fixture-account-snapshot', externalAccountId: SNAPSHOT_ACCOUNT_ID })
    const [marketCount] = await database.select({ count: sql<number>`count(*)::int` }).from(markets)
    const settlements = await pool.query('SELECT payout_amount::text FROM scevia.settlements WHERE external_id = $1', ['settlement-multi-001'])
    const marks = await database.select({ markPrice: positionSnapshots.markPrice }).from(positionSnapshots)
    expect(marketCount?.count).toBe(2)
    expect(settlements.rows[0]?.payout_amount).toBe('2.750000000000000000')
    expect(marks.some((position) => position.markPrice === null)).toBe(true)
  })

  it('upserts repeated records without duplicating fills or cash movements', async () => {
    const ingestion = new IngestionService(database, providerRegistry)
    const account = { id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID }
    await ingestion.syncProviderAccount(account)
    await ingestion.syncProviderAccount(account)
    const fillRows = await database.select({ id: fills.id }).from(fills)
    const movementRows = await database.select({ id: cashMovements.id }).from(cashMovements)
    const rawRows = await database.select({ id: sourceRecords.id }).from(sourceRecords)
    expect(fillRows).toHaveLength(2)
    expect(movementRows).toHaveLength(2)
    expect(rawRows).toHaveLength(9)
  })

  it('retains the prior sanitized source version when a provider corrects a fill', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    const correctedAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      fetchPage: (request) => original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => {
        if (record.kind !== 'fill' || record.externalId !== 'fill-multi-001') return record
        return { ...record, price: '0.24', rawPayload: { ...record.rawPayload, price: '0.24' } }
      }),
    }
    const baseAccount = { id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID }
    await new IngestionService(database, providerRegistry).syncProviderAccount(baseAccount)
    const result = await new IngestionService(database, new ProviderRegistry([correctedAdapter])).syncProviderAccount(baseAccount)
    const [updatedFill] = await database.select({ price: fills.price }).from(fills).where(eq(fills.externalId, 'fill-multi-001'))
    const revisions = await database.select({ id: sourceRecordRevisions.id }).from(sourceRecordRevisions)
    expect(result.status).toBe('complete')
    expect(updatedFill?.price).toBe('0.240000000000000000')
    expect(revisions).toHaveLength(1)
  })

  it('resumes from the last committed page after a later page fails', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    let failSecondPage = true
    const recoverableAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        if (request.cursor === 'page-2' && failSecondPage) {
          throw new ProviderAdapterError('fixture_page_unavailable', false)
        }
        return original.fetchPage(request)
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    const service = new IngestionService(database, new ProviderRegistry([recoverableAdapter]))
    const account = { id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID }
    const failed = await service.syncProviderAccount(account)
    const [checkpointAfterFailure] = await database.select({ cursor: syncCheckpoints.cursor, durableCheckpoint: syncCheckpoints.durableCheckpoint, status: syncCheckpoints.status })
      .from(syncCheckpoints).where(and(eq(syncCheckpoints.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(syncCheckpoints.syncName, 'stream:activity')))
    const [coverageAfterFailure] = await database.select({ status: dataCoverage.status, lastAttemptStatus: dataCoverage.lastAttemptStatus })
      .from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(dataCoverage.entityType, 'fills')))
    expect(failed.status).toBe('partial')
    expect(failed.streams.find((stream) => stream.streamName === 'activity')?.errorCode).toBe('fixture_page_unavailable')
    expect(failed.streams.find((stream) => stream.streamName === 'activity')?.pagesRead).toBe(1)
    expect(checkpointAfterFailure?.cursor).toBe('page-2')
    expect(checkpointAfterFailure?.status).toBe('partial')
    expect(checkpointAfterFailure?.durableCheckpoint).toBeNull()
    expect(coverageAfterFailure?.status).toBe('partial')
    expect(coverageAfterFailure?.lastAttemptStatus).toBe('partial')

    failSecondPage = false
    const resumed = await service.syncProviderAccount(account)
    const [checkpointAfterResume] = await database.select({ cursor: syncCheckpoints.cursor, durableCheckpoint: syncCheckpoints.durableCheckpoint, status: syncCheckpoints.status })
      .from(syncCheckpoints).where(and(eq(syncCheckpoints.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(syncCheckpoints.syncName, 'stream:activity')))
    const [coverageAfterResume] = await database.select({ status: dataCoverage.status, lastAttemptStatus: dataCoverage.lastAttemptStatus })
      .from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(dataCoverage.entityType, 'fills')))
    const fillRows = await database.select({ id: fills.id }).from(fills)
    expect(resumed.status).toBe('complete')
    expect(resumed.streams.find((stream) => stream.streamName === 'activity')?.pagesRead).toBe(1)
    expect(checkpointAfterResume?.cursor).toBeNull()
    expect(checkpointAfterResume?.durableCheckpoint).toBe('activity-through-page-2')
    expect(checkpointAfterResume?.status).toBe('complete')
    expect(coverageAfterResume?.status).toBe('complete')
    expect(coverageAfterResume?.lastAttemptStatus).toBe('complete')
    expect(fillRows).toHaveLength(2)
  })

  it('retries retryable provider failures within a fixed bound', async () => {
    let attempts = 0
    const adapter = emptyFixtureAdapter('fixture-retry', async () => {
      attempts += 1
      if (attempts === 1) throw new ProviderAdapterError('temporary_unavailable', true)
      return emptyPage()
    })
    await addProviderAccount('fixture-retry', 'retry-account', '00000000-0000-4000-8000-000000000301')
    const result = await new IngestionService(database, new ProviderRegistry([adapter])).syncProviderAccount({
      id: '00000000-0000-4000-8000-000000000301',
      providerCode: 'fixture-retry',
      externalAccountId: 'retry-account',
    })
    expect(result.status).toBe('complete')
    expect(attempts).toBe(2)
    const [coverage] = await database.select({
      status: dataCoverage.status,
      observedRecordStart: dataCoverage.observedRecordStart,
      coverageStart: dataCoverage.coverageStart,
      lastAttemptStatus: dataCoverage.lastAttemptStatus,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, '00000000-0000-4000-8000-000000000301'), eq(dataCoverage.entityType, 'fills')))
    expect(coverage?.status).toBe('complete')
    expect(coverage?.observedRecordStart).toBeNull()
    expect(coverage?.coverageStart?.toISOString()).toBe('2026-11-24T00:00:00.000Z')
    expect(coverage?.lastAttemptStatus).toBe('complete')
    expect(coverage?.lastSuccessfulSyncAt).not.toBeNull()
  })

  it('keeps a committed pagination cursor and refuses a cursor cycle before committing the repeated page', async () => {
    const accountId = '00000000-0000-4000-8000-000000000301'
    const adapter = emptyFixtureAdapter('fixture-cursor-cycle', async () => ({ ...emptyPage(), nextCursor: 'cursor-a' }))
    await addProviderAccount('fixture-cursor-cycle', 'cycle-account', accountId)
    const result = await new IngestionService(database, new ProviderRegistry([adapter])).syncProviderAccount(accountId)
    const [checkpoint] = await database.select({ cursor: syncCheckpoints.cursor, status: syncCheckpoints.status })
      .from(syncCheckpoints).where(and(eq(syncCheckpoints.providerAccountId, accountId), eq(syncCheckpoints.syncName, 'stream:records')))
    const [run] = await database.select({ pagesRead: syncRuns.pagesRead, status: syncRuns.status })
      .from(syncRuns).where(and(eq(syncRuns.providerAccountId, accountId), eq(syncRuns.syncName, 'records')))
    expect(result.status).toBe('partial')
    expect(result.streams[0]?.errorCode).toBe('provider_cursor_did_not_advance')
    expect(checkpoint?.cursor).toBe('cursor-a')
    expect(checkpoint?.status).toBe('partial')
    expect(run?.pagesRead).toBe(1)
    expect(run?.status).toBe('partial')
  })

  it('does not commit a page after the account lease token changes', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    let replaced = false
    const staleWorkerAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        if (!replaced) {
          replaced = true
          await database.update(syncCheckpoints).set({ leaseToken: '00000000-0000-4000-8000-000000000999' }).where(and(
            eq(syncCheckpoints.providerAccountId, MULTI_ACCOUNT_ROW_ID),
            eq(syncCheckpoints.syncName, RUNNING_SYNC_NAME),
          ))
        }
        return original.fetchPage(request)
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    await expect(new IngestionService(database, new ProviderRegistry([staleWorkerAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID))
      .rejects.toMatchObject({ code: 'sync_lease_lost' })
    expect(await database.select({ id: marketTable.id }).from(marketTable)).toHaveLength(0)
    expect(await database.select({ id: sourceRecords.id }).from(sourceRecords)).toHaveLength(0)
  })

  it('rejects a concurrent sync for the same account while the durable lease is active', async () => {
    let signalEntered: () => void = () => undefined
    let releaseFetch: () => void = () => undefined
    const entered = new Promise<void>((resolve) => { signalEntered = resolve })
    const waitForRelease = new Promise<void>((resolve) => { releaseFetch = resolve })
    const adapter = emptyFixtureAdapter('fixture-lock', async () => {
      signalEntered()
      await waitForRelease
      return emptyPage()
    })
    const accountId = '00000000-0000-4000-8000-000000000301'
    await addProviderAccount('fixture-lock', 'lock-account', accountId)
    const service = new IngestionService(database, new ProviderRegistry([adapter]))
    const firstRun = service.syncProviderAccount({ id: accountId, providerCode: 'fixture-lock', externalAccountId: 'lock-account' })
    await entered
    await expect(service.syncProviderAccount({ id: accountId, providerCode: 'fixture-lock', externalAccountId: 'lock-account' }))
      .rejects.toBeInstanceOf(SyncAlreadyRunningError)
    releaseFetch()
    const result = await firstRun
    expect(result.status).toBe('complete')
  })

  it('recovers an expired lease and marks the abandoned run interrupted', async () => {
    const accountId = '00000000-0000-4000-8000-000000000301'
    const abandonedRunId = '00000000-0000-4000-8000-000000000401'
    const checkpointId = '00000000-0000-4000-8000-000000000501'
    const leaseToken = '00000000-0000-4000-8000-000000000601'
    await addProviderAccount('fixture-recovery', 'recovery-account', accountId)
    await database.insert(syncCheckpoints).values({
      id: checkpointId,
      providerAccountId: accountId,
      syncName: RUNNING_SYNC_NAME,
      cursor: 'resume-here',
      status: 'running',
      leaseToken,
      leaseExpiresAt: new Date(Date.now() - 60_000),
      lastRunId: abandonedRunId,
    })
    await database.insert(syncCheckpoints).values({
      id: '00000000-0000-4000-8000-000000000502',
      providerAccountId: accountId,
      syncName: 'stream:records',
      cursor: 'resume-here',
      status: 'partial',
    })
    await database.insert(syncRuns).values({
      id: abandonedRunId,
      providerAccountId: accountId,
      syncName: 'records',
      status: 'running',
      cursorAtStart: null,
      cursorAtEnd: 'resume-here',
    })
    const adapter = emptyFixtureAdapter('fixture-recovery', async (cursor) => {
      expect(cursor).toBe('resume-here')
      return emptyPage()
    })
    const result = await new IngestionService(database, new ProviderRegistry([adapter])).syncProviderAccount({
      id: accountId,
      providerCode: 'fixture-recovery',
      externalAccountId: 'recovery-account',
    })
    const [abandonedRun] = await database.select({ status: syncRuns.status, errorCode: syncRuns.errorCode })
      .from(syncRuns).where(eq(syncRuns.id, abandonedRunId))
    expect(result.status).toBe('complete')
    expect(abandonedRun?.status).toBe('failed')
    expect(abandonedRun?.errorCode).toBe('interrupted')
  })

  it('keeps independent observed and provider-confirmed ranges without using resolution dates', async () => {
    const result = await new IngestionService(database, providerRegistry).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    expect(result.status).toBe('complete')
    const rows = await database.select({
      entityType: dataCoverage.entityType,
      observedRecordStart: dataCoverage.observedRecordStart,
      observedRecordEnd: dataCoverage.observedRecordEnd,
      coverageStart: dataCoverage.coverageStart,
      coverageEnd: dataCoverage.coverageEnd,
      status: dataCoverage.status,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(eq(dataCoverage.providerAccountId, MULTI_ACCOUNT_ROW_ID))
    const marketCoverage = rows.find((row) => row.entityType === 'markets')
    const fillCoverage = rows.find((row) => row.entityType === 'fills')
    const positionCoverage = rows.find((row) => row.entityType === 'positions')
    expect(marketCoverage?.observedRecordEnd?.toISOString()).toBe('2026-11-24T09:00:00.000Z')
    expect(marketCoverage?.observedRecordEnd?.toISOString()).not.toBe('2026-12-01T00:00:00.000Z')
    expect(fillCoverage?.observedRecordEnd?.toISOString()).toBe('2026-11-21T13:15:00.000Z')
    expect(positionCoverage?.observedRecordEnd?.toISOString()).toBe('2026-11-24T10:00:00.000Z')
    expect(fillCoverage?.coverageStart?.toISOString()).toBe('2026-11-20T12:30:00.000Z')
    expect(positionCoverage?.coverageStart?.toISOString()).toBe('2026-11-24T10:00:00.000Z')
    expect(rows.filter((row) => row.entityType !== 'activity').every((row) => row.status === 'complete' && row.lastSuccessfulSyncAt !== null)).toBe(true)
    expect(rows.find((row) => row.entityType === 'activity')?.status).toBe('unavailable')
  })

  it('preserves established coverage after a failed incremental attempt and records the failure separately', async () => {
    const accountId = MULTI_ACCOUNT_ROW_ID
    await new IngestionService(database, providerRegistry).syncProviderAccount(accountId)
    const [before] = await database.select({
      status: dataCoverage.status,
      coverageStart: dataCoverage.coverageStart,
      coverageEnd: dataCoverage.coverageEnd,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'fills')))
    const original = new MultiOutcomeFixtureAdapter()
    const failing: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        if (request.streamName === 'activity') throw new ProviderAdapterError('temporary_activity_failure', false)
        return original.fetchPage(request)
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    const result = await new IngestionService(database, new ProviderRegistry([failing])).syncProviderAccount(accountId)
    const [after] = await database.select({
      status: dataCoverage.status,
      coverageStart: dataCoverage.coverageStart,
      coverageEnd: dataCoverage.coverageEnd,
      lastAttemptStatus: dataCoverage.lastAttemptStatus,
      lastAttemptReasonCode: dataCoverage.lastAttemptReasonCode,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'fills')))
    expect(result.status).toBe('partial')
    expect(result.streams.find((stream) => stream.streamName === 'activity')?.status).toBe('failed')
    expect(after?.status).toBe(before?.status)
    expect(after?.coverageStart?.toISOString()).toBe(before?.coverageStart?.toISOString())
    expect(after?.coverageEnd?.toISOString()).toBe(before?.coverageEnd?.toISOString())
    expect(after?.lastSuccessfulSyncAt?.toISOString()).toBe(before?.lastSuccessfulSyncAt?.toISOString())
    expect(after?.lastAttemptStatus).toBe('failed')
    expect(after?.lastAttemptReasonCode).toBe('temporary_activity_failure')

    const unavailableAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        const page = await original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request)
        if (request.streamName !== 'activity') return page
        return {
          ...page,
          coverage: {
            ...page.coverage,
            fills: { status: 'unavailable', reasonCode: 'provider_temporarily_unavailable' },
          },
        }
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    await new IngestionService(database, new ProviderRegistry([unavailableAdapter])).syncProviderAccount(accountId)
    const [afterUnavailable] = await database.select({
      status: dataCoverage.status,
      lastAttemptStatus: dataCoverage.lastAttemptStatus,
      lastAttemptCoverageStatus: dataCoverage.lastAttemptCoverageStatus,
      coverageStart: dataCoverage.coverageStart,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'fills')))
    expect(afterUnavailable?.status).toBe('complete')
    expect(afterUnavailable?.lastAttemptStatus).toBe('complete')
    expect(afterUnavailable?.lastAttemptCoverageStatus).toBe('unavailable')
    expect(afterUnavailable?.coverageStart?.toISOString()).toBe(before?.coverageStart?.toISOString())
    expect(afterUnavailable?.lastSuccessfulSyncAt?.toISOString()).toBe(before?.lastSuccessfulSyncAt?.toISOString())

    const unknownAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        const page = await original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request)
        if (request.streamName !== 'activity') return page
        return { ...page, coverage: { ...page.coverage, fills: { status: 'unknown', reasonCode: 'provider_freshness_unknown' } } }
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    await new IngestionService(database, new ProviderRegistry([unknownAdapter])).syncProviderAccount(accountId)
    const [afterUnknown] = await database.select({
      lastAttemptCoverageStatus: dataCoverage.lastAttemptCoverageStatus,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'fills')))
    expect(afterUnknown?.lastAttemptCoverageStatus).toBe('unknown')
    expect(afterUnknown?.lastSuccessfulSyncAt?.toISOString()).toBe(before?.lastSuccessfulSyncAt?.toISOString())

    const incrementalAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        const page = await original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request)
        if (request.streamName !== 'activity') return page
        return {
          ...page,
          coverage: {
            ...page.coverage,
            fills: {
              status: 'complete',
              coverageStart: '2026-12-01T00:00:00Z',
              coverageEnd: '2026-12-03T00:00:00Z',
              sourceAsOf: '2026-12-03T00:00:00Z',
            },
          },
        }
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    await new IngestionService(database, new ProviderRegistry([incrementalAdapter])).syncProviderAccount(accountId)
    const [extended] = await database.select({ coverageStart: dataCoverage.coverageStart, coverageEnd: dataCoverage.coverageEnd })
      .from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'fills')))
    expect(extended?.coverageStart?.toISOString()).toBe('2026-11-20T12:30:00.000Z')
    expect(extended?.coverageEnd?.toISOString()).toBe('2026-12-03T00:00:00.000Z')
  })

  it('restarts nonempty complete snapshots after interruption and publishes all pages without duplicates', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    let failSecondPage = false
    let firstPageRequests = 0
    const stateCoverage = {
      positions: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
      cash_balances: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
      prices: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
    }
    const position = (id: string, outcome: string, quantity: string) => ({
      id,
      contract: 'market-city-council-winner',
      outcome,
      observed: '2026-11-25T10:00:00Z',
      quantity,
      averageCost: '0.2',
      mark: '0.3',
      markTimestamp: '2026-11-25T09:59:00Z',
      asset: 'USD',
      origin: 'provider_reported',
    })
    const cash = (id: string, amount: string, asset: string) => ({
      id,
      observed: '2026-11-25T10:00:00Z',
      amount,
      asset,
    })
    const payload = (positions: ReturnType<typeof position>[], balances: ReturnType<typeof cash>[]) => ({
      markets: [], trades: [], transfers: [], positions, cash: balances, prices: [], settlements: [],
    })
    const adapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        if (request.streamName !== 'account-state') return original.fetchPage(request)
        if (request.cursor === 'snapshot-page-2' && failSecondPage) {
          throw new ProviderAdapterError('snapshot_page_failed', false)
        }
        if (request.cursor === null) {
          firstPageRequests += 1
          return {
            payload: payload([
              position('snapshot-position-a', 'candidate-north', '4'),
              position('snapshot-position-b', 'candidate-south', '2'),
            ], [cash('snapshot-cash-usd', '100', 'USD')]),
            nextCursor: 'snapshot-page-2',
            checkpoint: null,
            coverage: stateCoverage,
          }
        }
        return {
          payload: payload([position('snapshot-position-c', 'other-candidate', '3')], [cash('snapshot-cash-usdc', '50', 'USDC')]),
          nextCursor: null,
          checkpoint: null,
          coverage: stateCoverage,
        }
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    const service = new IngestionService(database, new ProviderRegistry([adapter]))
    const account = { id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID }
    const currentPositions = async () => database.select({ id: positionSnapshots.id, externalId: positionSnapshots.externalId })
      .from(positionSnapshots).where(and(eq(positionSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(positionSnapshots.isCurrent, true)))
    const currentCash = async () => database.select({ id: cashBalanceSnapshots.id, assetCode: cashBalanceSnapshots.assetCode })
      .from(cashBalanceSnapshots).where(and(eq(cashBalanceSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID), eq(cashBalanceSnapshots.isCurrent, true)))

    const initial = await service.syncProviderAccount(account)
    expect(initial.status).toBe('complete')
    expect(await currentPositions()).toHaveLength(3)
    expect(await currentCash()).toHaveLength(2)
    expect(firstPageRequests).toBe(1)

    for (let attempt = 0; attempt < 2; attempt += 1) {
      failSecondPage = true
      const partial = await service.syncProviderAccount(account)
      const [checkpointAfterFailure] = await database.select({ cursor: syncCheckpoints.cursor }).from(syncCheckpoints).where(and(
        eq(syncCheckpoints.providerAccountId, MULTI_ACCOUNT_ROW_ID),
        eq(syncCheckpoints.syncName, 'stream:account-state'),
      ))
      expect(partial.status).toBe('partial')
      expect(partial.streams.find((stream) => stream.streamName === 'account-state')?.pagesRead).toBe(1)
      expect(checkpointAfterFailure?.cursor).toBe('snapshot-page-2')
      expect(await currentPositions()).toHaveLength(3)
      expect(await currentCash()).toHaveLength(2)

      failSecondPage = false
      const beforeRecovery = firstPageRequests
      const recovered = await service.syncProviderAccount(account)
      const [recoveredRun] = await database.select({ cursorAtStart: syncRuns.cursorAtStart }).from(syncRuns).where(and(
        eq(syncRuns.providerAccountId, MULTI_ACCOUNT_ROW_ID),
        eq(syncRuns.syncName, 'account-state'),
      )).orderBy(sql`${syncRuns.startedAt} DESC`).limit(1)
      const positions = await currentPositions()
      const balances = await currentCash()
      expect(recovered.status).toBe('complete')
      expect(recoveredRun?.cursorAtStart).toBeNull()
      expect(firstPageRequests).toBe(beforeRecovery + 1)
      expect(positions.map((row) => row.externalId).sort()).toEqual([
        'snapshot-position-a', 'snapshot-position-b', 'snapshot-position-c',
      ])
      expect(balances.map((row) => row.assetCode).sort()).toEqual(['USD', 'USDC'])
    }

    expect(firstPageRequests).toBe(5)
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots).where(eq(positionSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID)))
      .toHaveLength(13)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots).where(eq(cashBalanceSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID)))
      .toHaveLength(8)
  })

  it('requires complete snapshots to use full-refresh pagination', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    const capabilities: ProviderCapabilities = {
      ...original.capabilities,
      streams: original.capabilities.streams.map((stream) => stream.name === 'account-state'
        ? { ...stream, strategy: 'provider_checkpoint' }
        : stream),
    }
    const invalidAdapter: ProviderAdapter = {
      capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    await expect(new IngestionService(database, new ProviderRegistry([invalidAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID))
      .rejects.toMatchObject<Partial<IngestionError>>({ code: 'complete_snapshot_requires_full_refresh' })
  })

  it('publishes only fully completed position and cash snapshots while retaining history', async () => {
    const accountId = MULTI_ACCOUNT_ROW_ID
    const original = new MultiOutcomeFixtureAdapter()
    await new IngestionService(database, new ProviderRegistry([original])).syncProviderAccount(accountId)
    const countBefore = await database.select({ id: positionSnapshots.id }).from(positionSnapshots)
    const cashBefore = await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots)
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots).where(and(
      eq(positionSnapshots.providerAccountId, accountId), eq(positionSnapshots.isCurrent, true),
    ))).toHaveLength(1)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots).where(and(
      eq(cashBalanceSnapshots.providerAccountId, accountId), eq(cashBalanceSnapshots.isCurrent, true),
    ))).toHaveLength(1)

    let failSecondPage = true
    const emptyPayload = { markets: [], trades: [], transfers: [], positions: [], cash: [], prices: [], settlements: [] }
    const emptyCoverage = {
      positions: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
      cash_balances: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
      prices: { status: 'complete' as const, sourceAsOf: '2026-11-25T10:00:00Z' },
    }
    const adapter: ProviderAdapter = {
      capabilities: original.capabilities,
      async fetchPage(request) {
        if (request.streamName !== 'account-state') return original.fetchPage(request)
        if (request.cursor === 'empty-page-2' && failSecondPage) throw new ProviderAdapterError('snapshot_page_failed', false)
        return {
          payload: emptyPayload,
          nextCursor: failSecondPage ? 'empty-page-2' : null,
          checkpoint: null,
          coverage: emptyCoverage,
        }
      },
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    const service = new IngestionService(database, new ProviderRegistry([adapter]))
    const partial = await service.syncProviderAccount(accountId)
    expect(partial.status).toBe('partial')
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots).where(and(
      eq(positionSnapshots.providerAccountId, accountId), eq(positionSnapshots.isCurrent, true),
    ))).toHaveLength(1)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots).where(and(
      eq(cashBalanceSnapshots.providerAccountId, accountId), eq(cashBalanceSnapshots.isCurrent, true),
    ))).toHaveLength(1)

    failSecondPage = false
    const complete = await service.syncProviderAccount(accountId)
    expect(complete.status).toBe('complete')
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots).where(and(
      eq(positionSnapshots.providerAccountId, accountId), eq(positionSnapshots.isCurrent, true),
    ))).toHaveLength(0)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots).where(and(
      eq(cashBalanceSnapshots.providerAccountId, accountId), eq(cashBalanceSnapshots.isCurrent, true),
    ))).toHaveLength(0)
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots)).toHaveLength(countBefore.length)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots)).toHaveLength(cashBefore.length)
    const [latestRun] = await database.select({ positionSnapshotComplete: syncRuns.positionSnapshotComplete, cashBalanceSnapshotComplete: syncRuns.cashBalanceSnapshotComplete })
      .from(syncRuns).where(and(eq(syncRuns.providerAccountId, accountId), eq(syncRuns.syncName, 'account-state')))
      .orderBy(sql`${syncRuns.startedAt} DESC`).limit(1)
    expect(latestRun?.positionSnapshotComplete).toBe(true)
    expect(latestRun?.cashBalanceSnapshotComplete).toBe(true)

    const [coverageAfterEmpty] = await database.select({
      positionSnapshotAsOf: dataCoverage.snapshotAsOf,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'positions')))
    const [cashCoverageAfterEmpty] = await database.select({
      snapshotAsOf: dataCoverage.snapshotAsOf,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'cash_balances')))
    expect(coverageAfterEmpty?.positionSnapshotAsOf?.toISOString()).toBe('2026-11-25T10:00:00.000Z')
    expect(cashCoverageAfterEmpty?.snapshotAsOf?.toISOString()).toBe('2026-11-25T10:00:00.000Z')

    const olderSnapshotAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName),
    }
    const staleSnapshot = await new IngestionService(database, new ProviderRegistry([olderSnapshotAdapter])).syncProviderAccount(accountId)
    const [coverageAfterStaleSnapshot] = await database.select({
      snapshotAsOf: dataCoverage.snapshotAsOf,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
      lastAttemptReasonCode: dataCoverage.lastAttemptReasonCode,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'positions')))
    const [cashCoverageAfterStaleSnapshot] = await database.select({
      snapshotAsOf: dataCoverage.snapshotAsOf,
      lastSuccessfulSyncAt: dataCoverage.lastSuccessfulSyncAt,
      lastAttemptReasonCode: dataCoverage.lastAttemptReasonCode,
    }).from(dataCoverage).where(and(eq(dataCoverage.providerAccountId, accountId), eq(dataCoverage.entityType, 'cash_balances')))
    const [staleSnapshotRun] = await database.select({ positionSnapshotComplete: syncRuns.positionSnapshotComplete })
      .from(syncRuns).where(and(eq(syncRuns.providerAccountId, accountId), eq(syncRuns.syncName, 'account-state')))
      .orderBy(sql`${syncRuns.startedAt} DESC`).limit(1)
    expect(staleSnapshot.status).toBe('complete')
    expect(await database.select({ id: positionSnapshots.id }).from(positionSnapshots).where(and(
      eq(positionSnapshots.providerAccountId, accountId), eq(positionSnapshots.isCurrent, true),
    ))).toHaveLength(0)
    expect(await database.select({ id: cashBalanceSnapshots.id }).from(cashBalanceSnapshots).where(and(
      eq(cashBalanceSnapshots.providerAccountId, accountId), eq(cashBalanceSnapshots.isCurrent, true),
    ))).toHaveLength(0)
    expect(coverageAfterStaleSnapshot?.snapshotAsOf?.toISOString()).toBe('2026-11-25T10:00:00.000Z')
    expect(coverageAfterStaleSnapshot?.lastSuccessfulSyncAt?.toISOString())
      .toBe(coverageAfterEmpty?.lastSuccessfulSyncAt?.toISOString())
    expect(coverageAfterStaleSnapshot?.lastAttemptReasonCode).toBe('stale_snapshot_rejected')
    expect(cashCoverageAfterStaleSnapshot?.snapshotAsOf?.toISOString()).toBe('2026-11-25T10:00:00.000Z')
    expect(cashCoverageAfterStaleSnapshot?.lastSuccessfulSyncAt?.toISOString())
      .toBe(cashCoverageAfterEmpty?.lastSuccessfulSyncAt?.toISOString())
    expect(cashCoverageAfterStaleSnapshot?.lastAttemptReasonCode).toBe('stale_snapshot_rejected')
    expect(staleSnapshotRun?.positionSnapshotComplete).toBe(false)
  })

  it('does not make an older incremental position observation current', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    const service = new IngestionService(database, new ProviderRegistry([original]))
    await service.syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const capabilities: ProviderCapabilities = {
      ...original.capabilities,
      streams: original.capabilities.streams.map((stream) => stream.name === 'account-state'
        ? { ...stream, snapshotSemantics: { positions: 'incremental', cash_balances: 'complete' } }
        : stream),
    }
    const olderAdapter: ProviderAdapter = {
      capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => record.kind === 'position'
        ? { ...record, externalId: 'position-older-observation', observedAt: '2026-11-23T10:00:00Z' }
        : record),
    }
    const result = await new IngestionService(database, new ProviderRegistry([olderAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const history = await database.select({ id: positionSnapshots.id, observedAt: positionSnapshots.observedAt, isCurrent: positionSnapshots.isCurrent })
      .from(positionSnapshots).where(eq(positionSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID))
    const current = history.filter((row) => row.isCurrent)
    expect(result.status).toBe('complete')
    expect(history).toHaveLength(2)
    expect(current).toHaveLength(1)
    expect(current[0]?.observedAt.toISOString()).toBe('2026-11-24T10:00:00.000Z')
  })

  it('retains a closed position tombstone and rejects delayed nonzero observations', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    const baseService = new IngestionService(database, new ProviderRegistry([original]))
    await baseService.syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const capabilities: ProviderCapabilities = {
      ...original.capabilities,
      streams: original.capabilities.streams.map((stream) => stream.name === 'account-state'
        ? { ...stream, snapshotSemantics: { positions: 'incremental', cash_balances: 'complete' } }
        : stream),
    }
    const closedAdapter: ProviderAdapter = {
      capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => record.kind === 'position'
        ? {
          ...record,
          externalId: 'position-closed-zero',
          observedAt: '2026-11-25T10:00:00Z',
          quantity: '0',
          rawPayload: { ...record.rawPayload, id: 'position-closed-zero', observed: '2026-11-25T10:00:00Z', quantity: '0' },
        }
        : record),
    }
    await new IngestionService(database, new ProviderRegistry([closedAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const staleAdapter: ProviderAdapter = {
      capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => record.kind === 'position'
        ? {
          ...record,
          externalId: 'position-delayed-nonzero',
          observedAt: '2026-11-24T11:00:00Z',
          quantity: '50',
          rawPayload: { ...record.rawPayload, id: 'position-delayed-nonzero', observed: '2026-11-24T11:00:00Z', quantity: '50' },
        }
        : record),
    }
    await new IngestionService(database, new ProviderRegistry([staleAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const history = await database.select({ externalId: positionSnapshots.externalId, quantity: positionSnapshots.quantity, isCurrent: positionSnapshots.isCurrent })
      .from(positionSnapshots).where(eq(positionSnapshots.providerAccountId, MULTI_ACCOUNT_ROW_ID))
    const current = history.filter((row) => row.isCurrent)
    expect(current).toHaveLength(1)
    expect(current[0]?.externalId).toBe('position-closed-zero')
    expect(current[0]?.quantity).toBe('0.000000000000000000')
    expect(history.find((row) => row.externalId === 'position-delayed-nonzero')?.isCurrent).toBe(false)

    const app = await createTestApp()
    const response = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions?limit=10&offset=0`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().items).toHaveLength(1)
    expect(response.json().items[0]).toMatchObject({
      quantity: '0.000000000000000000',
      positionState: 'not_seen_in_latest_successful_refresh',
      observationStatus: 'not_seen_in_latest_successful_refresh',
    })

    const reopenedAdapter: ProviderAdapter = {
      capabilities,
      fetchPage: (request) => original.fetchPage(request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => record.kind === 'position'
        ? {
          ...record,
          externalId: 'position-reopened',
          observedAt: '2026-11-26T10:00:00Z',
          quantity: '25',
          providerStatus: 'OPEN',
          rawPayload: { ...record.rawPayload, id: 'position-reopened', observed: '2026-11-26T10:00:00Z', quantity: '25' },
        }
        : record),
    }
    const reopened = await new IngestionService(database, new ProviderRegistry([reopenedAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    expect(reopened.status).toBe('complete')
    const reopenedRead = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions?limit=10&offset=0`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(reopenedRead.json().items[0]).toMatchObject({
      quantity: '25.000000000000000000',
      providerStatus: 'OPEN',
      positionState: 'provider_reported_positive',
      observationStatus: 'observed_in_latest_successful_refresh',
    })
  })

  it('keeps newer canonical market metadata when an older source revision arrives', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    const initial = new IngestionService(database, new ProviderRegistry([original]))
    await initial.syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const staleAdapter: ProviderAdapter = {
      capabilities: original.capabilities,
      fetchPage: (request) => original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request),
      normalizePage: (page, streamName) => original.normalizePage(page, streamName).map((record) => record.kind === 'market'
        ? { ...record, marketTitle: 'Stale older title', sourceUpdatedAt: '2026-11-23T09:00:00Z', rawPayload: { ...record.rawPayload, marketTitle: 'Stale older title' } }
        : record),
    }
    await new IngestionService(database, new ProviderRegistry([staleAdapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const [market] = await database.select({ title: marketTable.title, sourceUpdatedAt: marketTable.sourceUpdatedAt })
      .from(marketTable).where(eq(marketTable.externalId, 'market-city-council-winner'))
    const staleRevisions = await database.select({ id: sourceRecordRevisions.id }).from(sourceRecordRevisions)
      .where(eq(sourceRecordRevisions.revisionType, 'stale_observation'))
    expect(market?.title).toBe('Who wins the city council seat?')
    expect(market?.sourceUpdatedAt?.toISOString()).toBe('2026-11-24T09:00:00.000Z')
    expect(staleRevisions).toHaveLength(1)
  })

  it('imports a new market under a newer event without applying stale event metadata', async () => {
    const original = new MultiOutcomeFixtureAdapter()
    await new IngestionService(database, new ProviderRegistry([original])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const [storedEvent] = await database.select({ id: events.id }).from(events)
      .where(eq(events.externalId, 'event-city-election-2026'))
    expect(storedEvent).toBeDefined()
    await database.update(events).set({
      name: 'Newest event metadata',
      sourceUpdatedAt: new Date('2026-11-26T00:00:00Z'),
    }).where(eq(events.id, storedEvent!.id))

    const newMarket: NormalizedRecord = {
      kind: 'market',
      externalEventId: 'event-city-election-2026',
      eventName: 'Older event metadata from another market',
      eventDescription: null,
      resolutionRules: 'The provider resolves this market from its published results.',
      eventLifecycle: 'open',
      eventResolvesAt: null,
      externalMarketId: 'market-added-late',
      marketTitle: 'Will the late entrant qualify?',
      marketLifecycle: 'open',
      settlementRules: 'One outcome pays one unit.',
      settlementAssetCode: 'USD',
      eventSourceUpdatedAt: '2026-11-25T00:00:00Z',
      sourceUpdatedAt: '2026-11-22T00:00:00Z',
      outcomes: [
        { externalId: 'candidate-added-yes', name: 'Yes', outcomeType: 'yes', payoutAmount: null, settlementAssetCode: 'USD' },
        { externalId: 'candidate-added-no', name: 'No', outcomeType: 'no', payoutAmount: null, settlementAssetCode: 'USD' },
      ],
      rawPayload: { marketId: 'market-added-late', eventUpdatedAt: '2026-11-25T00:00:00Z', sourceUpdatedAt: '2026-11-22T00:00:00Z' },
    }
    const newFill: NormalizedRecord = {
      kind: 'fill',
      externalId: 'fill-added-late-market',
      externalMarketId: 'market-added-late',
      externalInstrumentId: 'candidate-added-yes',
      direction: 'buy',
      occurredAt: '2026-11-24T12:00:00Z',
      quantity: '1',
      price: '0.2',
      feeAmount: '0',
      feeStatus: 'reported',
      settlementAssetCode: 'USD',
      finality: 'confirmed',
      rawPayload: { id: 'fill-added-late-market' },
    }
    const adapter: ProviderAdapter = {
      capabilities: original.capabilities,
      fetchPage: (request) => original.fetchPage(request.streamName === 'activity' ? { ...request, checkpoint: null } : request),
      normalizePage: (page, streamName) => {
        const records = original.normalizePage(page, streamName)
        return streamName === 'activity' && page.nextCursor === 'page-2'
          ? [...records, newMarket, newFill]
          : records
      },
    }
    const result = await new IngestionService(database, new ProviderRegistry([adapter])).syncProviderAccount(MULTI_ACCOUNT_ROW_ID)
    const [updatedEvent] = await database.select({ name: events.name, sourceUpdatedAt: events.sourceUpdatedAt }).from(events)
      .where(eq(events.id, storedEvent!.id))
    const [addedMarket] = await database.select({ title: marketTable.title, eventId: marketTable.eventId })
      .from(marketTable).where(eq(marketTable.externalId, 'market-added-late'))
    const [addedInstrument] = await database.select({ id: instruments.id }).from(instruments)
      .where(eq(instruments.externalId, 'candidate-added-yes'))
    const importedFill = await database.select({ id: fills.id }).from(fills).where(eq(fills.externalId, 'fill-added-late-market'))
    expect(result.status).toBe('complete')
    expect(updatedEvent?.name).toBe('Newest event metadata')
    expect(updatedEvent?.sourceUpdatedAt?.toISOString()).toBe('2026-11-26T00:00:00.000Z')
    expect(addedMarket?.title).toBe('Will the late entrant qualify?')
    expect(addedMarket?.eventId).toBe(storedEvent!.id)
    expect(addedInstrument).toBeDefined()
    expect(importedFill).toHaveLength(1)
  })

  it('uses stored provider-account identity instead of caller-supplied provider values', async () => {
    const result = await new IngestionService(database, providerRegistry).syncProviderAccount({
      id: MULTI_ACCOUNT_ROW_ID,
      providerCode: 'fixture-account-snapshot',
      externalAccountId: 'attacker-controlled-account',
    })
    expect(result.status).toBe('complete')
    expect(await database.select({ id: fills.id }).from(fills)).toHaveLength(2)
  })

  it('rejects disabled provider accounts before contacting an adapter', async () => {
    await database.update(providerAccounts).set({ disabledAt: new Date() }).where(eq(providerAccounts.id, MULTI_ACCOUNT_ROW_ID))
    await expect(new IngestionService(database, providerRegistry).syncProviderAccount(MULTI_ACCOUNT_ROW_ID))
      .rejects.toMatchObject<Partial<IngestionError>>({ code: 'provider_account_disabled' })
  })
})

describe('provider contracts and API security', () => {
  it('rejects malformed fixture payloads and declares unsupported capabilities', () => {
    const adapter = new MultiOutcomeFixtureAdapter()
    expect(() => adapter.normalizePage({ payload: { broken: true }, nextCursor: null, checkpoint: null, coverage: {} }, 'activity'))
      .toThrowError(ProviderAdapterError)
    const snapshot = providerRegistry.listCapabilities().find((provider) => provider.providerCode === 'fixture-account-snapshot')
    expect(snapshot?.operations.prices).toBe('unsupported')
    expect(snapshot?.operations.settlements).toBe('unsupported')
  })

  it('keeps the development bearer token separate from caller-supplied identity', async () => {
    const app = await createTestApp()
    const denied = await app.inject({ method: 'GET', url: '/v1/portfolios' })
    const accepted = await app.inject({
      method: 'GET',
      url: '/v1/portfolios',
      headers: { authorization: `Bearer ${TOKEN}`, 'x-user-id': OTHER_OWNER_ID },
    })
    expect(denied.statusCode).toBe(401)
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json().items).toHaveLength(1)
    expect(matchesDevelopmentBearer(`Bearer ${TOKEN}`, TOKEN)).toBe(true)
    expect(matchesDevelopmentBearer('Bearer wrong-token', TOKEN)).toBe(false)
    expect(matchesDevelopmentBearer(undefined, TOKEN)).toBe(false)
  })

  it('creates owned portfolios and registers normalized public-wallet sources idempotently', async () => {
    const app = await createTestApp()
    const createdPortfolio = await app.inject({
      method: 'POST',
      url: '/v1/portfolios',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { name: '  Research  ' },
    })
    expect(createdPortfolio.statusCode).toBe(201)
    expect(createdPortfolio.json().name).toBe('Research')

    const portfolioId = createdPortfolio.json().id as string
    const walletAddress = '0x1234567890ABCDEF1234567890ABCDEF12345678'
    const registered = await app.inject({
      method: 'POST',
      url: `/v1/portfolios/${portfolioId}/sources/polymarket`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { walletAddress },
    })
    const duplicate = await app.inject({
      method: 'POST',
      url: `/v1/portfolios/${portfolioId}/sources/polymarket`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { walletAddress: walletAddress.toLowerCase(), label: 'ignored on duplicate' },
    })
    const invalid = await app.inject({
      method: 'POST',
      url: `/v1/portfolios/${portfolioId}/sources/polymarket`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { walletAddress: '0x0000000000000000000000000000000000000000' },
    })
    const crossOwner = await app.inject({
      method: 'POST',
      url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/sources/polymarket`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { walletAddress },
    })

    expect(registered.statusCode).toBe(201)
    expect(registered.json()).toMatchObject({ providerCode: 'polymarket', kind: 'public_wallet', alreadyRegistered: false })
    expect(registered.body).not.toContain(walletAddress)
    expect(registered.body).not.toContain(walletAddress.toLowerCase())
    const [storedSource] = await database.select({ externalAccountId: providerAccounts.externalAccountId })
      .from(providerAccounts).where(eq(providerAccounts.id, registered.json().id))
    expect(storedSource?.externalAccountId).toBe(walletAddress.toLowerCase())
    expect(duplicate.statusCode).toBe(200)
    expect(duplicate.json().alreadyRegistered).toBe(true)
    expect(duplicate.json().id).toBe(registered.json().id)
    expect(invalid.statusCode).toBe(400)
    expect(crossOwner.statusCode).toBe(404)
  })

  it('serves public market lookup without authentication and fails closed on production private routes', async () => {
    let upstreamCalls = 0
    const marketData = new PolymarketMarketDataService(new PolymarketHttpClient(async () => {
      upstreamCalls += 1
      return new Response(JSON.stringify({ events: [], pagination: { hasMore: false, totalResults: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))
    const publicApp = await buildApp({ config: testConfig(), database, marketData })
    openApps.push(publicApp)
    const search = await publicApp.inject({ method: 'GET', url: '/v1/market-data/search?q=public%20event' })
    const unsafeUrl = await publicApp.inject({ method: 'POST', url: '/v1/market-data/resolve', payload: { url: 'http://127.0.0.1/private' } })
    expect(search.statusCode).toBe(200)
    expect(search.json().items).toEqual([])
    expect(search.headers['access-control-allow-origin']).toBeUndefined()
    expect(unsafeUrl.statusCode).toBe(400)
    expect(upstreamCalls).toBe(1)

    const unsafeScenario = await publicApp.inject({ method: 'POST', url: `/v1/portfolios/${PORTFOLIO_ID}/scenarios/baseline`,
      headers: { authorization: `Bearer ${TOKEN}` }, payload: { mode: 'scratch', asset: 'USDC', asOf: '2026-11-01T00:00:00Z',
        buckets: [{ id: 'a', venue: 'polymarket', account: 'a', cash: '100' }],
        publicOutcomes: [{ url: 'http://127.0.0.1/private', assetIdType: 'clob_token_id', assetId: '101' }] } })
    expect(unsafeScenario.statusCode, unsafeScenario.body).toBe(422)
    expect(upstreamCalls).toBe(1)
    const explorer = await publicApp.inject({ method: 'GET', url: '/v1/market-catalog?provider=polymarket&source=native&q=public%20event',
      headers: { authorization: `Bearer ${TOKEN}` } })
    expect(explorer.statusCode, explorer.body).toBe(200)
    expect(explorer.json()).toMatchObject({ pages: [{ source: 'polymarket_gamma', status: 'observed', items: [], nextCursor: null }] })
    expect(upstreamCalls).toBe(2)

    const disabledApp = await buildApp({ config: testConfig(), database })
    openApps.push(disabledApp)
    const disabledSearch = await disabledApp.inject({ method: 'GET', url: '/v1/market-data/search?q=public%20event' })
    expect(disabledSearch.statusCode).toBe(503)
    expect(disabledSearch.json().error.code).toBe('provider_live_disabled')

    const productionApp = await buildApp({ config: { ...testConfig(), nodeEnv: 'production' }, database })
    openApps.push(productionApp)
    const privateResponse = await productionApp.inject({
      method: 'GET',
      url: '/v1/portfolios',
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(privateResponse.statusCode).toBe(503)
    expect(privateResponse.json().error.code).toBe('authentication_unavailable')
  })

  it('gates benchmark comparisons by capability and owner, and keeps one failed asset from discarding the others', async () => {
    const disabled = await buildApp({ config: testConfig(), database })
    openApps.push(disabled)
    const capabilities = await disabled.inject({ method: 'GET', url: '/v1/product-capabilities', headers: { authorization: `Bearer ${TOKEN}` } })
    expect(capabilities.json().benchmarks).toMatchObject({ enabled: false })
    const asOf = new Date(Date.now() - 3_600_000).toISOString()
    const from = new Date(Date.now() - 5 * 86_400_000).toISOString()
    const url = (portfolio: string, ids: string) => `/v1/portfolios/${portfolio}/analytics/benchmark-comparison?from=${encodeURIComponent(from)}&asOf=${encodeURIComponent(asOf)}&currency=USD&ids=${ids}`
    expect((await disabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'bitcoin'), headers: { authorization: `Bearer ${TOKEN}` } })).json().error.code).toBe('benchmarks_disabled')
    expect((await disabled.inject({ method: 'GET', url: '/v1/benchmarks/search?q=btc', headers: { authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(404)

    const transport = vi.fn<typeof fetch>(async (input) => {
      const u = new URL(String(input))
      if (u.pathname.includes('/coins/broken')) return new Response('{}', { status: 503 })
      if (u.pathname.includes('/coins/limited')) return new Response('{}', { status: 429, headers: { 'retry-after': '90' } })
      if (u.pathname.endsWith('/coins/missing')) return new Response('{}', { status: 404 })
      if (u.pathname.endsWith('/market_chart/range')) {
        const prices: Array<[number, number]> = []
        for (let t = Math.ceil(+u.searchParams.get('from')! * 1000 / 3_600_000) * 3_600_000; t <= +u.searchParams.get('to')! * 1000; t += 3_600_000) prices.push([t, 100])
        return new Response(JSON.stringify({ prices }))
      }
      return new Response(JSON.stringify({ id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', market_cap_rank: 1, categories: [] }))
    })
    const benchmarks = new BenchmarkData({ proKey: 'fixture-key' }, { transport, sleep: async () => undefined, limits: { minute: 1000, day: 1000 } })
    const enabled = await buildApp({ config: testConfig(), database, benchmarks })
    openApps.push(enabled)
    const auth = { authorization: `Bearer ${TOKEN}` }
    expect((await enabled.inject({ method: 'GET', url: '/v1/product-capabilities', headers: auth })).json().benchmarks).toMatchObject({ enabled: true, maxAssets: 4 })
    expect((await enabled.inject({ method: 'GET', url: url(OTHER_PORTFOLIO_ID, 'bitcoin'), headers: auth })).statusCode).toBe(404)
    expect((await enabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'bitcoin,bitcoin'), headers: auth })).statusCode).toBe(422)
    expect((await enabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'a,b,c,d,e'), headers: auth })).statusCode).toBe(422)

    const mixed = await enabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'bitcoin,broken,missing'), headers: auth })
    expect(mixed.statusCode, mixed.body).toBe(200)
    const body = mixed.json()
    expect(body.provider.attribution).toBe('Data provided by CoinGecko')
    expect(body.assets).toEqual([expect.objectContaining({ id: 'bitcoin', listed: true }),
      { id: 'broken', listed: null, error: 'benchmark_upstream_unavailable', retryable: true }, { id: 'missing', listed: false }])
    expect(body.comparison.benchmarks.map((b: { id: string }) => b.id)).toEqual(['bitcoin'])
    expect(JSON.stringify(body)).not.toContain('fixture-key')

    const usdc = await enabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'bitcoin').replace('currency=USD', 'currency=USDC'), headers: auth })
    expect(usdc.statusCode, usdc.body).toBe(200)
    expect(usdc.json()).toMatchObject({ currency: 'USDC', provider: { quoteTranslation: 'usd_to_usdc_at_each_valuation' } })
    const benchmarkCalls = transport.mock.calls.map(([input]) => new URL(String(input))).filter((url) => url.pathname.endsWith('/market_chart/range'))
    expect(benchmarkCalls.every((request) => request.searchParams.get('vs_currency') === 'usd')).toBe(true)

    const allFailed = await enabled.inject({ method: 'GET', url: url(PORTFOLIO_ID, 'limited'), headers: auth })
    expect(allFailed.statusCode).toBe(503)
    expect(allFailed.headers['retry-after']).toBe('90')
    expect(allFailed.json().error.code).toBe('benchmark_rate_limited')
  })

  it('rejects development identity configuration in production', () => {
    expect(() => loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://scevia:secret@db.example.test/scevia',
      DB_SSL: 'true',
      AUTH_MODE: 'development',
      DEV_AUTH_TOKEN: TOKEN,
      DEV_PRINCIPAL_ID: OWNER_ID,
      CORS_ORIGINS: 'https://app.example.test',
    })).toThrow('Development authentication is disabled in production')
    expect(() => loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://scevia:secret@db.example.test/scevia',
      DB_SSL: 'true',
      AUTH_MODE: 'external',
      DEPLOYMENT_PROFILE: 'hosted_demo',
      DEV_AUTH_TOKEN: TOKEN,
      CORS_ORIGINS: 'https://app.example.test',
    })).toThrow('Remove development credentials from hosted deployment')
    for (const override of ['sslmode=disable', 'sslmode=no-verify', 'uselibpqcompat=true']) {
      expect(() => loadConfig({
        DATABASE_URL: 'postgresql://scevia:secret@db.example.test/scevia?' + override,
        DB_SSL: 'true',
      })).toThrow('without TLS overrides in DATABASE_URL')
    }
  })

  it('returns actual stored values while enforcing owner scope, pagination, and OpenAPI', async () => {
    const service = new IngestionService(database, providerRegistry)
    await service.syncProviderAccount({ id: MULTI_ACCOUNT_ROW_ID, providerCode: 'fixture-multisided', externalAccountId: MULTI_OUTCOME_ACCOUNT_ID })
    await service.syncProviderAccount({ id: SNAPSHOT_ACCOUNT_ROW_ID, providerCode: 'fixture-account-snapshot', externalAccountId: SNAPSHOT_ACCOUNT_ID })
    const app = await createTestApp()

    const positions = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/positions?limit=10&offset=0`,
      headers: { authorization: `Bearer ${TOKEN}`, 'x-user-id': OTHER_OWNER_ID },
    })
    expect(positions.statusCode).toBe(200)
    expect(positions.json().items).toHaveLength(2)
    const alphaPosition = positions.json().items.find((item: { providerCode: string }) => item.providerCode === 'fixture-multisided')
    const betaPosition = positions.json().items.find((item: { providerCode: string }) => item.providerCode === 'fixture-account-snapshot')
    expect(alphaPosition.quantity).toBe('12.000000000000000001')
    expect(alphaPosition.markPrice).toBe('0.250000000000000001')
    expect(betaPosition.markPrice).toBeNull()

    const fillPage = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/fills?limit=1&offset=0`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(fillPage.statusCode).toBe(200)
    expect(fillPage.json().items).toHaveLength(1)
    expect(fillPage.json().pagination).toEqual({ limit: 1, offset: 0, returned: 1 })
    expect(fillPage.json().items[0].quantity).toBe('2.500000000000000000')

    const coverage = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/coverage?limit=100&offset=0`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const unavailableMark = coverage.json().items.find((item: { providerCode: string; entityType: string }) =>
      item.providerCode === 'fixture-account-snapshot' && item.entityType === 'prices',
    )
    const positionCoverage = coverage.json().items.find((item: { providerCode: string; entityType: string }) =>
      item.providerCode === 'fixture-multisided' && item.entityType === 'positions',
    )
    expect(unavailableMark.status).toBe('unavailable')
    expect(unavailableMark.reasonCode).toBe('unsupported_by_provider')
    expect(positionCoverage.snapshotAsOf).toBe('2026-11-24T10:00:00.000Z')

    const hiddenPortfolio = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${OTHER_PORTFOLIO_ID}/positions`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const invalidLimit = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/fills?limit=1000`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const specification = await app.inject({ method: 'GET', url: '/docs/json' })
    expect(hiddenPortfolio.statusCode).toBe(404)
    expect(invalidLimit.statusCode).toBe(400)
    expect(invalidLimit.json().error.code).toBe('invalid_request')
    expect(invalidLimit.body).not.toContain('stack')
    expect(specification.statusCode).toBe(200)
    expect(specification.json().paths['/v1/portfolios/{portfolioId}/positions']).toBeDefined()
    const coverageProperties = specification.json().paths['/v1/portfolios/{portfolioId}/coverage']
      .get.responses['200'].content['application/json'].schema.properties.items.items.properties
    expect(coverageProperties.coverageStart.description).toContain('does not prove continuous history')
    expect(coverageProperties.coverageEnd.description).toContain('does not prove continuous history')

    const syncResponse = await app.inject({
      method: 'POST',
      url: `/v1/provider-accounts/${MULTI_ACCOUNT_ROW_ID}/sync`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const allFills = await database.select({ id: fills.id }).from(fills)
    expect(syncResponse.statusCode).toBe(200)
    expect(syncResponse.json().status).toBe('complete')
    expect(allFills).toHaveLength(3)

    const crossScopeSync = await app.inject({
      method: 'POST',
      url: `/v1/provider-accounts/${OTHER_ACCOUNT_ROW_ID}/sync`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(crossScopeSync.statusCode).toBe(404)
  })

  it('does not expose provider account identifiers through the portfolio source endpoint', async () => {
    const app = await createTestApp()
    const response = await app.inject({
      method: 'GET',
      url: `/v1/portfolios/${PORTFOLIO_ID}/sources`,
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(response.statusCode).toBe(200)
    expect(response.body).not.toContain(MULTI_OUTCOME_ACCOUNT_ID)
    expect(response.body).not.toContain(SNAPSHOT_ACCOUNT_ID)
  })
})

async function seedOwnershipData(): Promise<void> {
  await database.insert(users).values([
    { id: OWNER_ID, authSubject: 'test-owner-primary' },
    { id: OTHER_OWNER_ID, authSubject: 'test-owner-other' },
  ])
  await database.insert(portfolios).values([
    { id: PORTFOLIO_ID, ownerId: OWNER_ID, name: 'Sample portfolio' },
    { id: OTHER_PORTFOLIO_ID, ownerId: OTHER_OWNER_ID, name: 'Private portfolio' },
  ])
  await database.insert(providerAccounts).values([
    {
      id: MULTI_ACCOUNT_ROW_ID,
      portfolioId: PORTFOLIO_ID,
      providerCode: 'fixture-multisided',
      externalAccountId: MULTI_OUTCOME_ACCOUNT_ID,
      label: 'Fixture multi-outcome source',
      kind: 'fixture',
    },
    {
      id: SNAPSHOT_ACCOUNT_ROW_ID,
      portfolioId: PORTFOLIO_ID,
      providerCode: 'fixture-account-snapshot',
      externalAccountId: SNAPSHOT_ACCOUNT_ID,
      label: 'Fixture account snapshot source',
      kind: 'fixture',
    },
    {
      id: OTHER_ACCOUNT_ROW_ID,
      portfolioId: OTHER_PORTFOLIO_ID,
      providerCode: 'fixture-multisided',
      externalAccountId: 'other-owner-fixture-account',
      label: 'Other owner private source',
      kind: 'fixture',
    },
  ])
}

async function addProviderAccount(providerCode: string, externalAccountId: string, id: string): Promise<void> {
  await database.insert(providerAccounts).values({
    id,
    portfolioId: PORTFOLIO_ID,
    providerCode,
    externalAccountId,
    label: `Fixture ${providerCode}`,
    kind: 'fixture',
  })
}

function testConfig(): ServerConfig {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL
  if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL must be set')
  return {
    url: testDatabaseUrl,
    ssl: false,
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 3001,
    authMode: 'development',
    devAuthToken: TOKEN,
    devPrincipalId: OWNER_ID,
    corsOrigins: ['http://localhost:5173'],
  }
}

async function createTestApp() {
  const app = await buildApp({ config: testConfig(), database })
  openApps.push(app)
  return app
}

function emptyFixtureAdapter(
  providerCode: string,
  fetchPage: (cursor: string | null) => Promise<ProviderPage>,
): ProviderAdapter {
  const capabilities: ProviderCapabilities = {
    providerCode,
    displayName: `Test ${providerCode}`,
    adapterKind: 'fixture',
    accountKinds: ['fixture'],
    operations: Object.fromEntries(ALL_ENTITIES.map((entity) => [entity, 'supported'])) as Record<CoverageEntity, 'supported'>,
    streams: [{
      name: 'records',
      entities: ALL_ENTITIES,
      strategy: 'provider_checkpoint',
      snapshotSemantics: { positions: 'incremental', cash_balances: 'incremental' },
    }],
    pagination: 'supported',
    incrementalSync: 'supported',
  }
  return {
    capabilities,
    async fetchPage({ cursor }) { return fetchPage(cursor) },
    normalizePage() { return [] },
  }
}

function emptyPage(): ProviderPage {
  return { payload: {}, nextCursor: null, checkpoint: 'checkpoint-1', coverage: COMPLETE_COVERAGE }
}

it('independently registers a verified Forecast pair and rejects changed mints without altering the catalog', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { default: Fastify } = await import('fastify')
  const id = 'BISON-' + '2'.repeat(32)
  const mint = '3'.repeat(32)
  const other = '4'.repeat(32)
  const at = new Date()
  let current = mint
  const verifier = { verify: vi.fn(async (mints: readonly string[]) => mints.map((value) => ({
    mint: value, program: 'fixture-program', decimals: 6 as const, finalizedSlot: 100,
  }))) }
  const lookup = vi.fn(async () => ({
    eventId: id, title: 'Fixture Forecast', underlying: null, lifecycle: 'closed' as const, retrievedAt: at,
    openTime: new Date(at.getTime() - 1_000_000), closeTime: new Date(at.getTime() - 100_000), outcomes: [
      { id: current, nativeMarket: id + '-UP', side: 'up' as const, price: null },
      { id: other, nativeMarket: id + '-DOWN', side: 'down' as const, price: null },
    ],
  }))
  const register = async () => {
    const app = Fastify()
    openApps.push(app)
    registerMarketEvidence(app, database, undefined, undefined, { lookup, list: vi.fn() }, verifier)
    const result = await app.inject({ method: 'POST', url: '/market-evidence', payload: { provider: 'jupiter', market: id } })
    expect(result.statusCode, result.body).toBe(200)
    return result.json()
  }
  const first = await register()
  expect(first.status).toBe('identified')
  expect((await register()).outcomes).toEqual(first.outcomes)
  verifier.verify.mockRejectedValueOnce(new Error('interrupted'))
  const failedApp = Fastify()
  openApps.push(failedApp)
  registerMarketEvidence(failedApp, database, undefined, undefined, { lookup, list: vi.fn() }, verifier)
  const failed = await failedApp.inject({ method: 'POST', url: '/market-evidence', payload: { provider: 'jupiter', market: id } })
  expect(failed.statusCode).toBe(502)
  current = '5'.repeat(32)
  expect((await register()).status).toBe('identity_conflict')
  expect(lookup).toHaveBeenCalledTimes(4)
  const legs = await database.select().from(instruments).where(eq(instruments.marketId, first.marketId))
  expect(legs.map((leg) => leg.externalId).sort()).toEqual([mint, other])

  const { JupiterInventoryAdapter } = await import('../src/providers/jupiter/adapter.js')
  let slot = 99
  let held = true
  const adapter = new JupiterInventoryAdapter(database, { ...verifier, inventory: vi.fn(async () => ({
    slot, retrievedAt: new Date(at.getTime() + slot).toISOString(), accounts: held ? [
      { owner: '6'.repeat(32), mint, tokenAmount: { amount: '2250000', decimals: 6 } },
      { owner: '6'.repeat(32), mint, tokenAmount: { amount: '500000', decimals: 6 } },
      { owner: '6'.repeat(32), mint: current, tokenAmount: { amount: '1000000', decimals: 6 } },
    ] : [],
  })) })
  const page = await adapter.fetchPage({ streamName: 'positions', providerAccountId: MULTI_ACCOUNT_ROW_ID,
    externalAccountId: '6'.repeat(32), cursor: null, checkpoint: null, signal: AbortSignal.timeout(1000) })
  expect(page.coverage.positions).toMatchObject({ status: 'partial' })
  expect(adapter.normalizePage(page)).toMatchObject([{ externalInstrumentId: mint,
    quantity: '2.75', markPrice: null, averageCostPrice: null, origin: 'provider_reported' }])
  const [account] = await database.insert(providerAccounts).values({
    portfolioId: OTHER_PORTFOLIO_ID, providerCode: 'jupiter', kind: 'public_wallet',
    externalAccountId: '6'.repeat(32), label: 'Fixture Jupiter',
  }).returning({ id: providerAccounts.id })
  const ingestion = new IngestionService(database, new ProviderRegistry([adapter]))
  await ingestion.syncProviderAccount(account!.id, 'current')
  await ingestion.syncProviderAccount(account!.id, 'current')
  const observed = await database.select().from(positionSnapshots)
    .where(and(eq(positionSnapshots.providerAccountId, account!.id), eq(positionSnapshots.isCurrent, true)))
  expect(observed).toHaveLength(1)
  expect(Number(observed[0]!.quantity)).toBe(2.75)
  expect(observed[0]).toMatchObject({ markPrice: null, averageCostPrice: null, origin: 'provider_reported' })
  const cutoff = at.toISOString()
  const instrument = legs.find((row) => row.externalId === mint)!
  const beforeClose = new Date(at.getTime() - 150_000)
  await database.insert(sharedMarketObservations).values({
    instrumentId: instrument.id, asset: 'USDC', price: '0.50', source: 'jupiter_forecast',
    method: 'indicative_quote_midpoint', retrievedAt: beforeClose, effectiveAt: beforeClose,
    revision: 'fixture-jupiter-price',
  })
  const afterClose = await sharedTrackingEvidence(database, [], cutoff, undefined, undefined,
    [{ instrument: instrument.id, asset: 'USDC' }])
  expect(afterClose.reportedMarks.size).toBe(0)
  slot = 98
  held = false
  await ingestion.syncProviderAccount(account!.id, 'current')
  const currentPositions = () => database.select().from(positionSnapshots)
    .where(and(eq(positionSnapshots.providerAccountId, account!.id), eq(positionSnapshots.isCurrent, true)))
  expect(Number((await currentPositions())[0]!.quantity)).toBe(2.75)
  slot = 100
  await ingestion.syncProviderAccount(account!.id, 'current')
  expect(Number((await currentPositions())[0]!.quantity)).toBe(0)
  slot = 99
  held = true
  await ingestion.syncProviderAccount(account!.id, 'current')
  expect(Number((await currentPositions())[0]!.quantity)).toBe(0)
  await database.delete(providerAccounts).where(eq(providerAccounts.id, account!.id))
})

it('serializes configured Forecast capabilities without implying reference coverage', async () => {
  const base = { url: 'postgresql://localhost/scevia_test', ssl: false, nodeEnv: 'test' as const,
    authMode: 'development' as const, devPrincipalId: OWNER_ID, devAuthToken: TOKEN, host: '127.0.0.1', port: 3001, corsOrigins: [] }
  const disabled = await buildApp({ database, config: base })
  openApps.push(disabled)
  expect((await disabled.inject('/v1/providers')).json().forecast).toMatchObject({ discovery: 'disabled', reportedInventory: 'disabled' })
  const configured = await buildApp({ database, config: { ...base, jupiterForecastKey: 'fixture', heliusForecastKey: 'fixture',
    coingeckoForecastKey: 'fixture', hyperliquidEvaluationAuthorized: true } })
  openApps.push(configured)
  const response = (await configured.inject('/v1/providers')).json()
  expect(response.marketData).toEqual([
    expect.objectContaining({ providerCode: 'hyperliquid', enabled: true, denomination: 'USDC', onDemandRefresh: true,
      authorization: 'internal_evaluation_only', continuousTracking: false, actualAccountTracking: false }),
    expect.objectContaining({ providerCode: 'manifold', enabled: false, denomination: 'MANA', financialReconciliation: false }),
  ])
  expect(response.items.some((item: { providerCode: string }) => ['hyperliquid', 'manifold'].includes(item.providerCode))).toBe(false)
  expect(response.forecast).toMatchObject({ discovery: 'enabled', reportedInventory: 'partial_registered_mints',
    underlyingContext: 'enabled', historicalObservations: 'unavailable' })
  expect(response.items.find((item: { providerCode: string }) => item.providerCode === 'jupiter')).toMatchObject({ liveAccess: 'enabled' })
})

it('withholds a cached Forecast indicative quote at the trading-close boundary', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { default: Fastify } = await import('fastify')
  const at = new Date()
  const close = new Date(at.getTime() + 20_000)
  const eventId = 'BISON-' + '7'.repeat(32)
  const lookup = vi.fn(async () => ({
    eventId, title: 'Fixture open Forecast', underlying: null, lifecycle: 'open' as const,
    retrievedAt: at, openTime: new Date(at.getTime() - 60_000), closeTime: close,
    outcomes: [
      { id: '8'.repeat(32), nativeMarket: eventId + '-UP', side: 'up' as const, price: '0.45' },
      { id: '9'.repeat(32), nativeMarket: eventId + '-DOWN', side: 'down' as const, price: '0.55' },
    ],
  }))
  const app = Fastify()
  openApps.push(app)
  registerMarketEvidence(app, database, undefined, undefined, { lookup, list: vi.fn() }, { verify: vi.fn(async () => []) })
  const request = { method: 'POST' as const, url: '/market-evidence', payload: { provider: 'jupiter', market: eventId } }
  const first = (await app.inject(request)).json()
  expect(first).toMatchObject({ status: 'identified', quoteAvailability: 'observed' })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(close.getTime())
  try {
    const after = (await app.inject(request)).json()
    expect(after).toMatchObject({ quoteAvailability: 'unavailable',
      metadata: { lifecycle: 'closed', outcomes: [{ price: null }, { price: null }] } })
    expect(lookup).toHaveBeenCalledTimes(1)
  } finally { clock.mockRestore() }
  const observations = await database.select().from(sharedMarketObservations)
    .where(eq(sharedMarketObservations.instrumentId, first.outcomes[0].id))
  expect(observations).toMatchObject([{ observedAt: null, method: 'indicative_quote_midpoint' }])
})

it('does not publish Forecast quotes when finalized mint verification crosses the trading deadline', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { default: Fastify } = await import('fastify')
  const eventId = 'BISON-' + 'C'.repeat(32)
  const at = new Date()
  const closeTime = new Date(at.getTime() + 60_000)
  const lookup = vi.fn(async () => ({
    eventId, title: 'Fixture closing Forecast', underlying: null, lifecycle: 'open' as const,
    retrievedAt: at, openTime: new Date(at.getTime() - 60_000), closeTime,
    outcomes: [
      { id: 'D'.repeat(32), nativeMarket: eventId + '-UP', side: 'up' as const, price: '0.45' },
      { id: 'E'.repeat(32), nativeMarket: eventId + '-DOWN', side: 'down' as const, price: '0.55' },
    ],
  }))
  const app = Fastify()
  openApps.push(app)
  const clock = vi.spyOn(Date, 'now')
  registerMarketEvidence(app, database, undefined, undefined, { lookup, list: vi.fn() }, {
    verify: vi.fn(async () => {
      clock.mockReturnValue(closeTime.getTime())
      return []
    }),
  })
  try {
    const response = await app.inject({ method: 'POST', url: '/market-evidence', payload: { provider: 'jupiter', market: eventId } })
    expect(response.statusCode, response.body).toBe(200)
    const result = response.json()
    expect(result).toMatchObject({ status: 'identified', quoteAvailability: 'unavailable', metadata: { lifecycle: 'closed' } })
    expect(await database.select().from(sharedMarketObservations)
      .where(eq(sharedMarketObservations.instrumentId, result.outcomes[0].id))).toEqual([])
  } finally { clock.mockRestore() }
})

it('persists partial Hyperliquid books, quarantines conflicting terms and qualifies missing catalog coverage', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { registerMarketReferences } = await import('../src/tracking/market-references.js')
  const { HyperliquidOutcomes } = await import('../src/providers/hyperliquid/outcomes.js')
  const { default: Fastify } = await import('fastify')
  const market = '88821'
  const coin = '#' + market + '0'
  const expires = new Date(Date.now() + 86_400_000 * 5).toISOString().slice(0, 10).replaceAll('-', '') + '-0000'
  const clock = new Date()
  async function instance(target: number | null) {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      if (request.type === 'outcomeMeta') return Response.json({ outcomes: target === null ? [] : [{
        outcome: Number(market), name: 'template:priceTouch', venue: 'out', quoteToken: 'USDC',
        sideSpecs: [{ name: 'template:Yes' }, { name: 'template:No' }],
        description: 'perp:BTC|priceDescription:BTC-USDC perp mark|seconds:3|target:' + target + '|time:' + expires,
      }] })
      if (request.type === 'candleSnapshot') return Response.json([])
      if (request.coin !== coin) return Response.json({ invalid: true })
      return Response.json({ coin, time: clock.getTime(), levels: [[{ px: '0.2', sz: '7' }], [{ px: '0.3', sz: '12' }]] })
    })
    const service = new HyperliquidOutcomes(fetcher)
    const app = Fastify()
    openApps.push(app)
    registerMarketEvidence(app, database, undefined, undefined, undefined, undefined, undefined, undefined, service)
    registerMarketReferences(app, database, undefined, undefined, undefined, service)
    return app
  }
  const post = { method: 'POST' as const, url: '/market-evidence', payload: { provider: 'hyperliquid', market } }
  const app = await instance(70000)
  const first = (await app.inject(post)).json()
  expect(first).toMatchObject({ status: 'identified', quoteAvailability: 'partial' })
  const yes = first.outcomes.find((leg: { nativePosition: string }) => leg.nativePosition === coin).id
  const url = '/market-references?instruments=' + yes
  expect((await app.inject(url)).json().references[0]).toMatchObject({
    availability: 'recent_reference', liquidity: { bestBid: '0.2', bestAsk: '0.3', bidQuantity: '7', askQuantity: '12',
      absoluteSpread: '0.1', relativeSpread: '0.400000000000' },
  })
  const repeated = await instance(70000)
  expect((await repeated.inject(post)).json().outcomes).toEqual(first.outcomes)
  const observations = await database.select().from(sharedMarketObservations).where(eq(sharedMarketObservations.instrumentId, yes))
  expect(observations).toHaveLength(1)
  const conflict = await instance(71000)
  expect((await conflict.inject(post)).json().status).toBe('identity_conflict')
  const through = new Date().toISOString()
  const from = new Date(Date.parse(through) - 6 * 86_400_000).toISOString()
  const history = (await app.inject({ method: 'POST', url: '/market-references/history', payload: { instrumentId: yes, from, through } })).json()
  expect(history).toMatchObject({ requestedRange: { from, through }, partialCoverage: true, nextCursor: expect.any(String) })
  expect(Date.parse(history.queriedRange.through) - Date.parse(history.queriedRange.from)).toBe(48 * 3_600_000)
  expect(history.missingHourlyCloses).toHaveLength(48)
  const absent = await instance(null)
  expect((await absent.inject(post)).json().status).toBe('lifecycle_unverified')
  expect((await absent.inject(url)).json().references[0]).toMatchObject({ lifecycle: 'unknown', price: null, availability: 'unavailable' })
})

it('schedules shared Hyperliquid outcome refresh and ingests bounded registered outcome account evidence', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { reconcileHoldingDemand } = await import('../src/tracking/demand.js')
  const { HyperliquidOutcomes } = await import('../src/providers/hyperliquid/outcomes.js')
  const { HyperliquidAccountAdapter } = await import('../src/providers/hyperliquid/account.js')
  const { default: Fastify } = await import('fastify')
  const id = '53892'
  const native = '#' + id + '1'
  const clock = new Date(Date.now() - 1000)
  const expires = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll('-', '') + '-0000'
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    if (request.type === 'outcomeMeta') return Response.json({ outcomes: [{
      outcome: Number(id), name: 'template:priceTouch', venue: 'out', quoteToken: 'USDC',
      sideSpecs: [{ name: 'template:Yes' }, { name: 'template:No' }],
      description: 'perp:HYPE|priceDescription:HYPE-USDC perp mark|seconds:3|target:80|time:' + expires,
    }] })
    return Response.json({ coin: request.coin, time: clock.getTime(),
      levels: [[{ px: '0.726', sz: '15' }], [{ px: '0.754', sz: '12' }]] })
  })
  const service = new HyperliquidOutcomes(fetcher)
  const app = Fastify()
  openApps.push(app)
  const refresh = registerMarketEvidence(app, database, undefined, undefined, undefined, undefined, undefined, undefined, service)
  const acquired = await refresh('hyperliquid', id)
  if (acquired.status !== 'identified') throw new Error('market registration failed')
  const instrumentId = acquired.outcomes.find((leg) => leg.nativePosition === native)!.id
  for (const portfolioId of [PORTFOLIO_ID, OTHER_PORTFOLIO_ID]) {
    await reconcileHoldingDemand(database, portfolioId, async () => ({ instrumentIds: [instrumentId], demo: null, complete: true }))
  }
  const pending = vi.fn(refresh)
  const worker = new TrackingWorker(database, { outcomes: { providers: ['hyperliquid'], refresh: pending },
    accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000, ingestion: { syncProviderAccount: vi.fn() } })
  const signal = AbortSignal.timeout(2000)
  expect(await Promise.all([worker.market(signal), worker.market(signal)])).toEqual(expect.arrayContaining([true, false]))
  expect(pending).toHaveBeenCalledTimes(1)
  const [job] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, acquired.marketId))
  expect(job).toMatchObject({ lifecycle: 'open', quoteStatus: 'observed', quoteAt: clock, leaseToken: null })
  expect(job!.nextAttemptAt.getTime() - Date.now()).toBeLessThan(110_000)
  expect(fetcher).toHaveBeenCalledTimes(3)

  const address = '0x' + '1'.repeat(40)
  const [account] = await database.insert(providerAccounts).values({ portfolioId: OTHER_PORTFOLIO_ID, providerCode: 'hyperliquid',
    externalAccountId: address, label: 'Fixture Hyperliquid', kind: 'public_wallet' }).returning({ id: providerAccounts.id })
  const held = [{ coin: '+538921', total: '7' }, { coin: 'USDC', total: '5000' }, { coin: '+1231', total: '25' }]
  const trade = { coin: native, px: '0.74', sz: '7', side: 'B', tid: 11, hash: '0x' + '2'.repeat(64),
    time: clock.getTime(), fee: '0.01', feeToken: 'USDC' }
  const accountBalances = vi.fn(async () => held)
  const accountFills = vi.fn(async () => [trade, { ...trade, coin: '@107', tid: 12 }])
  const adapter = new HyperliquidAccountAdapter(database, { accountBalances, accountFills })
  const ingestion = new IngestionService(database, new ProviderRegistry([adapter]))
  await ingestion.syncProviderAccount(account!.id, 'current')
  const currentPositions = () => database.select().from(positionSnapshots)
    .where(and(eq(positionSnapshots.providerAccountId, account!.id), eq(positionSnapshots.isCurrent, true)))
  expect(await currentPositions()).toMatchObject([{ instrumentId, averageCostPrice: null, markPrice: null, origin: 'provider_reported' }])
  expect(Number((await currentPositions())[0]?.quantity)).toBe(7)
  await ingestion.syncProviderAccount(account!.id, 'history')
  await ingestion.syncProviderAccount(account!.id, 'history')
  const records = await database.select().from(fills).where(eq(fills.providerAccountId, account!.id))
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ instrumentId, finality: 'provider_reported', feeStatus: 'reported' })
  expect(Number(records[0]!.feeAmount)).toBe(0.01)
  expect(await database.select().from(cashBalanceSnapshots).where(eq(cashBalanceSnapshots.providerAccountId, account!.id))).toHaveLength(0)
  accountBalances.mockResolvedValueOnce([])
  await ingestion.syncProviderAccount(account!.id, 'current')
  expect(Number((await currentPositions())[0]?.quantity)).toBe(0)
})

it('resolves the curated research example to canonical YES instruments and reports any gap instead of guessing', async () => {
  const { resolveResearchExample } = await import('../src/scenarios/research-example.js')
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'research-example-event', name: 'Research fixture event' }).returning()
  const market = async (provider: string, externalId: string, category: string | null, outcomes: string[]) => {
    const [row] = await database.insert(markets).values({ providerCode: provider, externalId, eventId: event!.id, title: externalId, settlementAssetCode: provider === 'kalshi' ? 'USD' : 'JUPUSD', category }).returning()
    await database.insert(instruments).values(outcomes.map((outcome) => ({ marketId: row!.id, externalId: externalId + ':' + outcome, outcomeName: outcome, outcomeType: outcome, settlementAssetCode: row!.settlementAssetCode })))
  }
  await market('kalshi', 'RESEARCH-A', 'Economics', ['yes', 'no'])
  await market('jupiter', 'RESEARCH-B', 'politics', ['up', 'down'])
  await market('kalshi', 'RESEARCH-C', null, ['yes', 'no'])
  const example = { id: 'fixture', version: '1', name: 'Fixture example', referenceDate: '2026-01-01T00:00:00.000Z',
    capital: { polymarket: '0', kalshi: '100', hyperliquid: '0', jupiter: '100' },
    markets: [{ key: 'a', provider: 'kalshi' as const, nativeMarket: 'RESEARCH-A' }, { key: 'b', provider: 'jupiter' as const, nativeMarket: 'RESEARCH-B' }],
    variants: [{ id: 'base', name: 'Base', description: '', amounts: { a: '10', b: '10' } }] }
  const none = async () => null
  const resolved = await resolveResearchExample(database, example, none)
  expect(resolved.complete).toBe(true)
  expect(resolved.markets).toMatchObject([{ key: 'a', asset: 'USD', category: 'Economics', instrument: expect.any(String) },
    { key: 'b', asset: 'JUPUSD', category: 'Politics', instrument: expect.any(String) }])
  // A market without an established category, or not in this database, makes the example incomplete (never guessed).
  const gaps = await resolveResearchExample(database, { ...example, markets: [...example.markets, { key: 'c', provider: 'kalshi', nativeMarket: 'RESEARCH-C' },
    { key: 'd', provider: 'kalshi', nativeMarket: 'RESEARCH-MISSING' }] }, none)
  expect(gaps.complete).toBe(false)
  expect(gaps.markets.find((m) => m.key === 'c')).toMatchObject({ category: null })
  expect(gaps.markets.find((m) => m.key === 'd')).toMatchObject({ instrument: null })
  // The approved Sample's category fills a market the venue left unclassified.
  const filled = await resolveResearchExample(database, { ...example, markets: [{ key: 'c', provider: 'kalshi', nativeMarket: 'RESEARCH-C' }] }, async () => 'climate')
  expect(filled).toMatchObject({ complete: true, markets: [{ category: 'Climate' }] })
})

it('refreshes the named outcomes of a Hyperliquid question as markets of the question event', async () => {
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { reconcileHoldingDemand } = await import('../src/tracking/demand.js')
  const { HyperliquidOutcomes } = await import('../src/providers/hyperliquid/outcomes.js')
  const { default: Fastify } = await import('fastify')
  const clock = new Date(Date.now() - 1000)
  const sides = [{ name: 'template:Yes' }, { name: 'template:No' }]
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    if (request.type === 'outcomeMeta') return Response.json({
      outcomes: [{ outcome: 61491, name: 'fallback', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'other' },
        { outcome: 61492, name: 'template:sportsTournamentParticipant', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'participant:Oklahoma City Thunder' }],
      questions: [{ question: 931, name: 'template:sportsTournamentWinner', fallbackOutcome: 61491, namedOutcomes: [61492],
        description: 'competition:NBA |resolutionDeadline:20990630-2359|season:2098/2099|sport:Basketball' }] })
    return Response.json({ coin: request.coin, time: clock.getTime(), levels: [[{ px: '0.25', sz: '15' }], [{ px: '0.27', sz: '12' }]] })
  })
  const app = Fastify()
  openApps.push(app)
  const refresh = registerMarketEvidence(app, database, undefined, undefined, undefined, undefined, undefined, undefined, new HyperliquidOutcomes(fetcher))
  const acquired = await refresh('hyperliquid', '61492')
  if (acquired.status !== 'identified') throw new Error('market registration failed')
  const [row] = await database.select({ event: events.externalId }).from(markets).innerJoin(events, eq(events.id, markets.eventId)).where(eq(markets.id, acquired.marketId))
  expect(row?.event).toBe('q931')
  await reconcileHoldingDemand(database, PORTFOLIO_ID, async () => ({ instrumentIds: [acquired.outcomes[0]!.id], demo: null, complete: true }))
  const pending = vi.fn(refresh)
  const worker = new TrackingWorker(database, { outcomes: { providers: ['hyperliquid'], refresh: pending },
    accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000, ingestion: { syncProviderAccount: vi.fn() } })
  expect(await worker.market(AbortSignal.timeout(2000))).toBe(true)
  expect(pending).toHaveBeenCalledWith('hyperliquid', '61492', expect.anything())
  const [job] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, acquired.marketId))
  expect(job).toMatchObject({ lifecycle: 'open', quoteStatus: 'observed', leaseToken: null })
})

it('tracks canonical Polymarket demand with aggregator quotes while keeping source identity and expiry', async () => {
  const native = '0x' + '7'.repeat(64)
  const now = new Date()
  const observedAt = new Date(now.getTime() - 3000)
  const [event] = await database.insert(events).values({ providerCode: 'polymarket', externalId: 'different-native-event', name: 'Aggregator fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'polymarket', externalId: native, eventId: event!.id,
    title: 'Aggregator fixture', settlementAssetCode: 'PUSD' }).returning()
  const [leg] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'case-outcome-token', outcomeName: 'YES',
    outcomeType: 'yes', settlementAssetCode: 'PUSD' }).returning()
  await database.insert(marketTracking).values({ marketId: market!.id, nextAttemptAt: new Date(0) })
  await database.insert(marketResearch).values({ ownerId: OWNER_ID, marketId: market!.id, expiresAt: new Date(now.getTime() + 60_000) })
  await database.insert(sharedMarketObservations).values([
    { instrumentId: leg!.id, asset: 'PUSD', method: 'book_midpoint', price: '0.42',
      observedAt, effectiveAt: observedAt, retrievedAt: now, source: 'prediction_polymarket_book', revision: 'fixture-prediction-current' },
    { instrumentId: leg!.id, asset: 'PUSD', method: 'book_midpoint', price: '0.45',
      observedAt: now, effectiveAt: now, retrievedAt: now, source: 'predexon_polymarket_book', revision: 'fixture-predexon-current' },
  ])
  const refresh = vi.fn(async () => ({ status: 'identified', metadata: { lifecycle: 'open', retrievedAt: now, acquisitionProvider: 'prediction' },
    marketId: market!.id, quoteAvailability: 'partial' }))
  const worker = new TrackingWorker(database, { outcomes: { providers: ['polymarket'], refresh },
    accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000, ingestion: { syncProviderAccount: vi.fn() } })
  expect(await worker.market(AbortSignal.timeout(2000), now)).toBe(true)
  expect(refresh).toHaveBeenCalledWith('polymarket', native, expect.any(AbortSignal))
  const [job] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
  expect(job).toMatchObject({ failures: 0, quoteStatus: 'partial', quoteAt: observedAt })
  await database.update(marketTracking).set({ nextAttemptAt: new Date(0) }).where(eq(marketTracking.marketId, market!.id))
  expect(await worker.market(AbortSignal.timeout(2000), new Date(now.getTime() + 61_000))).toBe(false)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('registers DFlow USDC mint wrappers separately from Kalshi USD canonical evidence', async () => {
  const { default: Fastify } = await import('fastify')
  const { DFlowMarketData } = await import('../src/providers/dflow/market-data.js')
  const { registerDFlowRoutes } = await import('../src/providers/dflow/routes.js')
  const { solanaUsdcMint } = await import('../src/providers/jupiter/solana.js')
  const { JupiterInventoryAdapter } = await import('../src/providers/jupiter/adapter.js')
  const { upsertMarket } = await import('../src/ingestion/persistence.js')
  const ticker = 'KXSCEVIADFLOW-YES'
  const event = 'KXSCEVIADFLOW'
  const at = new Date()
  const now = Math.floor(at.getTime() / 1000)
  const mints = ['3'.repeat(32), '4'.repeat(32)]
  await database.transaction((tx) => upsertMarket(tx, 'kalshi', {
    kind: 'market', externalMarketId: ticker, marketTitle: 'Fixture ticker', marketLifecycle: 'open',
    externalEventId: event, eventName: 'Fixture event', eventIdentityKind: 'provider_native',
    eventDescription: null, eventLifecycle: 'open', eventResolvesAt: null, resolutionRules: null,
    settlementRules: null, settlementAssetCode: 'USD', sourceUpdatedAt: at.toISOString(),
    eventSourceUpdatedAt: at.toISOString(),
    outcomes: ['yes', 'no'].map((side) => ({ externalId: ticker + ':' + side, name: side, outcomeType: side,
      payoutAmount: null, settlementAssetCode: 'USD' })), rawPayload: {},
  }))
  const raw = { ticker, eventTicker: event, title: 'Fixture wrapper', status: 'active', openTime: now - 3600, closeTime: now + 3600,
    yesBid: '0.24', yesAsk: '0.26', noBid: '0.74', noAsk: '0.76',
    accounts: { [solanaUsdcMint]: { isInitialized: true, marketLedger: '2'.repeat(32), yesMint: mints[0], noMint: mints[1] } } }
  const gate = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ markets: [raw] }))
    .mockResolvedValueOnce(Response.json({ markets: [{ ...raw, accounts: { [solanaUsdcMint]: {
      ...raw.accounts[solanaUsdcMint], yesMint: '5'.repeat(32),
    } } }] }))
    .mockResolvedValueOnce(Response.json({ ticker, candlesticks: [{ end_period_ts: now - 30, price: { close: '0.21' } }] }))
  const service = new DFlowMarketData(gate)
  const verifier = { verify: vi.fn(async (requested: readonly string[]) => requested.map((mint) => ({
    mint, decimals: 0, program: 'test', finalizedSlot: 100,
  }))) }
  const app = Fastify()
  openApps.push(app)
  registerDFlowRoutes(app, { database, service, verifier, access: { storage: true, walletInventory: true } })
  const wire = { method: 'POST' as const, url: '/market-evidence/dflow', payload: { market: ticker } }
  const selected = await app.inject(wire)
  expect(selected.statusCode, selected.body).toBe(200)
  const registered = selected.json()
  expect(registered).toMatchObject({ status: 'identified', wrapperPriceAvailability: 'unavailable', upstreamCanonicalMarketId: expect.any(String) })
  expect(registered.outcomes).toHaveLength(2)
  expect((await app.inject(wire)).statusCode).toBe(409)
  const archived = await app.inject({ method: 'POST', url: '/market-evidence/dflow/' + ticker + '/history',
    payload: { from: now - 60, through: now } })
  expect(archived.json()).toMatchObject({ canonicalInstrumentId: expect.any(String), denomination: 'USD' })
  const prices = await database.select({ asset: sharedMarketObservations.asset, source: sharedMarketObservations.source })
    .from(sharedMarketObservations).where(eq(sharedMarketObservations.instrumentId, archived.json().canonicalInstrumentId))
  expect(prices).toEqual(expect.arrayContaining([
    { asset: 'USD', source: 'dflow_kalshi_book' }, { asset: 'USD', source: 'dflow_kalshi_archive' },
  ]))
  const adapter = new JupiterInventoryAdapter(database, { ...verifier, inventory: vi.fn(async () => ({
    slot: 99, retrievedAt: at.toISOString(), accounts: [{ owner: '6'.repeat(32), mint: mints[0]!, tokenAmount: { amount: '7', decimals: 0 } },
      { owner: '6'.repeat(32), mint: '9'.repeat(32), tokenAmount: { amount: '123', decimals: 6 } }],
  })) }, 'dflow')
  const inventory = await adapter.fetchPage({ streamName: 'positions', providerAccountId: MULTI_ACCOUNT_ROW_ID,
    externalAccountId: '6'.repeat(32), cursor: null, checkpoint: null, signal: AbortSignal.timeout(1000) })
  expect(adapter.normalizePage(inventory)).toMatchObject([{ externalInstrumentId: mints[0], quantity: '7',
    settlementAssetCode: 'USDC', averageCostPrice: null, markPrice: null }])
})

it('stores routed Kalshi prices and history under the venue identity and gates unverified Polymarket', async () => {
  const { default: Fastify } = await import('fastify')
  const { registerMarketEvidence } = await import('../src/tracking/discovery.js')
  const { registerMarketReferences } = await import('../src/tracking/market-references.js')
  const { MarketRouter } = await import('../src/providers/market-router.js')
  const ticker = 'KX-FIXTURE-ROUTED'
  const time = Date.now()
  const observedAt = new Date(time - 1000)
  const historyApi = vi.fn(async () => [{ at: new Date(time - 60_000).toISOString(), price: '0.22', methodology: 'historical_close' as const }])
  const paged = vi.fn(async (_venue: string, _ticker: string, _outcome: unknown, _from: number, _through: number, cursor: string | null) => ({
    points: await historyApi(), nextCursor: cursor ? null : 'native-opaque-page',
  }))
  const books = vi.fn(async () => [{ side: 'yes' as const, bid: '0.2', ask: '0.3', bidQuantity: '40', askQuantity: '60',
    observedAt, retrievedAt: new Date(time) }])
  const router = new MarketRouter([{ source: 'prediction', enabled: () => true, books, history: historyApi, historyPage: paged,
    discover: vi.fn(async () => ({ markets: [{ nativeMarket: ticker }], nextCursor: null })),
    kalshiMarket: vi.fn(async () => ({ nativeMarket: ticker, nativeEvent: 'KX-FIXTURE', title: 'Fixture routed binary',
      lifecycle: 'open' as const, opensAt: new Date(time - 120_000).toISOString(),
      closesAt: new Date(time + 120_000).toISOString(), expectedResolutionAt: null, rules: null, retrievedAt: new Date(time) })),
  }])
  const app = Fastify()
  openApps.push(app)
  registerMarketEvidence(app, database, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, router)
  registerMarketReferences(app, database, undefined, undefined, undefined, undefined, router)
  expect((await app.inject('/market-evidence/sources/kalshi')).json()).toMatchObject({ source: 'prediction', data: { markets: [{ nativeMarket: ticker }] } })
  const selected = await app.inject({ method: 'POST', url: '/market-evidence', payload: { provider: 'kalshi', market: ticker, source: 'prediction' } })
  expect(selected.json()).toMatchObject({ status: 'identified', quoteAvailability: 'partial', metadata: { acquisitionProvider: 'prediction' } })
  const yes = selected.json().outcomes.find((row: { nativePosition: string }) => row.nativePosition === ticker + ':yes').id
  expect((await app.inject('/market-references?instruments=' + yes)).json().references[0])
    .toMatchObject({ provider: 'kalshi', asset: 'USD', price: '0.250000000000000000', source: 'prediction_kalshi_book' })
  const historical = await app.inject({ method: 'POST', url: '/market-references/history', payload: {
    instrumentId: yes, from: new Date(time - 120_000).toISOString(), through: new Date(time).toISOString(), source: 'prediction',
  } })
  expect(historical.json()).toMatchObject({ partialCoverage: true, observations: [{ source: 'prediction_kalshi_history',
    price: '0.220000000000000000' }] })
  const cursor = historical.json().nextCursor
  expect(cursor).toMatch(/^page:/)
  const continuation = await app.inject({ method: 'POST', url: '/market-references/history', payload: {
    instrumentId: yes, from: new Date(time - 120_000).toISOString(), through: new Date(time).toISOString(), source: 'prediction', cursor,
  } })
  expect(continuation.json().nextCursor).toBeNull()
  expect(paged.mock.calls.map((args) => args.slice(3, 6))).toEqual([
    [time - 120_000 - 7 * 86_400_000, time, null],
    [time - 120_000 - 7 * 86_400_000, time, 'native-opaque-page'],
  ].map((args) => [Math.max(args[0] as number, time - 7 * 86_400_000), args[1], args[2]]))
  expect((await app.inject({ method: 'POST', url: '/market-evidence', payload: {
    provider: 'polymarket', market: '0x' + '1'.repeat(64), source: 'prediction',
  } })).json()).toMatchObject({ status: 'native_identity_required' })
  const { captureSharedDemo } = await import('../src/demo/shared-capture.js')
  const capturePlan = {
    markets: [{ provider: 'kalshi', nativeMarket: ticker, category: 'fixture' }],
    capital: [{ provider: 'kalshi', asset: 'USD', amount: '100', openedAt: new Date(time - 120_000).toISOString() }],
    trades: [{ marketIndex: 0, side: 'YES', id: 'entry', direction: 'buy', quantity: '10',
      assumedFee: '0', executionAt: new Date(time - 60_000).toISOString() }],
  }
  const capture = await captureSharedDemo(database, capturePlan)
  expect(capture.manifest.quotes).toMatchObject([{ instrument: ticker + ':yes', price: '0.22',
    canonicalEvidence: { source: 'prediction_kalshi_history' } }])
  const [resolvedMarket] = await database.select({ id: markets.id }).from(markets)
    .where(and(eq(markets.providerCode, 'kalshi'), eq(markets.externalId, ticker)))
  const resolvedAt = new Date().toISOString()
  await database.insert(marketLifecycleEvidence).values({ marketId: resolvedMarket!.id,
    revision: ticker + ':verified_capture_resolution', retrievedAt: new Date(resolvedAt), lifecycle: 'resolved',
    resolution: { knownAt: resolvedAt, winningInstrument: ticker + ':yes', unitPayout: '1', source: 'kalshi_trade_api' },
  })
  expect((await captureSharedDemo(database, capturePlan)).manifest.markets[0]).toMatchObject({
    lifecycle: 'resolved', resolution: { winningInstrument: ticker + ':yes',
      evidence: { reference: ticker + ':verified_capture_resolution' } },
  })
  expect(books).toHaveBeenCalledTimes(1)

  const denseScope = { instrumentId: yes, from: new Date(time - 120_001).toISOString(),
    through: new Date(time).toISOString(), source: 'prediction' }
  const dense = Array.from({ length: 501 }, (_, index) => ({
    at: new Date(time - 10_000 - index * 100).toISOString(), price: '0.31', methodology: 'historical_close' as const,
  }))
  paged.mockResolvedValueOnce({ points: dense, nextCursor: 'provider-after-local' })
  const read = (cursor?: string, scope = denseScope) => app.inject({ method: 'POST', url: '/market-references/history',
    payload: { ...scope, ...(cursor ? { cursor } : {}) } })
  const first = (await read()).json()
  expect(first.observations).toHaveLength(500)
  expect(first.nextCursor).toMatch(/^stored:/)
  const callsBeforeStoredRead = paged.mock.calls.length
  const second = (await read(first.nextCursor)).json()
  const all = [...first.observations, ...second.observations]
  expect(all.length).toBe(502)
  expect(new Set(all.map((row) => row.revision)).size).toBe(502)
  expect(second.nextCursor).toMatch(/^page:/)
  expect(paged).toHaveBeenCalledTimes(callsBeforeStoredRead)
  expect((await read(first.nextCursor, { ...denseScope, source: 'auto' })).statusCode).toBe(422)
  await read(second.nextCursor)
  expect(paged.mock.calls.at(-1)?.[5]).toBe('provider-after-local')

})

it('uses holdings-first values across manual entry, Analytics, and reviewed Risk without opening cash', async () => {
  const { reviewedBinaryRules } = await import('../src/db/schema.js')
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload })
  const get = (url: string) => app.inject({ method: 'GET', url, headers })
  const portfolio = await post('/v1/portfolios', { name: 'Holdings-first fixture' })
  expect(portfolio.statusCode, portfolio.body).toBe(201)
  const root = '/v1/portfolios/' + portfolio.json().id
  const account = await post(root + '/accounting/accounts', { venue: 'hyperliquid', label: 'Manual' })
  const [event] = await database.insert(events).values({ providerCode: 'hyperliquid', externalId: 'holdings-first-event', name: 'Tracked event', resolvesAt: new Date(Date.now() + 86_400_000) }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'hyperliquid', eventId: event!.id, externalId: '610001',
    title: 'Tracked market', settlementAssetCode: 'USDC', lifecycle: 'open' }).returning()
  const legs = await database.insert(instruments).values(['yes', 'no'].map((outcome) => ({
    marketId: market!.id, externalId: 'holding-first-' + outcome, outcomeName: outcome, outcomeType: outcome, settlementAssetCode: 'USDC',
  }))).returning()
  const yes = legs.find((row) => row.outcomeType === 'yes')!
  const no = legs.find((row) => row.outcomeType === 'no')!
  const stamp = new Date()
  const from = new Date(stamp.getTime() - 100_000).toISOString()
  await database.insert(reviewedBinaryRules).values({ marketId: market!.id, yesInstrumentId: yes.id, noInstrumentId: no.id,
    assetCode: 'USDC', evidence: 'Fixture with mutually exclusive binary payouts of one USDC', reviewedAt: new Date(from) })
  await database.insert(marketLifecycleEvidence).values({ revision: 'holdings-first-open', marketId: market!.id,
    source: 'hyperliquid_outcome_catalog', retrievedAt: stamp, lifecycle: 'open', tradingClosesAt: new Date(stamp.getTime() + 86_400_000) })
  await database.insert(sharedMarketObservations).values({ instrumentId: yes.id, asset: 'USDC', method: 'book_midpoint',
    price: '0.55', effectiveAt: stamp, observedAt: stamp, retrievedAt: stamp, source: 'hyperliquid_outcome_book', revision: 'holdings-first-book',
    liquidity: { bestBid: '0.54', bestAsk: '0.56', bidQuantity: '100', askQuantity: '300', absoluteSpread: '0.02', relativeSpread: '0.036363636364' } })
  const record = { accountId: account.json().id, instrumentId: yes.id,
    clientId: '00000000-0000-4000-8000-000000000715', event: { asset: 'USDC', type: 'buy',
      timestamp: new Date(stamp.getTime() - 60_000).toISOString(), quantity: '200', price: '0.4', declaredNotional: '80' } }
  const preview = await post(root + '/accounting/manual-records/preview', record)
  expect(preview.statusCode, preview.body).toBe(200)
  expect(preview.json()).toMatchObject({ before: { holdings: [] }, after: { holdings: [
    { quantity: '200', trackedPerformance: { acquisitionNotional: '80', grossUnrealized: '30' } },
  ] }, discrepancies: [] })
  const confirmation = { ...record, revision: preview.json().revision }
  const confirm = () => post(root + '/accounting/manual-records/confirm', confirmation)
  const buy = await confirm()
  expect(buy.statusCode, buy.body).toBe(200)
  expect((await confirm()).json()).toEqual(buy.json())
  const query = new URLSearchParams({ asset: 'USDC', asOf: new Date().toISOString(), from })
  const analytics = await get(root + '/analytics/performance?' + query)
  expect(analytics.statusCode, analytics.body).toBe(200)
  expect(analytics.json()).toMatchObject({ ending: { value: null, returnEligible: false, trackedHoldings: {
    markedValue: { knownSubtotal: '110' }, grossUnrealized: { knownSubtotal: '30' }, netUnrealized: { knownSubtotal: null },
  } }, trackedAttribution: { instruments: [{ ending: { acquisitionNotional: '80', grossReturn: '0.375' } }] } })
  expect(analytics.json().trackedAttribution.byEvent).toEqual([{ id: event!.id, changes: expect.objectContaining({
    grossUnrealized: { knownSubtotal: '30', eligiblePositions: 1, unavailablePositions: 0 },
    netUnrealized: { knownSubtotal: null, eligiblePositions: 0, unavailablePositions: 1 },
  }) }])
  const historical = await get(root + '/analytics/allocation-history?' + new URLSearchParams({
    ...Object.fromEntries(query), dimension: 'byInstrument', sampling: 'daily',
  }))
  expect(historical.statusCode, historical.body).toBe(200)
  expect(historical.json().items[0]).toMatchObject({ asOf: from, denominator: null, rows: [] })
  expect(historical.json().items.at(-1)).toMatchObject({ denominator: '110', rows: [{ id: yes.id, knownValue: '110', weight: '1' }] })
  for (const [dimension, basis, asset, group, denominator] of [
    ['byResolutionHorizon', 'gross_acquisition_notional', 'USDC', 'within7Days', '80'],
    ['byRegion', 'marked_value', 'USDC', 'Unclassified', '110'],
    ['byRegion', 'position_count', '', 'Unclassified', '1'],
    ['byContractType', 'gross_acquisition_notional', 'USDC', 'standard_binary', '80'],
  ]) {
    const params = new URLSearchParams({ asOf: query.get('asOf')!, from, dimension, basis })
    if (asset) params.set('asset', asset)
    const result = await get(root + '/analytics/allocation-history?' + params)
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json().items.at(-1)).toMatchObject({ denominator, rows: [{ id: group, knownValue: denominator, weight: '1' }] })
  }
  const scenario = await post(root + '/scenarios/baseline', { mode: 'actual', asset: 'USDC',
    accounts: [account.json().id], asOf: query.get('asOf') })
  expect(scenario.statusCode, scenario.body).toBe(200)
  expect(scenario.json()).toMatchObject({ buckets: [{ cash: null, inventoryComplete: false }],
    holdings: [{ instrument: yes.id, quantity: '200', quantityKnown: true, mark: '0.55',
      basis: null, trackedPerformance: { grossUnrealized: '30' } }] })
  query.delete('from')
  const risk = await get(root + '/analytics/exposure?' + query)
  expect(risk.statusCode, risk.body).toBe(200)
  expect(risk.json()).toMatchObject({ allocation: { byEvent: { denominator: '110' } },
    liquidity: { scope: 'identified_tracked_positions', rows: [{ visibleBidValue: '54', unpricedBeyondTopBid: '100' }] },
    settlement: { result: { worst: { payout: '0' }, best: { payout: '200' } },
      grossPayoff: { basis: '80', worst: '-80', best: '120' }, feeInclusivePayoff: null, cashInclusive: null } })
  const paperInput = { name: 'Paper mode regression', inception: from, clientId: '00000000-0000-4000-8000-000000000721',
    funding: [{ venue: 'hyperliquid', asset: 'USDC', cash: '100' }, { venue: 'kalshi', asset: 'USD', cash: '40' },
      { venue: 'polymarket', asset: 'PUSD', cash: '75' }, { venue: 'jupiter', asset: 'JUPUSD', cash: '30' }] }
  const createPaper = () => post('/v1/portfolios/paper', paperInput)
  const paper = await createPaper()
  expect(paper.statusCode, paper.body).toBe(201)
  expect((await createPaper()).json()).toEqual(paper.json())
  const paperRoot = '/v1/portfolios/' + paper.json().id
  expect((await get('/v1/portfolios')).json().items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: paper.json().id, mode: 'paper', providerAccountCount: 4 }),
  ]))
  const virtualAccount = paper.json().funding.find((row: { venue: string }) => row.venue === 'hyperliquid').id
  const virtualBuy = { ...record, accountId: virtualAccount, clientId: '00000000-0000-4000-8000-000000000722',
    event: { ...record.event, quantity: '100', declaredNotional: '40', fee: '0' } }
  const purchased = await post(paperRoot + '/accounting/manual-records', virtualBuy)
  expect(purchased.statusCode, purchased.body).toBe(200)
  const paperOverview = await get(paperRoot + '/accounting?view=detail')
  expect(paperOverview.statusCode, paperOverview.body).toBe(200)
  expect(paperOverview.json()).toMatchObject({ holdings: [{ quantity: '100', marketValue: '55' }] })
  expect(paperOverview.json().cash).toEqual(expect.arrayContaining([
    expect.objectContaining({ account: virtualAccount, balance: '60', portfolioValue: '115' }),
  ]))
  const overlap = await post(root + '/analytics/overlap', { asset: 'USDC', asOf: new Date().toISOString(), dimension: 'byMarket',
    left: { accounts: account.json().id }, right: { portfolioId: paper.json().id, accounts: virtualAccount } })
  expect(overlap.statusCode, overlap.body).toBe(200)
  expect(overlap.json()).toMatchObject({ ratio: '1', coverage: 'selected_marked_scope', rows: [{ id: market!.id, sharedWeight: '1' }] })
  const archived = await post(paperRoot + '/archive', {})
  expect(archived.statusCode, archived.body).toBe(200)
  expect(archived.json().archivedAt).not.toBeNull()
  const listed = (await get('/v1/portfolios')).json().items.find((row: { id: string }) => row.id === paper.json().id)
  expect(listed.archivedAt).toBe(archived.json().archivedAt)
  expect((await get(paperRoot + '/accounting?view=detail')).json().holdings).toMatchObject([{ quantity: '100' }])
  const blocked = await post(paperRoot + '/accounting/manual-records', { ...virtualBuy, clientId: '00000000-0000-4000-8000-000000000729' })
  expect(blocked.statusCode).toBe(409)
  const restored = await post(paperRoot + '/restore', {})
  expect(restored.json().archivedAt).toBeNull()
  const underfunded = await post(paperRoot + '/accounting/manual-records', { ...virtualBuy,
    clientId: '00000000-0000-4000-8000-000000000723', event: { ...virtualBuy.event,
      timestamp: new Date().toISOString(), quantity: '200', declaredNotional: '80' } })
  expect(underfunded.statusCode, underfunded.body).toBe(422)
  expect(underfunded.json().error.code).toBe('paper_funding_or_inventory_unavailable')
  const paperAsOf = new Date().toISOString()
  const paperSource = { mode: 'actual', asset: 'USDC', asOf: paperAsOf, accounts: [virtualAccount] }
  const stored = await post(paperRoot + '/scenarios', { name: 'Paper snapshot', source: paperSource, input: {} })
  expect(stored.statusCode, stored.body).toBe(201)
  const conversion = { name: 'From frozen paper scenario', inception: new Date().toISOString(),
    clientId: '00000000-0000-4000-8000-000000000724', revision: stored.json().revision }
  const conversionUrl = paperRoot + '/scenarios/' + stored.json().id + '/paper'
  const convertedPreview = await post(conversionUrl + '/preview', conversion)
  expect(convertedPreview.statusCode, convertedPreview.body).toBe(200)
  expect(convertedPreview.json()).toMatchObject({ funding: [{ cash: '60' }], holdings: [{ instrumentId: yes.id, quantity: '100', basis: '55' }] })
  const convert = () => post(conversionUrl + '/confirm', { ...conversion, previewDigest: convertedPreview.json().previewDigest })
  const converted = await convert()
  expect(converted.statusCode, converted.body).toBe(201)
  expect((await convert()).json()).toEqual(converted.json())
  expect(converted.json().id).not.toBe(paper.json().id)
  const convertedAccounting = await get('/v1/portfolios/' + converted.json().id + '/accounting?view=detail')
  expect(convertedAccounting.json()).toMatchObject({ holdings: [{ quantity: '100', basis: '55', marketValue: '55' }] })

  const { portfolioScenarios } = await import('../src/db/schema.js')
  const old = stored.json()
  const agedAt = new Date(Date.now() - 24 * 86_400_000).toISOString()
  const agedBaseline = { ...old.baseline, asOf: agedAt,
    instruments: old.baseline.instruments.map((row: object) => ({ ...row, markAt: agedAt })),
    holdings: old.baseline.holdings.map((row: object) => ({ ...row, markAt: agedAt })) }
  await database.update(portfolioScenarios).set({ baseline: agedBaseline, source: { ...old.source, asOf: agedAt } })
    .where(eq(portfolioScenarios.id, old.id))
  const repriceInput = { ...conversion, name: 'Paper from aged frozen references', refreshReferences: true,
    clientId: '00000000-0000-4000-8000-000000001725' }
  const repriced = await post(conversionUrl + '/preview', repriceInput)
  expect(repriced.statusCode, repriced.body).toBe(200)
  expect(repriced.json()).toMatchObject({ methodology: 'fresh_inception_reference', sourceScenarioId: old.id,
    holdings: [{ reference: { price: '0.55', revision: 'holdings-first-book' }, basis: '55' }] })
  const repricedConfirm = await post(conversionUrl + '/confirm', { ...repriceInput,
    inception: repriced.json().inception, previewDigest: repriced.json().previewDigest })
  expect(repricedConfirm.statusCode, repricedConfirm.body).toBe(201)
  expect(repricedConfirm.json().source).toMatchObject({ scenarioId: old.id, scenarioRevision: old.revision })
  expect((await get(paperRoot + '/scenarios/' + old.id)).json().baseline.asOf).toBe(agedAt)

  const [second] = await database.insert(markets).values({ providerCode: 'hyperliquid', eventId: event!.id, externalId: '610002',
    title: 'Second tracked market', settlementAssetCode: 'USDC', lifecycle: 'open' }).returning()
  const [newLeg] = await database.insert(instruments).values({ marketId: second!.id,
    externalId: 'new-market-yes', outcomeName: 'yes', outcomeType: 'yes', settlementAssetCode: 'USDC' }).returning()
  await database.insert(marketLifecycleEvidence).values({ revision: 'holdings-first-second-open', marketId: second!.id,
    retrievedAt: stamp, lifecycle: 'open', tradingClosesAt: new Date(stamp.getTime() + 86_400_000) })
  await database.insert(sharedMarketObservations).values({ instrumentId: newLeg!.id, asset: 'USDC', method: 'book_midpoint',
    price: '0.6', effectiveAt: stamp, observedAt: stamp, retrievedAt: stamp, source: 'hyperliquid_outcome_book', revision: 'holdings-first-second-book' })
  const trackedSource = { mode: 'actual', asset: 'USDC', reportingCurrency: 'USD',
    asOf: new Date().toISOString(), accounts: [account.json().id], catalog: [newLeg!.id] }
  const bucket = scenario.json().buckets[0].id
  const trackedInput = { scope: 'tracked_holdings', funding: [{ bucket, added: '0', assumedCash: '20' }],
    operations: [{ bucket, instrument: newLeg!.id, kind: 'buy', amount: '10', price: '0.5', fee: { mode: 'fixed', value: '1' } },
      { bucket, instrument: yes.id, kind: 'sell', amount: '20', price: '0.55', fee: { mode: 'fixed', value: '0' } }] }
  const evaluated = await post(root + '/scenarios/evaluate', { source: trackedSource, input: trackedInput })
  expect(evaluated.statusCode, evaluated.body).toBe(200)
  expect(evaluated.json()).toMatchObject({ trackedScope: { startingHoldingsValue: '110', endingHoldingsValue: '105',
    hypotheticalStartingValue: '130', hypotheticalEndingValue: '130', grossChange: '1', netChange: '0' },
    funding: [{ actualOrScratchStartingCash: null, assumedStartingCash: '20', endingCash: '25' }],
    bridge: { evidenceStartingValue: null, endingValue: null } })
  const saveTracked = (name: string) => post(root + '/scenarios', { name, source: trackedSource, input: trackedInput })
  const savedTracked = await saveTracked('Tracked with virtual liquidity')
  const secondTracked = await saveTracked('Tracked comparison')
  expect(savedTracked.statusCode, savedTracked.body).toBe(201)
  expect(secondTracked.statusCode, secondTracked.body).toBe(201)
  const compared = await post(root + '/scenarios/compare', { scenarioIds: [savedTracked.json().id, secondTracked.json().id] })
  expect(compared.statusCode, compared.body).toBe(200)
  expect(compared.json().items[0].result.trackedScope).toEqual(evaluated.json().trackedScope)
  const read = await get(root + '/scenarios/' + savedTracked.json().id)
  expect(read.json().baseline.buckets[0].cash).toBeNull()

  await database.update(events).set({ resolvesAt: new Date(Date.now() + 86_400_000) }).where(eq(events.id, event!.id))
  const inbox = await get('/v1/notifications')
  expect(inbox.statusCode, inbox.body).toBe(200)
  const message = inbox.json().items.find((row: { portfolioId: string; kind: string }) =>
    row.portfolioId === paper.json().id && row.kind === 'upcoming_resolution_schedule_hint')
  expect(message).toMatchObject({ marketId: market!.id, readAt: null })
  const marked = await post('/v1/notifications/' + message.id + '/read', {})
  expect(marked.statusCode, marked.body).toBe(200)
  const again = await get('/v1/notifications')
  expect(again.json().items.filter((row: { id: string }) => row.id === message.id)).toEqual([
    expect.objectContaining({ readAt: marked.json().readAt }),
  ])
  const scoped = await get('/v1/notifications?portfolioId=' + paper.json().id)
  expect(scoped.statusCode, scoped.body).toBe(200)
  expect(scoped.json().items).toEqual([expect.objectContaining({ id: message.id })])
  const emptyScope = '00000000-0000-4000-8000-000000099999'
  expect((await get('/v1/notifications?portfolioId=' + emptyScope)).json()).toMatchObject({ total: 0, unread: 0, items: [] })
  expect((await post('/v1/notifications/read-all?portfolioId=' + emptyScope, {})).json()).toEqual({ markedRead: 0 })
  const readAll = await post('/v1/notifications/read-all', {})
  expect(readAll.statusCode, readAll.body).toBe(200)
  expect((await get('/v1/notifications')).json().unread).toBe(0)

  const withdrawal = { accountId: account.json().id, clientId: '00000000-0000-4000-8000-000000000716',
    event: { asset: 'USDC', type: 'withdrawal', timestamp: new Date().toISOString(), amount: '1' } }
  const proposed = await post(root + '/accounting/manual-records/preview', withdrawal)
  expect(proposed.statusCode, proposed.body).toBe(200)
  const other = await post(root + '/accounting/manual-records', { ...withdrawal,
    clientId: '00000000-0000-4000-8000-000000000717', event: { ...withdrawal.event, type: 'deposit', amount: '2' } })
  expect(other.statusCode, other.body).toBe(200)
  const stale = await post(root + '/accounting/manual-records/confirm', { ...withdrawal, revision: proposed.json().revision })
  expect(stale.statusCode, stale.body).toBe(409)

  const correction = { changes: [{ key: buy.json().key, action: 'correct', correction: { fee: '0' } }] }
  const reviewed = await post(root + '/accounting/adjustments/preview', correction)
  expect(reviewed.statusCode, reviewed.body).toBe(200)
  const corrected = await post(root + '/accounting/adjustments/confirm', { ...correction, revision: reviewed.json().revision })
  expect(corrected.statusCode, corrected.body).toBe(200)
  for (const [suffix, type, amount] of [
    ['725', 'opening_cash', '100'],
    ['726', 'opening_inventory', undefined],
  ] as const) {
    const supplement = await post(root + '/accounting/manual-records', { accountId: account.json().id,
      clientId: '00000000-0000-4000-8000-000000000' + suffix,
      event: { asset: 'USDC', type, amount, timestamp: from } })
    expect(supplement.statusCode, supplement.body).toBe(200)
  }
  const progressed = await get(root + '/accounting?view=detail')
  expect(progressed.json()).toMatchObject({ holdings: [{ quantity: '200', marketValue: '110', trackedPerformance: { grossUnrealized: '30', netUnrealized: '30' } }],
    cash: [{ balance: '22', portfolioValue: '132' }] })

})

it('tracks catalog-backed manual records and derives exact posted exit-fill research', async () => {
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const prefix = '/v1/portfolios/' + PORTFOLIO_ID
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: prefix + path, headers, payload })
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'KX-MANUAL-TEST-E', name: 'Catalog fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', externalId: 'KX-MANUAL-TEST', eventId: event!.id,
    title: 'Catalog fixture', settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
  const [instrument] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'KX-MANUAL-TEST:yes',
    outcomeName: 'YES', outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
  const created = await post('/accounting/accounts', { venue: 'kalshi', label: 'Manual catalog fixture' })
  const accountId = created.json().id
  const record = (suffix: string, event: object, useInstrument = true) => post('/accounting/manual-records', {
    accountId, clientId: '00000000-0000-4000-8000-000000000' + suffix,
    ...(useInstrument ? { instrumentId: instrument!.id } : {}), event: { asset: 'USD', ...event },
  })
  expect((await record('701', { type: 'opening_position', timestamp: '2026-11-25T02:00:00Z', quantity: '6.86', amount: '4.664798' })).statusCode).toBe(200)
  const tracking = await app.inject({ method: 'GET', url: prefix + '/tracking', headers })
  expect(tracking.json().holdingsMarkets).toEqual(expect.arrayContaining([expect.objectContaining({ marketId: market!.id })]))
  expect((await record('702', { type: 'sell', timestamp: '2026-11-25T03:00:00Z', quantity: '6.86',
    price: '0.71', declaredNotional: '4.870123', fee: '0.2' })).statusCode).toBe(200)
  const research = await app.inject({ method: 'GET', url: prefix + '/analytics/trade-research?' + new URLSearchParams({
    asset: 'USD', accounts: accountId, from: '2026-11-25T00:00:00Z', asOf: '2026-11-25T06:00:00Z', groupBy: 'entryBasisBand', secondaryGroupBy: 'positionSizeBand', side: 'yes',
  }), headers })
  expect(research.statusCode, research.body).toBe(200)
  expect(research.json()).toMatchObject({ sampleCount: 1, postedCount: 1, groups: [{ id: '0.50_to_0.75', secondaryId: 'under_10', eligibleCount: 1 }], items: [{ executionNotional: '4.870123',
    notionalBasis: 'user_declared', costBasis: '4.664798', realized: '0.005325' }] })
  await database.execute(sql`
    insert into scevia.fx_references (base, quote, rate, source, methodology, observed_at, retrieved_at, revision)
    values ('EUR','USD',1.25,'trade_fx_fixture','fiat_reference','2026-11-25T02:00:00Z','2026-11-25T02:00:00Z','trade-fx-before'),
      ('EUR','USD',2,'trade_fx_fixture','fiat_reference','2026-11-25T04:00:00Z','2026-11-25T04:00:00Z','trade-fx-after')
  `)
  const translated = await app.inject({ method: 'GET', url: prefix + '/analytics/trade-research?' + new URLSearchParams({
    currency: 'EUR', accounts: accountId, from: '2026-11-25T00:00:00Z', asOf: '2026-11-25T06:00:00Z',
  }), headers })
  expect(translated.statusCode, translated.body).toBe(200)
  expect(translated.json()).toMatchObject({ asset: null, reportingCurrency: 'EUR',
    groups: [{ knownNetRealized: '0.00426' }], items: [{ asset: 'USD', realized: '0.005325',
      reporting: { netRealized: '0.00426', reference: { rate: '0.8' } } }] })
  expect(translated.json()).not.toHaveProperty('executionActivity')

  // Position episodes and execution activity: all posted executions in scope, independent of exit-fill filters.
  const read = (path: string, query: Record<string, string>) => app.inject({ method: 'GET', url: prefix + path + '?' + new URLSearchParams(query), headers })
  const scope = { accounts: accountId, from: '2026-11-25T00:00:00Z', asOf: '2026-11-25T06:00:00Z' }
  const tradingScope = { ...scope, currency: 'EUR', translation: 'cutoff', fxAsOf: '2026-11-25T06:00:00Z' }
  const [tradingSummary, tradingWeeks, tradingCalendar, tradingDay] = await Promise.all([
    read('/analytics/position-episodes', { ...tradingScope, view: 'summary' }),
    read('/analytics/realized-periods', { ...tradingScope, group: 'week' }),
    read('/analytics/realized-calendar', { ...tradingScope, month: '2026-11' }),
    read('/analytics/realized-day', { ...tradingScope, day: '2026-11-25' }),
  ])
  for (const response of [tradingSummary, tradingWeeks, tradingCalendar, tradingDay]) expect(response.statusCode, response.body).toBe(200)
  expect(tradingSummary.json().tradingRealized).toMatchObject({ amount: '0.0026625', known: 1, missing: 0 })
  expect(tradingWeeks.json().items[0].reporting).toMatchObject({ netRealized: '0.0026625' })
  expect(tradingCalendar.json().reporting.netRealized).toBe('0.0026625')
  expect(tradingDay.json().items.find((row: { type: string }) => row.type === 'sell').reporting.realized).toBe('0.0026625')
  const group = await read('/analytics/trade-research', { ...scope, currency: 'EUR', groupBy: 'market', groupId: market!.id, order: 'net_ascending', limit: '1' })
  expect(group.statusCode, group.body).toBe(200)
  expect(group.json()).toMatchObject({ totalNetRealized: '0.00426', pagination: { total: 1 }, groups: [{ title: 'Catalog fixture', sampleCount: 1 }] })
  const anotherPage = await read('/analytics/trade-research', { ...scope, currency: 'EUR', groupBy: 'market', groupId: market!.id, order: 'net_ascending', offset: '1', limit: '1' })
  expect(anotherPage.json()).toMatchObject({ pagination: { total: 1 }, items: [] })
  const missingGroup = await read('/analytics/trade-research', { ...scope, currency: 'EUR', groupBy: 'market', groupMissing: 'true' })
  expect(missingGroup.json()).toMatchObject({ totalNetRealized: null, pagination: { total: 0 }, items: [] })
  // Records in a reporting currency: each amount and fee at its own timestamp; native values are unchanged.
  const listed = await read('/accounting/records', { account: accountId, currency: 'EUR' })
  expect(listed.statusCode, listed.body).toBe(200)
  const byType = new Map(listed.json().items.map((row: { adjusted: { type: string } }) => [row.adjusted.type, row]))
  expect(byType.get('opening_position')).toMatchObject({ adjusted: { amount: '4.664798', asset: 'USD' }, reporting: { currency: 'EUR', amount: '3.7318384' } })
  expect(byType.get('sell')).toMatchObject({ adjusted: { fee: '0.2' }, reporting: { currency: 'EUR', fee: '0.16' } })
  const sell = byType.get('sell') as { adjusted: { amount: string | null; quantity: string; price: string }; reporting: { amount: string | null; amountBasis: string } }
  expect(sell.reporting.amountBasis).toBe(sell.adjusted.amount != null ? 'recorded' : 'quantity_times_price')
  expect(sell.reporting.amount).not.toBeNull()
  expect(byType.get('opening_position')).toMatchObject({ reporting: { amountBasis: 'recorded' } })
  expect((await read('/accounting/records', { account: accountId })).json().items[0]).not.toHaveProperty('reporting')
  const episodes = await read('/analytics/position-episodes', { ...scope, currency: 'EUR' })
  expect(episodes.statusCode, episodes.body).toBe(200)
  expect(episodes.json()).toMatchObject({ reportingCurrency: 'EUR',
    activity: { executions: [{ asset: 'USD', executions: 1, buys: 0, sells: 1, volume: { total: '4.870123', sell: '4.870123', completeness: 'complete', qualification: 'recorded' },
      amountEvidence: [{ evidence: 'user_declared', executions: 1, volume: '4.870123' }], fees: { knownExecutionFees: '0.2' },
      reporting: { total: '3.8960984', completeness: 'complete' } }], distinctMarkets: 1, distinctEvents: 1 },
    statistics: [{ asset: 'USD', closed: 1, eligible: 1, profitable: 1, netRealized: '0.005325', profitFactorReason: 'no_losing_episodes', holding: { measured: 0 } }],
    reporting: { currency: 'EUR', missingReference: 0, statistics: { netRealized: '0.00426' } },
    pagination: { total: 1 }, items: [{ title: 'Catalog fixture', outcome: 'yes', opening: 'declared_opening', closing: 'exit', status: 'closed',
      openedAt: '2026-11-25T02:00:00.000Z', closedAt: '2026-11-25T03:00:00.000Z', netRealized: '0.005325', grossRealized: null, durationMs: null,
      feeInclusiveAcquisitionCost: '4.664798', exitProceeds: '4.870123', exitFees: '0.2', eligibility: 'eligible', reporting: { netRealized: '0.00426' } }] })
  const episodeId = episodes.json().items[0].id
  expect((await read('/analytics/position-episodes', { ...scope, search: 'nothing like this' })).json()).toMatchObject({ pagination: { total: 0 }, items: [] })
  expect((await read('/analytics/position-episodes', { ...scope, status: 'open' })).json()).toMatchObject({ pagination: { total: 0 } })
  expect((await read('/analytics/position-episodes', { ...scope, from: '2026-11-25T03:00:00Z' })).json()).toMatchObject({ statistics: [], activity: { executions: [] } })
  expect((await read('/analytics/position-episodes', { ...scope, from: '2026-11-25T07:00:00Z' })).statusCode).toBe(422)
  const calendar = await read('/analytics/realized-calendar', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', month: '2026-11', currency: 'EUR' })
  expect(calendar.statusCode, calendar.body).toBe(200)
  expect(calendar.json()).toMatchObject({ timezone: 'UTC', from: '2026-11-01T00:00:00.000Z', through: '2026-11-25T06:00:00.000Z',
    days: [{ day: '2026-11-25', assets: [{ asset: 'USD', status: 'complete', netRealized: '0.005325', trading: '0.005325', executions: 1, reporting: { netRealized: '0.00426' } }] }],
    totals: [{ asset: 'USD', netRealized: '0.005325', completeness: 'complete' }], reporting: { netRealized: '0.00426' } })
  for (const group of ['week', 'month', 'year']) {
    const result = await read('/analytics/realized-periods', { ...scope, currency: 'EUR', group,
      from: group === 'year' ? '2024-01-01T00:00:00Z' : scope.from })
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json().items).toEqual([expect.objectContaining({
      period: group === 'year' ? '2026' : group === 'week' ? '2026-11-23' : '2026-11',
      totals: [expect.objectContaining({ asset: 'USD', netRealized: calendar.json().totals[0].netRealized })],
      reporting: expect.objectContaining({ netRealized: calendar.json().reporting.netRealized }),
    })])
  }
  // Multi-year periods are processed in bounded segments: three years of months is accepted, beyond ten years is refused.
  const multiYear = await read('/analytics/realized-periods', { ...scope, group: 'month', from: '2024-01-01T00:00:00Z' })
  expect(multiYear.statusCode, multiYear.body).toBe(200)
  expect(multiYear.json().items.at(-1)).toMatchObject({ period: '2026-11' })
  expect((await read('/analytics/realized-periods', { ...scope, group: 'month', from: '2015-01-01T00:00:00Z' })).statusCode).toBe(422)
  const missing = await read('/analytics/realized-periods', { ...scope, group: 'year', currency: 'GBP' })
  expect(missing.json().items[0]).toMatchObject({ totals: [{ netRealized: '0.005325' }], reporting: { netRealized: null, knownSubtotal: null } })
  expect((await read('/analytics/realized-calendar', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', month: '2026-12' })).statusCode).toBe(422)
  const detail = await read('/accounting/position-detail', { instrumentId: instrument!.id, account: accountId, asOf: '2026-11-25T06:00:00Z', episode: episodeId })
  expect(detail.statusCode, detail.body).toBe(200)
  expect(detail.json()).toMatchObject({ episode: episodeId, episodes: [{ id: episodeId, events: [{ type: 'opening_position', price: null }, { type: 'sell', price: '0.71', evidence: 'user_declared' }] }],
    transactions: { total: 2, membership: 'ledger_event_sources', unassociated: { total: 0 },
      items: [{ association: 'posted_event', episodes: [episodeId] }, { association: 'posted_event', episodes: [episodeId] }] } })
  expect((await read('/accounting/position-detail', { instrumentId: instrument!.id, account: accountId, episode: 'f'.repeat(32) })).statusCode).toBe(404)

  // Summary and list views of the same analysis; day-level statistics; active days as a union of dates.
  const summary = (await read('/analytics/position-episodes', { ...scope, currency: 'EUR', view: 'summary' })).json()
  expect(summary).toMatchObject({ activity: { activeTradingDays: 1 }, items: [], pagination: null,
    days: { byAsset: [{ asset: 'USD', realizedDays: 1, profitableDays: 1, dayWinRate: '1', bestDay: { day: '2026-11-25', value: '0.005325' } }],
      reporting: { currency: 'EUR', realizedDays: 1, bestDay: { value: '0.00426' } } },
    statistics: [{ aligned: { episodes: 0 } }] })
  expect((await read('/analytics/position-episodes', { ...scope, view: 'items' })).json()).not.toHaveProperty('statistics')
  // The calendar respects the analysis period, and the day drill-down lists the postings that make up the day.
  expect((await read('/analytics/realized-calendar', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', month: '2026-11', from: '2026-11-25T03:00:00Z' })).json())
    .toMatchObject({ days: [], period: { from: '2026-11-25T03:00:00.000Z' } })
  expect((await read('/analytics/realized-calendar', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', month: '2026-10', from: '2026-11-01T00:00:00Z' })).statusCode).toBe(422)
  const day = await read('/analytics/realized-day', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', day: '2026-11-25', currency: 'EUR' })
  expect(day.statusCode, day.body).toBe(200)
  expect(day.json()).toMatchObject({ timezone: 'UTC', pagination: { total: 1 }, summary: { assets: [{ netRealized: '0.005325' }] },
    items: [{ kind: 'trading', type: 'sell', realized: '0.005325', price: '0.71', episodes: [episodeId], title: 'Catalog fixture', reporting: { realized: '0.00426' } }] })
  // The export carries the whole filtered population in the request's scope.
  const exported = await read('/analytics/position-episodes/export', { ...scope, currency: 'EUR' })
  expect(exported.statusCode, exported.body).toBe(200)
  const lines = exported.json().csv.trim().split('\n')
  expect(exported.json()).toMatchObject({ rows: 1, hypothetical: false })
  expect(lines[0]).toContain('episode_id,platform,account,market,outcome')
  expect(lines[1]).toContain(episodeId)
  expect(lines[1]).toContain('Catalog fixture')
  expect(lines[0]).toContain('net_realized_EUR_at_close')
  expect((await read('/analytics/position-episodes/export', { ...scope, search: 'nothing like this' })).json()).toMatchObject({ rows: 0 })

  // Stored reference history of the episode: read-only (no acquisition, no writes), the episode's own window, cut off at asOf.
  const { sharedMarketObservations: observations, marketHistoryWindows } = await import('../src/db/schema.js')
  const quote = (at: string, price: string, method: string) => ({ instrumentId: instrument!.id, asset: 'USD', price, observedAt: new Date(at), effectiveAt: new Date(at),
    retrievedAt: new Date('2026-11-25T05:00:00Z'), method, source: 'history_fixture', revision: 'history-fixture-' + at + method })
  await database.insert(observations).values([quote('2026-11-25T01:00:00Z', '0.68', 'historical_sample'), quote('2026-11-25T02:30:00Z', '0.7', 'historical_close'),
    quote('2026-11-25T02:45:00Z', '0.99', 'poll'), quote('2026-11-25T09:00:00Z', '0.75', 'historical_sample')])
  const counts = async () => [(await database.select({ n: count() }).from(observations))[0].n, (await database.select({ n: count() }).from(marketHistoryWindows))[0].n]
  const before = await counts()
  const stored = await read('/analytics/episode-reference-history', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', episode: episodeId })
  expect(stored.statusCode, stored.body).toBe(200)
  expect(stored.json()).toMatchObject({ identity: 'catalog_verified', instrumentId: instrument!.id, acquisition: 'none_stored_observations_only', nextCursor: null,
    window: { from: '2026-11-24T02:00:00.000Z', through: '2026-11-25T06:00:00.000Z' } })
  expect(stored.json().observations.map((row: { price: string }) => Number(row.price))).toEqual([0.68, 0.7])
  expect(await counts()).toEqual(before)
  expect((await read('/analytics/episode-reference-history', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', episode: 'f'.repeat(32) })).statusCode).toBe(404)
  expect((await read('/analytics/episode-reference-history', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', episode: episodeId, cursor: 'not-a-cursor' })).statusCode).toBe(422)
  const position = (await read('/analytics/episode-reference-history', { accounts: accountId, asOf: '2026-11-25T06:00:00Z', instrument: instrument!.id, account: accountId })).json()
  expect(position).toMatchObject({ episode: null, identity: 'catalog_verified', window: { from: '2026-10-26T06:00:00.000Z', through: '2026-11-25T06:00:00.000Z' } })
  expect(position.observations).toHaveLength(2)
  expect((await read('/analytics/episode-reference-history', { asOf: '2026-11-25T06:00:00Z', instrument: instrument!.id })).statusCode).toBe(422)
  const sharedTime = '2026-11-25T02:30:00Z'
  await database.insert(observations).values(Array.from({ length: 500 }, (_, index) => ({
    ...quote(sharedTime, '0.71', 'historical_close'), retrievedAt: new Date('2026-11-26T05:00:00Z'),
    revision: 'same-time-revision-' + String(index).padStart(3, '0'),
  })))
  const beforePages = await counts()
  const historyQuery = { asOf: '2026-11-25T06:00:00Z', episode: episodeId, accounts: accountId }
  const firstPage = (await read('/analytics/episode-reference-history', historyQuery)).json()
  expect(firstPage.observations).toHaveLength(500)
  const nextPage = (await read('/analytics/episode-reference-history', { ...historyQuery, cursor: firstPage.nextCursor })).json()
  expect(nextPage.observations).toHaveLength(2)
  expect(nextPage).toMatchObject({ evidenceMode: 'retrospective_reference_history', nextCursor: null,
    observations: [{ revision: 'same-time-revision-498', availableAtCutoff: false }, { revision: 'same-time-revision-499', availableAtCutoff: false }] })
  expect(new Set([...firstPage.observations, ...nextPage.observations].map((row) => row.revision)).size).toBe(502)
  expect(await counts()).toEqual(beforePages)

  await database.insert(sharedMarketObservations).values([
    { price: '0.7', at: '2026-11-25T02:15:00Z' },
    { price: '0.75', at: '2026-11-25T02:45:00Z' },
  ].map(({ price, at }) => ({
    price, instrumentId: instrument!.id, asset: 'USD', method: 'book_midpoint', source: 'kalshi_trade_api',
    revision: 'manual-catalog-mark-' + at, effectiveAt: new Date(at), retrievedAt: new Date(at), observedAt: new Date(at),
  })))
  const markedPeriod = await read('/analytics/position-episodes', {
    ...scope, from: '2026-11-25T02:29:00Z', currency: 'USD', translation: 'cutoff', view: 'summary',
  })
  expect(markedPeriod.statusCode, markedPeriod.body).toBe(200)
  expect(markedPeriod.json().tradingRealized).toMatchObject({
    valuationEvidenceMode: 'knowledge', amount: '0.005325', unrealized: '0', unrealizedChange: '-0.137202', net: '-0.131877',
  })
  await database.insert(sharedMarketObservations).values({
    instrumentId: instrument!.id, asset: 'USD', method: 'historical_close', source: 'kalshi_historical_reference',
    revision: 'manual-catalog-archive', price: '0.74', effectiveAt: new Date('2026-11-25T02:27:00Z'),
    observedAt: new Date('2026-11-25T02:27:00Z'), retrievedAt: new Date('2026-11-25T04:30:00Z'),
  })
  const afterArchive = await read('/analytics/position-episodes', {
    ...scope, from: '2026-11-25T02:29:00Z', currency: 'USD', translation: 'cutoff', view: 'summary',
  })
  const retrospective = await read('/analytics/position-episodes', {
    ...scope, from: '2026-11-25T02:29:00Z', currency: 'USD', translation: 'cutoff', view: 'summary', valuationEvidenceMode: 'retrospective', netSeries: 'daily',
  })
  expect(afterArchive.statusCode, afterArchive.body).toBe(200)
  expect(retrospective.statusCode, retrospective.body).toBe(200)
  expect(afterArchive.json().tradingRealized).toEqual(markedPeriod.json().tradingRealized)
  expect(retrospective.json().tradingRealized).toMatchObject({
    valuationEvidenceMode: 'retrospective', amount: '0.005325', unrealized: '0', unrealizedChange: '-0.411602', net: '-0.406277',
    months: [{ month: '2026-11', amount: '0.005325' }],
  })
  // A period of under two days is drawn at hourly closes; it starts at zero and ends at the headline Net P&L.
  const hourly = retrospective.json().tradingRealized.netPoints as Array<{ at: string; amount: string | null }>
  expect(hourly[0]).toEqual({ at: '2026-11-25T02:29:00.000Z', amount: '0' })
  expect(hourly.at(-1)).toEqual({ at: '2026-11-25T06:00:00.000Z', amount: '-0.406277' })
  expect(hourly.slice(1, -1).map((point) => point.at)).toEqual(['02', '03', '04', '05'].map((hour) => `2026-11-25T${hour}:59:59.999Z`))

  await database.execute(sql`
    insert into scevia.fx_references (base, quote, rate, source, methodology, observed_at, retrieved_at, revision)
    values ('EUR','USD',2,'ecb_euro_reference','fiat_reference','2026-11-24T00:00:00Z','2026-11-26T15:00:00Z','retrospective-ecb-usd'),
      ('EUR','GBP',0.8,'ecb_euro_reference','fiat_reference','2026-11-24T00:00:00Z','2026-11-26T15:00:00Z','retrospective-ecb-gbp')
  `)
  const sterling = { ...scope, currency: 'GBP', translation: 'cutoff', rateEvidenceMode: 'retrospective' }
  const [strictFx, closedFx, monthFx, weekFx] = await Promise.all([
    read('/analytics/position-episodes', { ...sterling, view: 'summary', rateEvidenceMode: 'knowledge' }),
    read('/analytics/position-episodes', { ...sterling, view: 'summary' }),
    read('/analytics/realized-calendar', { ...sterling, month: '2026-11' }),
    read('/analytics/realized-periods', { ...sterling, group: 'week' }),
  ])
  for (const response of [strictFx, closedFx, monthFx, weekFx]) expect(response.statusCode, response.body).toBe(200)
  expect(strictFx.json().tradingRealized).toMatchObject({ amount: null, known: 0, missing: 1 })
  expect(closedFx.json().tradingRealized).toMatchObject({ amount: '0.00213', known: 1, missing: 0,
    attribution: { exits: '0.00213', otherRealized: '0' } })
  expect(monthFx.json().reporting.netRealized).toBe('0.00213')
  expect(weekFx.json().items[0].reporting.netRealized).toBe('0.00213')
})

it('reconciles Actual Risk by position, instrument and catalog event without duplicating accounts or denominations', async () => {
  const app = await createTestApp()
  const headers = { authorization: 'Bearer ' + TOKEN }
  const prefix = '/v1/portfolios/' + PORTFOLIO_ID
  const from = '2026-11-25T00:00:00.000Z', asOf = '2026-11-25T06:00:00.000Z'
  const createEvent = async (venue: string, externalId: string) =>
    (await database.insert(events).values({ providerCode: venue, externalId, name: externalId }).returning())[0]
  const createMarket = async (eventId: string, venue: string, asset: string, externalId: string, title = externalId) => {
    const [market] = await database.insert(markets).values({ providerCode: venue, eventId, externalId, title, settlementAssetCode: asset, lifecycle: 'open' }).returning()
    const [yes, no] = await database.insert(instruments).values((['yes', 'no'] as const).map((outcomeType) => ({
      marketId: market!.id, externalId: externalId + ':' + outcomeType, outcomeName: outcomeType.toUpperCase(), outcomeType, settlementAssetCode: asset,
    }))).returning()
    return { market: market!, yes: yes!.id, no: no!.id }
  }
  const usd = (await createEvent('kalshi', 'KX-POSITION-RISK'))!
  const jup = (await createEvent('jupiter', 'JUP-POSITION-RISK'))!
  const untouched = (await createEvent('kalshi', 'KX-UNPOSTED'))!
  const multi = await createMarket(usd.id, 'kalshi', 'USD', 'KX-LEGS', ' \t=1+1')
  const same = await createMarket(usd.id, 'kalshi', 'USD', 'KX-SECOND-MARKET')
  const missing = await createMarket(untouched.id, 'kalshi', 'USD', 'KX-UNKNOWN')
  const unposted = await createMarket(untouched.id, 'kalshi', 'USD', 'KX-NO-POST')
  const alt = await createMarket(jup.id, 'jupiter', 'JUPUSD', 'JUP-LEGS')
  await database.insert(reviewedBinaryRules).values({ marketId: multi.market.id, yesInstrumentId: multi.yes, noInstrumentId: multi.no,
    assetCode: 'USD', reviewedAt: new Date(from), evidence: 'Fixture binary payout review' })
  const account = async (venue: string, suffix: string) => (await database.insert(providerAccounts).values({
    portfolioId: PORTFOLIO_ID, providerCode: venue, externalAccountId: 'position-risk-' + suffix, label: suffix, kind: 'file_import',
  }).returning())[0]!.id
  const a = await account('kalshi', 'a'), b = await account('kalshi', 'b'), c = await account('jupiter', 'c')
  const now = new Date()
  const insert = async (id: string, venue: string, asset: string, rows: Array<{
    type: 'buy' | 'sell' | 'opening_position'; instrument: string; quantity: string; price?: string; amount?: string
  }>) => {
    await database.insert(financialImportBatches).values({
      portfolioId: PORTFOLIO_ID, associatedAccountId: id, contentHash: 'risk-cases-' + id,
      manual: true, confirmedAt: now, expiresAt: now,
      observations: rows.map((row, idx) => ({ ...row, id: 'risk-case-' + idx, venue, account: id, asset, canonicalInstrumentId: row.instrument,
        timestamp: '2026-11-25T0' + (idx + 1) + ':00:00.000Z', amount: row.amount ?? null, price: row.price ?? null,
        fee: '0', feeAsset: null, sequence: null })),
    })
  }
  await insert(a, 'kalshi', 'USD', [
    { type: 'opening_position', instrument: multi.yes, quantity: '100', amount: '50' },
    { type: 'sell', instrument: multi.yes, quantity: '40', price: '0.1' },
    { type: 'buy', instrument: multi.no, quantity: '20', price: '0.5' },
    { type: 'buy', instrument: same.yes, quantity: '40', price: '0.5' },
    { type: 'opening_position', instrument: missing.yes, quantity: '5' },
    { type: 'sell', instrument: unposted.yes, quantity: '5', price: '0.5' },
    { type: 'sell', instrument: multi.yes, quantity: '60', price: '0.1' },
  ])
  await insert(b, 'kalshi', 'USD', [{ type: 'buy', instrument: multi.yes, quantity: '100', price: '0.7' }])
  await insert(c, 'jupiter', 'JUPUSD', [{ type: 'buy', instrument: alt.yes, quantity: '100', price: '0.3' }])
  const read = async (path: string, query: Record<string, string> = {}) => {
    const result = await app.inject({ url: prefix + '/analytics/' + path + '?' + new URLSearchParams({ from, asOf, accounts: [a, b, c].join(','), ...query }), headers })
    expect(result.statusCode, result.body).toBe(200)
    return result.json()
  }
  const alloc = async (dimension: string, scope: Record<string, string> = { currency: 'USD' }) =>
    (await read('allocation-history', { ...scope, from: asOf, dimension, basis: 'fee_inclusive_basis' })).items[0]
  const positionRows = await alloc('byPosition')
  expect(positionRows).toMatchObject({ denominator: '130', unavailablePositions: 1, missingConversions: 1 })
  expect(positionRows.rows.map((row: { id: string; knownValue: string }) => [row.id, row.knownValue])).toEqual(expect.arrayContaining([
    [JSON.stringify(['kalshi', a, 'USD', multi.yes]), '30'], [JSON.stringify(['kalshi', b, 'USD', multi.yes]), '70'],
    [JSON.stringify(['kalshi', a, 'USD', multi.no]), '10'], [JSON.stringify(['kalshi', a, 'USD', same.yes]), '20'],
  ]))
  expect(positionRows.rows).toHaveLength(4)
  expect(await alloc('byInstrument')).toMatchObject({ denominator: '130', rows: expect.arrayContaining([
    expect.objectContaining({ id: multi.yes, knownValue: '100' }), expect.objectContaining({ id: multi.no, knownValue: '10' }),
    expect.objectContaining({ id: same.yes, knownValue: '20' }),
  ]) })
  expect(await alloc('byEvent')).toMatchObject({ denominator: '130', rows: [{ id: usd.id, knownValue: '130', weight: '1' }] })
  expect(await alloc('byPosition', { asset: 'JUPUSD' })).toMatchObject({ denominator: '30', rows: [
    { id: JSON.stringify(['jupiter', c, 'JUPUSD', alt.yes]), knownValue: '30' },
  ] })
  const analytics = await read('position-episodes', { view: 'summary' })
  expect(analytics.activity).toMatchObject({ distinctInstruments: 4, distinctMarkets: 3, distinctEvents: 2, executions: [
    { asset: 'JUPUSD', executions: 1, volume: { total: null } },
    { asset: 'USD', executions: 4, excludedUnposted: 1, volume: { total: '84', unavailableExecutions: 1 } },
  ] })
  const exported = await read('position-episodes/export', { asOf: '2026-11-25T07:00:00.000Z', account: a })
  expect(exported).toMatchObject({ mode: 'actual', hypothetical: false, rows: 1 })
  const cells = exported.csv.trimEnd().split('\n')[1].split(',')
  expect(cells[3]).toBe("' \t=1+1")
  expect(cells[22]).toBe('-40')
  expect(cells[23]).toBe('-0.8')
})

it('escapes untrusted spreadsheet text while exporting signed decimal amounts as numbers', async () => {
  const { csvText, csvNumber } = await import('../src/analytics/csv.js')
  for (const title of ['=1+1', ' +1+1', '\t-1+1', '\u0000\u200b @SUM(1)', '＝1+1']) {
    expect(csvText(title)).toBe("'" + title)
  }
  expect(csvText(' \r\n=1+1')).toBe('"\' \r\n=1+1"')
  expect(csvText('Title, "quoted"')).toBe('"Title, ""quoted"""')
  expect(['-12.34', '-0.125', '15.5', '0.123'].map(csvNumber)).toEqual(['-12.34', '-0.125', '15.5', '0.123'])
})

it('resumes a paginated Solana backfill inside the same finalized slot after restart and failure', async () => {
  const { solanaIngestionCheckpoints } = await import('../src/db/schema.js')
  const { SolanaWalletIngestion } = await import('../src/tracking/solana-ingestion.js')
  const [account] = await database.insert(providerAccounts).values({ portfolioId: OTHER_PORTFOLIO_ID,
    providerCode: 'jupiter', externalAccountId: 'A'.repeat(32), label: 'Backfill fixture', kind: 'public_wallet' }).returning()
  const pages = vi.fn(async (_address: string, scope: { fromSlot?: number | null; paginationToken?: string | null }) => {
    const page = Number(scope.paginationToken ?? 0)
    return { rows: [{ signature: 'signature-' + page, slot: 100 }],
      paginationToken: page < 6 ? String(page + 1) : null }
  })
  const source = { transaction: vi.fn(), signaturesForAddress: pages, finalizedSlot: vi.fn(async () => 100) }
  const due = () => new Date(Date.now() + 500_000)
  const signal = new AbortController().signal
  const first = new SolanaWalletIngestion(database, source, [account!.id])
  vi.spyOn(first, 'process').mockResolvedValue({ jupiter: false, duplicate: false })
  expect(await first.backfill(signal, due())).toMatchObject({ processed: 5, slot: 100 })
  const restarted = new SolanaWalletIngestion(database, source, [account!.id])
  const process = vi.spyOn(restarted, 'process')
    .mockResolvedValueOnce({ jupiter: false, duplicate: false, failed: 'test_failure' })
    .mockResolvedValue({ jupiter: false, duplicate: false })
  expect(await restarted.backfill(signal, due())).toMatchObject({ processed: 0, blocked: true })
  expect(await restarted.backfill(signal, due())).toMatchObject({ processed: 2, blocked: false })
  expect(process.mock.calls.map(([signature]) => signature)).toEqual(['signature-5', 'signature-5', 'signature-6'])
  expect(pages.mock.calls.map(([, scope]) => scope.paginationToken)).toEqual([null, '1', '2', '3', '4', '5', '5', '6'])
  expect(pages.mock.calls.every(([, scope]) => scope.fromSlot === 100)).toBe(true)
  const [checkpoint] = await database.select().from(solanaIngestionCheckpoints)
    .where(eq(solanaIngestionCheckpoints.address, account!.externalAccountId))
  expect(checkpoint).toMatchObject({ lastSlot: 100, lastSignature: 'signature-6', backfillCursor: null })
})

it('projects chain-verified Jupiter fills as execution evidence that never becomes a mark', async () => {
  const { solanaExecutionEvidence } = await import('../src/db/schema.js')
  const { projectChainExecutions } = await import('../src/tracking/jupiter-executions.js')
  const [event] = await database.insert(events).values({ providerCode: 'jupiter', externalId: 'POLY-E-EXEC', name: 'Execution fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'jupiter', externalId: 'POLY-EXEC', eventId: event!.id,
    title: 'Execution fixture market', settlementAssetCode: 'JUPUSD' }).returning()
  const legs = await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: 'POLY-EXEC:' + side,
    outcomeName: side, outcomeType: side, settlementAssetCode: 'JUPUSD' }))).returning()
  const yes = legs.find((row) => row.outcomeType === 'yes')!
  const blockTime = new Date('2026-12-05T12:00:00Z')
  const evidence = (index: number, notional: string, contracts: string) => ({ signature: '3'.repeat(64), instructionIndex: index, slot: 400 + index,
    blockTime, retrievedAt: new Date('2026-12-05T12:01:00Z'), program: '3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp', kind: 'buy_fill',
    nativeMarket: 'POLY-EXEC', attribution: index === 3 ? 'jupiter_history_attributed' : 'jupiter_instruction_verified', side: 'yes', contracts, notional, settlementAmount: notional,
    transferVerified: true, payload: {} })
  await database.insert(solanaExecutionEvidence).values([evidence(1, '4.5', '8'), evidence(2, '0', '5'), evidence(3, '2', '5')])
  expect(await projectChainExecutions(database)).toMatchObject({ inserted: 1 })
  expect(await projectChainExecutions(database)).toMatchObject({ inserted: 0 })
  const [observation] = await database.select().from(sharedMarketObservations).where(eq(sharedMarketObservations.instrumentId, yes.id))
  expect(observation).toMatchObject({ method: 'historical_execution', source: 'jupiter_chain_verified_fill', asset: 'JUPUSD' })
  expect(Number(observation!.price)).toBe(0.5625)
  const read = () => sharedTrackingEvidence(database, [], '2026-12-05T12:03:00.000Z', undefined, undefined, [{ instrument: yes.id, asset: 'JUPUSD' }])
  expect((await read()).reportedMarks.size).toBe(0)
  // A current book midpoint for the same instrument is eligible, so the exclusion above is about the method.
  await database.insert(sharedMarketObservations).values({ instrumentId: yes.id, asset: 'JUPUSD', price: '0.55', source: 'jupiter_orderbook',
    method: 'book_midpoint', retrievedAt: new Date('2026-12-05T11:59:00Z'), effectiveAt: new Date('2026-12-05T11:59:00Z'), revision: 'fixture-jupiter-book' })
  // The book is older than the execution, and the execution still never displaces it.
  expect([...(await read()).reportedMarks.values()].map((row) => row.method)).toEqual(['book_midpoint'])
})

it('stresses reviewed underlying-mapped holdings through the settlement solver and freezes the run', async () => {
  const app = await buildApp({ database, config: { ...testConfig(), coingeckoUnderlyingKey: 'fixture-pro-key' } })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const prefix = '/v1/portfolios/' + PORTFOLIO_ID
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'KX-STRESS-E', name: 'Stress fixture event' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', externalId: 'KX-STRESS', eventId: event!.id,
    title: 'BTC above 100k', settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
  const legs = await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: 'KX-STRESS:' + side,
    outcomeName: side, outcomeType: side, settlementAssetCode: 'USD' }))).returning()
  const yes = legs.find((row) => row.outcomeType === 'yes')!
  await database.insert(reviewedBinaryRules).values({ marketId: market!.id, yesInstrumentId: yes.id,
    noInstrumentId: legs.find((row) => row.outcomeType === 'no')!.id, assetCode: 'USD', evidence: 'Reviewed stress fixture rule',
    reviewedAt: new Date('2026-11-01T00:00:00Z') })
  const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,canonical_instrument_id',
    'isolated,stress,opening,2026-11-24T00:00:00Z,,opening_cash,,USD,,,100,,,',
    'isolated,stress,inventory,2026-11-24T00:00:00Z,,opening_inventory,,USD,,,,,,',
    `isolated,stress,position,2026-11-24T00:00:00Z,,opening_position,${yes.id},USD,10,,4,,,${yes.id}`].join('\n')
  const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
  expect(preview.statusCode, preview.body).toBe(200)
  const review = preview.json()
  expect((await app.inject({ method: 'POST', url: prefix + '/imports/' + review.batchId + '/confirm?reviewRevision=' + review.reviewRevision, headers })).statusCode).toBe(200)
  const mapping = { marketId: market!.id, underlying: 'bitcoin', condition: 'close_above', threshold: '100000', referenceId: 'BTC-USD',
    observationStartsAt: null, observationEndsAt: '2027-12-31T00:00:00Z', settlementSource: 'Fixture index', yesOutcome: 'condition_true',
    evidence: 'Fixture rule text reviewed for this test.' }
  expect((await app.inject({ method: 'PUT', url: '/v1/underlying-mappings', headers, payload: { ...mapping, threshold: null } })).statusCode).toBe(422)
  expect((await app.inject({ method: 'PUT', url: '/v1/underlying-mappings', headers, payload: mapping })).statusCode).toBe(200)
  const spotAt = Math.floor(Date.now() / 1000) - 30
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ bitcoin: { usd: 90000, last_updated_at: spotAt } }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const stress = await app.inject({ method: 'POST', url: prefix + '/analytics/underlying-stress', headers, payload: { asset: 'USD', venue: 'isolated',
      underlying: 'bitcoin', scenarios: [{ label: 'up', terminal: '120000', path: 'monotonic' }, { label: 'down', terminal: '80000', path: 'monotonic' }] } })
    expect(stress.statusCode, stress.body).toBe(200)
    const body = stress.json()
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/^https:\/\/pro-api\.coingecko\.com\//)
    expect(body).toMatchObject({ probability: 'not_a_forecast', spot: { rate: '90000', source: 'coingecko' } })
    const [up, down] = body.scenarios
    expect(up.determinations).toEqual([{ market: market!.id, outcome: 'yes', reason: 'terminal_vs_threshold' }])
    expect(down.determinations[0].outcome).toBe('no')
    expect(up.settlement, JSON.stringify(up.settlement).slice(0, 800)).toMatchObject({ status: 'exact' })
    expect(Number(up.settlement.worst.payout)).toBe(Number(up.settlement.best.payout))
    expect(Number(up.comparison.scenarioWorst) - Number(down.comparison.scenarioWorst)).toBe(10)
    const held = up.positions.worst.find((row: { instrument: string }) => row.instrument === yes.id)
    expect(Number(held.gross)).toBe(10)
    expect(Number(held.net)).toBe(6)
    const frozen = await app.inject({ method: 'GET', url: prefix + '/analytics/underlying-stress/' + body.id, headers })
    expect(frozen.json()).toMatchObject({ frozen: true, revision: body.revision, scenarios: body.scenarios })
    fetchMock.mockImplementation(async () => Response.json({ bitcoin: { usd: 90000, last_updated_at: spotAt - 7200 } }))
    const stale = await app.inject({ method: 'POST', url: prefix + '/analytics/underlying-stress', headers, payload: { asset: 'USD',
      underlying: 'bitcoin', scenarios: [{ label: 'up', terminal: '120000', path: 'monotonic' }] } })
    expect(stale.json()).toEqual({ error: { code: 'underlying_spot_unavailable' } })
  } finally { vi.unstubAllGlobals() }
})

it('stresses every settlement-asset bucket and consolidates through FX with incompleteness kept separate', async () => {
  const app = await buildApp({ database, config: { ...testConfig(), coingeckoUnderlyingKey: 'fixture-pro-key' } })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const prefix = '/v1/portfolios/' + PORTFOLIO_ID
  const binary = async (provider: string, external: string, asset: string) => {
    const [event] = await database.insert(events).values({ providerCode: provider, externalId: external + '-E', name: external }).returning()
    const [market] = await database.insert(markets).values({ providerCode: provider, externalId: external, eventId: event!.id,
      title: external, settlementAssetCode: asset, lifecycle: 'open' }).returning()
    const legs = await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: external + ':' + side,
      outcomeName: side, outcomeType: side, settlementAssetCode: asset }))).returning()
    return { market: market!.id, yes: legs.find((row) => row.outcomeType === 'yes')!.id, no: legs.find((row) => row.outcomeType === 'no')!.id }
  }
  const usd = await binary('kalshi', 'KX-BUCKET', 'USD')
  const native = await binary('polymarket', 'PM-BUCKET', 'USDC')
  const copy = await binary('polymarket', 'simulation:' + 'a'.repeat(64) + ':PM-BUCKET', 'USDC')
  // Reviews are recorded on native markets only; a conflicting or copy review is rejected.
  expect((await app.inject({ method: 'PUT', url: '/v1/reviewed-binary-rules', headers, payload: { marketId: copy.market,
    evidence: 'Copy review must be refused' } })).json()).toEqual({ error: { code: 'native_market_required' } })
  for (const target of [usd, native]) {
    const rule = await app.inject({ method: 'PUT', url: '/v1/reviewed-binary-rules', headers, payload: { marketId: target.market,
      evidence: 'Reviewed standard binary settlement text' } })
    expect(rule.statusCode, rule.body).toBe(200)
    expect(rule.json()).toMatchObject({ yes: target.yes, no: target.no })
  }
  expect((await app.inject({ method: 'GET', url: '/v1/reviewed-binary-rules?market=' + native.market, headers })).json().items).toHaveLength(1)
  const csv = ['venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset,canonical_instrument_id',
    'buckets,usd,opening,2026-11-24T00:00:00Z,,opening_cash,,USD,,,100,,,',
    'buckets,usd,inventory,2026-11-24T00:00:00Z,,opening_inventory,,USD,,,,,,',
    `buckets,usd,position,2026-11-24T00:00:00Z,,opening_position,${usd.yes},USD,10,,4,,,${usd.yes}`,
    'buckets,usdc,opening,2026-11-24T00:00:00Z,,opening_cash,,USDC,,,100,,,',
    'buckets,usdc,inventory,2026-11-24T00:00:00Z,,opening_inventory,,USDC,,,,,,',
    `buckets,usdc,position,2026-11-24T00:00:00Z,,opening_position,${native.no},USDC,20,,9,,,${native.no}`].join('\n')
  const preview = await app.inject({ method: 'POST', url: prefix + '/imports/preview', headers, payload: { csv } })
  expect(preview.statusCode, preview.body).toBe(200)
  const review = preview.json()
  expect((await app.inject({ method: 'POST', url: prefix + '/imports/' + review.batchId + '/confirm?reviewRevision=' + review.reviewRevision, headers })).statusCode).toBe(200)
  const mapping = (marketId: string, threshold: string) => ({ marketId, underlying: 'ethereum', condition: 'close_above', threshold, referenceId: 'ETH-USD',
    observationStartsAt: null, observationEndsAt: '2027-12-31T00:00:00Z', settlementSource: 'Fixture index', yesOutcome: 'condition_true',
    evidence: 'Fixture rule text reviewed for this test.' })
  for (const [id, threshold] of [[usd.market, '3000'], [native.market, '4000']] as const) {
    expect((await app.inject({ method: 'PUT', url: '/v1/underlying-mappings', headers, payload: mapping(id, threshold) })).statusCode).toBe(200)
  }
  const now = new Date().toISOString()
  await storeReferences(database, [{ base: 'USDC', quote: 'USD', rate: '0.5', source: 'approved_fixture',
    methodology: 'stablecoin_market_reference', observedAt: now, retrievedAt: now }])
  const spotAt = Math.floor(Date.now() / 1000) - 30
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ ethereum: { usd: 3500, last_updated_at: spotAt } })))
  try {
    const stress = await app.inject({ method: 'POST', url: prefix + '/analytics/underlying-stress', headers, payload: { venue: 'buckets', currency: 'USD',
      underlying: 'ethereum', scenarios: [{ label: 'rally', terminal: '4500', path: 'monotonic' }, { label: 'slump', terminal: '2500', path: 'monotonic' }] } })
    expect(stress.statusCode, stress.body).toBe(200)
    const body = stress.json()
    expect(body.assets).toEqual(['USD', 'USDC'])
    const [usdBucket, usdcBucket] = body.buckets
    expect(usdcBucket.exposureByUnderlying).toMatchObject({ positions: 1, unmappedPositions: 0 })
    // Rally: USD YES wins 10; the held NO loses. Slump: USD YES loses; NO wins 20 USDC.
    expect(usdBucket.scenarios.map((run: { comparison: { scenarioWorst: string } }) => Number(run.comparison.scenarioWorst))).toEqual([10, 0])
    expect(usdcBucket.scenarios.map((run: { comparison: { scenarioWorst: string } }) => Number(run.comparison.scenarioWorst))).toEqual([0, 20])
    expect(usdcBucket.scenarios[1].netOfBasis.worst).toBe('11')
    const [rally, slump] = body.consolidated
    expect(rally).toMatchObject({ currency: 'USD', worst: '10', best: '10', financialIncomplete: [], fxIncomplete: [] })
    expect(slump).toMatchObject({ worst: '10', worstNetOfBasis: '1.5' })
    const frozen = await app.inject({ method: 'GET', url: prefix + '/analytics/underlying-stress/' + body.id, headers })
    expect(frozen.json()).toMatchObject({ frozen: true, revision: body.revision, consolidated: body.consolidated })
  } finally { vi.unstubAllGlobals() }
})

it('attributes a side-less lost-position instruction only through the same verified position identity', async () => {
  const { readFileSync } = await import('node:fs')
  const { jupiterPositionMarkets, solanaExecutionEvidence } = await import('../src/db/schema.js')
  const { verifyAndRecord } = await import('../src/providers/solana/evidence.js')
  const { decodeJupiterPredictionTransaction } = await import('../src/providers/solana/jupiter-program.js')
  const raw = JSON.parse(readFileSync(new URL('./fixtures/solana/CloseLostPosition.json', import.meta.url), 'utf8'))
  const target = decodeJupiterPredictionTransaction(raw)[1]!
  const row = (marketId: string) => ({ id: 41, eventType: 'position_lost', signature: raw.transaction.signatures[0], slot: String(raw.slot),
    timestamp: raw.blockTime, ownerPubkey: target.owner!, positionPubkey: target.positionAccount!, marketId, eventId: 'POLY-E-LOST',
    isYes: null, isBuy: null, marketMetadata: { status: 'closed', title: 'Lost' }, eventMetadata: { title: 'Lost' } }) as never
  const source = { transaction: async () => raw }
  const evidence = () => database.select().from(solanaExecutionEvidence)
    .where(and(eq(solanaExecutionEvidence.signature, raw.transaction.signatures[0]), eq(solanaExecutionEvidence.instructionIndex, target.instructionIndex)))
  // An earlier generation attributed every instruction in the keeper transaction; another owner's goes back to unattributed.
  const other = decodeJupiterPredictionTransaction(raw).find((item) => item.kind === 'lost_position_closed' && item.owner !== target.owner)
  if (other) {
    await database.insert(solanaExecutionEvidence).values({ signature: raw.transaction.signatures[0], instructionIndex: other.instructionIndex,
      slot: raw.slot, blockTime: new Date(raw.blockTime * 1000), retrievedAt: new Date(), program: '3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp',
      kind: 'lost_position_closed', owner: other.owner, positionAccount: other.positionAccount, nativeMarket: 'POLY-LOST',
      attribution: 'jupiter_history_attributed', side: 'no', transferVerified: true, payload: {} })
  }
  // Without a stored identity for the position the verified instruction stays unattributed.
  expect(await verifyAndRecord(database, source, row('POLY-LOST'), new AbortController().signal)).toMatchObject({ status: 'verified' })
  if (other) {
    const [demoted] = await database.select().from(solanaExecutionEvidence).where(and(eq(solanaExecutionEvidence.signature, raw.transaction.signatures[0]),
      eq(solanaExecutionEvidence.instructionIndex, other.instructionIndex)))
    expect(demoted).toMatchObject({ attribution: 'unattributed', nativeMarket: null })
  }
  expect((await evidence())[0]).toMatchObject({ attribution: 'unattributed' })
  await database.insert(jupiterPositionMarkets).values({ positionAccount: target.positionAccount!, marketId: 'POLY-LOST', owner: target.owner!,
    side: 'no', source: 'jupiter_history', retrievedAt: new Date() })
  // An identity for a different market never attributes it.
  await verifyAndRecord(database, source, row('POLY-OTHER'), new AbortController().signal)
  expect((await evidence())[0]).toMatchObject({ attribution: 'unattributed' })
  await verifyAndRecord(database, source, row('POLY-LOST'), new AbortController().signal)
  expect((await evidence())[0]).toMatchObject({ attribution: 'jupiter_instruction_verified', nativeMarket: 'POLY-LOST', side: 'no' })
})

it('recovers the Solana stream and failed signatures under injected faults, and stops for a disabled wallet', async () => {
  const { solanaExecutionEvidence, solanaIngestionFailures } = await import('../src/db/schema.js')
  const { SolanaWalletIngestion } = await import('../src/tracking/solana-ingestion.js')
  const { readFileSync } = await import('node:fs')
  const raw = JSON.parse(readFileSync(new URL('./fixtures/solana/FillBuyOrder2.json', import.meta.url), 'utf8'))
  const signature = raw.transaction.signatures[0] as string
  const address = 'F'.repeat(32)
  const [account] = await database.insert(providerAccounts).values({ portfolioId: OTHER_PORTFOLIO_ID,
    providerCode: 'jupiter', externalAccountId: address, label: 'Fault fixture', kind: 'public_wallet' }).returning()
  // Fault 1: the RPC fails, then returns the finalized transaction.
  let failing = true
  const transaction = vi.fn(async () => { if (failing) throw new Error('helius_unavailable'); return raw })
  const source = { transaction, signaturesForAddress: vi.fn(async () => ({ rows: [], paginationToken: null })), finalizedSlot: vi.fn(async () => 1) }
  const ingestion = new SolanaWalletIngestion(database, source, [account!.id])
  const signal = new AbortController().signal
  expect(await ingestion.process(signature, 'jupiter_wallet:' + address, signal)).toMatchObject({ failed: 'helius_unavailable', attempts: 1 })
  const [failure] = await database.select().from(solanaIngestionFailures).where(eq(solanaIngestionFailures.signature, signature))
  expect(failure!.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(20_000)
  // Not due yet: nothing is retried. Due: retried once and resolved.
  expect(await ingestion.retryFailures(signal, new Date())).toEqual({ due: 0, resolved: 0 })
  failing = false
  expect(await ingestion.retryFailures(signal, new Date(Date.now() + 3_600_000))).toEqual({ due: 1, resolved: 1 })
  const stored = await database.select().from(solanaExecutionEvidence).where(eq(solanaExecutionEvidence.signature, signature))
  expect(stored.length).toBeGreaterThan(0)
  // Duplicate fast path: a known signature is never fetched again.
  const calls = transaction.mock.calls.length
  expect(await ingestion.process(signature, 'jupiter_wallet:' + address, signal)).toEqual({ jupiter: true, duplicate: true })
  expect(transaction.mock.calls.length).toBe(calls)

  // Fault 2: the first WebSocket closes before subscribing; the stream reconnects with backoff, subscribes, and
  // processes a repeated notification exactly once.
  const sockets: FakeSocket[] = []
  class FakeSocket extends EventTarget {
    static OPEN = 1
    readyState = 0
    sent: string[] = []
    constructor(readonly url: string) {
      super()
      sockets.push(this)
      queueMicrotask(() => {
        if (sockets.length === 1) { this.dispatchEvent(new Event('close')); return }
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      })
    }
    send(data: string) {
      this.sent.push(data)
      const message = JSON.parse(data) as { id: number; method: string }
      if (message.method !== 'logsSubscribe') return
      queueMicrotask(() => {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: message.id, result: 77 }) }))
        const note = JSON.stringify({ jsonrpc: '2.0', method: 'logsNotification', params: { subscription: 77, result: { value: { signature, err: null } } } })
        this.dispatchEvent(new MessageEvent('message', { data: note }))
        this.dispatchEvent(new MessageEvent('message', { data: note }))
      })
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')) }
  }
  vi.stubGlobal('WebSocket', FakeSocket)
  const controller = new AbortController()
  const logs: string[] = []
  try {
    const running = ingestion.runStream('fixture-key', controller.signal, (code) => logs.push(code))
    await vi.waitFor(() => expect(ingestion.stream.status).toBe('subscribed'), { timeout: 8_000, interval: 50 })
    expect(sockets).toHaveLength(2)
    expect(logs).toContain('solana_stream_closed')
    expect(ingestion.stream.subscriptions).toBe(1)
    expect(sockets.every((socket) => !logs.some((line) => line.includes(socket.url)))).toBe(true)
    controller.abort()
    await running
    expect(ingestion.stream.status).toBe('disabled')
  } finally { vi.unstubAllGlobals() }
  expect(transaction.mock.calls.length).toBe(calls)

  // Disabled wallets are not initialized, streamed or backfilled.
  await database.update(providerAccounts).set({ disabledAt: new Date() }).where(eq(providerAccounts.id, account!.id))
  expect(await ingestion.initialize(signal)).toEqual([])
  expect(await ingestion.backfill(signal, new Date(Date.now() + 86_400_000))).toBeNull()
}, 20_000)

it('projects verified Paper settlement exactly once and exposes explicit aligned historical gaps', async () => {
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload })
  const get = (url: string) => app.inject({ method: 'GET', url, headers })
  const actual = await post('/v1/portfolios', { name: 'Source lifecycle fixture' })
  const actualRoot = '/v1/portfolios/' + actual.json().id
  const [source] = await database.insert(providerAccounts).values({ portfolioId: actual.json().id, providerCode: 'polymarket',
    externalAccountId: '0x0000000000000000000000000000000000001908', kind: 'public_wallet', label: 'Retained' }).returning()
  const transition = (body: object) => app.inject({ method: 'PATCH',
    url: actualRoot + '/tracking/accounts/' + source!.id, payload: body, headers })
  const disconnected = await transition({ action: 'disconnect' })
  expect(disconnected.json()).toMatchObject({ accountId: source!.id, status: 'disconnected' })
  expect((await transition({ paused: false })).statusCode).toBe(409)
  const [listed] = (await get(actualRoot + '/sources')).json().items
  expect(listed).toMatchObject({ id: source!.id, disconnectedAt: disconnected.json().disconnectedAt })
  expect((await transition({ action: 'reconnect' })).json()).toMatchObject({ accountId: source!.id, status: 'enabled', disabledAt: null, disconnectedAt: null })
  const clock = Date.now() - 60_000
  const at = (offset: number) => new Date(clock + offset).toISOString()
  const paper = await post('/v1/portfolios/paper', { name: 'Binary paper settlement fixture',
    inception: at(0), clientId: '00000000-0000-4000-8000-000000001908', funding: [{ venue: 'kalshi', asset: 'USD', cash: '100' }] })
  expect(paper.statusCode, paper.body).toBe(201)
  const root = '/v1/portfolios/' + paper.json().id
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'KX-PAPER-SETTLE-E', name: 'Fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: 'KX-PAPER-SETTLE',
    title: 'Paper payout fixture', settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
  const [yes, no] = await database.insert(instruments).values(['yes', 'no'].map((outcomeType) => ({
    marketId: market!.id, externalId: 'KX-PAPER-SETTLE:' + outcomeType, outcomeName: outcomeType, outcomeType, settlementAssetCode: 'USD',
  }))).returning()
  const trade = (id: string, type: string, quantity: string, timestamp: string) => post(root + '/accounting/manual-records', {
    accountId: paper.json().funding[0].id, clientId: '00000000-0000-4000-8000-00000000' + id, instrumentId: yes!.id,
    event: { asset: 'USD', type, quantity, timestamp, price: '0.4', fee: '0' },
  })
  expect((await trade('1909', 'buy', '10', at(1000))).statusCode).toBe(200)
  expect((await trade('1910', 'sell', '2', at(2000))).statusCode).toBe(200)
  const paperRecords = (await get(root + '/accounting/records')).json().items
  const openingKey = paperRecords.find((row: { original: { type: string } }) => row.original.type === 'opening_cash').key
  const buyKey = paperRecords.find((row: { original: { type: string } }) => row.original.type === 'buy').key
  const review = (changes: object[]) => post(root + '/accounting/adjustments/preview', { changes })
  const underfunded = await review([{ key: openingKey, action: 'correct', correction: { amount: '1' } }])
  expect(underfunded.json()).toMatchObject({ error: { code: 'paper_adjustment_breaks_funding' } })
  const missingInventory = await review([{ key: buyKey, action: 'exclude' }])
  expect(missingInventory.json()).toMatchObject({ error: { code: 'paper_adjustment_breaks_ledger' } })
  for (const change of [{ key: openingKey, action: 'correct', correction: { amount: '101' } },
    { key: openingKey, action: 'reset_correction' }]) {
    const preview = await review([change])
    expect(preview.statusCode, preview.body).toBe(200)
    const request = { changes: [change], revision: preview.json().revision }
    const confirmation = await post(root + '/accounting/adjustments/confirm', request)
    expect(confirmation.json()).toEqual({ applied: 1 })
    expect((await post(root + '/accounting/adjustments/confirm', request)).json()).toEqual({ applied: 1 })
  }

  await database.insert(marketLifecycleEvidence).values([
    { marketId: market!.id, revision: 'paper-closed', retrievedAt: new Date(at(3000)), lifecycle: 'closed', tradingClosesAt: new Date(at(3000)) },
    { marketId: market!.id, revision: 'paper-supported', retrievedAt: new Date(at(5000)), lifecycle: 'resolved',
      resolution: { knownAt: at(4000), winningInstrument: yes!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } },
  ])
  const eventDetail = await get('/v1/market-events/' + event!.id + '?limit=1')
  expect(eventDetail.json()).toMatchObject({ event: { id: event!.id, externalId: 'KX-PAPER-SETTLE-E' },
    markets: [{ id: market!.id }], nextOffset: null })
  const beforeProof = await get('/v1/markets/' + market!.id + '?asOf=' + encodeURIComponent(at(4500)))
  expect(beforeProof.json()).toMatchObject({ lifecycle: 'closed', resolution: null,
    tradingWindow: { closesAt: { value: at(3000), status: 'established' } } })
  const afterProof = await get('/v1/markets/' + market!.id + '?asOf=' + encodeURIComponent(at(6000)))
  expect(afterProof.json()).toMatchObject({ lifecycle: 'resolved', resolution: { evidenceRevision: 'paper-supported',
    winningInstrument: yes!.externalId }, outcomes: expect.arrayContaining([expect.objectContaining({ id: no!.id })]) })
  const periods = await get(root + '/analytics/performance?' + new URLSearchParams({
    asset: 'USD', from: at(400), asOf: at(800), compareFrom: at(0), compareThrough: at(400),
  }))
  expect(periods.statusCode, periods.body).toBe(200)
  expect(periods.json().periodComparison).toMatchObject({ comparable: true, twrDifference: '0',
    current: { twr: { value: '0' } }, comparison: { twr: { value: '0' } } })
  const consolidated = await post(root + '/analytics/overlap', { currency: 'USD', asOf: at(2500), dimension: 'byEvent',
    basis: 'gross_acquisition_notional', left: {}, right: {} })
  expect(consolidated.statusCode, consolidated.body).toBe(200)
  expect(consolidated.json()).toMatchObject({ ratio: '1', currency: 'USD', left: {
    markedDenominator: '3.2', unavailableConversions: 0,
  }, rows: [{ id: event!.id, sharedWeight: '1' }] })
  const { underlyingMarketMappings } = await import('../src/db/schema.js')
  await database.insert(underlyingMarketMappings).values({ marketId: market!.id, underlying: 'bitcoin',
    referenceId: 'fixture-reference', condition: 'close_at_or_above', threshold: '100',
    settlementSource: 'fixture settlement source', yesOutcome: 'condition_false', review: 'maintainer_reviewed',
    reviewedAt: new Date(at(1)), evidence: 'Fixture review maps YES to condition not met' })
  const directional = await post(root + '/analytics/overlap', { currency: 'USD', asOf: at(2500),
    dimension: 'byDirectionalExposure', basis: 'gross_acquisition_notional', left: {}, right: {} })
  expect(directional.statusCode, directional.body).toBe(200)
  expect(directional.json()).toMatchObject({ ratio: '1', rows: [
    { id: JSON.stringify(['bitcoin', 'close_at_or_above', 'condition_false']), sharedWeight: '1' },
  ] })
  const history = await get(root + '/analytics/allocation-history?' + new URLSearchParams({ asset: 'USD', from: at(0),
    asOf: at(2500), dimension: 'byEvent', basis: 'gross_acquisition_notional', sampling: 'daily' }))
  expect(history.statusCode, history.body).toBe(200)
  expect(history.json().items.at(-1)).toMatchObject({ denominator: '3.2', rows: [{ id: event!.id, knownValue: '3.2' }] })
  const composition = await get(root + '/analytics/allocation-history?' + new URLSearchParams({ currency: 'USD',
    from: at(0), asOf: at(800), dimension: 'byEvent', basis: 'cash_inclusive', sampling: 'daily' }))
  expect(composition.statusCode, composition.body).toBe(200)
  expect(composition.json().items.at(-1)).toMatchObject({ denominator: '100', missingConversions: 0,
    rows: [{ id: 'cash', knownValue: '100' }] })
  for (const [dimension, id] of [['byVenue', 'kalshi'], ['bySettlementAsset', 'USD'],
    ['byAccount', JSON.stringify(['kalshi', paper.json().funding[0].id])]]) {
    const grouped = await get(root + '/analytics/allocation-history?' + new URLSearchParams({ currency: 'USD',
      from: at(0), asOf: at(800), dimension: dimension!, basis: 'cash_inclusive', sampling: 'daily' }))
    expect(grouped.statusCode, grouped.body).toBe(200)
    expect(grouped.json().items.at(-1).rows).toEqual([{ id, knownValue: '100', weight: '1' }])
  }
  const read = async (time: string) => (await get(root + '/accounting?view=detail&asOf=' + encodeURIComponent(time))).json()
  expect(await read(at(4500))).toMatchObject({ holdings: [{ quantity: '8', marketValue: null }], cash: [{ balance: '96.8' }] })
  for (let i = 0; i < 2; i++) expect(await read(at(6000))).toMatchObject({
    holdings: [{ quantity: '0', pending: '0' }], cash: [{ balance: '104.8', realized: '4.8' }],
  })
  const journal = (await get(root + '/accounting/records?type=redemption')).json()
  expect(journal).toMatchObject({ total: 1, items: [{ adjusted: { resolutionEvidenceRevision: 'paper-supported' },
    postedEffect: { cashDelta: '8' } }] })
  const paperExport = await get(root + '/analytics/position-episodes/export?' + new URLSearchParams({ from: at(0), asOf: at(6000), asset: 'USD' }))
  expect(paperExport.statusCode, paperExport.body).toBe(200)
  expect(paperExport.json()).toMatchObject({ mode: 'paper', hypothetical: true, csv: expect.stringMatching(/^# Paper portfolio:/) })
  const resolved = await get(root + '/analytics/resolved-positions?' + new URLSearchParams({ from: at(0), asOf: at(6000), asset: 'USD' }))
  expect(resolved.statusCode, resolved.body).toBe(200)
  expect(resolved.json()).toMatchObject({ sampleCount: 1, eligibleCount: 1, resolutionWinRate: '1', items: [
    { selectedOutcomeOccurred: true, grossPayout: '8', releasedAcquisitionNotional: '3.2', netRealized: '4.8' },
  ] })
  expect(resolved.json().calibration).toMatchObject({ sampleCount: 1, brierScore: '0.36',
    yes: { sampleCount: 1 }, no: { sampleCount: 0 }, matchedMarkets: { yes: { sampleCount: 0 }, no: { sampleCount: 0 } } })
  const acrossAssets = await get(root + '/analytics/resolved-positions?' + new URLSearchParams({ from: at(0), asOf: at(6000) }))
  expect(acrossAssets.statusCode, acrossAssets.body).toBe(200)
  expect(acrossAssets.json()).toMatchObject({ denominationScope: null, calibration: { distinctForecasts: {
    sampleCount: 1, repeatedPostingCount: 0, brierScore: '0.36',
  } }, items: [{ asset: 'USD', grossPayout: '8' }] })
  const hour = 3_600_000
  const start = Math.floor(clock / hour) * hour - 10 * hour
  await database.insert(sharedMarketObservations).values([yes!, no!].flatMap((leg, side) =>
    ['0.1', '0.2', '0.4', '0.7'].map((price, i) => ({ instrumentId: leg.id, asset: 'USD',
      method: 'historical_close', price: side ? ['0.2', '0.3', '0.5', '0.8'][i]! : price,
      effectiveAt: new Date(start + (i + 1) * hour), observedAt: new Date(start + (i + 1) * hour - side * 60_000),
      retrievedAt: new Date(clock), source: 'fixture_hourly_aligned', revision: 'paper-aligned-' + side + ':' + i }))))
  const calibration = await post('/v1/market-references/calibration', { instruments: [yes!.id, no!.id],
    forecastAt: new Date(start + hour).toISOString(), resolvedThrough: at(6000), method: 'historical_close' })
  expect(calibration.statusCode, calibration.body).toBe(200)
  expect(calibration.json()).toMatchObject({ sampleCount: 2, brierScore: '0.425', excluded: [], samples: [
    { side: 'yes', referencePrice: '0.1', selectedOutcomeOccurred: true },
    { side: 'no', referencePrice: '0.2', selectedOutcomeOccurred: false },
  ] })
  expect(calibration.json().bins[1]).toMatchObject({ lower: '0.1', upper: '0.2', sampleCount: 1, resolutionFrequency: '1' })
  expect(calibration.json().bins[2]).toMatchObject({ lower: '0.2', upper: '0.4', sampleCount: 1, resolutionFrequency: '0' })
  const aligned = await post('/v1/market-references/aligned', { instruments: [yes!.id, no!.id],
    from: new Date(start).toISOString(), through: new Date(start + 5 * hour).toISOString(), frequency: 'hourly', method: 'historical_close' })
  expect(aligned.statusCode, aligned.body).toBe(200)
  expect(aligned.json()).toMatchObject({ total: 5, pairs: [{ coefficient: '1', pairedChanges: 3, coverage: 'missing_changes',
    pairedObservationTimes: { pairedSamples: 4, missingObservationClock: 0, maximumSkewMs: 60_000 } }] })
  expect(aligned.json().items[4].references.every((row: { observation: unknown }) => row.observation === null)).toBe(true)
  await database.insert(reviewedBinaryRules).values({ marketId: yes!.marketId, yesInstrumentId: yes!.id,
    noInstrumentId: no!.id, assetCode: 'USD', evidence: 'Fixture binary contract pays one USD', reviewedAt: new Date(start) })
  for (const basis of [{ comparisonBasis: 'normalized_binary' }, { comparisonBasis: 'reporting_currency', currency: 'USD' }]) {
    const comparison = await post('/v1/market-references/aligned', { instruments: [yes!.id, no!.id],
      from: new Date(start).toISOString(), through: new Date(start + 5 * hour).toISOString(),
      frequency: 'hourly', method: 'historical_close', ...basis })
    expect(comparison.statusCode, comparison.body).toBe(200)
    expect(comparison.json()).toMatchObject({ comparisonBasis: basis.comparisonBasis,
      pairs: [{ coefficient: '1', pairedChanges: 3, coverage: 'missing_changes' }] })
  }
  const reportingPeriods = await get(root + '/analytics/reporting-performance?' + new URLSearchParams({
    currency: 'USD', from: at(400), asOf: at(800), compareFrom: at(0), compareThrough: at(400),
  }))
  expect(reportingPeriods.statusCode, reportingPeriods.body).toBe(200)
  expect(reportingPeriods.json().periodComparison).toMatchObject({
    currency: 'USD', comparable: true, twrDifference: '0', current: { twr: '0' }, comparison: { twr: '0' },
  })
  const postSettlement = () => post(root + '/accounting/paper-settlements', {})
  const receipts = await Promise.all([postSettlement(), postSettlement()])
  expect(receipts.every((response) => response.statusCode === 200)).toBe(true)
  expect(receipts.map((response) => response.json().posted).sort()).toEqual([0, 1])
  const [followup] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: 'KX-PAPER-FOLLOWUP',
    title: 'Paper proceeds fixture', settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
  const [nextLeg] = await database.insert(instruments).values({ marketId: followup!.id, externalId: 'KX-PAPER-FOLLOWUP:yes',
    outcomeName: 'YES', outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
  const spend = await post(root + '/accounting/manual-records', {
    accountId: paper.json().funding[0].id, clientId: '00000000-0000-4000-8000-000000001911', instrumentId: nextLeg!.id,
    event: { type: 'buy', asset: 'USD', timestamp: at(6500), quantity: '200', price: '0.5', fee: '0' },
  })
  expect(spend.statusCode, spend.body).toBe(200)
  expect(await read(at(6900))).toMatchObject({ cash: [{ balance: '4.8' }] })
  await database.insert(marketLifecycleEvidence).values({ marketId: market!.id, revision: 'paper-invalidated',
    retrievedAt: new Date(at(7000)), lifecycle: 'resolved', conflict: true,
    resolution: { knownAt: at(7000), winningInstrument: no!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } })
  const disputed = await read(at(8000))
  expect(disputed.discrepancies).toEqual(expect.arrayContaining([expect.objectContaining({ reason: 'paper_posted_resolution_requires_review' })]))
  expect(disputed.holdings).toEqual(expect.arrayContaining([expect.objectContaining({ instrument: nextLeg!.id, quantity: '200' })]))
  expect(disputed.ledger).toEqual(expect.arrayContaining([expect.objectContaining({ cashDelta: '8' })]))
  expect((await postSettlement()).json().posted).toBe(0)
  expect(await read(at(6000))).toMatchObject({ cash: [{ balance: '104.8' }] })
  const reviews = root + '/accounting/paper-settlement-reviews'
  const queue = await get(reviews)
  expect(queue.statusCode, queue.body).toBe(200)
  const pending = queue.json().pending[0]
  expect(pending).toMatchObject({ instrument: yes!.id, conflictRevision: 'paper-invalidated' })
  const reviewRequest = { settlementId: pending.settlementId, conflictRevision: pending.conflictRevision,
    corroboratingRevision: 'paper-corroborated', note: 'Later verified result corroborates the original posting.' }
  expect((await post(reviews, reviewRequest)).statusCode).toBe(409)
  await database.insert(marketLifecycleEvidence).values({ marketId: market!.id, revision: 'paper-corroborated',
    retrievedAt: new Date(at(8500)), lifecycle: 'resolved', resolution: { knownAt: at(8500),
      winningInstrument: yes!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } })
  expect((await get(reviews)).json().pending).toEqual([expect.objectContaining({ corroboratingRevision: 'paper-corroborated' })])
  const upheld = await post(reviews, reviewRequest)
  expect(upheld.statusCode, upheld.body).toBe(200)
  expect((await post(reviews, reviewRequest)).json()).toEqual(upheld.json())
  expect((await get(reviews)).json()).toMatchObject({ pending: [], decisions: [expect.objectContaining(reviewRequest)] })
  expect(await read(upheld.json().recordedAt)).toMatchObject({ cash: [{ balance: '4.8' }] })
  const changedAt = new Date(Date.now() + 1)
  const correctedAt = new Date(+changedAt + 1)
  await database.insert(marketLifecycleEvidence).values([
    { marketId: market!.id, revision: 'paper-differing-result', lifecycle: 'resolved', conflict: true, retrievedAt: changedAt,
      resolution: { knownAt: changedAt.toISOString(), winningInstrument: no!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } },
    { marketId: market!.id, revision: 'paper-corrected-proof', lifecycle: 'resolved', retrievedAt: correctedAt,
      resolution: { knownAt: correctedAt.toISOString(), winningInstrument: no!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } },
  ])
  await new Promise((resolve) => setTimeout(resolve, 10))
  const reopened = await get(reviews)
  expect(reopened.json().pending).toEqual([expect.objectContaining({ conflictRevision: 'paper-differing-result' })])
  const correction = { ...reviewRequest, operation: 'correct', conflictRevision: 'paper-differing-result', corroboratingRevision: 'paper-corrected-proof' }
  const blocked = await post(reviews, { ...correction, preview: true })
  expect(blocked.json(), blocked.body).toMatchObject({ projectedCash: '-3.2', eligible: false, adjustment: '-8', fundingShortfall: '3.2' })
  const funded = { ...correction, virtualFunding: '4' }
  const quoted = await post(reviews, { ...funded, preview: true })
  expect(quoted.json()).toMatchObject({ eligible: true, adjustment: '-8', virtualFunding: '4', projectedCash: '0.8', projectedRealized: '-3.2' })
  const confirmedCorrection = await post(reviews, { ...funded, revision: quoted.json().revision })
  expect(confirmedCorrection.statusCode, confirmedCorrection.body).toBe(200)
  expect((await post(reviews, { ...funded, revision: quoted.json().revision })).json()).toEqual(confirmedCorrection.json())
  const correctedState = await read(confirmedCorrection.json().recordedAt)
  expect(correctedState).toMatchObject({ cash: [{ balance: '0.8', netContributions: '4', realized: '-3.2' }],
    holdings: expect.arrayContaining([expect.objectContaining({ instrument: nextLeg!.id, quantity: '200' })]),
    ledger: expect.arrayContaining([expect.objectContaining({ cashDelta: '-8', realized: '-8' })]) })
  const correctedResearch = await get(root + '/analytics/resolved-positions?' + new URLSearchParams({
    from: at(0), asOf: confirmedCorrection.json().recordedAt, asset: 'USD',
  }))
  expect(correctedResearch.json()).toMatchObject({ eligibleCount: 0, items: [{
    selectedOutcomeOccurred: null, reviewedFinancialPosting: { originalPayout: '8', adjustment: '-8', adjustedPayout: '0' },
  }] })
  const secondConflictAt = new Date(Date.now() + 1)
  const reinstatementAt = new Date(+secondConflictAt + 1)
  await database.insert(marketLifecycleEvidence).values([
    { marketId: market!.id, revision: 'paper-reinstatement-conflict', lifecycle: 'resolved', conflict: true, retrievedAt: secondConflictAt,
      resolution: { knownAt: secondConflictAt.toISOString(), winningInstrument: yes!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } },
    { marketId: market!.id, revision: 'paper-reinstatement-proof', lifecycle: 'resolved', retrievedAt: reinstatementAt,
      resolution: { knownAt: reinstatementAt.toISOString(), winningInstrument: yes!.externalId, unitPayout: '1', source: 'kalshi_trade_api' } },
  ])
  await new Promise((resolve) => setTimeout(resolve, 10))
  const reinstatement = { ...reviewRequest, operation: 'correct', conflictRevision: 'paper-reinstatement-conflict',
    corroboratingRevision: 'paper-reinstatement-proof' }
  const reinstatementPreview = await post(reviews, { ...reinstatement, preview: true })
  expect(reinstatementPreview.json()).toMatchObject({ eligible: true, adjustment: '8', projectedCash: '8.8', projectedRealized: '4.8' })
  const reinstated = await post(reviews, { ...reinstatement, revision: reinstatementPreview.json().revision })
  expect(reinstated.statusCode, reinstated.body).toBe(200)
  expect(await read(confirmedCorrection.json().recordedAt)).toMatchObject({ cash: [{ balance: '0.8' }] })
  expect(await read(reinstated.json().recordedAt)).toMatchObject({ cash: [{ balance: '8.8', netContributions: '4', realized: '4.8' }],
    holdings: expect.arrayContaining([expect.objectContaining({ instrument: nextLeg!.id, quantity: '200' })]) })
  const restoredResearch = await get(root + '/analytics/resolved-positions?' + new URLSearchParams({
    from: at(0), asOf: reinstated.json().recordedAt, asset: 'USD',
  }))
  expect(restoredResearch.json()).toMatchObject({ items: [{
    reviewedFinancialPosting: { originalPayout: '8', adjustment: '0', adjustedPayout: '8' },
  }] })


  expect((await read(at(8000))).discrepancies).toEqual(expect.arrayContaining([
    expect.objectContaining({ reason: 'paper_posted_resolution_requires_review' }),
  ]))


})

it('keeps reviewed event relationships revisioned and interprets supersession at the selected cutoff', async () => {
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const [left, right] = await database.insert(events).values([
    { providerCode: 'kalshi', externalId: 'FIXTURE-REL-LEFT', name: 'First provider event' },
    { providerCode: 'polymarket', externalId: 'FIXTURE-REL-RIGHT', name: 'Second provider event' },
  ]).returning()
  const pair = { eventAId: left!.id, eventBId: right!.id }
  const path = '/v1/event-relationships/revisions'
  const post = (expectedRevision: number, review: string) => app.inject({ method: 'POST', url: path, headers, payload: {
    ...pair, expectedRevision, review, relationshipClass: 'equivalent', evidence: 'Fixture independently reviewed evidence',
  } })
  const proposal = await post(0, 'unverified')
  expect(proposal.statusCode, proposal.body).toBe(201)
  expect((await post(0, 'confirmed')).statusCode).toBe(409)
  const confirmed = await post(1, 'confirmed')
  expect(confirmed.json()).toMatchObject({ revision: 2, supersedes: 1 })
  const detail = () => app.inject({ method: 'GET', url: '/v1/market-events/' + left!.id, headers })
  expect((await detail()).json().relationships).toMatchObject([{ revision: 2, review: 'confirmed' }])
  const rejected = await post(2, 'rejected')
  expect(rejected.json()).toMatchObject({ revision: 3, supersedes: 2 })
  expect((await detail()).json().relationships).toEqual([])
  const history = await app.inject({ method: 'GET', url: path + '?' + new URLSearchParams(pair), headers })
  expect(history.json().items.map((item: { revision: number }) => item.revision)).toEqual([3, 2, 1])
  const { readEventRelationships } = await import('../src/tracking/event-relationships.js')
  expect(await readEventRelationships(database, [left!.id, right!.id], new Date(confirmed.json().recordedAt), true, 5))
    .toMatchObject([{ revision: 2, relationshipClass: 'equivalent', review: 'confirmed' }])
})

it('persists a delayed Paper entitlement and credits its redemption once due', async () => {
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload })
  const now = Date.now()
  const when = (offset: number) => new Date(now + offset).toISOString()
  const paper = await post('/v1/portfolios/paper', { name: 'Delayed Paper credit', inception: when(-10000),
    clientId: '00000000-0000-4000-8000-000000003801', settlementDelaySeconds: 5,
    funding: [{ venue: 'kalshi', asset: 'USD', cash: '100' }] })
  expect(paper.statusCode, paper.body).toBe(201)
  const root = '/v1/portfolios/' + paper.json().id
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'KX-DELAY-E', name: 'Delayed fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id,
    externalId: 'KX-DELAY', title: 'Delayed fixture', settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
  const [yes] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'KX-DELAY:yes',
    outcomeName: 'YES', outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
  expect((await post(root + '/accounting/manual-records', { accountId: paper.json().funding[0].id, instrumentId: yes!.id,
    clientId: '00000000-0000-4000-8000-000000003802', event: { asset: 'USD', type: 'buy', quantity: '10',
      price: '0.5', fee: '0', timestamp: when(-5000) } })).statusCode).toBe(200)
  const [no] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'KX-DELAY:no',
    outcomeName: 'NO', outcomeType: 'no', settlementAssetCode: 'USD' }).returning()
  const proof = new Date().toISOString()
  await database.insert(marketLifecycleEvidence).values({ marketId: market!.id, revision: 'fixture-delayed-credit',
    lifecycle: 'resolved', retrievedAt: new Date(proof), resolution: { winningInstrument: yes!.externalId,
      knownAt: proof, unitPayout: '1', source: 'kalshi_trade_api' } })
  const persist = () => post(root + '/accounting/paper-settlements', {})
  const read = async (asOf: string) => (await app.inject({ url: root + '/accounting?view=detail&asOf=' + asOf, headers })).json()
  expect((await persist()).json()).toEqual({ posted: 1 })
  expect((await persist()).json()).toEqual({ posted: 0 })
  expect(await read(proof)).toMatchObject({ cash: [{ balance: '95' }], holdings: [{ pending: '10' }] })
  const conflictAt = new Date()
  const correctedAt = new Date(conflictAt.getTime() + 1)
  const alternate = (at: Date) => ({ knownAt: at.toISOString(), winningInstrument: no!.externalId,
    unitPayout: '1', source: 'kalshi_trade_api' })
  await database.insert(marketLifecycleEvidence).values([
    { marketId: market!.id, revision: 'delayed-dispute', lifecycle: 'resolved', retrievedAt: conflictAt, conflict: true, resolution: alternate(conflictAt) },
    { marketId: market!.id, revision: 'delayed-corrected', lifecycle: 'resolved', retrievedAt: correctedAt, resolution: alternate(correctedAt) },
  ])
  const reviews = root + '/accounting/paper-settlement-reviews'
  const queue = (await app.inject({ url: reviews, headers })).json()
  const correction = { settlementId: queue.pending[0].settlementId, conflictRevision: 'delayed-dispute',
    corroboratingRevision: 'delayed-corrected', note: 'Verified correction before virtual credit.', operation: 'correct' }
  const quote = await post(reviews, { ...correction, preview: true })
  expect(quote.json(), quote.body).toMatchObject({ eligible: true, adjustment: '-10', pendingAdjustment: '-10', projectedCash: '95', projectedRealized: '-5' })
  const confirm = () => post(reviews, { ...correction, revision: quote.json().revision })
  const decision = await confirm()
  expect(decision.statusCode, decision.body).toBe(200)
  expect((await confirm()).json()).toEqual(decision.json())
  expect(await read(decision.json().recordedAt)).toMatchObject({ cash: [{ balance: '95', realized: '-5' }],
    holdings: [{ pending: '0', pendingQuantity: '10' }] })
  const due = new Date(Date.parse(proof) + 5000).toISOString()
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, Date.parse(due) - Date.now()) + 15))
  expect((await persist()).json()).toEqual({ posted: 1 })
  expect((await persist()).json()).toEqual({ posted: 0 })
  expect(await read(due)).toMatchObject({ cash: [{ balance: '95', realized: '-5' }], holdings: [{ pending: '0', pendingQuantity: '0' }] })
  expect(await read(proof)).toMatchObject({ cash: [{ balance: '95' }], holdings: [{ pending: '10' }] })
}, 15000)

it('tracks a Jupiter book retrieved after market metadata and sanitizes acquisition failures', async () => {
  const [event] = await database.insert(events).values({ providerCode: 'jupiter', externalId: 'POLY-E-WORKER', name: 'Jupiter worker fixture' }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'jupiter', eventId: event!.id,
    externalId: 'POLY-WORKER', title: 'Jupiter worker fixture', settlementAssetCode: 'JUPUSD', lifecycle: 'open' }).returning()
  const [leg] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'POLY-WORKER:yes',
    outcomeName: 'YES', outcomeType: 'yes', settlementAssetCode: 'JUPUSD' }).returning()
  const metadataAt = new Date(Date.now() - 3000)
  const bookAt = new Date(metadataAt.getTime() + 1000)
  const laterBookAt = new Date(bookAt.getTime() + 1000)
  await database.insert(sharedMarketObservations).values([bookAt, laterBookAt].map((at) => ({
    instrumentId: leg!.id, asset: 'JUPUSD', method: 'book_midpoint', source: 'jupiter_orderbook', price: '0.5',
    effectiveAt: at, retrievedAt: at, revision: 'jupiter-worker-book-' + at.getTime(),
  })))
  const { reconcileHoldingDemand } = await import('../src/tracking/demand.js')
  await reconcileHoldingDemand(database, PORTFOLIO_ID, async () => ({ instrumentIds: [leg!.id], demo: null, complete: true }))
  const refresh = vi.fn().mockResolvedValueOnce({ status: 'identified', marketId: market!.id,
    metadata: { lifecycle: 'open', retrievedAt: metadataAt, acquisitionProvider: 'jupiter', observationSource: 'jupiter_orderbook' },
    quoteAvailability: 'observed', quoteRetrievedThrough: bookAt }).mockRejectedValueOnce(new Error('unreviewed provider payload'))
  const onMarketFailure = vi.fn()
  const options = { outcomes: { providers: ['jupiter' as const], refresh }, accountIds: [], marketIntervalMs: 60_000,
    accountIntervalMs: 300_000, ingestion: { syncProviderAccount: vi.fn() }, onMarketFailure }
  const signal = new AbortController().signal
  expect(await new TrackingWorker(database, options).market(signal)).toBe(true)
  const [job] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
  expect(job).toMatchObject({ metadataAt, quoteAt: bookAt, quoteStatus: 'observed', failures: 0 })
  expect(await new TrackingWorker(database, options).market(signal, job!.nextAttemptAt)).toBe(true)
  expect(onMarketFailure).toHaveBeenCalledExactlyOnceWith({ provider: 'jupiter', marketId: market!.id, reason: 'acquisition_failed', consecutiveFailures: 1 })
  const [failed] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
  expect(failed).toMatchObject({ quoteAt: bookAt, failures: 1, leaseToken: null })
  const stopping = new AbortController()
  refresh.mockImplementationOnce(async () => { stopping.abort(); throw new Error('interrupted') })
  expect(await new TrackingWorker(database, options).market(stopping.signal, failed!.nextAttemptAt)).toBe(true)
  const [released] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
  expect(released).toMatchObject({ failures: 1, leaseToken: null, leaseUntil: null, nextAttemptAt: failed!.nextAttemptAt })
  expect(onMarketFailure).toHaveBeenCalledTimes(1)
})

it('serves the built SPA without swallowing API errors and keeps hosted owners isolated', async () => {
  const { SignJWT, generateKeyPair, exportSPKI } = await import('jose')
  const directory = await mkdtemp(join(tmpdir(), 'scevia-hosted-'))
  try {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true })
    const keyFile = join(directory, 'auth.pem')
    await writeFile(keyFile, await exportSPKI(publicKey))
    const webDistPath = await mkdtemp(join(directory, 'dist-'))
    await writeFile(join(webDistPath, 'index.html'), '<main>Compiled Scevia</main>')
    await writeFile(join(webDistPath, 'chunk.js'), 'export {}')
    await writeFile(join(webDistPath, '.env'), 'PRIVATE=fixture')
    const issuer = 'https://identity.scevia.invalid', audience = 'scevia-api'
    const [owner] = await database.insert(users).values({ authSubject: JSON.stringify([issuer, 'alice']) }).returning()
    await database.insert(portfolios).values({ ownerId: owner!.id, name: 'Alice hosted workspace' })
    const app = await buildApp({ database, config: { ...testConfig(), nodeEnv: 'production', authMode: 'external',
      deploymentProfile: 'hosted_demo', externalAuth: { issuer, audience, publicKeyFile: keyFile }, webDistPath } })
    openApps.push(app)
    const get = (url: string, authorization?: string) => app.inject({ url, headers: { accept: 'text/html',
      ...(authorization ? { authorization } : {}) } })
    const sign = (subject: string, target = audience) => new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer)
      .setAudience(target).setSubject(subject).setIssuedAt().setExpirationTime('10 minutes').sign(privateKey)
    expect((await get('/scenario-lab/replay')).body).toContain('Compiled Scevia')
    expect((await get('/chunk.js')).body).toContain('export {}')
    for (const path of ['/v1/unknown', '/api/unknown', '/missing.js', '/.env', '/docs/unknown']) {
      const response = await get(path)
      expect(response.statusCode, path).toBe(404)
      expect(response.body).not.toContain('Compiled Scevia')
    }
    expect((await get('/v1/portfolios', 'Bearer ' + TOKEN)).statusCode).toBe(401)
    expect((await get('/v1/portfolios', 'Bearer ' + await sign('alice', 'another-service'))).statusCode).toBe(401)
    expect((await get('/v1/portfolios', 'Bearer ' + await sign('bob'))).statusCode).toBe(403)
    const authorized = await get('/v1/portfolios', 'Bearer ' + await sign('alice'))
    expect(authorized.statusCode, authorized.body).toBe(200)
    expect(authorized.json().items.map((item: { name: string }) => item.name)).toEqual(['Alice hosted workspace'])
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('serves an unauthenticated public demo read-only: reads and stateless computations, never persisting writes', async () => {
  const hosted = { NODE_ENV: 'production', DEPLOYMENT_PROFILE: 'hosted_demo', DATABASE_URL: 'postgresql://fixture@localhost/fixture',
    DB_SSL: 'true', HOST: '0.0.0.0', CORS_ORIGINS: 'https://scevia.example.test' }
  expect(() => loadConfig({ ...hosted, AUTH_MODE: 'public_demo' })).toThrow('PUBLIC_DEMO_PRINCIPAL_ID')
  expect(() => loadConfig({ ...hosted, DEPLOYMENT_PROFILE: 'production', AUTH_MODE: 'public_demo', PUBLIC_DEMO_PRINCIPAL_ID: OWNER_ID })).toThrow('hosted_demo')
  expect(() => loadConfig({ ...hosted, NODE_ENV: 'development', DEPLOYMENT_PROFILE: 'local', AUTH_MODE: 'public_demo', PUBLIC_DEMO_PRINCIPAL_ID: OWNER_ID,
    DEV_AUTH_TOKEN: TOKEN, HOST: '127.0.0.1' })).toThrow('Hosted deployment requires production runtime')
  expect(loadConfig({ ...hosted, AUTH_MODE: 'public_demo', PUBLIC_DEMO_PRINCIPAL_ID: OWNER_ID })).toMatchObject({ authMode: 'public_demo', publicDemoPrincipalId: OWNER_ID })
  const app = await buildApp({ database, config: { ...testConfig(), nodeEnv: 'production', authMode: 'public_demo', deploymentProfile: 'hosted_demo',
    publicDemoPrincipalId: OWNER_ID, devAuthToken: undefined } })
  openApps.push(app)
  const listed = await app.inject({ url: '/v1/portfolios' })
  expect(listed.statusCode, listed.body).toBe(200)
  // A held market resolving within a week yields a notification without any visitor write.
  const { automaticMarketWatches, operationalNotifications } = await import('../src/db/schema.js')
  const [soonEvent] = await database.insert(events).values({ providerCode: 'kalshi', externalId: 'KX-SOON-E', name: 'Soon', resolvesAt: new Date(Date.now() + 86_400_000) }).returning()
  const [soon] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: soonEvent!.id, externalId: 'KX-SOON', title: 'Soon',
    lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
  await database.insert(marketTracking).values({ marketId: soon!.id })
  await database.insert(automaticMarketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: soon!.id })
  const storedBefore = (await database.select().from(operationalNotifications)).length
  const inbox = await app.inject('/v1/notifications')
  expect(inbox.statusCode, inbox.body).toBe(200)
  const hint = inbox.json().items.find((row: { kind: string; marketId: string }) => row.kind === 'upcoming_resolution_schedule_hint' && row.marketId === soon!.id)
  expect(hint).toMatchObject({ portfolioId: PORTFOLIO_ID, readAt: null, id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/) })
  // The derived identifier is stable across requests, and nothing was persisted.
  expect((await app.inject('/v1/notifications')).json().items.find((row: { id: string }) => row.id === hint.id)).toBeDefined()
  expect((await database.select().from(operationalNotifications)).length).toBe(storedBefore)
  // A request-time valuation can be pinned to an earlier instant within a day, never to the future or further back.
  const valuationUrl = `/v1/portfolios/${PORTFOLIO_ID}/tracking/valuation?`
  const pinnedAt = new Date(Date.now() - 60_000).toISOString()
  const pinnedValuation = await app.inject({ url: valuationUrl + new URLSearchParams({ asOf: pinnedAt }) })
  expect(pinnedValuation.statusCode, pinnedValuation.body).toBe(200)
  expect(pinnedValuation.json().asOf).toBe(pinnedAt)
  for (const asOf of [new Date(Date.now() + 60_000).toISOString(), new Date(Date.now() - 2 * 86_400_000).toISOString()]) {
    expect((await app.inject({ url: valuationUrl + new URLSearchParams({ asOf }) })).statusCode).toBe(422)
  }
  for (const [method, url, body] of [['POST', '/v1/portfolios', { name: 'Visitor' }], ['PUT', '/v1/preferences/reporting', { currency: 'EUR' }],
    ['POST', `/v1/portfolios/${PORTFOLIO_ID}/scenarios`, {}], ['POST', '/v1/demo/refresh', {}], ['POST', '/v1/demo', {}], ['POST', '/v1/sample', {}],
    ['POST', '/v1/simulations', {}], ['POST', `/v1/simulations/${PORTFOLIO_ID}/replays`, {}], ['POST', '/v1/notifications/read-all', {}],
    // Reference-history acquisition persists observations on a cache miss, so it stays behind the read-only gate.
    ['POST', '/v1/market-references/history', { instrumentId: crypto.randomUUID(), from: '2026-11-01T00:00:00Z', through: '2026-11-02T00:00:00Z' }]] as const) {
    const refused = await app.inject({ method, url, payload: body })
    expect(refused.statusCode, url).toBe(403)
    expect(refused.json().error.code).toBe('read_only_demo')
  }
  // The stored, read-only episode reference history is a GET: it reaches its own validation (no acquisition, no writes).
  const storedHistory = await app.inject({ url: `/v1/portfolios/${PORTFOLIO_ID}/analytics/episode-reference-history?episode=${'f'.repeat(32)}&asOf=2026-11-25T06:00:00Z` })
  expect(storedHistory.statusCode, storedHistory.body).not.toBe(403)
  // A stateless computation reaches its own validation instead of the read-only gate.
  const preview = await app.inject({ method: 'POST', url: `/v1/portfolios/${PORTFOLIO_ID}/scenarios/baseline`, payload: {} })
  const replay = await app.inject({ method: 'POST', url: `/v1/simulations/${PORTFOLIO_ID}/replays/evaluate`, payload: {} })
  expect(replay.statusCode).toBe(404) // Existing portfolio is not an independent simulation collection.
  expect(preview.statusCode).not.toBe(403)
  // Reopening a saved scenario as a draft pins its frozen baseline in memory only: allowed, while saving it back isn't.
  const draft = await app.inject({ method: 'POST', url: `/v1/portfolios/${PORTFOLIO_ID}/scenarios/denomination-scenarios/${crypto.randomUUID()}/draft`, payload: {} })
  expect(draft.statusCode).toBe(404)
  const update = await app.inject({ method: 'PATCH', url: `/v1/portfolios/${PORTFOLIO_ID}/scenarios/denomination-scenarios/${crypto.randomUUID()}`, payload: { revision: 1 } })
  expect(update.statusCode).toBe(403)
  // Independent scenarios: the demo owner's collection is pre-provisioned (it can't be created at request time). Visitors
  // can preview and evaluate from scratch in it, but nothing is saved.
  const { ensureSimulationCollection } = await import('../src/http/simulations.js')
  const collection = (await ensureSimulationCollection(database, OWNER_ID))!
  expect(await ensureSimulationCollection(database, OWNER_ID)).toBe(collection)
  expect((await app.inject({ url: '/v1/simulations' })).json()).toEqual({ collection: { id: collection } })
  const scratch = await app.inject({ method: 'POST', url: `/v1/simulations/${collection}/scenarios/baseline`, payload: { mode: 'scratch', asset: 'USD', asOf: new Date().toISOString(),
    buckets: [{ id: 'v', venue: 'kalshi', account: 'virtual-v', cash: '1000' }], catalog: [] } })
  expect(scratch.statusCode, scratch.body).toBe(200)
  const token = scratch.json().baselineToken
  const evaluated = await app.inject({ method: 'POST', url: `/v1/simulations/${collection}/scenarios/evaluate-denominations`, payload: { components: [{ baselineToken: token,
    input: { operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] } }] } })
  expect(evaluated.statusCode, evaluated.body).toBe(200)
  const saved = await app.inject({ method: 'POST', url: `/v1/simulations/${collection}/scenarios/denomination-scenarios`, payload: { name: 'Visitor', previewDigest: evaluated.json().previewDigest,
    components: [{ baselineToken: token, input: { operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] } }] } })
  expect(saved.statusCode).toBe(403)
})

it('runs explicitly authorized hosted public acquisition and tracking without enabling account acquisition', async () => {
  const { fxReferences, marketWatches } = await import('../src/db/schema.js')
  const directory = await mkdtemp(join(tmpdir(), 'scevia-hosted-acquisition-'))
  const keyPath = join(directory, 'issuer.pub')
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  await writeFile(keyPath, publicKey.export({ format: 'pem', type: 'spki' }))
  const base = { NODE_ENV: 'production', DEPLOYMENT_PROFILE: 'production', AUTH_MODE: 'external',
    DATABASE_URL: 'postgresql://fixture@localhost/fixture', DB_SSL: 'true', HOST: '0.0.0.0',
    EXTERNAL_AUTH_ISSUER: 'https://identity.example.test', EXTERNAL_AUTH_AUDIENCE: 'scevia-api',
    EXTERNAL_AUTH_PUBLIC_KEY_FILE: keyPath, CORS_ORIGINS: 'https://scevia.example.test',
    KALSHI_ENVIRONMENT: 'production', KALSHI_PUBLIC_DATA_AUTHORIZED: 'YES', KALSHI_ACCOUNT_DATA_AUTHORIZED: 'YES',
    CONTINUOUS_TRACKING_ENABLED: 'YES', JUPITER_API_KEY: 'fixture-key' }
  expect(loadConfig(base)).toMatchObject({ kalshi: { publicAuthorized: false, accountAuthorized: false }, ecbReferenceAuthorized: false })
  expect(loadConfig(base).tracking).toBeUndefined()
  expect(loadConfig({ ...base, HOSTED_JUPITER_POLYMARKET_AUTHORIZED: 'YES' }).jupiterPredictionKey).toBeUndefined()
  expect(loadConfig({ ...base, HOSTED_JUPITER_POLYMARKET_AUTHORIZED: 'YES', HOSTED_JUPITER_KALSHI_AUTHORIZED: 'YES' }).jupiterPredictionKey).toBe('fixture-key')
  const config = loadConfig({ ...base, HOSTED_KALSHI_MARKET_DATA_AUTHORIZED: 'YES',
    HOSTED_MARKET_TRACKING_AUTHORIZED: 'YES', HOSTED_ECB_FX_AUTHORIZED: 'YES', MARKET_TRACKING_RETENTION_DAYS: '30' })
  expect(config).toMatchObject({ kalshi: { publicAuthorized: true, accountAuthorized: false }, tracking: { accountIds: [] } })
  const fixture = { ticker: 'KX-HOSTED', event_ticker: 'KX-HOSTED-E', title: 'Hosted fixture',
    market_type: 'binary', status: 'active', yes_bid_dollars: '0.46', yes_ask_dollars: '0.54', notional_value_dollars: '1' }
  const transport = vi.fn(async (url: URL, request: RequestInit) => {
    expect(request.method).toBe('GET')
    expect(new Headers(request.headers).has('KALSHI-ACCESS-KEY')).toBe(false)
    const path = url.pathname.replace('/trade-api/v2', '')
    if (path === '/markets') return Response.json({ cursor: '', markets: [fixture] })
    if (path === '/markets/KX-HOSTED') return Response.json({ market: fixture })
    throw new Error('unexpected hosted provider request')
  })
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: fixture.event_ticker, name: fixture.title }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: fixture.ticker,
    title: fixture.title, lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
  await database.insert(instruments).values(['yes', 'no'].map((side) => ({
    marketId: market!.id, externalId: fixture.ticker + ':' + side, outcomeName: side, outcomeType: side, settlementAssetCode: 'USD',
  })))
  await database.insert(marketTracking).values({ marketId: market!.id })
  await database.insert(marketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: market!.id })
  const date = new Date().toISOString().slice(0, 10)
  const fxTransport = vi.fn(async (uri: URL | string | Request) => {
    expect(String(uri)).toContain('ecb.europa.eu')
    return new Response('<Cube time="' + date + '"><Cube currency="USD" rate="1.25"/></Cube>')
  })
  const hostedDb = createDatabase({ url: process.env.TEST_DATABASE_URL!, ssl: false }, 1)
  vi.stubGlobal('fetch', fxTransport)
  try {
    const app = await buildApp({ database: hostedDb.database, config, kalshiTransport: transport })
    openApps.push(app)
    try {
      await app.listen({ host: '127.0.0.1', port: 0 })
      const listing = await app.inject('/v1/market-catalog/kalshi')
      expect(listing.json()).toMatchObject({ items: [{ marketTicker: fixture.ticker }] })
      await vi.waitFor(async () => {
        const [job] = await hostedDb.database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
        expect(job?.lastSuccessAt).toBeInstanceOf(Date)
        const rates = await hostedDb.database.select().from(fxReferences).where(eq(fxReferences.source, 'ecb_euro_reference'))
        expect(fxTransport).toHaveBeenCalled()
        expect(rates.map((rate) => rate.quote)).toContain('USD')
      }, { timeout: 3000 })
      expect(transport.mock.calls.some(([url]) => url.pathname.endsWith('/markets/KX-HOSTED'))).toBe(true)
      expect((await app.inject('/v1/portfolios')).statusCode).toBe(401)
    } finally { await app.close(); openApps.splice(openApps.indexOf(app), 1) }
  } finally {
    vi.unstubAllGlobals()
    await hostedDb.pool.end()
    await rm(directory, { recursive: true, force: true })
  }
})

it('classifies exact event subjects without treating venue or company location as geography', async () => {
  const { classifyMarket } = await import('../src/tracking/classification.js')
  const cutoff = '2026-12-08T00:00:00Z'
  const classify = (venue: string, id: string, category: string, subject: string) =>
    classifyMarket(venue, id, category, null, cutoff, undefined, false, subject)
  expect(classify('polymarket', '1', 'Crypto', 'Will Bitcoin dip to $40,000 by December 31, 2026?')).toMatchObject({
    region: { value: 'Global', provenance: 'provider_crypto_benchmark_subject' }, underlying: 'bitcoin',
    contractType: null, subcategory: 'crypto_price', resolutionHorizon: 'unknown',
  })
  expect(classify('polymarket', '2', 'Economics', 'Will the Bank of Japan raise interest rates on Friday?')).toMatchObject({
    region: { value: 'Asia' }, subcategory: 'monetary_policy',
  })
  expect(classify('kalshi', 'KXBTCVSGOLD-26', 'Economics', 'Will Bitcoin outperform gold in 2026?')).toMatchObject({
    region: { value: 'Global' }, contractType: 'relative_performance',
  })
  expect(classify('kalshi', 'OAIAGI', 'Technology', 'Will OpenAI announce the creation of AGI?')).toMatchObject({
    region: { value: 'Unclassified' }, subcategory: 'artificial_intelligence',
  })
  expect(classify('hyperliquid', '123', 'Crypto', 'Will Bitcoin be discussed in Japan?')).toMatchObject({
    region: { value: 'Unclassified' }, underlying: null,
  })
})

it('groups eligible sports subjects for Composition without changing financial mappings', async () => {
  const { compositionUnderlying } = await import('../src/tracking/classification.js')
  expect(compositionUnderlying('none', 'kalshi', 'KXNBA-27', 'Sports', 'Pro Basketball Finals', null)).toBe('subject_nba')
  expect(compositionUnderlying(null, 'jupiter', 'POLY-123', 'Sports', 'NBA: 2027 Champion', null)).toBe('subject_nba')
  expect(compositionUnderlying(null, 'polymarket', '123', 'Sports', 'Super Bowl winner', null)).toBe('subject_nfl')
  expect(compositionUnderlying(null, 'polymarket', '123', 'Politics', 'NFL mention', null)).toBeNull()
  expect(compositionUnderlying('bitcoin', 'kalshi', 'KXNBA-27', 'Sports', 'NBA: 2027 Champion', null)).toBe('bitcoin')
  expect(compositionUnderlying('none', 'polymarket', '123', 'Sports', 'Who will win?', null)).toBeNull()
  expect(compositionUnderlying(null, 'polymarket', '123', 'Sports', 'Formula 1 winner', null)).toBe('subject_formula_1')
  expect(compositionUnderlying(null, 'polymarket', '123', 'Technology', 'Will OpenAI launch a model?', null)).toBe('subject_openai')
  expect(compositionUnderlying('none', 'jupiter', 'POLY-123', 'Politics', 'Democratic Presidential Nominee 2028', 'party_nominations')).toBe('subject_us_presidential_nominations')
  expect(compositionUnderlying('none', 'jupiter', 'POLY-123', 'Politics', 'Presidential nominee', 'party_nominations')).toBeNull()
})

it('records reviewed event classifications and settlement constraints once, and classifies with them', async () => {
  const app = await buildApp({ database, config: { ...testConfig(), coingeckoUnderlyingKey: 'fixture-pro-key' } })
  openApps.push(app)
  const headers = { authorization: `Bearer ${TOKEN}` }
  const binary = async (provider: string, external: string) => {
    const [event] = await database.insert(events).values({ providerCode: provider, externalId: external + '-EV', name: external + ' event' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: provider, externalId: external, eventId: event!.id,
      title: external, settlementAssetCode: 'USD', lifecycle: 'open' }).returning()
    await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: external + ':' + side,
      outcomeName: side, outcomeType: side, settlementAssetCode: 'USD' })))
    return { event: event!.id, market: market!.id }
  }
  const a = await binary('kalshi', 'KXCLASS-A'), b = await binary('kalshi', 'KXCLASS-B')
  const put = (url: string, payload: object) => app.inject({ method: 'PUT', url, headers, payload })
  // Region must be a known region other than Unclassified, the subject a reviewed subcategory, the evidence real text.
  expect((await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'Unclassified', subcategory: null, evidence: 'Venue series rules' })).statusCode).toBe(422)
  expect((await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'North America', subcategory: 'astrology', evidence: 'Venue series rules' })).statusCode).toBe(422)
  const ok = await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'North America', subcategory: 'basketball', evidence: 'The NBA championship, per the venue rules.' })
  expect(ok.statusCode, ok.body).toBe(200)
  expect((await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'Europe', subcategory: 'basketball', evidence: 'A conflicting re-review' })).json())
    .toEqual({ error: { code: 'event_classification_conflict' } })
  expect((await app.inject({ method: 'GET', url: '/v1/reviewed-event-classifications?event=' + a.event, headers })).json().items).toHaveLength(1)
  const { reviewedEventsByMarket } = await import('../src/tracking/reviewed-classification.js')
  const { classifyMarket } = await import('../src/tracking/classification.js')
  const reviewed = (await reviewedEventsByMarket(database, [a.market, b.market], new Date())).get(a.market)!
  expect(reviewed).toEqual({ region: 'North America', subcategory: 'basketball', underlying: null })
  // A reviewed underlying fills in once; a different one later is a conflict, not an overwrite.
  expect((await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'North America', subcategory: 'basketball', underlying: 'none', evidence: 'Settles on a sporting outcome, per the venue rules.' })).statusCode).toBe(200)
  expect((await put('/v1/reviewed-event-classifications', { eventId: a.event, region: 'North America', subcategory: 'basketball', underlying: 'bitcoin', evidence: 'A conflicting underlying review' })).statusCode).toBe(409)
  expect((await reviewedEventsByMarket(database, [a.market], new Date())).get(a.market)).toEqual({ region: 'North America', subcategory: 'basketball', underlying: 'none' })
  expect(classifyMarket('kalshi', 'KXCLASS-A-EV', 'Sports', null, new Date().toISOString(), undefined, true, 'x', reviewed))
    .toMatchObject({ region: { value: 'North America', provenance: 'reviewed_event_classification' }, subcategory: 'basketball' })
  // An exact venue series rule still wins over a review.
  expect(classifyMarket('kalshi', 'KXFEDDECISION-27JAN', 'Economics', null, new Date().toISOString(), undefined, true, 'x', { region: 'Europe', subcategory: null }).region.value)
    .toBe('North America')
  // Settlement constraints need reviewed binary rules on both markets; symmetric kinds are stored once.
  const constraint = { leftMarketId: b.market, rightMarketId: a.market, kind: 'exclusive', evidence: 'At most one team wins the championship.' }
  expect((await put('/v1/reviewed-settlement-constraints', constraint)).json()).toEqual({ error: { code: 'reviewed_binary_rules_required' } })
  for (const m of [a, b]) expect((await put('/v1/reviewed-binary-rules', { marketId: m.market, evidence: 'Standard binary, YES pays one dollar.' })).statusCode).toBe(200)
  const stored = await put('/v1/reviewed-settlement-constraints', constraint)
  expect(stored.statusCode, stored.body).toBe(200)
  expect(stored.json()).toMatchObject({ leftMarketId: [a.market, b.market].sort()[0], kind: 'exclusive' })
  expect((await put('/v1/reviewed-settlement-constraints', { ...constraint, leftMarketId: a.market, rightMarketId: b.market })).statusCode).toBe(200)
  expect((await database.select().from(reviewedSettlementConstraints)).filter((row) => [a.market, b.market].includes(row.leftMarketId))).toHaveLength(1)
})

it('keeps annual returns, cache entries and cross-year realized weeks scoped to the selected venue', async () => {
  const app = await buildApp({ database, config: testConfig() })
  openApps.push(app)
  const [portfolio] = await database.insert(portfolios).values({ ownerId: OWNER_ID, name: 'Scoped calendar fixture' }).returning()
  for (const venue of ['kalshi', 'hyperliquid'] as const) {
    const [account] = await database.insert(providerAccounts).values({ portfolioId: portfolio!.id, providerCode: venue, externalAccountId: 'calendar-scope-fixture', label: venue, kind: 'file_import' }).returning()
    const [event] = await database.insert(events).values({ providerCode: venue, externalId: 'CALENDAR-SCOPE-E', name: 'Calendar scope fixture' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: venue, eventId: event!.id, externalId: 'CALENDAR-SCOPE-M', title: 'Calendar scope fixture', settlementAssetCode: 'USD' }).returning()
    const [instrument] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'CALENDAR-SCOPE-YES', outcomeName: 'Yes', outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
    const row = { venue, account: account!.id, asset: 'USD' }
    const orders = (day: string, exit: string) => [
      { ...row, id: day + '-open', type: 'buy', timestamp: day + 'T11:00:00.000Z', instrument: instrument!.id, quantity: '10', price: '0.4', declaredNotional: '4', fee: '0' },
      { ...row, id: day + '-close', type: 'sell', timestamp: day + 'T12:00:00.000Z', instrument: instrument!.id, quantity: '10', price: '0.' + exit, declaredNotional: exit, fee: '0' },
    ]
    await database.insert(financialImportBatches).values({ portfolioId: portfolio!.id, associatedAccountId: account!.id, contentHash: 'scope-' + venue, manual: true,
      observations: [
        { ...row, id: 'opening-cash', type: 'opening_cash', timestamp: '2024-12-20T00:00:00.000Z', amount: '100' },
        { ...row, id: 'opening-inventory', type: 'opening_inventory', timestamp: '2024-12-20T00:00:00.000Z' },
        { ...row, id: 'history', type: 'history_complete', timestamp: '2024-12-20T00:00:00.000Z', coveredThrough: '2026-02-01T00:00:00.000Z' },
        ...orders('2025-12-31', venue === 'kalshi' ? '6' : '5'),
        ...orders('2026-01-01', venue === 'kalshi' ? '7' : '3'),
        ...orders('2026-01-07', '4'),
      ], expiresAt: new Date(), confirmedAt: new Date() })
  }
  const headers = { authorization: `Bearer ${TOKEN}` }
  const read = (path: string, query: Record<string, string>) => app.inject({ method: 'GET', url: '/v1/portfolios/' + portfolio!.id + '/analytics/' + path + '?' + new URLSearchParams(query), headers })
  for (const [venue, expected] of [['', '0.015'], ['kalshi', '0.02'], ['hyperliquid', '0.01'], ['', '0.015']]) {
    const response = await read('reporting-performance', { currency: 'USD', from: '2025-01-01T00:00:00Z', asOf: '2025-12-31T23:59:59.999Z', ...(venue ? { venue, asset: 'USD' } : {}) })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().twr).toBe(expected)
  }
  const scope = { currency: 'USD', from: '2025-12-20T00:00:00Z', asOf: '2026-02-01T00:00:00Z', through: '2026-01-14T00:00:00Z' }
  const weeks = await read('realized-periods', { ...scope, group: 'week' })
  expect(weeks.statusCode, weeks.body).toBe(200)
  expect(weeks.json().items.map((item: { period: string; reporting: { netRealized: string } }) => [item.period, item.reporting.netRealized]))
    .toEqual([['2025-12-29', '5'], ['2026-01-05', '0']])
  for (const [day, result] of [['2025-12-31', '3'], ['2026-01-01', '2'], ['2026-01-07', '0']]) {
    const posting = await read('realized-day', { ...scope, day: day! })
    expect(posting.json().summary.reporting.netRealized).toBe(result)
  }
})

it('claims held markets by quote deadline before watchlists and keeps quote failures apart from request success', async () => {
  const { automaticMarketWatches, marketWatches } = await import('../src/db/schema.js')
  const make = async (ticker: string) => {
    const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: ticker + '-E', name: ticker }).returning()
    const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: ticker, title: ticker,
      lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
    await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: ticker + ':' + side,
      outcomeName: side, outcomeType: side, settlementAssetCode: 'USD' })))
    return market!
  }
  const watched = await make('KX-WATCH'), failing = await make('KX-FAILING'), qualified = await make('KX-QUALIFIED')
  const due = new Date(Date.now() - 60_000)
  // The watchlist market has been due longest; the held markets still go first.
  await database.insert(marketTracking).values([
    { marketId: watched.id, nextAttemptAt: new Date(due.getTime() - 600_000) },
    { marketId: failing.id, nextAttemptAt: due, lifecycle: 'open', quoteStatus: 'missing', quoteFailures: 2 },
    { marketId: qualified.id, nextAttemptAt: due, lifecycle: 'open', quoteStatus: 'observed', quoteFailures: 0 },
  ])
  await database.insert(marketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: watched.id })
  await database.insert(automaticMarketWatches).values([failing.id, qualified.id].map((marketId) => ({ portfolioId: PORTFOLIO_ID, marketId })))
  const order: string[] = []
  const now = () => new Date().toISOString()
  const lookup = vi.fn(async (ticker: string) => {
    order.push(ticker)
    const item = kalshiMarketChoice({ ticker, event_ticker: ticker + '-E', title: ticker, status: 'active', market_type: 'binary',
      notional_value_dollars: '1' }, now())
    // Only the qualified market returns a two-sided book; the others answer without a quote.
    return ticker === 'KX-QUALIFIED' ? { ...item, outcomes: item.outcomes.map((outcome) => ({ ...outcome,
      quote: { value: '0.5', retrievedAt: now(), observedAt: null, provenance: 'provider_book_midpoint' } })) } : item
  })
  const worker = new TrackingWorker(database, { kalshi: { lookup }, accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000,
    ingestion: { syncProviderAccount: vi.fn() } })
  const signal = new AbortController().signal
  while (await worker.market(signal)) { /* drain due jobs */ }
  expect(order).toEqual(['KX-QUALIFIED', 'KX-FAILING', 'KX-WATCH'])
  const rows = new Map((await database.select().from(marketTracking)).map((row) => [row.marketId, row]))
  const deadline = (id: string) => rows.get(id)!.nextAttemptAt.getTime() - rows.get(id)!.lastAttemptAt!.getTime()
  // A qualified quote is refreshed before its 360 s freshness window ends (not after the 300 s + jitter cadence).
  expect(rows.get(qualified.id)).toMatchObject({ failures: 0, quoteFailures: 0, quoteStatus: 'observed' })
  expect(deadline(qualified.id)).toBeLessThanOrEqual(240_000)
  // The request succeeded but produced no quote: request failures stay 0, quote failures accumulate with a cause.
  expect(rows.get(failing.id)).toMatchObject({ failures: 0, quoteFailures: 3, quoteReason: 'missing_orderbook' })
  expect(rows.get(failing.id)!.lastSuccessAt).toBeInstanceOf(Date)
  expect(deadline(failing.id)).toBeLessThanOrEqual(Math.floor(240_000 * 1.15))
  expect(rows.get(watched.id)).toMatchObject({ failures: 0, quoteFailures: 1, quoteReason: 'missing_orderbook' })
  // A provider failure is classified and retried by cause.
  lookup.mockRejectedValueOnce(new ProviderAdapterError('jupiter_rate_limited', true))
  await database.update(marketTracking).set({ nextAttemptAt: due }).where(eq(marketTracking.marketId, qualified.id))
  await worker.market(signal)
  const [limited] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, qualified.id))
  expect(limited).toMatchObject({ failures: 1, quoteReason: 'rate_limited', lastFailure: 'jupiter_rate_limited' })
  expect(limited!.nextAttemptAt.getTime() - limited!.lastFailureAt!.getTime()).toBeGreaterThanOrEqual(60_000)
})

it('lets the public demo acquire through a separate writer while every request stays read-only', async () => {
  const fixture = { ticker: 'KX-DEMO', event_ticker: 'KX-DEMO-E', title: 'Demo fixture', market_type: 'binary', status: 'active',
    yes_bid_dollars: '0.46', yes_ask_dollars: '0.54', notional_value_dollars: '1' }
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: fixture.event_ticker, name: fixture.title }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: fixture.ticker,
    title: fixture.title, lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
  await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: fixture.ticker + ':' + side,
    outcomeName: side, outcomeType: side, settlementAssetCode: 'USD' })))
  const { automaticMarketWatches } = await import('../src/db/schema.js')
  await database.insert(marketTracking).values({ marketId: market!.id })
  await database.insert(automaticMarketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: market!.id })
  const config = loadConfig({ NODE_ENV: 'production', DEPLOYMENT_PROFILE: 'hosted_demo', AUTH_MODE: 'public_demo', PUBLIC_DEMO_PRINCIPAL_ID: OWNER_ID,
    DATABASE_URL: 'postgresql://fixture@localhost/fixture', DB_SSL: 'true', HOST: '0.0.0.0', CORS_ORIGINS: 'https://scevia.example.test',
    KALSHI_ENVIRONMENT: 'production', HOSTED_KALSHI_MARKET_DATA_AUTHORIZED: 'YES', HOSTED_MARKET_TRACKING_AUTHORIZED: 'YES', MARKET_TRACKING_RETENTION_DAYS: '30' })
  const transport = vi.fn(async (url: URL, request: RequestInit) => {
    expect(request.method).toBe('GET')
    expect(new Headers(request.headers).has('KALSHI-ACCESS-KEY')).toBe(false)
    const path = url.pathname.replace('/trade-api/v2', '')
    if (path === '/markets/KX-DEMO') return Response.json({ market: fixture })
    if (path === '/markets/KX-DEMO/orderbook') return Response.json({ orderbook_fp: { yes_dollars: [['0.46', '10']], no_dollars: [['0.46', '10']] } })
    if (path === '/markets') return Response.json({ cursor: '', markets: [fixture] })
    throw new Error('unexpected provider request ' + path)
  })
  const reader = createDatabase({ url: process.env.TEST_DATABASE_URL!, ssl: false }, 1, true)
  const writer = createDatabase({ url: process.env.TEST_DATABASE_URL!, ssl: false }, 1)
  try {
    const app = await buildApp({ database: reader.database, acquisitionDatabase: writer.database, config: { ...config, operationsToken: OPERATOR }, kalshiTransport: transport })
    openApps.push(app)
    try {
      await app.listen({ host: '127.0.0.1', port: 0 })
      await vi.waitFor(async () => {
        const [job] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
        // The worker's claim, lease release and outcome were written through the acquisition pool.
        expect(job).toMatchObject({ failures: 0, leaseToken: null, lifecycle: 'open' })
        expect(job?.lastSuccessAt).toBeInstanceOf(Date)
      }, { timeout: 5000 })
      // Visitors still cannot write, and the request pool itself refuses writes.
      for (const [method, url, payload] of [['POST', '/v1/portfolios', { name: 'Visitor' }],
        ['POST', `/v1/portfolios/${PORTFOLIO_ID}/tracking/reconcile`, {}],
        ['POST', '/v1/market-references/history', { instrumentId: crypto.randomUUID(), from: '2026-11-01T00:00:00Z', through: '2026-11-02T00:00:00Z' }]] as const) {
        const refused = await app.inject({ method, url, payload })
        expect(refused.statusCode, url).toBe(403)
        expect(refused.json().error.code).toBe('read_only_demo')
      }
      // PGlite's socket server ignores startup options; PostgreSQL enforces the read-only session itself.
      if (process.env.TEST_DATABASE_MODE === 'postgres') {
        await expect(reader.pool.query('insert into scevia.users (auth_subject) values ($1)', ['visitor'])).rejects.toThrow(/read-only/)
      }
      // Operations health is served only with the operator token: never to visitors, never to a wrong token.
      expect((await app.inject('/opsz/tracking')).statusCode).toBe(404)
      expect((await app.inject({ url: '/opsz/tracking', headers: { authorization: 'Bearer ' + 'x'.repeat(40) } })).statusCode).toBe(404)
      const health = await app.inject({ url: '/opsz/tracking', headers: { authorization: 'Bearer ' + OPERATOR } })
      expect(health.statusCode, health.body).toBe(200)
      // Startup demand reconciliation removed the fixture's automatic watch (the portfolio holds nothing), so no market
      // is held; the health query itself succeeded through the acquisition pool.
      expect(health.json()).toMatchObject({ tracking: { running: true }, quotes: [] })
      // Readiness tells clients the worker keeps quotes current, so they don't sweep on a refresh. (PGlite's socket
      // server serves one connection, held by the running worker here, so the request pool is read on PostgreSQL.)
      if (process.env.TEST_DATABASE_MODE === 'postgres') {
        const readiness = await app.inject(`/v1/portfolios/${PORTFOLIO_ID}/tracking/readiness`)
        expect(readiness.statusCode, readiness.body).toBe(200)
        expect(readiness.json()).toMatchObject({ clock: 'request_time', tracker: { running: true } })
      }
    } finally { await app.close(); openApps.splice(openApps.indexOf(app), 1) }
    // Notifications for a held market resolving within a week are served on the read-only session (issue #30). A second
    // app without the tracker keeps the watch in place (demand reconciliation would remove it: nothing is held).
    if (process.env.TEST_DATABASE_MODE === 'postgres') {
      const { tracking: _tracking, ...quiet } = config
      const visitor = await buildApp({ database: reader.database, config: quiet })
      openApps.push(visitor)
      try {
        await database.update(events).set({ resolvesAt: new Date(Date.now() + 86_400_000) }).where(eq(events.id, event!.id))
        await database.insert(automaticMarketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: market!.id }).onConflictDoNothing()
        const inbox = await visitor.inject('/v1/notifications')
        expect(inbox.statusCode, inbox.body).toBe(200)
        expect(inbox.json().items).toContainEqual(expect.objectContaining({ kind: 'upcoming_resolution_schedule_hint', marketId: market!.id, readAt: null }))
      } finally { await visitor.close(); openApps.splice(openApps.indexOf(visitor), 1) }
    }
  } finally {
    await reader.pool.end()
    await writer.pool.end()
  }
})

it('keeps a held quote inside its freshness window across an accelerated 12-hour run with outage, rate limit and restart', async () => {
  const { automaticMarketWatches } = await import('../src/db/schema.js')
  const ticker = 'KX-SOAK'
  const [event] = await database.insert(events).values({ providerCode: 'kalshi', externalId: ticker + '-E', name: ticker }).returning()
  const [market] = await database.insert(markets).values({ providerCode: 'kalshi', eventId: event!.id, externalId: ticker, title: ticker,
    lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
  await database.insert(instruments).values(['yes', 'no'].map((side) => ({ marketId: market!.id, externalId: ticker + ':' + side,
    outcomeName: side, outcomeType: side, settlementAssetCode: 'USD' })))
  const start = Date.parse('2026-12-01T00:00:00.000Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  onTestFinished(() => { vi.useRealTimers() })
  await database.insert(marketTracking).values({ marketId: market!.id, nextAttemptAt: new Date(start) })
  await database.insert(automaticMarketWatches).values({ portfolioId: PORTFOLIO_ID, marketId: market!.id })
  const minute = 60_000
  // Failure schedule (minutes from start): a provider outage, then a rate-limited hour.
  const outage = [120, 180] as const, limited = [300, 330] as const
  const inside = (t: number, [a, b]: readonly [number, number]) => t >= a * minute && t < b * minute
  let calls = 0
  const lookup = vi.fn(async () => {
    calls += 1
    const elapsed = Date.now() - start
    if (inside(elapsed, outage)) throw new Error('fixture_provider_outage')
    if (inside(elapsed, limited)) throw new Error('provider_budget_exceeded')
    const at = new Date().toISOString()
    const item = kalshiMarketChoice({ ticker, event_ticker: ticker + '-E', title: ticker, status: 'active', market_type: 'binary', notional_value_dollars: '1' }, at)
    return { ...item, outcomes: item.outcomes.map((outcome) => ({ ...outcome, quote: { value: '0.5', retrievedAt: at, observedAt: null, provenance: 'provider_book_midpoint' } })) }
  })
  const options = { kalshi: { lookup }, accountIds: [], marketIntervalMs: 300_000, accountIntervalMs: 300_000, ingestion: { syncProviderAccount: vi.fn() } }
  let worker = new TrackingWorker(database, options)
  const signal = new AbortController().signal
  const step = 30_000, total = 12 * 60 * minute, restartAt = 480 * minute
  const freshness: Array<{ t: number; fresh: boolean }> = []
  for (let t = 0; t <= total; t += step) {
    vi.setSystemTime(start + t)
    if (t === restartAt) {
      // The process dies holding a lease; a new process starts with no in-memory state.
      await database.update(marketTracking).set({ leaseToken: crypto.randomUUID(), leaseUntil: new Date(start + t + 180_000), nextAttemptAt: new Date(start + t) })
      worker = new TrackingWorker(database, options)
    }
    for (let guard = 0; guard < 5 && await worker.market(signal, new Date(start + t)); guard += 1) { /* drain due work */ }
    const [row] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
    freshness.push({ t, fresh: Boolean(row?.quoteAt && start + t - row.quoteAt.getTime() <= 360_000) })
  }
  const disturbed = (t: number) => inside(t, [outage[0], outage[1] + 12]) || inside(t, [limited[0], limited[1] + 17])
    || (t >= restartAt && t < restartAt + 4 * minute)
  const normal = freshness.filter((row) => !disturbed(row.t))
  // Outside the injected failures (plus bounded recovery time) the held quote is always within its freshness window.
  expect(normal.filter((row) => row.fresh).length / normal.length).toBe(1)
  const recovery = (from: number) => (freshness.find((row) => row.t >= from && row.fresh)?.t ?? Infinity) - from
  expect(recovery(outage[1] * minute)).toBeLessThanOrEqual(11 * minute)
  expect(recovery(limited[1] * minute)).toBeLessThanOrEqual(16 * minute)
  expect(recovery(restartAt)).toBeLessThanOrEqual(4 * minute)
  // Polling stays at the deadline cadence (about every 4 minutes), not every tick: 12 hours is a few hundred requests.
  expect(calls).toBeLessThan(260)
  const [final] = await database.select().from(marketTracking).where(eq(marketTracking.marketId, market!.id))
  expect(final).toMatchObject({ failures: 0, quoteFailures: 0, quoteStatus: 'observed', leaseToken: null })
  if (process.env.TRACKING_BENCHMARK === 'YES') process.stdout.write(JSON.stringify({ harness: { calls,
    freshShare: freshness.filter((row) => row.fresh).length / freshness.length, outageRecoveryMs: recovery(outage[1] * minute),
    rateLimitRecoveryMs: recovery(limited[1] * minute), restartRecoveryMs: recovery(restartAt) } }) + '\n')
})
