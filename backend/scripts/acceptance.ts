/**
 * Integrated backend acceptance runner.
 *
 * Runs the 23-step product journey against the ordinary listening server, through public HTTP routes only:
 *
 *   npm run build && npm run acceptance -- --plan .local-demo/acceptance/plan.json --spawn
 *
 * `--spawn` starts the server with the normal startup command (`npm start`), restarts it at step 20 and stops it at
 * the end. Without `--spawn` the runner uses an already listening server (SCEVIA_ACCEPTANCE_URL, default
 * http://127.0.0.1:3011) and step 20 is reported as not run. The bearer token is read from DEV_AUTH_TOKEN (process
 * environment or backend/.env) and is never printed. The plan lists the native instruments, stress scenarios,
 * scenario operations and replay configurations to use (see docs/ACCEPTANCE.md); every capital, execution and fee
 * figure in it is an explicit hypothetical assumption. A step passes only on actual financial results: an HTTP 200
 * that carries an unavailable value fails the step.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Decimal } from 'decimal.js'
import { config as loadEnv } from 'dotenv'

loadEnv({ quiet: true })
const { values: args } = parseArgs({ options: { plan: { type: 'string' }, spawn: { type: 'boolean', default: false },
  report: { type: 'string' }, regression: { type: 'boolean', default: false } } })
if (!args.plan) throw new Error('usage: acceptance --plan <plan.json> [--spawn] [--report out.json] [--regression]')
const plan = JSON.parse(readFileSync(args.plan, 'utf8')) as Plan
const base = (process.env.SCEVIA_ACCEPTANCE_URL ?? 'http://127.0.0.1:' + (process.env.PORT ?? '3011')).replace(/\/$/, '')
const token = process.env.DEV_AUTH_TOKEN
if (!token) throw new Error('DEV_AUTH_TOKEN is required')

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Plan = {
  currency: string
  reportingFrom: string
  /** Genuine native markets to register through POST /v1/market-evidence, at least two per mandatory venue. */
  markets: { provider: 'polymarket' | 'kalshi' | 'hyperliquid' | 'jupiter'; market: string; source?: 'native'; follow?: boolean }[]
  history: { from: string; through: string }
  fallback?: { instrumentId: string; source: 'predexon' | 'prediction' }[]
  discovery: { polymarket: string; kalshi: string; jupiter: string }
  stress: Json
  portfolioScenario: { asset: string; venues: string[]; operations: Json[] }
  independentScenario: { baseline: Json; operations: Json[]; marks?: Json[] }
  replay: { research: Json; knowledge: Json; variant: Json; expectedReportingFlows: string }
  jupiterAccount?: string
  jupiterPortfolio?: string
  upgrade?: { dump: string; scratchDatabaseUrl: string }
}
type Step = { step: number; name: string; status: 'pass' | 'fail' | 'not_run'; details: Json }
const steps: Step[] = []
let server: ChildProcess | null = null
const state: Json = {}

async function call(method: string, path: string, body?: unknown, timeoutMs = 120_000, attempt = 0): Promise<Json> {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await response.text()
  const json = text ? JSON.parse(text) : null
  // Routes carry per-minute request budgets. The runner waits them out instead of failing a step on pacing.
  if (response.status === 429 && attempt < 3) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(5, Number(response.headers.get('retry-after') ?? 60)) * 1000 + 1000))
    return call(method, path, body, timeoutMs, attempt + 1)
  }
  if (!response.ok) throw new Error(method + ' ' + path.split('?')[0] + ' → ' + response.status + ' ' + JSON.stringify(json?.error ?? json).slice(0, 300))
  return json
}
const v1 = (method: string, path: string, body?: unknown, timeoutMs?: number) => call(method, '/v1' + path, body, timeoutMs)
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message) }
const known = (value: unknown, label: string) => { check(value !== null && value !== undefined, label + ' unavailable'); return String(value) }
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

