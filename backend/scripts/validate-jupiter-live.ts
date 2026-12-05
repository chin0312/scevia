import { strict as assert } from 'node:assert'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { createDatabase } from '../src/db/client.js'
import { runMigrations } from '../src/db/migrate.js'
import { users } from '../src/db/schema.js'
import { buildApp } from '../src/http/app.js'
import { JupiterForecastService } from '../src/providers/jupiter/market-data.js'
import { HeliusMintVerifier } from '../src/providers/jupiter/solana.js'
import { readUnderlyingHistory, readUnderlyingReferences } from '../src/fx/coingecko.js'

const jupiter = process.env.JUPITER_API_KEY
const helius = process.env.HELIUS_API_KEY
if (process.argv[2] !== '--confirm-internal-forecast-evaluation' || !jupiter || !helius) {
  throw new Error('Confirm internal Forecast evaluation and configure local Jupiter and Helius keys')
}
const signal = AbortSignal.timeout(35_000)
const service = new JupiterForecastService(jupiter)
const { markets } = await service.list(0, signal)
const market = markets.find((item) => item.lifecycle === 'closed')
assert(market, 'No eligible closed Forecast pair in the bounded catalog probe')
const proofs = await new HeliusMintVerifier(helius).verify(market.outcomes.map((item) => item.id), signal)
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
    devPrincipalId: owner, devAuthToken: token, host: '127.0.0.1', port: 3001, corsOrigins: [], jupiterForecastKey: jupiter } })
  const request = async (method: 'GET' | 'POST', path: string, payload?: object) => {
    const result = await app!.inject({ method, url: '/v1' + path, headers: { authorization: 'Bearer ' + token },
      ...(payload ? { payload } : {}) })
    assert(result.statusCode < 400, path + ' returned ' + result.statusCode)
    return result.json()
  }
  const selection = { provider: 'jupiter', market: market.eventId }
  const catalog = await request('POST', '/market-evidence', selection)
  assert.equal(catalog.status, 'identified')
  assert.equal(catalog.quoteAvailability, 'unavailable')
  assert.deepEqual((await request('POST', '/market-evidence', selection)).outcomes, catalog.outcomes)
  const outcome = catalog.outcomes.find((item: { outcome: string }) => item.outcome === 'Up')
  const { references } = await request('GET', '/market-references?instruments=' + outcome.id)
  assert.equal(references[0].price, null)
  const { collection } = await request('POST', '/simulations')
  const path = '/simulations/' + collection.id + '/scenarios'
  const source = { mode: 'scratch', asOf: new Date().toISOString(), asset: 'USDC', catalog: [outcome.id],
    buckets: [{ id: 'virtual', venue: 'jupiter', account: 'virtual', cash: '100' }] }
  const baseline = await request('POST', path + '/baseline', source)
  const input = { operations: [{ bucket: 'virtual', instrument: outcome.id, kind: 'buy', amount: '10', price: '0.4',
    abstract: true, fee: { mode: 'fixed', value: '0' } }], marks: [{ instrument: outcome.id, price: '0.5' }] }
  const evaluation = await request('POST', path + '/evaluate', { baselineToken: baseline.baselineToken, input })
  assert.equal(evaluation.funding[0].endingCash, '96')
  assert.equal(evaluation.bridge.endingValue, '101')
  const saved = await request('POST', path, { name: 'Jupiter closed market abstract validation',
    source: baseline.baselineSource, baselineToken: baseline.baselineToken, input })
  const frozen = await request('GET', path + '/' + saved.id)
  assert.deepEqual(frozen.baseline, saved.baseline)
  assert.deepEqual(frozen.input, saved.input)
  const savedEvaluation = await request('POST', path + '/evaluate', { scenarioId: saved.id })
  assert.equal(savedEvaluation.bridge.endingValue, '101')
  const proKey = process.env.COINGECKO_PRO_API_KEY || process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGEKCO_API_KEY
  const fx = proKey && process.argv.includes('--confirm-coingecko-evaluation')
    ? { current: await readUnderlyingReferences({ proKey }, signal),
      bitcoinDays: (await readUnderlyingHistory({ proKey }, 'bitcoin', 30, signal)).length } : null
  process.stdout.write(JSON.stringify({ market: market.eventId, lifecycle: market.lifecycle, denomination: 'USDC',
    marketQuotes: catalog.quoteAvailability, verifiedMints: proofs.length,
    scenario: { assumedExecution: true, assumedMark: true, endingCash: '96', endingValue: '101', frozen: true }, fx }, null, 2) + '\n')
} finally {
  await app?.close()
  await pool.end()
  await socket.stop()
  await pg.close()
}
