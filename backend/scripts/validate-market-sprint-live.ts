import { setTimeout as wait } from 'node:timers/promises'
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
const hyperliquid = new HyperliquidOutcomes()
async function acquireHyperliquid(underlying: 'BTC' | 'HYPE', side: 'yes' | 'no', explicitId?: string, cutoff = Date.now()) {
  const listings = await hyperliquid.discover(signal)
  const candidates = listings.filter((row) => row.underlying === underlying && (!explicitId || row.id === explicitId)).slice(0, 5)
  for (const candidate of candidates) {
    const listing = await hyperliquid.lookup(candidate.id, signal)
    const leg = listing.outcomes.find((item) => item.side === side)!
    const current = listing.quotes.find((item) => item.id === leg.id)
    if (!current) continue
    const through = Math.min(cutoff, current.retrievedAt.getTime())
    const recent = await hyperliquid.history(leg.id, through - 86_400_000, through, signal)
    const entry = recent.find((point) => Date.parse(point.at) < through && Number(point.price) > 0
      && Number(point.price) < 1 && !new Decimal(point.price).eq(current.price)
      && recent.some((later) => later.at > point.at))
    if (entry) return { listing, leg, current, recent, entry }
  }
  throw new Error('No eligible ' + underlying + ' market with a current reference and distinct historical samples among '
    + candidates.map((row) => row.id).join(', '))
}

