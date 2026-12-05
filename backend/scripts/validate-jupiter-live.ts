import { strict as assert } from 'node:assert'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { createDatabase } from '../src/db/client.js'
import { runMigrations } from '../src/db/migrate.js'
import { users } from '../src/db/schema.js'
import { buildApp } from '../src/http/app.js'
import { JupiterForecastService } from '../src/providers/jupiter/market-data.js'
import { Decimal } from 'decimal.js'

const jupiter = process.env.JUPITER_API_KEY
const helius = process.env.HELIUS_API_KEY
if (process.argv[2] !== '--confirm-internal-forecast-evaluation' || !jupiter || !helius) {
  throw new Error('Confirm internal Forecast evaluation and configure local Jupiter and Helius keys')
}
const signal = AbortSignal.timeout(35_000)
const service = new JupiterForecastService(jupiter)
const modes = (['active', 'history', 'payout', 'wallet'] as const).filter((mode) => process.argv.includes('--' + mode))
if (modes.length > 1) throw new Error('Choose a single validation mode')
const mode = modes[0] ?? 'closed'
const wallet = process.env.JUPITER_VALIDATION_WALLET
if (mode === 'wallet' && process.env.JUPITER_VALIDATION_WALLET_AUTHORIZED !== 'YES') {
  throw new Error('Explicit approval and a populated public wallet are required')
}
const walletEvent = process.env.JUPITER_VALIDATION_EVENT
if (mode === 'wallet' && (!wallet || !walletEvent)) {
  throw new Error('Configure JUPITER_VALIDATION_WALLET and its exact JUPITER_VALIDATION_EVENT locally')
}

const { markets, diagnostics } = mode === 'wallet' && walletEvent
  ? { markets: [await service.lookup(walletEvent, signal)], diagnostics: null }
  : await service.list(0, signal, mode === 'active' ? { tag: '15m', filter: 'live' } : { tag: '15m' })
const market = mode === 'wallet' ? markets[0] : markets.find((item) => mode !== 'active' ? item.lifecycle === 'closed'
  : item.lifecycle === 'open' && item.outcomes.some((leg) => leg.price !== null))
