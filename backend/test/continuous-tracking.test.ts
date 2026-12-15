import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pool } from 'pg'
import { eq } from 'drizzle-orm'
import { createDatabase, type Database } from '../src/db/client.js'
import { runMigrations } from '../src/db/migrate.js'
import { events, fxReferences, historyRecoveryJobs, instruments, marketLifecycleEvidence, marketTracking, markets, portfolios, sharedMarketObservations, users } from '../src/db/schema.js'
import { trackedDemoCapture } from '../src/tracking/demand.js'
import { sharedTrackingEvidence } from '../src/tracking/evidence.js'
import { assertSafeTestDatabaseUrl } from '../scripts/safety.js'
import { loadConfig } from '../src/config.js'
import { FxCollector, fxCadence, type FxSource } from '../src/fx/collector.js'
import { compactFxReferences, compactMarketObservations } from '../src/fx/retention.js'
import { loadFx, selectRate } from '../src/fx/reference.js'
import { analyzePerformance, MAX_ANALYTICS_DAYS } from '../src/analytics/performance.js'
import { failureCause, quoteDeadline, retryAfter } from '../src/tracking/worker.js'
import { detectFxGaps, detectHourlyGaps, detectMarketGaps, heldIntervals, RECOVERY_POLICY, reopenForCapabilities, requiredFxDays, runRecoveryJob, targetBusinessDay } from '../src/tracking/recovery.js'
import type { Evidence } from '../src/accounting/model.js'
import { currentReadiness, historyReadiness, marketReadiness, portfolioReadiness, summarizeReadiness, type HoldingReadinessInput } from '../src/tracking/readiness.js'

const day = 86_400_000
const at = (iso: string) => Date.parse(iso)

describe('continuous tracking configuration', () => {
  const local = { NODE_ENV: 'development', DEPLOYMENT_PROFILE: 'local', AUTH_MODE: 'development', HOST: '127.0.0.1',
    DATABASE_URL: 'postgresql://fixture@localhost/fixture', DEV_AUTH_TOKEN: 'a-local-test-token-with-more-than-thirty-two-bytes',
    COINGECKO_DEMO_API_KEY: 'fixture-coingecko' }
  it('authorizes the JUPUSD reference independently of PUSD', () => {
    const jupusd = loadConfig({ ...local, COINGECKO_JUPUSD_REFERENCE_AUTHORIZED: 'YES' })
    expect(jupusd.coingeckoJupUsdKey).toBe('fixture-coingecko')
    expect(jupusd.coingeckoPusdKey).toBeUndefined()
    const pusd = loadConfig({ ...local, COINGECKO_PUSD_REFERENCE_AUTHORIZED: 'YES' })
    expect(pusd.coingeckoPusdKey).toBe('fixture-coingecko')
    // Regression: the JUPUSD collector previously reused the PUSD authorization flag.
    expect(pusd.coingeckoJupUsdKey).toBeUndefined()
    expect(loadConfig(local).fxArchiveAuthorized).toBe(false)
    expect(loadConfig({ ...local, FX_ARCHIVE_AUTHORIZED: 'YES' }).fxArchiveAuthorized).toBe(true)
  })
  it('keeps hosted FX authorization explicit per source', () => {
    const hosted = { NODE_ENV: 'production', DEPLOYMENT_PROFILE: 'hosted_demo', AUTH_MODE: 'public_demo',
      PUBLIC_DEMO_PRINCIPAL_ID: '00000000-0000-4000-8000-000000000001', DATABASE_URL: 'postgresql://fixture@localhost/fixture',
      DB_SSL: 'true', HOST: '0.0.0.0', CORS_ORIGINS: 'https://scevia.example.test', COINGECKO_DEMO_API_KEY: 'fixture-coingecko' }
    expect(loadConfig(hosted)).toMatchObject({ fxArchiveAuthorized: false, ecbReferenceAuthorized: false })
    expect(loadConfig(hosted).coingeckoJupUsdKey).toBeUndefined()
    // A local flag never authorizes a hosted deployment.
    expect(loadConfig({ ...hosted, COINGECKO_JUPUSD_REFERENCE_AUTHORIZED: 'YES', FX_ARCHIVE_AUTHORIZED: 'YES' }))
      .toMatchObject({ fxArchiveAuthorized: false })
    const enabled = loadConfig({ ...hosted, HOSTED_COINGECKO_JUPUSD_FX_AUTHORIZED: 'YES', HOSTED_FX_ARCHIVE_AUTHORIZED: 'YES' })
    expect(enabled).toMatchObject({ coingeckoJupUsdKey: 'fixture-coingecko', fxArchiveAuthorized: true })
    expect(enabled.coingeckoPusdKey).toBeUndefined()
  })
})

describe('source-specific FX scheduling', () => {
  it('reschedules a failing source without delaying the others, with bounded backoff', async () => {
    let now = at('2026-12-14T10:00:00Z')
    const clock = () => new Date(now)
    const runs: string[] = []
    let jupusdUp = false
    const sources: FxSource[] = [
      { id: 'kraken_usdc', next: (time) => time.getTime() + fxCadence.krakenMs, run: async () => { runs.push('kraken'); return '2026-12-14T09:00:00.000Z' } },
      { id: 'coingecko_jupusd', next: (time) => time.getTime() + fxCadence.coingeckoMs, run: async () => {
        runs.push('jupusd')
        if (!jupusdUp) throw new Error('coingecko_jupusd_unavailable')
        return new Date(now).toISOString()
      } },
    ]
    const collector = new FxCollector(sources, clock)
    const signal = new AbortController().signal
    expect(await collector.tick(signal)).toEqual(['kraken_usdc', 'coingecko_jupusd'])
    const [kraken, jupusd] = collector.status()
    expect(kraken).toMatchObject({ consecutiveFailures: 0, lastObservedAt: '2026-12-14T09:00:00.000Z',
      nextAttemptAt: '2026-12-14T10:15:00.000Z' })
    expect(jupusd).toMatchObject({ consecutiveFailures: 1, lastFailure: 'coingecko_jupusd_unavailable', lastSuccessAt: null,
      nextAttemptAt: '2026-12-14T10:02:00.000Z' })
    expect(collector.wait()).toBe(60_000)
    now += 2 * 60_000
    expect(await collector.tick(signal)).toEqual(['coingecko_jupusd'])
    expect(collector.status()[1]).toMatchObject({ consecutiveFailures: 2, nextAttemptAt: '2026-12-14T10:06:00.000Z' })
    // Backoff is capped at an hour, however long the outage lasts.
    for (let failures = 3; failures <= 10; failures += 1) expect(fxCadence.backoff(failures)).toBeLessThanOrEqual(60 * 60_000)
    expect(fxCadence.backoff(10)).toBe(60 * 60_000)
    now += 4 * 60_000
    jupusdUp = true
    await collector.tick(signal)
    expect(collector.status()[1]).toMatchObject({ consecutiveFailures: 0, lastFailure: null, lastObservedAt: '2026-12-14T10:06:00.000Z' })
    expect(runs.filter((run) => run === 'kraken')).toHaveLength(1)
    // A timeout and an invalid payload are classified, never surfaced as raw provider text.
    const opaque = new FxCollector([{ id: 'ecb', next: () => now + day, run: async () => { throw new Error('upstream said: <html>') } }], clock)
    await opaque.tick(signal)
    expect(opaque.status()[0]?.lastFailure).toBe('source_unavailable')
  })
})