async function acquire() {
  if (stable) {
    const selected = process.argv.slice(3).find((arg) => /^\d+$/.test(arg))
    const { listing: row, current, recent } = await acquireHyperliquid('BTC', 'yes', selected)
    return { market: row.id, retrievedAt: current.retrievedAt.toISOString(), observedAt: current.observedAt.toISOString(),
      opened: null, closed: row.deadline.toISOString(), price: current.price, title: row.title,
      yes: row.outcomes[0]!.id, no: row.outcomes[1]!.id, recent }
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
const withHype = stable && process.argv.includes('--with-hype')
const checkContinuous = process.argv.includes('--check-continuous')
const secondary = withHype ? {
  ...await acquireHyperliquid('HYPE', 'no', undefined, Date.parse(retrievedAt)), quantity: '7',
} : null
const from = new Date(Date.parse(secondary && secondary.entry.at < entry.at ? secondary.entry.at : entry.at) - 1).toISOString()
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
manifest.quotes = manifest.quotes.slice(0, 1)
if (secondary) {
  const { listing, leg } = secondary
  manifest.markets.push({ provider, asset, nativeMarket: listing.id, nativeEvent: listing.id, title: listing.title,
    eventTitle: listing.title, category: null, lifecycle: 'open', tradingOpensAt: null, tradingClosesAt: listing.deadline.toISOString(),
    resolvesAt: null, retrievedAt, source: 'authorized_capture', outcomes: listing.outcomes.map((item) => ({ instrument: item.id,
      name: item.side === 'yes' ? 'YES' : 'NO' })) })
  manifest.trades.push({ id: 'hypothetical-hype-entry', quoteIndex: manifest.quotes.length, quantity: secondary.quantity,
    direction: 'buy', assumedFee: '0' })
  manifest.quotes.push({ ...quote, nativeMarket: listing.id, instrument: leg.id, observedAt: secondary.entry.at,
    price: secondary.entry.price, retrievedAt: listing.retrievedAt.toISOString(), method: 'historical_close' })
  manifest.markets.at(-1)!.retrievedAt = listing.retrievedAt.toISOString()
  manifest.capturedAt = listing.retrievedAt.toISOString()
}
parseDemoDataset(manifest)
await writeFile(path, JSON.stringify(manifest), { mode: 0o600 })
const pg = new PGlite()
const socket = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port: 0, maxConnections: 8 })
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
  app = await buildApp({ database, config: { url, ssl: false, nodeEnv: checkContinuous ? 'development' : 'test', authMode: 'development',
    devPrincipalId: owner, devAuthToken: token, host: '127.0.0.1', port: 3001, corsOrigins: [],
    ...(checkContinuous ? { tracking: { accountIds: [], marketIntervalMs: 60_000, accountIntervalMs: 300_000, retentionDays: 1 } } : {}),
    coingeckoHyperliquidKey: key, manifoldEvaluationAuthorized: !stable, hyperliquidEvaluationAuthorized: stable, demoDataset: { path, allowFixture: false, cacheMs: 1000 } } })
  if (checkContinuous) await app.listen({ host: '127.0.0.1', port: 0 })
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
  const beforeMarked = new Decimal(historical).mul(10).plus(secondary ? new Decimal(secondary.entry.price).mul(secondary.quantity) : 0)
  assert.equal(before.allocation.byInstrument.denominator, beforeMarked.toFixed())
  const capabilities = (await request('GET', '/providers')).marketData
  assert(capabilities.some((row: { providerCode: string; enabled: boolean }) => row.providerCode === provider && row.enabled))
  let continuous = null
  if (checkContinuous) {
    await request('POST', portfolio + '/tracking/reconcile')
    for (let attempt = 0; attempt < 12; attempt++) {
      const tracking = await request('GET', portfolio + '/tracking')
      if (tracking.workerRunning && tracking.holdingsMarkets.length === manifest.markets.length
        && tracking.holdingsMarkets.every((market: { quoteStatus: string }) => ['observed', 'partial'].includes(market.quoteStatus))) {
        continuous = tracking.holdingsMarkets.map((market: { nativeMarket: string; quoteStatus: string; quoteAt: string }) => ({
          nativeMarket: market.nativeMarket, quoteStatus: market.quoteStatus, quoteAt: market.quoteAt,
        }))
        break
      }
      await wait(1000)
    }
    assert(continuous, 'Background worker did not observe the held markets')
  }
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
  const other = secondary ? await (async () => {
    const selected = await request('POST', '/market-evidence', { provider, market: secondary.listing.id })
    assert.equal(selected.status, 'identified')
    const id = selected.outcomes.find((outcome: { nativePosition: string }) => outcome.nativePosition === secondary.leg.id).id
    const current = (await request('GET', '/market-references?instruments=' + id)).references[0]
    assert(current.price)
    const history = await request('POST', '/market-references/history', { instrumentId: id, from, through: retrievedAt })
    const bars = history.observations.filter((row: { effectiveAt: string }) => row.effectiveAt >= secondary.entry.at)
      .sort((a: { effectiveAt: string }, b: { effectiveAt: string }) => a.effectiveAt.localeCompare(b.effectiveAt))
    assert(bars.length > 1)
    return { id, current, bars, count: history.observations.length, ...secondary }
  })() : null
  const expectedMark = new Decimal(current.price).mul(10).plus(other ? new Decimal(other.current.price).mul(other.quantity) : 0)
  const expected = new Decimal(100).plus(expectedMark.minus(beforeMarked)).toFixed()
  const imported = await request('POST', '/market-references/history', { instrumentId: id, from, through: retrievedAt })
  assert(imported.observations.length > 1)
  const { collection } = await request('POST', '/simulations')
  const scenarios = '/simulations/' + collection.id + '/scenarios'
  const baseline = await request('POST', scenarios + '/baseline', { mode: 'scratch', asOf: new Date().toISOString(), asset,
    catalog: stable ? [...selected.outcomes.map((leg: { id: string }) => leg.id), ...(other ? [other.id] : [])] : [id], buckets: [{ id: 'virtual', venue: provider, account: 'virtual', cash: '100' }] })
  const input = { operations: [{ bucket: 'virtual', instrument: id, kind: 'buy', amount: '10',
    price: current.price, fee: { mode: 'fixed', value: '0' } },
    ...(other ? [{ bucket: 'virtual', instrument: other.id, kind: 'buy', amount: other.quantity,
      price: other.current.price, fee: { mode: 'fixed', value: '0' } }] : [])],
    ...(stable ? { rules: [{ id: 'hypothetical-touch', yes: id,
      no: selected.outcomes.find((leg: { nativePosition: string }) => leg.nativePosition === no).id, asset, unitPayout: '1' }] } : {}) }
  const scenario = await request('POST', scenarios + '/evaluate', { baselineToken: baseline.baselineToken, input })
  assert.equal(scenario.bridge.endingValue, '100')
  if (stable && !other) {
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
      exits: [{ at: last.effectiveAt, quantity: '10', execution: reference, fee: { mode: 'zero' } }] },
      ...(other ? [{ id: 'live-hype-outcome', instrumentId: other.id, bucket: 'virtual', allowUnverifiedWindow: true,
        entry: { at: other.bars[0].effectiveAt, execution: reference, size: { mode: 'quantity', value: other.quantity }, fee: { mode: 'zero' } },
        exits: [{ at: other.bars.at(-1).effectiveAt, quantity: other.quantity, execution: reference, fee: { mode: 'zero' } }] }] : [])] })
  const replayExpected = new Decimal(100).plus(new Decimal(last.price).minus(first[0].price).mul(10))
    .plus(other ? new Decimal(other.bars.at(-1).price).minus(other.bars[0].price).mul(other.quantity) : 0).toFixed()
  assert.equal(preview.result.summary.ending, replayExpected)
  const record = await request('POST', replay, { name: 'Observed outcome simulation', previewToken: preview.previewToken })
  const readback = await request('GET', replay + '/' + record.id)
  assert.equal(readback.result.summary.ending, replayExpected)
  assert.equal(exposure.allocation.byInstrument.denominator, expectedMark.toFixed())
  const holdings = accounting.holdings ?? accounting.positions
  const holding = holdings.find((row: { quantity: string }) => row.quantity === '10')
  assert.equal(holdings.length, other ? 2 : 1)
  const cash = accounting.cash.find((item: { asset: string }) => item.asset === asset)
  assert.equal(holdings.reduce((amount: Decimal, row: { marketValue: string }) => amount.plus(row.marketValue), new Decimal(cash.balance)).toFixed(), expected)
  const perf = await request('GET', portfolio + '/analytics/performance?' +
    new URLSearchParams({ asset, asOf: new Date().toISOString(), from }))
  const btc = stable && key ? await request('GET', '/market-evidence/hyperliquid/' + market + '/underlying') : undefined
  const hype = other && key ? await request('GET', '/market-evidence/hyperliquid/' + other.listing.id + '/underlying') : undefined
  if (hype) assert.equal(hype.contract.settlementReference, 'HYPE-USDC perpetual mark')
  process.stdout.write(JSON.stringify({ market, unit: asset, price: current.price, historical,
    count: imported.observations.length, scenario: frozen.bridge.endingValue,
    secondary: other ? { market: other.listing.id, underlying: other.listing.underlying, midpoint: other.current.price,
      history: other.count, quantity: other.quantity, executionPrice: other.entry.price } : null,
    scenarioConditionalPayout: stable && !other ? { best: frozen.settlement.conditional.result.best.payout,
      worst: frozen.settlement.conditional.result.worst.payout, authority: frozen.settlement.conditional.authority } : null,
    demo: { expected, initialValue: '100', previousExposure: before.allocation.byInstrument.denominator, exposure: exposure.allocation.byInstrument.denominator, holding: holding?.quantity ?? null },
    btcContext: btc ? { quote: btc.underlying.quote, volatility: btc.underlying.volatility, history: btc.underlying.history.length, contract: btc.contract } : null,
    hypeContext: hype ? { quote: hype.underlying.quote, volatility: hype.underlying.volatility, history: hype.underlying.history.length, contract: hype.contract } : null,
    refresh: refreshed.refresh, continuous, liquidity: current.liquidity,
    replay: { ending: readback.result.summary.ending, frozen: true },
    demoPerformance: { twr: perf.returns?.twr?.value ?? null } }, null, 2) + '\n')
} finally {
  await app?.close()
  await pool.end()
  await socket.stop()
  await pg.close()
  await rm(dir, { recursive: true, force: true })
}