if (!market) {
  process.stdout.write(JSON.stringify({ mode, status: 'unavailable', diagnostics }) + '\n')
  process.exit(2)
}
if (mode === 'history' || mode === 'payout') {
  try {
    const evidence = mode === 'history' ? await service.inspectForecastSeries(market.eventId, signal)
      : await service.assessArchive(market.eventId, 'up', signal)
    process.stdout.write(JSON.stringify({ mode, status: 'unavailable', evidence }) + '\n')
  } catch {
    process.stdout.write(JSON.stringify({ mode, status: 'unavailable', reason: 'provider_evidence_unavailable' }) + '\n')
  }
  process.exit(2)
}
const proKey = process.env.COINGECKO_PRO_API_KEY || process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGEKCO_API_KEY
const coingeckoKey = process.argv.includes('--confirm-coingecko-evaluation') ? proKey : undefined
const pg = new PGlite()
const socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port: 0 })
let port = 0
socket.addEventListener('listening', (event) => { port = (event as CustomEvent<{ port: number }>).detail.port }, { once: true })
await socket.start()
const url = 'postgresql://postgres:postgres@127.0.0.1:' + port + '/postgres'
const { database, pool } = createDatabase({ url, ssl: false })
const owner = '00000000-0000-4000-8000-000000000001'
const token = 'isolated-jupiter-local-validation-only'
let app: Awaited<ReturnType<typeof buildApp>> | undefined
try {
  await runMigrations(database)
  await database.insert(users).values({ id: owner, authSubject: 'jupiter-live-local' })
  app = await buildApp({ database, config: { url, ssl: false, nodeEnv: 'test', authMode: 'development',
    devPrincipalId: owner, devAuthToken: token, host: '127.0.0.1', port: 3001, corsOrigins: [], jupiterForecastKey: jupiter, heliusForecastKey: helius, ...(coingeckoKey ? { coingeckoForecastKey: coingeckoKey } : {}) } })
  const request = async (method: 'GET' | 'POST', path: string, payload?: object) => {
    const result = await app!.inject({ method, url: '/v1' + path, headers: { authorization: 'Bearer ' + token },
      ...(payload ? { payload } : {}) })
    assert(result.statusCode < 400, path + ' returned ' + result.statusCode)
    return result.json()
  }
  const selection = { provider: 'jupiter', market: market.eventId }
  const catalog = await request('POST', '/market-evidence', selection)
  assert.equal(catalog.status, 'identified')
  if (mode === 'closed') assert.equal(catalog.quoteAvailability, 'unavailable')
  if (mode === 'active') assert.notEqual(catalog.quoteAvailability, 'unavailable')
  assert.deepEqual((await request('POST', '/market-evidence', selection)).outcomes, catalog.outcomes)
  if (mode === 'wallet') {
    const portfolio = await request('POST', '/portfolios', { name: 'Isolated Forecast verification' })
    const source = await request('POST', '/portfolios/' + portfolio.id + '/sources/jupiter', { walletAddress: wallet })
    const sync = await request('POST', '/provider-accounts/' + source.id + '/sync?scope=current')
    const observed = await request('GET', '/portfolios/' + portfolio.id + '/positions')
    const positions = Array.isArray(observed.items) ? observed.items : []
    process.stdout.write(JSON.stringify({ mode, sync: sync.status, matchedPositions: positions.length,
      accountingCoverage: 'registered_mint_inventory_only' }) + '\n')
    if (!positions.length) process.exitCode = 2
  } else {
    const selected = mode === 'closed' ? market.outcomes.find((leg) => leg.side === 'up')!
      : catalog.metadata.outcomes.find((leg: { price: string | null }) => leg.price !== null)
    const outcome = catalog.outcomes.find((item: { nativePosition: string }) => item.nativePosition === selected.id)
    const { references } = await request('GET', '/market-references?instruments=' + outcome.id)
    const reference = references[0].price
    if (mode === 'closed') assert.equal(reference, null)
    else assert.equal(reference, selected.price)
    const executionPrice = reference ?? '0.4'
    const expectedCash = new Decimal(100).minus(new Decimal(executionPrice).mul(10)).toFixed()
    const expectedValue = mode === 'closed' ? '101' : '100'
    const { collection } = await request('POST', '/simulations')
    const path = '/simulations/' + collection.id + '/scenarios'
    const source = { mode: 'scratch', asOf: new Date().toISOString(), asset: 'USDC', catalog: [outcome.id],
      buckets: [{ id: 'virtual', venue: 'jupiter', account: 'virtual', cash: '100' }] }
    const baseline = await request('POST', path + '/baseline', source)
    const input = { operations: [{ bucket: 'virtual', instrument: outcome.id, kind: 'buy', amount: '10', price: executionPrice,
      abstract: mode === 'closed', fee: { mode: 'fixed', value: '0' } }],
      ...(mode === 'closed' ? { marks: [{ instrument: outcome.id, price: '0.5' }] } : {}) }
    const evaluation = await request('POST', path + '/evaluate', { baselineToken: baseline.baselineToken, input })
    assert.equal(evaluation.funding[0].endingCash, expectedCash)
    assert.equal(evaluation.bridge.endingValue, expectedValue)
    const saved = await request('POST', path, { name: mode === 'closed' ? 'Jupiter closed market abstract validation' : 'Jupiter active market reference validation',
      source: baseline.baselineSource, baselineToken: baseline.baselineToken, input })
    const frozen = await request('GET', path + '/' + saved.id)
    assert.deepEqual(frozen.baseline, saved.baseline)
    assert.deepEqual(frozen.input, saved.input)
    const savedEvaluation = await request('POST', path + '/evaluate', { scenarioId: saved.id })
    assert.equal(savedEvaluation.bridge.endingValue, expectedValue)
    const fx = coingeckoKey ? await request('GET', '/market-evidence/jupiter/' + market.eventId + '/underlying') : null
    process.stdout.write(JSON.stringify({ market: market.eventId, lifecycle: market.lifecycle, denomination: 'USDC',
      marketQuotes: catalog.quoteAvailability, verifiedMints: catalog.metadata.proofs.length,
      scenario: { assumedExecution: true, assumedMark: mode === 'closed', endingCash: expectedCash, endingValue: expectedValue, frozen: true }, fx }, null, 2) + '\n')
  }
} finally {
  await app?.close()
  await pool.end()
  await socket.stop()
  await pg.close()
}
