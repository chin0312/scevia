import { providerCredential } from '../src/providers/credentials.js'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Decimal } from 'decimal.js'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { HyperliquidOutcomes } from '../src/providers/hyperliquid/outcomes.js'
import { ManifoldMarketData, manifoldPrice } from '../src/providers/manifold/market-data.js'
import { parseDemoDataset } from '../src/demo/dataset.js'
import { createDatabase } from '../src/db/client.js'
import { runMigrations } from '../src/db/migrate.js'
import { users } from '../src/db/schema.js'
import { buildApp } from '../src/http/app.js'

const flag = process.argv[2]
const stable = flag === '--confirm-internal-hyperliquid-evaluation'
if (!stable && flag !== '--confirm-internal-play-money-evaluation') throw new Error('Confirm the intended internal evaluation')
const provider = stable ? 'hyperliquid' : 'manifold'
const asset = stable ? 'USDC' : 'MANA'
const signal = AbortSignal.timeout(30_000)
async function acquire() {
  if (stable) {
    const service = new HyperliquidOutcomes()
    const listings = await service.discover(signal)
    const selected = process.argv[3] ?? listings.find((row) => row.threshold === '70000')?.id
    assert(selected)
    const row = await service.lookup(selected, signal)
    const yes = row.outcomes[0]!.id
    const current = row.quotes.find((item) => item.id === yes)
    assert(current)
    const recent = await service.history(yes, Date.now() - 86_400_000, current.retrievedAt.getTime(), signal)
    return { market: row.id, retrievedAt: current.retrievedAt.toISOString(), observedAt: current.observedAt.toISOString(),
      opened: null, closed: row.deadline.toISOString(), price: current.price, title: row.title,
      yes, no: row.outcomes[1]!.id, recent }
  }
  const service = new ManifoldMarketData()
  const listings = await service.discover('bitcoin', signal)
  const chosen = listings[0]
  assert(chosen)
  const listed = await service.lookup(chosen.id, signal)
  const historical = await service.history(listed.id, Math.max(listed.createdTime, Date.now() - 86_400_000), Date.now(), null, signal)
  return { market: listed.id, retrievedAt: listed.retrievedAt.toISOString(), observedAt: null,
    opened: new Date(listed.createdTime).toISOString(), closed: new Date(listed.closeTime).toISOString(),
    price: manifoldPrice(listed.probability, 'yes'), title: listed.question, yes: listed.id + ':yes', no: listed.id + ':no',
    recent: historical.points.map((point) => ({ at: point.at, price: manifoldPrice(point.probability, 'yes') })) }
}
const { market, retrievedAt, observedAt, opened, closed, price, title, yes, no, recent } = await acquire()
const history = [...new Map(recent.map((point) => [point.at, point])).values()].sort((a, b) => a.at.localeCompare(b.at))
const entry = history.find((point) => point.at < retrievedAt && Number(point.price) > 0 && Number(point.price) < 1
  && !new Decimal(point.price).eq(price))
assert(entry, 'No distinct eligible historical sample')
const from = new Date(Date.parse(entry.at) - 1).toISOString()
const historical = entry.price
const duration = Date.parse(retrievedAt) - Date.parse(entry.at)
assert(duration > 0 && duration < 86_400_000)
const key = process.argv.includes('--confirm-coingecko-evaluation') ? providerCredential('coingecko') : undefined
const dir = await mkdtemp(join(tmpdir(), 'scevia-mana-'))
const path = join(dir, 'demo.json')
const quote = { provider, nativeMarket: market, instrument: yes, source: 'authorized_capture' }
const manifest = { evidenceKind: 'authorized_capture', capturedAt: retrievedAt,
  markets: [{ provider, asset, nativeMarket: market, nativeEvent: market, title,
    eventTitle: title, category: null, lifecycle: 'open', tradingOpensAt: opened, tradingClosesAt: closed,
    resolvesAt: null, retrievedAt, source: 'authorized_capture', outcomes: [{ instrument: yes, name: 'YES' }, { instrument: no, name: 'NO' }] }],
  quotes: [{ ...quote, price: historical, observedAt: entry.at, retrievedAt, method: stable ? 'historical_close' : 'post_trade_reference' },
    { ...quote, price, observedAt, retrievedAt, method: stable ? 'book_midpoint' : 'indicative_cpmm_reference' }],
  capital: [{ provider, asset, openedAt: from, amount: '100' }],
  trades: [{ id: 'hypothetical-entry', quoteIndex: 0, quantity: '10', direction: 'buy', assumedFee: '0' }] }