describe('deadline-aware market cadence', () => {
  it('polls a qualified held quote before it leaves its freshness window', () => {
    // Hyperliquid books qualify for 120 s, other live books for 360 s.
    expect(quoteDeadline('hyperliquid_outcome_book', 300_000, 0)).toBe(80_000)
    expect(quoteDeadline('hyperliquid_outcome_book', 300_000, 1)).toBe(72_000)
    expect(quoteDeadline('kalshi_trade_api', 300_000, 0)).toBe(240_000)
    expect(quoteDeadline('kalshi_trade_api', 60_000, 1)).toBe(54_000)
    for (const jitter of [0, 0.5, 1]) {
      expect(quoteDeadline('polymarket_clob_book', 300_000, jitter)).toBeLessThan(360_000)
      expect(quoteDeadline('hyperliquid_outcome_book', 300_000, jitter)).toBeLessThan(120_000)
    }
  })
  it('retries by cause with bounded backoff', () => {
    expect(retryAfter('provider_error', 1, true, 0)).toBe(30_000)
    expect(retryAfter('provider_error', 20, true, 0)).toBe(10 * 60_000)
    expect(retryAfter('provider_error', 20, false, 0)).toBe(32 * 60_000)
    expect(retryAfter('rate_limited', 1, true, 0)).toBe(60_000)
    expect(retryAfter('rate_limited', 20, true, 0)).toBe(15 * 60_000)
    expect(retryAfter('identity_invalid', 1, true, 0)).toBe(3_600_000)
    expect(retryAfter('identity_invalid', 20, true, 1)).toBe(Math.floor(6 * 3_600_000 * 1.15))
    expect(retryAfter('missing_orderbook', 2, true, 0)).toBe(120_000)
    expect(failureCause('jupiter_rate_limited')).toBe('rate_limited')
    expect(failureCause('provider_budget_exceeded')).toBe('rate_limited')
    expect(failureCause('tracking_market_scope')).toBe('identity_invalid')
    expect(failureCause('tracking_provider_unavailable')).toBe('unsupported_source')
    expect(failureCause('worker_deadline_exceeded')).toBe('timeout')
    expect(failureCause('tracking_market_unavailable')).toBe('provider_error')
  })
})

const evidence = (rows: Array<Partial<Evidence['observation']> & { type: Evidence['observation']['type']; timestamp: string }>): Evidence[] =>
  rows.map((row, index) => ({ batchId: 'fixture', row: index, observation: { account: 'a', venue: 'kalshi', asset: 'USD',
    instrument: null, price: null, quantity: null, amount: null, fee: null, feeAsset: null, sequence: null, id: 'r' + index, ...row } as Evidence['observation'] }))