async function run(step: number, name: string, body: () => Promise<Json>) {
  const started = Date.now()
  try {
    const details = await body()
    steps.push({ step, name, status: 'pass', details })
    console.log(`✓ ${String(step).padStart(2)} ${name} (${Date.now() - started} ms)`)
  } catch (error) {
    steps.push({ step, name, status: 'fail', details: { error: error instanceof Error ? error.message : String(error) } })
    console.log(`✗ ${String(step).padStart(2)} ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
const skip = (step: number, name: string, reason: string) => {
  steps.push({ step, name, status: 'not_run', details: { reason } })
  console.log(`- ${String(step).padStart(2)} ${name}: not run (${reason})`)
}

async function waitHealthy(limitMs = 90_000) {
  const until = Date.now() + limitMs
  while (Date.now() < until) {
    try { if ((await fetch(base + '/healthz', { signal: AbortSignal.timeout(2000) })).ok) return } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error('server_not_healthy')
}
function startServer() {
  server = spawn('npm', ['start'], { stdio: ['ignore', 'ignore', 'inherit'], env: process.env })
  return waitHealthy()
}
async function stopServer() {
  if (!server) return
  const exited = new Promise((resolve) => server!.once('exit', resolve))
  server.kill('SIGTERM')
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))])
  server = null
}

async function main() {
  await run(1, 'Start the ordinary backend', async () => {
    if (args.spawn) await startServer()
    else await waitHealthy(5000)
    const providers = await v1('GET', '/providers')
    const ready = await call('GET', '/readyz')
    return { mode: args.spawn ? 'npm start' : 'existing listener', ready: ready.status, solanaStream: providers.solanaIngestion?.stream?.status ?? null }
  })

  await run(2, 'Discover and register genuine markets from all four venues', async () => {
    const polymarket = await call('GET', '/v1/market-data/search?' + new URLSearchParams({ q: plan.discovery.polymarket, limit: '3' }))
    const kalshi = await call('GET', '/v1/market-catalog/kalshi/search?' + new URLSearchParams({ q: plan.discovery.kalshi }))
    const jupiter = await v1('GET', '/market-evidence/jupiter-prediction?' + new URLSearchParams({ q: plan.discovery.jupiter }))
    const hyperliquid = await v1('GET', '/market-evidence/hyperliquid')
    const count = (value: Json) => (value?.items ?? value?.events ?? value?.markets ?? value?.outcomes ?? value?.data ?? []).length
    const discovered = { polymarket: count(polymarket), kalshi: count(kalshi), jupiter: count(jupiter), hyperliquid: count(hyperliquid) }
    for (const [venue, total] of Object.entries(discovered)) check(total > 0, venue + ' discovery returned no markets')
    const registered: Json = {}
    state.instruments = {} as Record<string, string[]>
    for (const item of plan.markets) {
      const row = await v1('POST', '/market-evidence', item, 60_000)
      check(row.status !== 'unavailable' && row.outcomes?.length >= 2, item.provider + ' ' + item.market + ' registration ' + row.status)
      ;(registered[item.provider] ??= []).push({ market: item.market, marketId: row.marketId, status: row.status, quotes: row.quoteAvailability,
        outcomes: row.outcomes.map((outcome: Json) => ({ id: outcome.id, outcome: outcome.outcome, denomination: outcome.denomination })) })
      ;(state.instruments[item.provider] ??= []).push(...row.outcomes.map((outcome: Json) => outcome.id))
    }
    const references: Json = {}
    for (const venue of ['polymarket', 'kalshi', 'hyperliquid', 'jupiter']) {
      check((registered[venue] ?? []).length >= 2, venue + ' needs at least two registered markets')
      const page = await v1('GET', '/market-references?instruments=' + state.instruments[venue].join(','))
      check(page.references.every((row: Json) => row.provider === venue), venue + ' references are not native ' + venue + ' instruments')
      references[venue] = page.references.map((row: Json) => ({ id: row.id, market: row.nativeMarket, asset: row.asset, lifecycle: row.lifecycle,
        availability: row.availability, price: row.price, source: row.source, observedAt: row.observedAt, retrievedAt: row.retrievedAt }))
      check(page.references.some((row: Json) => row.availability === 'recent_reference'), venue + ' has no recent current reference')
    }
    return { discovered, registered, references }
  })

  await run(3, 'Acquire and persist current and historical observations', async () => {
    const history: Json = {}
    for (const [venue, ids] of Object.entries(state.instruments) as Array<[string, string[]]>) {
      history[venue] = []
      for (const instrumentId of ids) {
        const page = await v1('POST', '/market-references/history', { instrumentId, from: plan.history.from, through: plan.history.through })
        history[venue].push({ instrumentId, coverage: page.coverage, observations: page.observations.length,
          methods: [...new Set(page.observations.map((row: Json) => row.method + ':' + row.source))], valuation: page.valuation?.methodology ?? null })
      }
      check(history[venue].some((row: Json) => row.observations > 0), venue + ' has no persisted historical observations')
    }
    const fallback = []
    for (const item of plan.fallback ?? []) {
      try {
        const page = await v1('POST', '/market-references/history', { instrumentId: item.instrumentId, from: plan.history.from, through: plan.history.through, source: item.source })
        fallback.push({ ...item, status: 'ok', observations: page.observations.length, partialCoverage: page.partialCoverage ?? null })
      } catch (error) { fallback.push({ ...item, status: 'unavailable', error: (error as Error).message }) }
    }
    return { history, fallback }
  })

  await run(4, 'Initialize the four-venue Demo', async () => {
    let demo = await v1('GET', '/demo')
    if (!demo.portfolioId) demo = await v1('POST', '/demo', {})
    check(demo.portfolioId, 'demo_unavailable')
    state.demo = demo.portfolioId
    state.demoRevision = demo.revision
    return { portfolioId: demo.portfolioId, revision: demo.revision, capturedAt: demo.capturedAt, mode: demo.mode }
  })
  const root = () => '/portfolios/' + state.demo

  await run(5, 'Verify all native balances', async () => {
    const accounting = await v1('GET', root() + '/accounting?view=detail')
    state.accounting = accounting
    const venues = new Set(accounting.cash.map((row: Json) => row.venue))
    for (const venue of ['polymarket', 'kalshi', 'hyperliquid', 'jupiter']) check(venues.has(venue), venue + ' has no Demo cash account')
    for (const row of accounting.cash) { known(row.balance, row.venue + ' balance'); known(row.portfolioValue, row.venue + ' value') }
    for (const row of accounting.holdings) known(row.mark, row.venue + ' mark')
    return { cash: accounting.cash.map((row: Json) => ({ venue: row.venue, asset: row.asset, balance: row.balance, value: row.portfolioValue })),
      holdings: accounting.holdings.map((row: Json) => ({ venue: row.venue, quantity: row.quantity, basis: row.basis, mark: row.mark, markStatus: row.markStatus })) }
  })

  await run(6, 'Verify actual consolidated reporting', async () => {
    const asOf = new Date(Date.now() - 1000).toISOString()
    const report = await v1('GET', root() + '/analytics/reporting-performance?' + new URLSearchParams({ from: plan.reportingFrom, asOf, currency: plan.currency }))
    const ending = known(report.ending?.completeValue, 'consolidated ending NAV')
    // NAV equals the sum of native values at their point-in-time references.
    const recomputed = report.ending.components.reduce((sum: Decimal, row: Json) => sum.plus(new Decimal(known(row.value, row.asset)).mul(known(row.reference.rate, row.asset + ' rate'))), new Decimal(0))
    check(recomputed.minus(ending).abs().lt('0.000001'), 'consolidated NAV does not equal its components')
    return { currency: plan.currency, opening: report.opening.completeValue, ending, twr: report.twr, twrUnavailableReason: report.twrUnavailableReason,
      maximumDrawdown: report.maximumDrawdown, components: report.ending.components.map((row: Json) => ({ asset: row.asset, value: row.value, rate: row.reference.rate })) }
  })

  await run(7, 'Read Overview', async () => {
    const asOf = new Date().toISOString()
    const denominations = await v1('GET', root() + '/analytics/denominations?asOf=' + encodeURIComponent(asOf))
    for (const group of denominations.groups) known(group.value, group.asset + ' denomination value')
    const summary = await v1('GET', root() + '/accounting?view=summary')
    check(summary.discrepancyCount === 0, 'Demo accounting has ' + summary.discrepancyCount + ' discrepancies')
    return { groups: denominations.groups.map((row: Json) => ({ asset: row.asset, value: row.value })),
      accounting: { status: summary.status, replayStatus: summary.replayStatus, discrepancies: summary.discrepancyCount, accounts: summary.accountCoverage } }
  })

  await run(8, 'Read Analytics', async () => {
    const asOf = new Date(Date.now() - 1000).toISOString()
    const result: Json = {}
    for (const asset of [...new Set(state.accounting.cash.map((row: Json) => row.asset))] as string[]) {
      // Performance is per settlement asset over the accounts that hold it.
      const accounts = state.accounting.cash.filter((row: Json) => row.asset === asset).map((row: Json) => row.account).join(',')
      const performance = await v1('GET', root() + '/analytics/performance?' + new URLSearchParams({ from: plan.reportingFrom, asOf, asset, accounts }))
      result[asset] = { accounts: accounts.split(',').length, opening: performance.opening.value, ending: performance.ending.value,
        netInvestmentGain: known(performance.bridge?.netInvestmentGain?.value, asset + ' net investment gain'),
        twr: performance.returns?.twr?.value ?? null, twrReason: performance.returns?.twr?.reason ?? null,
        maximumDrawdown: performance.returns?.maximumDrawdown?.value ?? null }
    }
    return result
  })

  await run(9, 'Read Risk', async () => {
    const asOf = new Date().toISOString()
    const result: Json = {}
    for (const asset of [...new Set(state.accounting.holdings.map((row: Json) => row.asset))] as string[]) {
      const exposure = await v1('GET', root() + '/analytics/exposure?' + new URLSearchParams({ asset, asOf }))
      const settlement = exposure.settlement.result
      check(settlement.status === 'exact', asset + ' settlement risk ' + settlement.status + ' ' + (settlement.reason ?? ''))
      result[asset] = { worst: settlement.worst.payout, best: settlement.best.payout, downside: settlement.downside, instruments: exposure.exposure.instruments.length }
    }
    return result
  })

  await run(10, 'Run multi-position CoinGecko stress with actual payoff results', async () => {
    const run = await v1('POST', root() + '/analytics/underlying-stress', plan.stress)
    check(run.buckets?.length >= 2, 'stress did not evaluate multiple settlement-asset buckets')
    for (const item of run.consolidated) known(item.worst, item.label + ' consolidated worst')
    const positions = run.buckets.reduce((sum: number, bucket: Json) => sum + bucket.exposureByUnderlying.positions, 0)
    check(positions >= 2, 'fewer than two mapped positions')
    state.stress = run
    return { id: run.id, revision: run.revision, spot: run.spot.rate, mappedPositions: positions,
      consolidated: run.consolidated.map((row: Json) => ({ label: row.label, worst: row.worst, best: row.best, worstNet: row.worstNetOfBasis, bestNet: row.bestNetOfBasis })) }
  })

  await run(11, 'Run portfolio-based Scenario Lab', async () => {
    const asOf = new Date().toISOString()
    const accounts = state.accounting.cash.filter((row: Json) => plan.portfolioScenario.venues.includes(row.venue) && row.asset === plan.portfolioScenario.asset)
    const baseline = await v1('POST', root() + '/scenarios/baseline', { mode: 'actual', asset: plan.portfolioScenario.asset, asOf, accounts: accounts.map((row: Json) => row.account) })
    const resolve = (op: Json) => {
      const account = accounts.find((row: Json) => row.venue === op.venue)
      const holding = state.accounting.holdings.find((row: Json) => row.venue === op.venue && row.asset === plan.portfolioScenario.asset)
      const { venue: _venue, ...rest } = op
      return { ...rest, bucket: JSON.stringify([op.venue, account.account]), instrument: holding.instrument }
    }
    const created = await v1('POST', root() + '/scenarios', { name: 'Acceptance portfolio scenario', source: baseline.baselineSource,
      baselineToken: baseline.baselineToken, input: { operations: plan.portfolioScenario.operations.map(resolve) } })
    const result = await v1('POST', root() + '/scenarios/evaluate', { scenarioId: created.id })
    check(result.status === 'calculated', 'portfolio scenario ' + result.status + ' ' + JSON.stringify(result.availability))
    state.portfolioScenario = { id: created.id, result }
    return { id: created.id, bridge: result.bridge, settlement: result.settlement.conditional?.result?.status ?? result.settlement.verified?.result?.status }
  })

  await run(12, 'Run independent Scenario Lab', async () => {
    const collection = (await v1('GET', '/simulations')).collection?.id ?? (await v1('POST', '/simulations', {})).collection.id
    state.collection = collection
    const asOf = new Date().toISOString()
    const baseline = await v1('POST', '/simulations/' + collection + '/scenarios/baseline', { ...plan.independentScenario.baseline, asOf })
    const alias = (id: string) => baseline.instrumentAliases?.[id] ?? id
    const input = { operations: plan.independentScenario.operations.map((op) => ({ ...op, instrument: alias(op.instrument) })),
      marks: (plan.independentScenario.marks ?? []).map((row) => ({ ...row, instrument: alias(row.instrument) })) }
    const created = await v1('POST', '/simulations/' + collection + '/scenarios', { name: 'Acceptance independent scenario',
      source: baseline.baselineSource, baselineToken: baseline.baselineToken, input })
    const result = await v1('POST', '/simulations/' + collection + '/scenarios/evaluate', { scenarioId: created.id })
    check(result.status === 'calculated', 'independent scenario ' + result.status + ' ' + JSON.stringify(result.availability))
    state.independentScenario = { id: created.id, input, result }
    return { id: created.id, bridge: result.bridge, fees: result.operations.map((op: Json) => op.feeAmount) }
  })

  await run(13, 'Compare and freeze scenarios', async () => {
    const path = '/simulations/' + state.collection + '/scenarios'
    const copy = await v1('POST', path + '/' + state.independentScenario.id + '/duplicate', { name: 'Acceptance comparison copy' })
    const variant = { ...state.independentScenario.input, operations: state.independentScenario.input.operations.map((op: Json) => ({ ...op, fee: { mode: 'rate', value: '0.02' } })) }
    const updated = await v1('PATCH', path + '/' + copy.id, { revision: copy.revision, input: variant })
    const comparison = await v1('POST', path + '/compare', { scenarioIds: [state.independentScenario.id, updated.id] })
    const again = await v1('POST', path + '/evaluate', { scenarioId: state.independentScenario.id })
    check(same(again, state.independentScenario.result), 'saved scenario result changed on re-evaluation')
    return { compared: comparison.items?.map((row: Json) => ({ id: row.id, revision: row.revision, endingValue: row.result?.bridge?.endingValue ?? row.bridge?.endingValue ?? null })) ?? null,
      comparisonKeys: Object.keys(comparison), frozen: true }
  })

  await run(14, 'Run a genuine multi-venue Historical Replay', async () => {
    const path = '/simulations/' + state.collection + '/replays'
    const research = await v1('POST', path + '/evaluate', plan.replay.research)
    const knowledge = await v1('POST', path + '/evaluate', plan.replay.knowledge)
    const venues = new Set(research.configuration.buckets.map((row: Json) => row.venue))
    check(venues.size >= 4, 'replay covers fewer than four venues')
    check(research.result.status === 'evaluated', 'research replay ' + research.result.status)
    check(knowledge.result.status === 'evaluated', 'knowledge replay ' + knowledge.result.status + ' ' + JSON.stringify(knowledge.result.completeness?.missingOperations?.slice(0, 3)))
    state.replay = { research, knowledge }
    const summary = (value: Json) => ({ starting: value.result.summary.starting, ending: value.result.summary.ending, twr: value.result.summary.twr,
      maximumDrawdown: value.result.summary.maximumDrawdown, fees: value.result.summary.fees.reportingValue,
      quality: value.result.summary.performanceQuality })
    return { research: summary(research), knowledge: summary(knowledge) }
  })

  await run(15, 'Verify historical native and consolidated calculations', async () => {
    const result: Json = {}
    for (const [mode, value] of Object.entries(state.replay) as Array<[string, Json]>) {
      const summary = value.result.summary
      const gain = new Decimal(known(summary.ending, mode + ' ending')).minus(known(summary.starting, mode + ' starting')).minus(known(summary.investmentGain, mode + ' gain'))
      check(gain.minus(plan.replay.expectedReportingFlows).abs().lt('0.5'), mode + ' ending − starting − gain does not equal the converted cash flows')
      for (const native of value.result.native) known(native.ending.value, mode + ' native ' + native.asset)
      result[mode] = { convertedFlows: gain.toFixed(6), native: value.result.native.map((row: Json) => ({ asset: row.asset, opening: row.opening.value, ending: row.ending.value })) }
    }
    return result
  })

  await run(16, 'Save and retrieve frozen Replay', async () => {
    const path = '/simulations/' + state.collection + '/replays'
    const saved = []
    for (const [mode, value] of Object.entries(state.replay) as Array<[string, Json]>) {
      const row = await v1('POST', path, { name: 'Acceptance ' + mode, previewToken: value.previewToken })
      const read = await v1('GET', path + '/' + row.id)
      check(same(read.result, row.result) && same(read.configuration, row.configuration), mode + ' replay readback differs')
      saved.push({ mode, id: row.id, revision: row.revision })
    }
    const variant = await v1('POST', path + '/evaluate', plan.replay.variant)
    const variantSaved = await v1('POST', path, { name: 'Acceptance variant', previewToken: variant.previewToken })
    const comparison = await v1('POST', path + '/compare', { replayIds: [saved[0]!.id, variantSaved.id] })
    state.savedReplays = saved
    return { saved, comparison: { compatible: comparison.compatible, dimensions: comparison.dimensions } }
  })

  const before: Json = {}
  await run(17, 'Refresh the Demo through its ordinary endpoint', async () => {
    before.records = (await v1('GET', root() + '/accounting/records')).items.filter((row: Json) => row.acquisition === 'demo')
      .map((row: Json) => ({ id: row.original.id, type: row.original.type, quantity: row.original.quantity, price: row.original.price, fee: row.original.fee }))
    before.stress = await v1('GET', root() + '/analytics/underlying-stress/' + state.stress.id)
    before.replays = await Promise.all(state.savedReplays.map((row: Json) => v1('GET', '/simulations/' + state.collection + '/replays/' + row.id)))
    const demo = await v1('GET', '/demo')
    const marksBefore = state.accounting.holdings.map((row: Json) => row.markAt as string).sort().at(-1)
    const refreshed = await v1('POST', '/demo/refresh', { portfolioId: state.demo, revision: demo.revision })
    check(refreshed.refresh?.length > 0, 'Demo refresh attempted no runtime markets')
    check(refreshed.refresh.every((row: Json) => !['acquisition_unavailable', 'identity_conflict', 'provider_disabled'].includes(row.status)),
      'Demo refresh acquisition failed: ' + JSON.stringify(refreshed.refresh))
    const marksAfter = (await v1('GET', root() + '/accounting?view=detail')).holdings.map((row: Json) => row.markAt as string).sort().at(-1)
    check(marksAfter >= marksBefore, 'Demo marks moved backwards after refresh')
    return { revision: refreshed.revision, refresh: refreshed.refresh, refreshCoverage: refreshed.refreshCoverage, latestMarkBefore: marksBefore, latestMarkAfter: marksAfter }
  })

  await run(18, 'Verify hypothetical trades remain unchanged', async () => {
    const after = (await v1('GET', root() + '/accounting/records')).items.filter((row: Json) => row.acquisition === 'demo')
      .map((row: Json) => ({ id: row.original.id, type: row.original.type, quantity: row.original.quantity, price: row.original.price, fee: row.original.fee }))
    check(same(after, before.records), 'Demo hypothetical trades changed on refresh')
    return { trades: after.filter((row: Json) => ['buy', 'sell'].includes(row.type)).length }
  })

  await run(19, 'Verify frozen analytical results remain unchanged', async () => {
    const stress = await v1('GET', root() + '/analytics/underlying-stress/' + state.stress.id)
    check(same(stress, before.stress), 'frozen stress run changed')
    const replays = await Promise.all(state.savedReplays.map((row: Json) => v1('GET', '/simulations/' + state.collection + '/replays/' + row.id)))
    check(same(replays, before.replays), 'frozen replay changed')
    const scenario = await v1('POST', root() + '/scenarios/evaluate', { scenarioId: state.portfolioScenario.id })
    check(same(scenario, state.portfolioScenario.result), 'saved portfolio scenario changed after refresh')
    return { stress: stress.revision, replays: replays.map((row: Json) => row.revision), portfolioScenario: 'unchanged' }
  })

  if (!args.spawn) skip(20, 'Restart the backend worker and verify recovery', 'runner did not start the server (use --spawn)')
  else await run(20, 'Restart the backend worker and verify recovery', async () => {
    const providers = await v1('GET', '/providers')
    const prior = providers.solanaIngestion?.wallets?.[0]?.lastSuccessAt ?? null
    const marks = async () => (await v1('GET', root() + '/accounting?view=detail')).holdings.map((row: Json) => row.markAt as string).sort().at(-1)
    const markBefore = await marks()
    await stopServer()
    await startServer()
    // Recovery is shown only by work the new process did: marks and a stream heartbeat later than its start.
    const restartedAt = new Date().toISOString()
    const until = Date.now() + 240_000
    let stream: Json = null; let markAfter = markBefore
    while (Date.now() < until) {
      stream = (await v1('GET', '/providers')).solanaIngestion?.stream ?? null
      markAfter = await marks()
      if ((!stream || stream.status === 'subscribed' && stream.heartbeatAt > restartedAt) && markAfter > restartedAt) break
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    check(markAfter > restartedAt, 'tracking did not record a new mark after restart')
    check(!stream || stream.status === 'subscribed' && stream.heartbeatAt > restartedAt, 'Solana stream did not resubscribe after restart')
    return { restartedAt, solanaStream: stream?.status ?? 'disabled', solanaHeartbeatAfter: stream?.heartbeatAt ?? null,
      solanaLastSuccessBefore: prior, markBefore, markAfter }
  })

  if (!plan.jupiterAccount) skip(21, 'Run the approved Jupiter account reconciliation workflow', 'no jupiterAccount in plan')
  else await run(21, 'Run the approved Jupiter account reconciliation workflow', async () => {
    let sync: Json = null
    for (let attempt = 0; attempt < 6 && !sync; attempt++) {
      try { sync = await v1('POST', '/provider-accounts/' + plan.jupiterAccount + '/sync?scope=history', {}, 300_000) }
      catch (error) {
        if (!/sync_already_running|rate_limited/.test((error as Error).message)) throw error
        await new Promise((resolve) => setTimeout(resolve, 20_000))
      }
    }
    check(sync && sync.status === 'complete', 'Jupiter history sync did not complete')
    // Every persisted fill must carry chain-verified notional, and the canonical replay must have no discrepancy for this account.
    const portfolio = plan.jupiterPortfolio
    check(portfolio, 'jupiterPortfolio is required with jupiterAccount')
    let fills = 0; let unverified = 0
    for (let offset = 0; offset < 5000; offset += 100) {
      const page = await v1('GET', '/portfolios/' + portfolio + '/fills?' + new URLSearchParams({ limit: '100', offset: String(offset) }))
      const mine = page.items.filter((row: Json) => row.providerAccountId === plan.jupiterAccount)
      fills += mine.length
      unverified += mine.filter((row: Json) => row.verifiedNotional === null).length
      if (page.items.length < 100) break
    }
    const accounting = await v1('GET', '/portfolios/' + portfolio + '/accounting?view=detail')
    const discrepancies = accounting.discrepancies.filter((row: Json) => row.scope?.account === plan.jupiterAccount)
    const cash = accounting.cash.find((row: Json) => row.account === plan.jupiterAccount)
    check(fills > 0 && unverified === 0, fills + ' fills, ' + unverified + ' without verified notional')
    check(discrepancies.length === 0, discrepancies.length + ' replay discrepancies for the Jupiter account')
    return { status: sync.status, streams: sync.streams.map((row: Json) => ({ stream: row.streamName, persisted: row.recordsPersisted, duplicates: row.exactDuplicates, unresolved: row.unresolvedRecords })),
      fills, unverifiedNotional: unverified, replayDiscrepancies: 0,
      cash: cash && { knownDelta: cash.knownDelta, knownFees: cash.knownFees, knownRealized: cash.knownRealized, balance: cash.balance, balanceAvailability: cash.balanceAvailability, historyCoverage: cash.historyCoverage } }
  })

  if (!plan.upgrade) skip(22, 'Verify upgrade compatibility', 'no upgrade dump in plan')
  else await run(22, 'Verify upgrade compatibility', async () => {
    const { dump, scratchDatabaseUrl } = plan.upgrade!
    check(/scratch|upgrade|acceptance/.test(new URL(scratchDatabaseUrl).pathname), 'scratch database name must mark it as disposable')
    const restore = spawnSync('pg_restore', ['--clean', '--if-exists', '--no-owner', '-d', scratchDatabaseUrl, dump], { encoding: 'utf8' })
    check(restore.status === 0 || /errors ignored on restore/.test(restore.stderr), 'pg_restore failed')
    const migrate = spawnSync('npm', ['run', 'db:migrate'], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: scratchDatabaseUrl } })
    check(migrate.status === 0, 'migrations failed on the populated schema')
    const query = (sql: string) => spawnSync('psql', [scratchDatabaseUrl, '-At', '-c', sql], { encoding: 'utf8' }).stdout.trim()
    const result = {
      migrations: query("select count(*) from drizzle.__drizzle_migrations"),
      fills: query('select count(*) from scevia.fills'),
      duplicateFills: query('select count(*) - count(distinct (provider_account_id, external_id)) from scevia.fills'),
      duplicateEvidence: query('select count(*) - count(distinct (signature, instruction_index)) from scevia.solana_execution_evidence'),
      evidence: query("select string_agg(attribution || '=' || n, ', ') from (select attribution, count(*) n from scevia.solana_execution_evidence group by 1) t"),
    }
    check(result.duplicateFills === '0' && result.duplicateEvidence === '0', 'upgrade produced duplicates')
    return result
  })

  if (!args.regression) skip(23, 'Run final regression and CI checks', 'run with --regression (npm run check) and GitHub CI')
  else await run(23, 'Run final regression and CI checks', async () => {
    const check_ = spawnSync('npm', ['run', 'check'], { encoding: 'utf8', env: process.env })
    check(check_.status === 0, 'npm run check failed')
    return { check: 'passed', tail: check_.stdout.split('\n').filter((line) => /Tests|Test Files/.test(line)) }
  })
}

try { await main() } finally {
  if (args.spawn) await stopServer()
  const report = { base, startedAt: new Date().toISOString(), steps,
    passed: steps.filter((row) => row.status === 'pass').length, failed: steps.filter((row) => row.status === 'fail').length,
    notRun: steps.filter((row) => row.status === 'not_run').length }
  if (args.report) writeFileSync(args.report, JSON.stringify(report, null, 2))
  console.log(`\n${report.passed} passed, ${report.failed} failed, ${report.notRun} not run`)
  process.exitCode = report.failed || report.notRun ? 1 : 0
}