parseDemoDataset(manifest)
await writeFile(path, JSON.stringify({ ...manifest, quotes: manifest.quotes.slice(0, 1) }), { mode: 0o600 })
const pg = new PGlite()
const socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port: 0 })
let port = 0
socket.addEventListener('listening', (event) => { port = (event as CustomEvent<{ port: number }>).detail.port }, { once: true })
await socket.start()
const url = 'postgresql://postgres:postgres@127.0.0.1:' + port + '/postgres'
const { database, pool } = createDatabase({ url, ssl: false })
const owner = '00000000-0000-4000-8000-000000000001'
const token = 'isolated-manifold-play-money-validation'
let app: Awaited<ReturnType<typeof buildApp>> | undefined
try {
  await runMigrations(database)
  await database.insert(users).values({ id: owner, authSubject: 'manifold-evaluation' })
  app = await buildApp({ database, config: { url, ssl: false, nodeEnv: 'test', authMode: 'development',
    devPrincipalId: owner, devAuthToken: token, host: '127.0.0.1', port: 3001, corsOrigins: [],
    coingeckoHyperliquidKey: key, manifoldEvaluationAuthorized: !stable, hyperliquidEvaluationAuthorized: stable, demoDataset: { path, allowFixture: false, cacheMs: 1000 } } })
  const request = async (method: 'GET' | 'POST', endpoint: string, payload?: object) => {
    const response = await app!.inject({ method, url: '/v1' + endpoint, headers: { authorization: 'Bearer ' + token },
      ...(payload ? { payload } : {}) })
    assert(response.statusCode < 400, endpoint + ' ' + response.statusCode + ' ' + response.body.slice(0, 500))
    return response.json()
  }
  const demo = await request('POST', '/demo', {})
  const portfolio = '/portfolios/' + demo.portfolioId
  const exposureAtNow = () => request('GET', portfolio + '/analytics/exposure?' +
    new URLSearchParams({ asset, asOf: new Date().toISOString() }))
  const before = await exposureAtNow()
  assert.equal(before.allocation.byInstrument.denominator, new Decimal(historical).mul(10).toFixed())
  const capabilities = (await request('GET', '/providers')).marketData
  assert(capabilities.some((row: { providerCode: string; enabled: boolean }) => row.providerCode === provider && row.enabled))
  const refreshed = await request('POST', '/demo/refresh', { portfolioId: demo.portfolioId, revision: demo.revision })
  assert(['observed', 'partial'].includes(refreshed.refresh[0].status))
  assert.deepEqual(refreshed.trades, demo.trades)
  assert.equal(refreshed.portfolioId, demo.portfolioId)
  const accounting = await request('GET', portfolio + '/accounting?view=detail')
  const exposure = await exposureAtNow()
  const selected = await request('POST', '/market-evidence', { provider, market })
  assert.equal(selected.status, 'identified')
  const id = selected.outcomes.find((leg: { nativePosition: string }) => leg.nativePosition === yes).id
  const current = (await request('GET', '/market-references?instruments=' + id)).references[0]
  assert(current.price)
  const expected = new Decimal(100).plus(new Decimal(current.price).minus(historical).mul(10)).toFixed()
  const imported = await request('POST', '/market-references/history', { instrumentId: id, from, through: retrievedAt })
  assert(imported.observations.length > 1)
  const { collection } = await request('POST', '/simulations')
  const scenarios = '/simulations/' + collection.id + '/scenarios'
  const baseline = await request('POST', scenarios + '/baseline', { mode: 'scratch', asOf: new Date().toISOString(), asset,
    catalog: stable ? selected.outcomes.map((leg: { id: string }) => leg.id) : [id], buckets: [{ id: 'virtual', venue: provider, account: 'virtual', cash: '100' }] })
  const input = { operations: [{ bucket: 'virtual', instrument: id, kind: 'buy', amount: '10',
    price: current.price, fee: { mode: 'fixed', value: '0' } }],
    ...(stable ? { rules: [{ id: 'hypothetical-touch', yes: id,
      no: selected.outcomes.find((leg: { nativePosition: string }) => leg.nativePosition === no).id, asset, unitPayout: '1' }] } : {}) }
  const scenario = await request('POST', scenarios + '/evaluate', { baselineToken: baseline.baselineToken, input })
  assert.equal(scenario.bridge.endingValue, '100')
  if (stable) {
    assert.equal(scenario.settlement.conditional.result.status, 'exact')
    assert.equal(scenario.settlement.conditional.result.worst.payout, '0')
    assert.equal(scenario.settlement.conditional.result.best.payout, '10')
    assert.equal(scenario.settlement.verified.result.status, 'unavailable')
  }
  const saved = await request('POST', scenarios, { name: 'Live outcome reference', source: baseline.baselineSource,
    baselineToken: baseline.baselineToken, input })
  const frozen = await request('POST', scenarios + '/evaluate', { scenarioId: saved.id })
  assert.equal(frozen.bridge.endingValue, '100')
  const replay = '/simulations/' + collection.id + '/replays'
  const first = imported.observations.filter((row: { effectiveAt: string }) => row.effectiveAt >= entry.at)
    .sort((a: { effectiveAt: string }, b: { effectiveAt: string }) => a.effectiveAt.localeCompare(b.effectiveAt))
  const last = first.at(-1)
  const reference = { mode: 'reference', maxAgeSeconds: 0 }
  const preview = await request('POST', replay + '/evaluate', { version: 1, from, through: retrievedAt, currency: asset,
    buckets: [{ id: 'virtual', venue: provider, asset, capital: '100' }],
    positions: [{ id: 'live-outcome', instrumentId: id, bucket: 'virtual', allowUnverifiedWindow: stable,
      entry: { at: first[0].effectiveAt, execution: reference, size: { mode: 'quantity', value: '10' }, fee: { mode: 'zero' } },
      exits: [{ at: last.effectiveAt, quantity: '10', execution: reference, fee: { mode: 'zero' } }] }] })
  const replayExpected = new Decimal(100).plus(new Decimal(last.price).minus(first[0].price).mul(10)).toFixed()
  assert.equal(preview.result.summary.ending, replayExpected)
  const record = await request('POST', replay, { name: 'Observed outcome simulation', previewToken: preview.previewToken })
  const readback = await request('GET', replay + '/' + record.id)
  assert.equal(readback.result.summary.ending, replayExpected)
  assert.equal(exposure.allocation.byInstrument.denominator, new Decimal(current.price).mul(10).toFixed())
  const holding = accounting.holdings?.[0] ?? accounting.positions?.[0]
  const cash = accounting.cash.find((item: { asset: string }) => item.asset === asset)
  assert.equal(new Decimal(cash.balance).plus(holding.marketValue).toFixed(), expected)
  const perf = await request('GET', portfolio + '/analytics/performance?' +
    new URLSearchParams({ asset, asOf: new Date().toISOString(), from }))
  const btc = stable && key ? await request('GET', '/market-evidence/hyperliquid/' + market + '/underlying') : undefined
  process.stdout.write(JSON.stringify({ market, unit: asset, price: current.price, historical,
    count: imported.observations.length, scenario: frozen.bridge.endingValue,
    scenarioConditionalPayout: stable ? { best: frozen.settlement.conditional.result.best.payout,
      worst: frozen.settlement.conditional.result.worst.payout, authority: frozen.settlement.conditional.authority } : null,
    demo: { expected, initialValue: '100', previousExposure: before.allocation.byInstrument.denominator, exposure: exposure.allocation.byInstrument.denominator, holding: holding?.quantity ?? null },
    btcContext: btc ? { quote: btc.underlying.quote, volatility: btc.underlying.volatility, history: btc.underlying.history.length, contract: btc.contract } : null,
    refresh: refreshed.refresh, liquidity: current.liquidity,
    replay: { ending: readback.result.summary.ending, frozen: true },
    demoPerformance: { twr: perf.returns?.twr?.value ?? null } }, null, 2) + '\n')
} finally {
  await app?.close()
  await pool.end()
  await socket.stop()
  await pg.close()
  await rm(dir, { recursive: true, force: true })
}