describe('history gap detection', () => {
  it('derives held intervals that close at a sale or at terminal evidence', () => {
    const rows = evidence([
      { type: 'buy', timestamp: '2026-01-01T10:00:00Z', instrument: 'x', quantity: '10', price: '0.4' },
      { type: 'sell', timestamp: '2026-01-05T10:00:00Z', instrument: 'x', quantity: '10', price: '0.5' },
      { type: 'buy', timestamp: '2026-01-10T10:00:00Z', instrument: 'x', quantity: '5', price: '0.4' },
      { type: 'settlement', timestamp: '2026-01-12T10:00:00Z', instrument: 'x', quantity: null, amount: '5' },
      { type: 'buy', timestamp: '2026-01-20T10:00:00Z', instrument: 'y', quantity: '3', price: '0.2' },
    ])
    expect(heldIntervals(rows, '2026-02-01T00:00:00Z')).toEqual([
      { instrument: 'x', asset: 'USD', from: '2026-01-01T10:00:00Z', through: '2026-01-05T10:00:00Z' },
      { instrument: 'x', asset: 'USD', from: '2026-01-10T10:00:00Z', through: '2026-01-12T10:00:00Z' },
      { instrument: 'y', asset: 'USD', from: '2026-01-20T10:00:00Z', through: '2026-02-01T00:00:00Z' },
    ])
  })
  it('requires ECB references only on TARGET business days', () => {
    // 2026: Good Friday 3 April, Easter Monday 6 April.
    for (const closed of ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-12-25', '2026-12-26', '2026-12-12'])
      expect(targetBusinessDay(at(closed + 'T00:00:00Z')), closed).toBe(false)
    for (const open of ['2026-04-02', '2026-04-07', '2026-12-24', '2026-12-28']) expect(targetBusinessDay(at(open + 'T00:00:00Z')), open).toBe(true)
    expect(requiredFxDays('EUR', at('2026-12-21T00:00:00Z'), at('2026-12-31T00:00:00Z'))).toHaveLength(8)
    expect(requiredFxDays('USDC', at('2026-12-21T00:00:00Z'), at('2026-12-31T00:00:00Z'))).toHaveLength(11)
  })
})

describe('portfolio readiness', () => {
  const now = at('2026-12-14T12:00:00Z')
  const ago = (ms: number) => new Date(now - ms).toISOString()
  const base = { provider: 'kalshi', lifecycle: 'open', lastSuccessAt: ago(60_000), quoteAt: ago(60_000), quoteFailures: 0, failures: 0,
    quoteReason: 'observed', lastFailureAt: null }
  it('classifies each held market from its acquisition state', () => {
    expect(marketReadiness(base, now)).toBe('ready')
    // Past the 360 s window but not failing: the scheduled refresh is due.
    expect(marketReadiness({ ...base, quoteAt: ago(400_000) }, now)).toBe('updating')
    expect(marketReadiness({ ...base, provider: 'hyperliquid', quoteAt: ago(150_000) }, now)).toBe('updating')
    expect(marketReadiness({ ...base, lastSuccessAt: null, quoteAt: null, quoteReason: null }, now)).toBe('initial_sync')
    expect(marketReadiness({ ...base, quoteAt: ago(10 * 60_000), failures: 2, quoteReason: 'rate_limited', lastFailureAt: ago(30_000) }, now))
      .toBe('temporary_interruption')
    expect(marketReadiness({ ...base, quoteAt: ago(45 * 60_000), quoteFailures: 9, quoteReason: 'missing_orderbook', lastFailureAt: ago(30_000) }, now))
      .toBe('recovery_required')
    expect(marketReadiness({ ...base, quoteAt: null, lastSuccessAt: null, failures: 3, quoteReason: 'identity_invalid', lastFailureAt: ago(1000) }, now))
      .toBe('unsupported')
    // A failure after which a fresh quote arrived again is not an interruption.
    expect(marketReadiness({ ...base, quoteFailures: 1, lastFailureAt: ago(10_000) }, now)).toBe('ready')
    // Trading closed: valuation follows settlement evidence, not live quotes.
    expect(marketReadiness({ ...base, lifecycle: 'closed', quoteAt: ago(86_400_000) }, now)).toBe('ready')
  })
  it('reports the most severe held-market acquisition state with counts', () => {
    expect(summarizeReadiness([base, base], now)).toMatchObject({ state: 'ready', held: 2 })
    const mixed = summarizeReadiness([base, { ...base, quoteAt: ago(10 * 60_000), failures: 1, lastFailureAt: ago(1000) }], now)
    expect(mixed).toMatchObject({ state: 'temporary_interruption', markets: { ready: 1, temporary_interruption: 1 } })
  })

  // Current readiness is judged per held instrument and per required conversion, from the valuation itself.
  const holding = (over: Partial<HoldingReadinessInput> = {}): HoldingReadinessInput => ({ instrument: 'yes', quantity: '10', pendingQuantity: '0',
    marketValue: '6', quantityStatus: 'reconstructed_from_declaration', market: base, demanded: true, trackable: true, ...over })
  const current = (holdings: HoldingReadinessInput[], over: Partial<Parameters<typeof currentReadiness>[0]> = {}) =>
    currentReadiness({ holdings, cashBuckets: 1, currency: 'USD', fxMissing: [], completeValue: true, ...over }, now)
  it('is ready only when every held instrument is valued, every conversion exists and demand is registered', () => {
    expect(current([holding(), holding({ instrument: 'other' })])).toMatchObject({ state: 'ready', held: 2, valued: 2 })
  })
  it('does not treat a fresh quote for one outcome as a value for another outcome of the same market', () => {
    // Both outcomes share the market's fresh tracking row; the NO leg has no qualified mark.
    const result = current([holding(), holding({ instrument: 'no', marketValue: null })], { completeValue: false })
    expect(result.state).toBe('updating')
    expect(result).toMatchObject({ valued: 1, unpriced: { quote_due: 1 } })
  })
  it('is not ready when a held conversion to the reporting currency is missing', () => {
    const result = current([holding()], { currency: 'EUR', fxMissing: ['USDC'], completeValue: false })
    expect(result).toMatchObject({ state: 'temporary_interruption', fxMissing: ['USDC'] })
  })
  it('waits for terminal evidence on a closed market instead of reporting it ready', () => {
    const result = current([holding({ marketValue: null, market: { ...base, lifecycle: 'closed', quoteAt: ago(3 * day) } })], { completeValue: false })
    expect(result).toMatchObject({ state: 'updating', unpriced: { awaiting_settlement: 1 } })
  })
  it('never treats missing tracking demand as complete tracking', () => {
    // A valued holding whose market has no automatic watch is still an initial synchronization.
    expect(current([holding({ demanded: false })]).state).toBe('initial_sync')
    // An untracked market (no tracking row) with no value.
    expect(current([holding({ market: null, demanded: false, marketValue: null })], { completeValue: false }))
      .toMatchObject({ state: 'initial_sync', unpriced: { no_tracking_demand: 1 } })
    // An imported instrument outside the market catalog can't be tracked: a valued one needs no demand.
    expect(current([holding({ market: null, demanded: false, trackable: false })]).state).toBe('ready')
  })
  it('classifies provider interruptions, persistent failures and unsupported sources', () => {
    const failing = { ...base, quoteAt: ago(10 * 60_000), failures: 2, lastFailureAt: ago(1000) }
    expect(current([holding({ marketValue: null, market: failing })], { completeValue: false }).state).toBe('temporary_interruption')
    expect(current([holding({ marketValue: null, market: { ...failing, quoteAt: ago(45 * 60_000) } })], { completeValue: false }).state).toBe('recovery_required')
    expect(current([holding({ marketValue: null, market: { ...base, quoteReason: 'unsupported_source' } })], { completeValue: false }).state).toBe('unsupported')
  })
  it('reports an empty portfolio as empty, and an incomplete value without a holding cause for review', () => {
    expect(currentReadiness({ holdings: [], cashBuckets: 0, currency: 'USD', fxMissing: [], completeValue: false }, now).state).toBe('empty')
    expect(current([holding()], { completeValue: false }).state).toBe('recovery_required')
  })
  it('recovers to ready automatically once the missing evidence arrives', () => {
    const interrupted = current([holding({ marketValue: null, market: { ...base, quoteAt: ago(10 * 60_000), failures: 1, lastFailureAt: ago(1000) } })], { completeValue: false })
    expect(interrupted.state).toBe('temporary_interruption')
    expect(current([holding({ market: { ...base, failures: 0 } })]).state).toBe('ready')
  })
  it('keeps history coverage separate from current readiness', () => {
    expect(historyReadiness({ pending: 0, running: 0, failed: 0, exhausted: 0, unsupported: 0 }).state).toBe('complete')
    expect(historyReadiness({ pending: 2, running: 1, failed: 0, exhausted: 0, unsupported: 0 }).state).toBe('recovering')
    expect(historyReadiness({ pending: 0, running: 0, failed: 0, exhausted: 1, unsupported: 3 }).state).toBe('limited')
    expect(historyReadiness({ pending: 1, running: 0, failed: 1, exhausted: 0, unsupported: 0 }).state).toBe('incomplete')
  })
})

describe('multi-year analysis', () => {
  it('analyses a period longer than a year without averaging across segments', () => {
    const from = '2024-01-01T00:00:00.000Z', through = '2026-03-11T00:00:00.000Z'
    const base = { account: 'a', venue: 'kalshi', asset: 'USD', instrument: null, price: null, quantity: null, fee: null, feeAsset: null, sequence: null }
    const rows = [
      { id: 'cash', type: 'opening_cash', timestamp: from, amount: '100' },
      { id: 'inventory', type: 'opening_inventory', timestamp: from, amount: null },
      { id: 'coverage', type: 'history_complete', timestamp: from, amount: null, coveredThrough: through },
      { id: 'buy', type: 'buy', timestamp: '2024-06-01T00:00:00.000Z', instrument: 'x', quantity: '100', price: '0.5', amount: null, fee: '0' },
      { id: 'mark-1', type: 'mark', timestamp: '2025-01-01T00:00:00.000Z', instrument: 'x', price: '0.6', amount: null },
      { id: 'sell', type: 'sell', timestamp: '2025-09-01T00:00:00.000Z', instrument: 'x', quantity: '100', price: '0.8', amount: null, fee: '0' },
    ] as Array<Partial<Evidence['observation']> & { id: string; type: Evidence['observation']['type']; timestamp: string }>
    const evidence = rows.map((row, index) => ({ batchId: 'multi-year', row: index, observation: { ...base, ...row } as Evidence['observation'] }))
    expect(Date.parse(through) - Date.parse(from)).toBeGreaterThan(366 * day)
    const result = analyzePerformance(evidence, ['a'], 'USD', from, through)
    // 100 → 130 over 800 days with no external flows: the period return is the single geometric chain, +30%.
    expect(result.returns.twr.value).toBe('0.3')
    expect(MAX_ANALYTICS_DAYS).toBeGreaterThanOrEqual(3650)
    expect(() => analyzePerformance(evidence, ['a'], 'USD', '2014-01-01T00:00:00.000Z', through)).toThrow('analytics_range_limit')
  })
})

let pool: Pool
let database: Database

const dbDescribe = process.env.TEST_DATABASE_URL ? describe : describe.skip
dbDescribe('durable recovery and layered retention', () => {
  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL!
    assertSafeTestDatabaseUrl(url)
    pool = new Pool({ connectionString: url, max: 2 })
    await pool.query('DROP SCHEMA IF EXISTS scevia CASCADE')
    await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE')
    await pool.end()
    const created = createDatabase({ url, ssl: false }, 4)
    database = created.database
    pool = created.pool
    await runMigrations(database)
  })
  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE scevia.fx_references, scevia.history_recovery_jobs, scevia.events, scevia.markets, scevia.instruments RESTART IDENTITY CASCADE')
  })
  afterAll(async () => { await pool.end() })

  // A job inserted by the database (microsecond clock) and claimed in the same millisecond isn't due yet by the
  // runner's millisecond clock; claim with a clock one second ahead, as the next scheduled pass would.
  const due = () => new Date(Date.now() + 1000)
  const ecb = (date: string, rate = '1.1') => ({ revision: 'ecb-' + date, base: 'EUR', quote: 'USD', rate, source: 'ecb_euro_reference',
    methodology: 'fiat_reference', observedAt: new Date(date + 'T00:00:00Z'), retrievedAt: new Date(date + 'T15:00:00Z') })
  const seedMarket = async (provider = 'kalshi') => {
    const [event] = await database.insert(events).values({ providerCode: provider, externalId: 'E1', name: 'Fixture' }).returning()
    const [market] = await database.insert(markets).values({ providerCode: provider, eventId: event!.id, externalId: 'M1', title: 'Fixture',
      lifecycle: 'open', settlementAssetCode: 'USD' }).returning()
    const [instrument] = await database.insert(instruments).values({ marketId: market!.id, externalId: 'M1:yes', outcomeName: 'yes',
      outcomeType: 'yes', settlementAssetCode: 'USD' }).returning()
    return { market: market!, instrument: instrument! }
  }
  const observe = (instrumentId: string, iso: string, price: string, method = 'provider_book_midpoint') => ({
    instrumentId, asset: 'USD', method, price, observedAt: new Date(iso), retrievedAt: new Date(iso), effectiveAt: new Date(iso),
    source: 'kalshi_trade_api', revision: method + iso + instrumentId })

  it('confirms a demo market\'s lifecycle at a past cutoff from a later check in the same lifecycle (retrospective only)', async () => {
    const { market } = await seedMarket()
    await database.insert(instruments).values({ marketId: market.id, externalId: 'M1:no', outcomeName: 'no', outcomeType: 'no', settlementAssetCode: 'USD' })
    // The journal records lifecycle changes only: the market opened on 1 Dec. The tracker has confirmed it every few
    // minutes since, but only its latest confirmation (14 Dec, 12:00) is kept on the tracking row.
    await database.insert(marketLifecycleEvidence).values({ revision: 'open-1', marketId: market.id, retrievedAt: new Date('2026-12-01T00:00:00Z'), lifecycle: 'open' })
    await database.insert(marketTracking).values({ marketId: market.id, lifecycle: 'open', metadataAt: new Date('2026-12-14T12:00:00Z') })
    const source = { provider: 'kalshi', asset: 'USD', nativeMarket: 'M1', nativeEvent: 'E1', title: 'Fixture', eventTitle: 'Fixture', category: null,
      lifecycle: 'open', resolvesAt: null, retrievedAt: '2026-11-30T00:00:00.000Z', source: 'authorized_capture',
      outcomes: [{ instrument: 'M1:yes', name: 'YES' }, { instrument: 'M1:no', name: 'NO' }] }
    const demo = { dataset: { evidenceKind: 'authorized_capture', capturedAt: '2026-11-30T00:00:00.000Z', markets: [source] } } as unknown as Parameters<typeof trackedDemoCapture>[1]
    const cutoff = '2026-12-14T11:00:00.000Z'
    const through = async (retrospective: boolean) => (await trackedDemoCapture(database, demo, cutoff, retrospective)).trackingCoverage[0]!.lifecycleThrough
    // Lifecycles only advance, so still open at 12:00 means open throughout up to the 11:00 cutoff.
    expect(await through(true)).toBe(cutoff)
    // As known at the cutoff, only the journal is available.
    expect(await through(false)).toBe('2026-12-01T00:00:00.000Z')
    // A later check in a different lifecycle proves nothing about the cutoff.
    await database.update(marketTracking).set({ lifecycle: 'closed' })
    expect(await through(true)).toBe('2026-12-01T00:00:00.000Z')
  })

  it('recovers FX gaps once per pair, skips covered ranges without another provider call, and never treats holidays as gaps', async () => {
    // 21 Dec 2026 – 1 Jan 2027: business days except 25, 26 Dec and 1 Jan. Only 21 and 22 Dec are stored.
    await database.insert(fxReferences).values([ecb('2026-12-21'), ecb('2026-12-22')])
    const summary = await detectFxGaps(database, [], '2026-12-21T00:00:00Z', '2027-01-02T12:00:00Z')
    // EUR/USD and EUR/GBP: 6 missing EUR/USD business days (23, 24, 28, 29, 30, 31 Dec), 8 EUR/GBP.
    expect(summary).toMatchObject({ series: 2, missingDays: 14, enqueued: 2 })
    // One job per pair: weekends and TARGET holidays do not split the range.
    expect((await database.select().from(historyRecoveryJobs)).map((job) => [job.base + '/' + job.quote, job.missingDays]).sort())
      .toEqual([['EUR/GBP', 8], ['EUR/USD', 6]])
    // Detection is idempotent.
    expect((await detectFxGaps(database, [], '2026-12-21T00:00:00Z', '2027-01-02T12:00:00Z')).enqueued).toBe(0)
    const archive = vi.fn(async (job: { base: string; quote: string }) => {
      // The ECB archive returns every published business day for both legs in one call.
      for (const date of ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']) {
        await database.insert(fxReferences).values([ecb(date), { ...ecb(date, '0.85'), revision: 'gbp-' + date, quote: 'GBP' }]).onConflictDoNothing()
      }
      expect(job.base).toBe('EUR')
    })
    const signal = new AbortController().signal
    expect(await runRecoveryJob(database, { fxArchive: archive }, signal)).toBe(true)
    expect(await runRecoveryJob(database, { fxArchive: archive }, signal)).toBe(true)
    expect(await runRecoveryJob(database, { fxArchive: archive }, signal)).toBe(false)
    // The second pair was already covered by the first archive call: it completes without calling the provider again.
    expect(archive).toHaveBeenCalledTimes(1)
    const jobs = await database.select().from(historyRecoveryJobs)
    expect(jobs.map((job) => [job.status, job.remainingDays])).toEqual([['complete', 0], ['complete', 0]])
  })

  it('treats a stablecoin day whose intraday prices stop before the close as a gap and fills it from the daily archive', async () => {
    const jup = (iso: string, source = 'coingecko_solana_jupusd_usd') => ({ revision: source + iso, base: 'JUPUSD', quote: 'USD', rate: '0.999', source,
      methodology: 'stablecoin_market_reference', observedAt: new Date(iso), retrievedAt: new Date(iso),
      tokenIdentity: { chain: 'solana-mainnet', contract: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD', quoteBasis: 'vendor_aggregated_fiat_usd' } })
    // 8 Dec: hourly prices through the evening. 9 Dec: prices stop at 15:55, eight hours before the close (window 6 h).
    await database.insert(fxReferences).values([jup('2026-12-08T20:00:00Z'), jup('2026-12-08T23:30:00Z'), jup('2026-12-09T08:00:00Z'), jup('2026-12-09T15:55:00Z'),
      jup('2026-12-10T00:00:00Z', 'coingecko_solana_jupusd_usd_daily')])
    await detectFxGaps(database, ['JUPUSD'], '2026-12-08T00:00:00Z', '2026-12-11T12:00:00Z')
    const [job] = await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'JUPUSD'))
    // 10 Dec is covered by its 00:00 daily reference (24 h window); 9 Dec is not, although it has rows.
    expect(job).toMatchObject({ provider: 'coingecko', missingDays: 1, rangeFrom: new Date('2026-12-09T00:00:00Z') })
    const archive = vi.fn(async (request: { base: string }) => {
      if (request.base === 'JUPUSD') await database.insert(fxReferences).values(jup('2026-12-09T00:00:00Z', 'coingecko_solana_jupusd_usd_daily')).onConflictDoNothing()
    })
    const signal = new AbortController().signal
    while (await runRecoveryJob(database, { fxArchive: archive }, signal)) { /* drain */ }
    expect(archive.mock.calls.filter(([request]) => request.base === 'JUPUSD')).toHaveLength(1)
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'JUPUSD')))[0]).toMatchObject({ status: 'complete', remainingDays: 0 })
  })

  it('records exhausted, unsupported and failed recovery honestly, and reopens an exhausted range later', async () => {
    const signal = new AbortController().signal
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-04T12:00:00Z')
    // No authorized archive: the job is recorded as unsupported, not retried forever and not filled.
    while (await runRecoveryJob(database, {}, signal)) { /* drain */ }
    expect((await database.select().from(historyRecoveryJobs)).every((job) => job.status === 'unsupported'
      && job.lastFailure === 'fx_archive_unavailable')).toBe(true)
    await pool.query('TRUNCATE TABLE scevia.history_recovery_jobs')
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-04T12:00:00Z')
    // The provider answers but has no data for the range: exhausted with the days that remain.
    const empty = vi.fn(async () => {})
    while (await runRecoveryJob(database, { fxArchive: empty }, signal)) { /* drain */ }
    const exhausted = await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'USDC'))
    expect(exhausted[0]).toMatchObject({ status: 'exhausted', lastFailure: 'provider_history_incomplete', remainingDays: 3 })
    // Not reopened within a day; reopened once a day has passed.
    expect((await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-04T12:00:00Z')).enqueued).toBe(0)
    await database.update(historyRecoveryJobs).set({ updatedAt: new Date(Date.now() - 2 * day) })
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-04T12:00:00Z')
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'USDC')))[0]?.status).toBe('pending')
    // A transient failure backs off and keeps the job pending.
    const failing = vi.fn(async () => { throw new Error('network') })
    await pool.query("update scevia.history_recovery_jobs set status = 'pending', next_attempt_at = now() - interval '1 second'")
    await runRecoveryJob(database, { fxArchive: failing }, signal)
    const [retry] = await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.lastFailure, 'acquisition_failed'))
    expect(retry).toMatchObject({ status: 'pending', failures: 1 })
    expect(retry!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)
  })

  it('reclaims a job whose worker lease expired (worker restart)', async () => {
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')
    await pool.query("delete from scevia.history_recovery_jobs where base <> 'USDC'")
    const signal = new AbortController().signal
    // A worker claimed the job and died: its lease is still valid, so nothing runs.
    await pool.query("update scevia.history_recovery_jobs set status = 'running', lease_until = now() + interval '5 minutes', lease_token = gen_random_uuid()")
    const archive = vi.fn(async () => {
      for (const date of ['2026-12-01', '2026-12-02']) await database.insert(fxReferences).values({ revision: 'usdc-' + date, base: 'USDC', quote: 'USD',
        rate: '0.9999', source: 'kraken_usdc_usd_ohlc', methodology: 'kraken_hourly_close', observedAt: new Date(date + 'T12:00:00Z'),
        retrievedAt: new Date(date + 'T13:00:00Z') })
    })
    expect(await runRecoveryJob(database, { fxArchive: archive }, signal)).toBe(false)
    // After the lease expires, a restarted worker reclaims and completes it.
    expect(await runRecoveryJob(database, { fxArchive: archive }, signal, new Date(Date.now() + 6 * 60_000))).toBe(true)
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'USDC')))[0])
      .toMatchObject({ status: 'complete', attempts: 1, remainingDays: 0 })
  })

  it('enqueues market gaps only for held days before trading closed, and supersedes work that is no longer required', async () => {
    const { market, instrument } = await seedMarket()
    const rows = evidence([{ type: 'buy', timestamp: '2026-11-01T10:00:00Z', instrument: instrument.id, quantity: '10', price: '0.4' }])
    // Observed on 1–3 Nov; trading closed on 10 Nov.
    await database.insert(sharedMarketObservations).values(['2026-11-01', '2026-11-02', '2026-11-03'].map((date) => observe(instrument.id, date + 'T12:00:00Z', '0.5')))
    const asOf = '2026-11-20T12:00:00Z'
    const open = await detectMarketGaps(database, rows, asOf)
    // Without lifecycle evidence the held range runs to the last complete day (19 Nov): 16 missing days.
    expect(open).toMatchObject({ series: 1, missingDays: 16, enqueued: 1 })
    await database.insert(marketLifecycleEvidence).values({ marketId: market.id, lifecycle: 'closed', tradingClosesAt: new Date('2026-11-10T00:00:00Z'),
      retrievedAt: new Date('2026-11-10T01:00:00Z'), revision: 'closed' })
    const closed = await detectMarketGaps(database, rows, asOf)
    expect(closed).toMatchObject({ missingDays: 7, enqueued: 1 })
    // The range that ran past trading close stays as it was (it starts before close); a later range would be superseded.
    await database.insert(historyRecoveryJobs).values({ dedupeKey: 'late', kind: 'market_daily', provider: 'kalshi', instrumentId: instrument.id,
      quote: 'USD', rangeFrom: new Date('2026-11-15T00:00:00Z'), rangeThrough: new Date('2026-11-16T00:00:00Z'), missingDays: 2 })
    await detectMarketGaps(database, rows, asOf)
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.dedupeKey, 'late')))[0]?.status).toBe('superseded')
    // Jupiter publishes no price archive: recorded as a provider limit, never queued for retries.
    const jupiter = await seedMarket('jupiter')
    const held = evidence([{ type: 'buy', timestamp: '2026-11-18T10:00:00Z', instrument: jupiter.instrument.id, quantity: '1', price: '0.5' }])
    expect(await detectMarketGaps(database, held, asOf)).toMatchObject({ unsupported: 1, enqueued: 0 })
  })

  it('recovers the old exhausted-EUR state automatically, without editing job rows (soak regression)', async () => {
    // A build with the old coverage policy left EUR ranges exhausted although the ECB fixings were later stored.
    await database.insert(fxReferences).values(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((date) => ecb(date)))
    const old = { kind: 'fx_daily', provider: 'ecb', base: 'EUR', quote: 'USD', status: 'exhausted', attempts: 1, policy: 1, missingDays: 4,
      lastFailure: 'provider_history_incomplete', completedAt: new Date(), updatedAt: new Date() }
    await database.insert(historyRecoveryJobs).values({ ...old, dedupeKey: 'old-covered', rangeFrom: new Date('2026-12-01T00:00:00Z'),
      rangeThrough: new Date('2026-12-04T23:59:59.999Z') })
    // An old-policy range that is still missing (no EUR/GBP fixings stored).
    await database.insert(historyRecoveryJobs).values({ ...old, dedupeKey: ['fx', 'EUR', 'GBP', '2026-12-01T00:00:00.000Z', '2026-12-04T00:00:00.000Z'].join('|'),
      quote: 'GBP', rangeFrom: new Date('2026-12-01T00:00:00Z'), rangeThrough: new Date('2026-12-04T23:59:59.999Z') })
    const summary = await detectFxGaps(database, [], '2026-12-01T00:00:00Z', '2026-12-05T12:00:00Z')
    // The covered range completes on the next detection pass: history no longer looks incomplete.
    expect(summary.settled).toBe(1)
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.dedupeKey, 'old-covered')))[0])
      .toMatchObject({ status: 'complete', remainingDays: 0, policy: RECOVERY_POLICY })
    // The old-policy range that is still missing was reopened at once (no 24-hour wait), and the runner recovers it.
    const [reopened] = await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.quote, 'GBP'))
    expect(reopened).toMatchObject({ status: 'pending', policy: RECOVERY_POLICY, reopens: 0 })
    const archive = vi.fn(async () => {
      await database.insert(fxReferences).values(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']
        .map((date) => ({ ...ecb(date, '0.85'), revision: 'gbp-' + date, quote: 'GBP' }))).onConflictDoNothing()
    })
    while (await runRecoveryJob(database, { fxArchive: archive }, new AbortController().signal, due())) { /* drain */ }
    expect((await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.quote, 'GBP')))[0]).toMatchObject({ status: 'complete' })
  })

  it('reopens exhausted ranges with bounded backoff, and unsupported ranges once the capability exists', async () => {
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')
    await pool.query("delete from scevia.history_recovery_jobs where base <> 'USDC'")
    const signal = new AbortController().signal
    const usdc = async () => (await database.select().from(historyRecoveryJobs).where(eq(historyRecoveryJobs.base, 'USDC')))[0]
    // No archive configured: unsupported, never retried on its own.
    while (await runRecoveryJob(database, {}, signal, due())) { /* drain */ }
    expect((await usdc())).toMatchObject({ status: 'unsupported', lastFailure: 'fx_archive_unavailable' })
    expect(await reopenForCapabilities(database, { fxArchive: false, marketHistory: true })).toBe(0)
    // Configured later: reopened and recovered without manual edits.
    expect(await reopenForCapabilities(database, { fxArchive: true, marketHistory: true })).toBe(1)
    const empty = vi.fn(async () => {})
    while (await runRecoveryJob(database, { fxArchive: empty }, signal, due())) { /* drain */ }
    expect((await usdc())).toMatchObject({ status: 'exhausted', reopens: 0 })
    // Exhausted: reopened after 1, 2 and 4 days, then left exhausted (a provider that never publishes isn't polled forever).
    for (const [reopens, days] of [[0, 1], [1, 2], [2, 4]] as const) {
      await database.update(historyRecoveryJobs).set({ updatedAt: new Date(Date.now() - (days - 0.5) * day) }).where(eq(historyRecoveryJobs.base, 'USDC'))
      await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')
      expect((await usdc())?.status, 'before backoff ' + reopens).toBe('exhausted')
      await database.update(historyRecoveryJobs).set({ updatedAt: new Date(Date.now() - (days + 0.5) * day) }).where(eq(historyRecoveryJobs.base, 'USDC'))
      await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')
      expect(await usdc()).toMatchObject({ status: 'pending', reopens: reopens + 1 })
      while (await runRecoveryJob(database, { fxArchive: empty }, signal, due())) { /* drain */ }
      await pool.query("delete from scevia.history_recovery_jobs where base <> 'USDC'")
    }
    await database.update(historyRecoveryJobs).set({ updatedAt: new Date(Date.now() - 30 * day) })
    await detectFxGaps(database, ['USDC'], '2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')
    expect((await usdc())).toMatchObject({ status: 'exhausted', reopens: 3 })
  })

  it('counts only valuation-qualified observations as recovered market history', async () => {
    const { instrument } = await seedMarket()
    const rows = evidence([{ type: 'buy', timestamp: '2026-11-01T10:00:00Z', instrument: instrument.id, quantity: '10', price: '0.4' }])
    // 1 Nov has a quote; 2 Nov has only execution evidence, which never values a holding.
    await database.insert(sharedMarketObservations).values([observe(instrument.id, '2026-11-01T12:00:00Z', '0.5'),
      observe(instrument.id, '2026-11-02T12:00:00Z', '0.5', 'historical_execution')])
    expect(await detectMarketGaps(database, rows, '2026-11-03T12:00:00Z')).toMatchObject({ missingDays: 1, enqueued: 1 })
    const history = vi.fn(async () => {
      await database.insert(sharedMarketObservations).values(observe(instrument.id, '2026-11-02T23:00:00Z', '0.52', 'historical_close'))
      return { nextCursor: null, observations: [], coverage: 'observations_only', truncated: false }
    })
    while (await runRecoveryJob(database, { acquireHistory: history }, new AbortController().signal, due())) { /* drain */ }
    expect((await database.select().from(historyRecoveryJobs))[0]).toMatchObject({ status: 'complete', remainingDays: 0 })
  })

  it('recovers missing hours of the trailing 48 hours and does not request answered hours again', async () => {
    const { instrument } = await seedMarket()
    const asOf = '2026-12-14T12:30:00Z'
    const rows = evidence([{ type: 'buy', timestamp: '2026-12-10T10:00:00Z', instrument: instrument.id, quantity: '10', price: '0.4' }])
    // Live quotes every hour except 00:00–08:00 on 14 Dec (the runtime was down).
    const quoted = Array.from({ length: 48 }, (_, index) => Date.parse('2026-12-12T12:00:00Z') + index * 3_600_000 + 60_000)
      .filter((time) => time < Date.parse('2026-12-14T00:00:00Z') || time >= Date.parse('2026-12-14T09:00:00Z'))
    await database.insert(sharedMarketObservations).values(quoted.map((time) => observe(instrument.id, new Date(time).toISOString(), '0.5')))
    const summary = await detectHourlyGaps(database, rows, asOf)
    expect(summary).toMatchObject({ series: 1, missingDays: 9, enqueued: 1 })
    const [job] = await database.select().from(historyRecoveryJobs)
    expect(job).toMatchObject({ kind: 'market_hourly', rangeFrom: new Date('2026-12-14T00:00:00Z'), rangeThrough: new Date('2026-12-14T08:59:59.999Z') })
    // The archive publishes closes for the hours that traded; 03:00 had no trade.
    const history = vi.fn(async (input: { granularity?: string }) => {
      expect(input.granularity).toBe('hour')
      await database.insert(sharedMarketObservations).values([0, 1, 2, 4, 5, 6, 7, 8].map((h) =>
        observe(instrument.id, `2026-12-14T0${h}:59:59Z`, '0.55', 'historical_close')))
      return { nextCursor: null, observations: [], coverage: 'observations_only', truncated: false, archiveAnswersEmptyHours: true }
    })
    while (await runRecoveryJob(database, { acquireHistory: history }, new AbortController().signal, due())) { /* drain */ }
    expect((await database.select().from(historyRecoveryJobs))[0]).toMatchObject({ status: 'complete', remainingDays: 1, lastFailure: 'provider_published_no_close' })
    // The hour without a published close is checked: detection doesn't ask the provider again.
    expect(await detectHourlyGaps(database, rows, asOf)).toMatchObject({ missingDays: 0, enqueued: 0 })
    expect(history).toHaveBeenCalledTimes(1)
  })

  it('never reads an empty answer from a source without complete hourly archive semantics as an hour without trading', async () => {
    const { instrument } = await seedMarket()
    const asOf = '2026-12-14T12:30:00Z'
    const rows = evidence([{ type: 'buy', timestamp: '2026-12-10T10:00:00Z', instrument: instrument.id, canonicalInstrumentId: instrument.id, quantity: '10', price: '0.4' }])
    const quoted = Array.from({ length: 48 }, (_, index) => Date.parse('2026-12-12T12:00:00Z') + index * 3_600_000 + 60_000)
      .filter((time) => time < Date.parse('2026-12-14T00:00:00Z') || time >= Date.parse('2026-12-14T09:00:00Z'))
    await database.insert(sharedMarketObservations).values(quoted.map((time) => observe(instrument.id, new Date(time).toISOString(), '0.5')))
    expect(await detectHourlyGaps(database, rows, asOf)).toMatchObject({ missingDays: 9, enqueued: 1 })
    // An aggregator page (or a sampled price history) that is empty may be a coverage gap, not proof of no trading.
    const history = vi.fn(async () => ({ nextCursor: null, observations: [], coverage: 'unavailable', truncated: false, archiveAnswersEmptyHours: false }))
    while (await runRecoveryJob(database, { acquireHistory: history }, new AbortController().signal, due())) { /* drain */ }
    expect((await database.select().from(historyRecoveryJobs))[0]).toMatchObject({ status: 'exhausted', remainingDays: 9, lastFailure: 'provider_coverage_unverified' })
    // The hours stay missing (never "checked"), so they remain provisional and are asked for again after the backoff.
    expect(await detectHourlyGaps(database, rows, asOf)).toMatchObject({ missingDays: 9 })
    const checks = async () => (await sharedTrackingEvidence(database, rows, asOf, undefined, null, [], true)).evidence
      .filter((row) => 'marketReference' in row && row.marketReference?.method === 'archive_checked')
    expect(await checks()).toHaveLength(0)
    // The same empty range from an archive that publishes every traded hour is a check.
    await database.update(historyRecoveryJobs).set({ lastFailure: 'provider_published_no_close', status: 'complete' })
    expect(await checks()).toHaveLength(1)
  })

  it('reports readiness from held instruments, tracking demand and every instrument ever held', async () => {
    const { market, instrument } = await seedMarket()
    const [no] = await database.insert(instruments).values({ marketId: market.id, externalId: 'M1:no', outcomeName: 'no', outcomeType: 'no', settlementAssetCode: 'USD' }).returning()
    const closed = await seedMarket('polymarket')
    const [owner] = await database.insert(users).values({ authSubject: 'readiness-' + Date.now() }).returning()
    const [portfolio] = await database.insert(portfolios).values({ ownerId: owner!.id, name: 'Readiness' }).returning()
    const fresh = new Date(Date.now() - 60_000)
    await database.insert(marketTracking).values({ marketId: market.id, lifecycle: 'open', lastSuccessAt: fresh, quoteAt: fresh, quoteStatus: 'observed' })
    const valuation = (over: Partial<Parameters<typeof portfolioReadiness>[2]> = {}) => ({ cashBuckets: 1, currency: 'USD', fxMissing: [], completeValue: true,
      instruments: [instrument.id, no!.id, closed.instrument.id], assets: ['USD'], holdings: [
        { instrument: instrument.id, quantity: '10', pendingQuantity: '0', marketValue: '5', quantityStatus: 'reconstructed_from_declaration' },
        { instrument: no!.id, quantity: '4', pendingQuantity: '0', marketValue: '2', quantityStatus: 'reconstructed_from_declaration' }], ...over })
    // Tracking rows exist and quotes are fresh, but this portfolio never registered demand: not ready.
    expect((await portfolioReadiness(database, portfolio!.id, valuation())).state).toBe('initial_sync')
    const { automaticMarketWatches } = await import('../src/db/schema.js')
    await database.insert(automaticMarketWatches).values({ portfolioId: portfolio!.id, marketId: market.id })
    expect(await portfolioReadiness(database, portfolio!.id, valuation())).toMatchObject({ state: 'ready', current: { held: 2, valued: 2 },
      history: { state: 'complete' } })
    // A fresh market quote doesn't value the NO leg that has no mark.
    const unpriced = valuation({ completeValue: false, holdings: [valuation().holdings[0]!, { ...valuation().holdings[1]!, marketValue: null }] })
    expect(await portfolioReadiness(database, portfolio!.id, unpriced)).toMatchObject({ state: 'updating', current: { unpriced: { quote_due: 1 } } })
    // History: a failed range of an instrument held earlier (no longer held or watched) and a failed FX range.
    await database.insert(historyRecoveryJobs).values([
      { dedupeKey: 'closed', kind: 'market_daily', provider: 'polymarket', instrumentId: closed.instrument.id, quote: 'USD', status: 'failed',
        rangeFrom: new Date('2026-06-01T00:00:00Z'), rangeThrough: new Date('2026-06-02T00:00:00Z'), missingDays: 2 },
      { dedupeKey: 'fx', kind: 'fx_daily', provider: 'ecb', base: 'EUR', quote: 'USD', status: 'pending',
        rangeFrom: new Date('2026-06-01T00:00:00Z'), rangeThrough: new Date('2026-06-02T00:00:00Z'), missingDays: 2 }])
    // Current figures stay ready; history is reported separately as incomplete.
    expect(await portfolioReadiness(database, portfolio!.id, valuation())).toMatchObject({ state: 'ready',
      history: { state: 'incomplete', failed: 1, pending: 1 } })
  })

  it('compacts old intraday evidence to durable daily references without changing end-of-day selection', async () => {
    const { instrument } = await seedMarket()
    const now = new Date('2026-12-14T00:00:00Z')
    const old = ['2026-01-05T01:00:00Z', '2026-01-05T13:00:00Z', '2026-01-05T23:00:00Z', '2026-01-06T09:00:00Z']
    await database.insert(sharedMarketObservations).values([
      ...old.map((iso, index) => observe(instrument.id, iso, String(0.4 + index / 100))),
      observe(instrument.id, '2026-01-05T12:00:00Z', '0.45', 'historical_candle_close'),
      observe(instrument.id, '2026-12-13T01:00:00Z', '0.6'), observe(instrument.id, '2026-12-13T02:00:00Z', '0.61'),
    ])
    const usdc = (iso: string, rate: string) => ({ revision: 'k' + iso, base: 'USDC', quote: 'USD', rate, source: 'kraken_usdc_usd_ohlc',
      methodology: 'kraken_hourly_close', observedAt: new Date(iso), retrievedAt: new Date(iso) })
    await database.insert(fxReferences).values([usdc('2026-01-05T01:00:00Z', '0.998'), usdc('2026-01-05T23:00:00Z', '0.999'),
      usdc('2026-12-13T01:00:00Z', '1'), usdc('2026-12-13T02:00:00Z', '1.0001'), ecb('2026-01-05'), ecb('2026-01-06')])
    const endOfDay = async () => {
      const result = await pool.query(`select distinct on (d) d, price from (select (effective_at at time zone 'UTC')::date as d, price, effective_at, id
        from scevia.shared_market_observations where method not like 'historical%') t order by d, effective_at desc, id desc`)
      return result.rows.map((row) => String(row.price))
    }
    const before = await endOfDay()
    expect(await compactMarketObservations(database, 30, now)).toBe(2)
    expect(await compactFxReferences(database, 30, now)).toBe(1)
    // Idempotent: nothing more to compact.
    expect(await compactMarketObservations(database, 30, now)).toBe(0)
    expect(await compactFxReferences(database, 30, now)).toBe(0)
    expect(await endOfDay()).toEqual(before)
    const kept = await database.select().from(sharedMarketObservations)
    // The archival candle and every row within the retention window survive.
    expect(kept.map((row) => row.effectiveAt.toISOString()).sort()).toEqual(['2026-01-05T12:00:00.000Z', '2026-01-05T23:00:00.000Z',
      '2026-01-06T09:00:00.000Z', '2026-12-13T01:00:00.000Z', '2026-12-13T02:00:00.000Z'])
    const fx = await database.select().from(fxReferences)
    expect(fx.map((row) => row.revision).sort()).toEqual(['ecb-2026-01-05', 'ecb-2026-01-06', 'k2026-01-05T23:00:00Z', 'k2026-12-13T01:00:00Z', 'k2026-12-13T02:00:00Z'])
  })
  it('keeps the last qualified observation of each series through compaction', async () => {
    const { instrument } = await seedMarket()
    const now = new Date('2026-12-14T00:00:00Z')
    // A qualified book midpoint early in the day, then only a later row of another method on the same day.
    await database.insert(sharedMarketObservations).values([
      observe(instrument.id, '2026-01-05T08:00:00Z', '0.41'), observe(instrument.id, '2026-01-05T10:00:00Z', '0.42'),
      observe(instrument.id, '2026-01-05T20:00:00Z', '0.70', 'provider_last_trade'),
      observe(instrument.id, '2026-01-07T10:00:00Z', '0.44')])
    const marks = async () => (await database.select().from(sharedMarketObservations)).filter((row) => row.method === 'provider_book_midpoint')
      .map((row) => [row.effectiveAt.toISOString(), row.price]).sort()
    expect(await compactMarketObservations(database, 30, now)).toBe(1)
    // The 10:00 midpoint is the day's last of its series and survives even though a later trade print exists.
    expect(await marks()).toEqual([['2026-01-05T10:00:00.000Z', '0.420000000000000000'], ['2026-01-07T10:00:00.000Z', '0.440000000000000000']])
    expect((await database.select().from(sharedMarketObservations)).some((row) => row.method === 'provider_last_trade')).toBe(true)
  })

  it('loads reference FX for a multi-year range in bounded segments, resolving every clock against its own evidence', async () => {
    const rows = []
    for (let time = at('2024-01-02T00:00:00Z'); time <= at('2026-12-10T00:00:00Z'); time += 7 * day) {
      const date = new Date(time).toISOString().slice(0, 10)
      rows.push(ecb(date, (1 + (time - at('2024-01-02T00:00:00Z')) / (1000 * day)).toFixed(6)))
    }
    await database.insert(fxReferences).values(rows)
    const scope = { assets: ['EUR'], currency: 'USD', mode: 'retrospective' as const }
    const loaded = await loadFx(database, '2024-01-03T00:00:00.000Z', '2026-12-11T00:00:00.000Z', scope)
    expect((loaded as { truncated?: boolean }).truncated).toBeUndefined()
    // A clock in the first year and one in the third year each select the latest rate published before them.
    expect(selectRate(loaded, 'EUR', 'USD', '2024-01-05T00:00:00.000Z', { mode: 'retrospective' }).rate).toBe(String(Number(rows[0]!.rate)))
    expect(selectRate(loaded, 'EUR', 'USD', '2026-12-11T00:00:00.000Z', { mode: 'retrospective' }).rate).toBe(String(Number(rows.at(-1)!.rate)))
    // Beyond the ten-year bound the load reports truncation rather than returning a partial set.
    expect((await loadFx(database, '2010-01-01T00:00:00.000Z', '2026-12-11T00:00:00.000Z', scope) as { truncated?: boolean }).truncated).toBe(true)
  })
})
