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
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { Decimal } from 'decimal.js'
import { config as loadEnv } from 'dotenv'

loadEnv({ quiet: true })
const { values: args } = parseArgs({ options: { plan: { type: 'string' }, spawn: { type: 'boolean', default: false },
  'curated-sample-only': { type: 'boolean', default: false }, 'bundle-only': { type: 'boolean', default: false }, 'product-only': { type: 'boolean', default: false }, 'product-journeys': { type: 'boolean', default: false },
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
  curatedSample?: { revision: string; marketCount: number; from: string; tradeExitCount: number;
    cash: Array<{ venue: string; asset: string; balance: string }>; resolvedPayout: string; replay?: Json; requirePopulatedHistory?: boolean; minimumCalibrationSamples?: number; classificationAudit?: boolean; alignedPair?: { instruments: [string, string]; from: string; through: string } }
  fallback?: { instrumentId: string; source: 'predexon' | 'prediction' }[]
  discovery: { polymarket: string; kalshi: string; jupiter: string }
  stress: Json
  portfolioScenario: { asset: string; venues: string[]; operations: Json[] }
  independentScenario: { baseline: Json; operations: Json[]; marks?: Json[] }
  replay: { research: Json; knowledge: Json; variant: Json; expectedReportingFlows: string }
  marketLinks?: string[]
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
    const failures: string[] = []
    for (const item of plan.markets) {
      let row: Json | undefined
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          row = await v1('POST', '/market-evidence', item, 60_000)
          break
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (attempt === 0 && /→ (502|503|504) /.test(message) && !/provider_access_unavailable|invalid_provider_evidence/.test(message)) {
            await new Promise((resolve) => setTimeout(resolve, 750))
          } else {
            failures.push(item.provider + ' ' + item.market + ' ' + message)
            break
          }
        }
      }
      if (!row) continue
      check(row.status !== 'unavailable' && row.outcomes?.length >= 2, item.provider + ' ' + item.market + ' registration ' + row.status)
      ;(registered[item.provider] ??= []).push({ market: item.market, marketId: row.marketId, status: row.status, quotes: row.quoteAvailability,
        outcomes: row.outcomes.map((outcome: Json) => ({ id: outcome.id, outcome: outcome.outcome, denomination: outcome.denomination })) })
      ;(state.instruments[item.provider] ??= []).push(...row.outcomes.map((outcome: Json) => outcome.id))
    }
    check(!failures.length, 'registration failed: ' + failures.join('; '))
    const references: Json = {}
    for (const venue of ['polymarket', 'kalshi', 'hyperliquid', 'jupiter']) {
      check((registered[venue] ?? []).length >= 2, venue + ' needs at least two registered markets')
      const page = await v1('GET', '/market-references?instruments=' + state.instruments[venue].join(','))
      check(page.references.every((row: Json) => row.provider === venue), venue + ' references are not native ' + venue + ' instruments')
      references[venue] = page.references.map((row: Json) => ({ id: row.id, market: row.nativeMarket, asset: row.asset, lifecycle: row.lifecycle,
        availability: row.availability, price: row.price, source: row.source, observedAt: row.observedAt, retrievedAt: row.retrievedAt }))
      check(page.references.some((row: Json) => row.availability === 'recent_reference'), venue + ' has no recent current reference')
    }
    const details: Json = {}
    for (const [venue, rows] of Object.entries(registered) as Array<[string, Json[]]>) {
      const selected = rows[0]!
      const detail = await v1('GET', '/markets/' + selected.marketId)
      check(detail.market.externalId === selected.market, venue + ' market detail identity mismatch')
      check(selected.outcomes.every((leg: Json) => detail.outcomes.some((outcome: Json) => outcome.id === leg.id)),
        venue + ' market detail outcome mismatch')
      const event = await v1('GET', '/market-events/' + detail.event.id)
      check(event.event.id === detail.market.eventId, venue + ' event detail identity mismatch')
      details[venue] = { market: detail.market.externalId, event: event.event.externalId, outcomes: detail.outcomes.length }
    }
    return { discovered, registered, references, details }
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

  await run(4, 'Open the authoritative four-venue Sample', async () => {
    let demo = await v1('GET', '/sample')
    if (!demo.portfolioId) demo = await v1('POST', '/sample', {})
    check(demo.portfolioId, 'sample_unavailable')
    const legacy = await v1('GET', '/demo')
    check(legacy.portfolioId === demo.portfolioId && legacy.revision === demo.revision,
      'Sample and Demo did not resolve to the same workspace')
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
    const unavailable: Json[] = []
    for (const asset of [...new Set(state.accounting.cash.map((row: Json) => row.asset))] as string[]) {
      // Performance is per settlement asset over the accounts that hold it.
      const accounts = state.accounting.cash.filter((row: Json) => row.asset === asset).map((row: Json) => row.account).join(',')
      const performance = await v1('GET', root() + '/analytics/performance?' + new URLSearchParams({ from: plan.reportingFrom, asOf, asset, accounts }))
      result[asset] = { accounts: accounts.split(',').length, opening: performance.opening.value, ending: performance.ending.value,
        netInvestmentGain: performance.bridge?.netInvestmentGain?.value ?? null,
        twr: performance.returns?.twr?.value ?? null, twrReason: performance.returns?.twr?.reason ?? null,
        maximumDrawdown: performance.returns?.maximumDrawdown?.value ?? null }
      if (result[asset].netInvestmentGain === null) unavailable.push({ asset, from: plan.reportingFrom, asOf,
        opening: performance.opening?.returnIneligibleReason, ending: performance.ending?.returnIneligibleReason,
        gain: performance.bridge?.netInvestmentGain?.reason, unclassifiedFlows: performance.unclassifiedFlowTimes,
        invalidFlowBoundaries: performance.cashFlowBoundaries?.filter((row: Json) => !row.valid).map((row: Json) => row.timestamp) })
    }
    check(!unavailable.length, 'native investment gain unavailable: ' + JSON.stringify(unavailable))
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

async function productJourneys() {
  let manual: { root: string; accountId: string; asset: string; instrumentId: string } | undefined
  await run(24, 'Resolve four venues through the shared catalog', async () => {
    const catalog = await v1('GET', '/market-catalog')
    check(catalog.pages.length === 4, 'catalog did not expose all four source pages')
    const resolved = []
    for (const provider of ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']) {
      const choice = plan.markets.find((row) => row.provider === provider)
      check(choice, 'missing catalog input for ' + provider)
      const data = await v1('POST', '/market-catalog/resolve', { provider, market: choice.market })
      check(data.status === 'identified' && data.selectionRequired && data.outcomes.length >= 2, provider + ' did not resolve its exact market')
      resolved.push({ provider, market: choice.market, marketId: data.marketId, quoteAvailability: data.quoteAvailability })
    }
    const links = []
    for (const url of plan.marketLinks ?? []) {
      const result = await v1('POST', '/market-catalog/resolve', { url })
      check(['identified', 'event_choices'].includes(result.status) && result.selectionRequired, 'paste-link did not return explicit market choices')
      links.push({ provider: result.provider, status: result.status, choices: result.choices?.length ?? null })
    }
    const rejected = await v1('POST', '/market-catalog/resolve', { url: 'https://127.0.0.1/private' })
    check(rejected.status === 'unsupported_link', 'untrusted host was not rejected')
    return { pages: catalog.pages.map((page: Json) => ({ provider: page.provider, status: page.status, count: page.items.length })),
      resolved, links, linkFixtureProvided: Boolean(plan.marketLinks?.length) }
  })
  await run(25, 'Create and mark a manual tracked holding', async () => {
    const choice = plan.markets.find((row) => row.provider === 'hyperliquid')
    check(choice, 'missing manual-portfolio market')
    const market = await v1('POST', '/market-catalog/resolve', { provider: choice.provider, market: choice.market })
    check(market.status === 'identified' && market.quoteAvailability === 'observed', 'manual portfolio needs genuine marks')
    const leg = market.outcomes[0]
    const portfolio = await v1('POST', '/portfolios', { name: 'Isolated acceptance manual records' })
    const root = '/portfolios/' + portfolio.id
    const account = await v1('POST', root + '/accounting/accounts', { venue: choice.provider, label: 'Synthetic acceptance financial records' })
    manual = { root, accountId: account.id, asset: leg.denomination, instrumentId: leg.id }
    const record = { accountId: account.id, instrumentId: leg.id, clientId: randomUUID(),
      event: { type: 'buy', timestamp: new Date(Date.now() - 60_000).toISOString(), asset: leg.denomination,
        quantity: '200', price: '0.4', declaredNotional: '80', fee: '0' } }
    const created = await v1('POST', root + '/accounting/manual-records', record)
    check(same(created, await v1('POST', root + '/accounting/manual-records', record)), 'manual idempotency failed')
    const tracking = await v1('GET', root + '/tracking')
    check(tracking.holdingsMarkets.some((row: Json) => row.marketId === market.marketId), 'manual holding did not create tracking demand')
    const accounting = await v1('GET', root + '/accounting?view=detail')
    const holding = accounting.holdings.find((row: Json) => row.instrument === leg.id)
    check(holding?.marketValue != null, 'manual holding was unpriced')
    const value = new Decimal(holding.mark).times(200)
    const gross = value.minus(80)
    check(new Decimal(holding.marketValue).eq(value) && holding.trackedPerformance?.acquisitionNotional === '80'
      && new Decimal(holding.trackedPerformance.grossUnrealized).eq(gross)
      && new Decimal(holding.trackedPerformance.grossReturn).eq(gross.div(80)), 'tracked position arithmetic differs')
    const valuation = await v1('GET', root + '/tracking/valuation?currency=USD')
    check(valuation.cash.length === 1 && valuation.cash[0].balance === null
      && valuation.reporting.completeValue === null, 'missing opening cash was treated as known')
    const asOf = new Date().toISOString()
    const scope = new URLSearchParams({ asset: leg.denomination, asOf })
    const performance = await v1('GET', root + '/analytics/performance?' + new URLSearchParams({
      ...Object.fromEntries(scope), from: new Date(Date.parse(asOf) - 120_000).toISOString(),
    }))
    check(performance.ending.value === null && performance.ending.returnEligible === false
      && new Decimal(performance.ending.trackedHoldings.grossUnrealized.knownSubtotal).eq(gross), 'Analytics did not preserve tracked gain and unavailable account returns')
    const risk = await v1('GET', root + '/analytics/exposure?' + scope)
    check(new Decimal(risk.allocation.byEvent.denominator).eq(value)
      && risk.settlement.cashInclusive === null, 'Risk did not preserve tracked allocation and unavailable cash')
    const baseline = await v1('POST', root + '/scenarios/baseline', { asOf, mode: 'actual', asset: leg.denomination, accounts: [account.id] })
    check(baseline.buckets[0]?.cash === null && baseline.holdings.some((row: Json) => row.instrument === leg.id
      && row.quantityKnown && row.quantity === '200'), 'Scenario baseline did not preserve tracked holdings with unknown cash')
    const another = plan.markets.find((row) => row.provider === choice.provider && row.market !== choice.market)
    check(another, 'second market for tracked Scenario unavailable')
    const resolved = await v1('POST', '/market-catalog/resolve', { provider: another.provider, market: another.market })
    check(resolved.status === 'identified', 'second Scenario market not identified')
    const quotes = await v1('GET', '/market-references?instruments=' + resolved.outcomes.map((row: Json) => row.id).join(','))
    const reference = quotes.references.find((row: Json) => row.price != null && row.availability === 'recent_reference')
    check(reference, 'second Scenario market unavailable')
    const source = { mode: 'actual', asset: leg.denomination, asOf: new Date().toISOString(),
      accounts: [account.id], catalog: [reference.id] }
    const bucket = baseline.buckets[0].id
    const input = { scope: 'tracked_holdings', funding: [{ bucket, assumedCash: '0', added: '100' }],
      operations: [{ bucket, instrument: reference.id, kind: 'buy', amount: '10', price: reference.price, fee: { mode: 'fixed', value: '0' } }] }
    const path = root + '/scenarios'
    const evaluated = await v1('POST', path + '/evaluate', { source, input })
    const newPosition = evaluated.positions.find((row: Json) => row.instrument === reference.id)
    check(evaluated.trackedScope?.hypotheticalEndingValue != null && newPosition?.quantity === '10'
      && evaluated.funding[0].actualOrScratchStartingCash === null && evaluated.funding[0].shortfall === '0', 'tracked Scenario evaluation unavailable')
    const stored = await v1('POST', path, { name: 'Acceptance tracked scenario', source, input })
    const duplicate = await v1('POST', path, { name: 'Acceptance tracked comparison', source, input })
    const comparison = await v1('POST', path + '/compare', { scenarioIds: [stored.id, duplicate.id] })
    check(comparison.items.every((row: Json) => same(row.result.trackedScope, evaluated.trackedScope)), 'tracked Scenario changed after save')
    const frozen = await v1('GET', path + '/' + stored.id)
    check(frozen.baseline.buckets[0].cash === null, 'tracked Scenario mutated actual cash')
    return { market: choice.market, asset: leg.denomination, mark: holding.mark, value: holding.marketValue,
      quantity: holding.quantity, grossUnrealized: holding.trackedPerformance.grossUnrealized, completeValue: valuation.reporting.completeValue,
      trackedScenarioMarket: another.market, trackedScenario: evaluated.trackedScope }
  })
  await run(26, 'Verify exact execution notional in trade research', async () => {
    check(manual, 'manual workspace did not initialize')
    await v1('POST', manual.root + '/accounting/manual-records', { accountId: manual.accountId, instrumentId: manual.instrumentId,
      clientId: randomUUID(), event: { type: 'sell', timestamp: new Date().toISOString(), asset: manual.asset,
        quantity: '10', price: '0.456', declaredNotional: '4.560001', fee: '0.1' } })
    const research = await v1('GET', manual.root + '/analytics/trade-research?' + new URLSearchParams({
      asset: manual.asset, accounts: manual.accountId, from: new Date(Date.now() - 120_000).toISOString(), asOf: new Date().toISOString(),
    }))
    const exit = research.items.find((row: Json) => row.executionNotional === '4.560001')
    check(research.postedCount === 1 && exit?.executionNotional === '4.560001' && exit.realized === '0.460001'
      && exit.grossRealized === '0.560001' && exit.positionSizeBeforeExit === '200', 'exit did not preserve the declared notional and tracked size')
    return { asset: manual.asset, executionNotional: exit.executionNotional, realized: exit.realized, methodology: research.methodology }
  })
  if (!plan.jupiterAccount || !plan.jupiterPortfolio) skip(27, 'Pause and resume an approved tracked account', 'approved account missing from plan')
  else await run(27, 'Pause and resume an approved tracked account', async () => {
    const path = '/portfolios/' + plan.jupiterPortfolio + '/tracking'
    const account = path + '/accounts/' + plan.jupiterAccount
    const initial = (await v1('GET', path)).accounts.find((row: Json) => row.accountId === plan.jupiterAccount)
    check(initial?.active && initial.disabledAt === null, 'approved wallet was not active initially')
    try {
      await v1('PATCH', account, { paused: true })
      const paused = (await v1('GET', path)).accounts.filter((row: Json) => row.accountId === plan.jupiterAccount)
      check(paused.length && paused.every((row: Json) => !row.active && row.disabledAt), 'paused wallet remained scheduled')
    } finally { await v1('PATCH', account, { paused: false }) }
    const resumed = (await v1('GET', path)).accounts.find((row: Json) => row.accountId === plan.jupiterAccount)
    check(resumed?.disabledAt === null, 'wallet resume did not persist')
    try {
      await v1('PATCH', account, { action: 'disconnect' })
      const disconnected = (await v1('GET', path)).accounts.filter((row: Json) => row.accountId === plan.jupiterAccount)
      check(disconnected.length && disconnected.every((row: Json) => !row.active && row.disconnectedAt && row.disabledAt),
        'disconnected wallet remained scheduled')
    } finally { await v1('PATCH', account, { action: 'reconnect' }) }
    const restored = (await v1('GET', path)).accounts.find((row: Json) => row.accountId === plan.jupiterAccount)
    check(restored?.disabledAt === null && restored.disconnectedAt === null, 'wallet reconnection did not restore the original source')
    return { paused: true, resumed: true, disconnected: true, reconnected: true, activeImmediately: restored.active }
  })
}

let paperLegs: Array<{ venue: string; asset: string; instrument: string; mark: string }> = []
let paperBundle: { path: string; revision: number } | undefined

async function paperJourneys() {
  await run(30, 'Create and value a four-venue Paper Portfolio', async () => {
    check(paperLegs.length === 4, 'live four-venue instrument selection unavailable')
    const inception = new Date(Date.now() - 30_000).toISOString()
    const request = { name: 'Acceptance four-venue paper', inception, clientId: randomUUID(),
      funding: paperLegs.map(({ venue, asset }) => ({ venue, asset, cash: '100' })) }
    const paper = await v1('POST', '/portfolios/paper', request)
    check(same(paper, await v1('POST', '/portfolios/paper', request)), 'paper request was not idempotent')
    const root = '/portfolios/' + paper.id
    const native = []
    for (const leg of paperLegs) {
      const account = paper.funding.find((row: Json) => row.venue === leg.venue && row.asset === leg.asset)
      check(account, 'paper funding bucket unavailable')
      const timestamp = new Date(Date.now() - 1000).toISOString()
      await v1('POST', root + '/accounting/manual-records', { accountId: account.id, clientId: randomUUID(), instrumentId: leg.instrument,
        event: { type: 'buy', timestamp, asset: leg.asset, quantity: '10', price: leg.mark, fee: '0' } })
      native.push({ ...leg, account: account.id, expectedCash: new Decimal(100).minus(new Decimal(leg.mark).mul(10)).toFixed() })
    }
    const result = await v1('GET', root + '/accounting?view=detail')
    const schedule = await v1('GET', root + '/tracking')
    check(schedule.holdingsMarkets.length >= 4, 'paper holdings did not create shared demand')
    for (const leg of native) {
      const holding = result.holdings.find((row: Json) => row.instrument === leg.instrument && row.account === leg.account)
      const cash = result.cash.find((row: Json) => row.account === leg.account && row.asset === leg.asset)
      check(cash?.balance === leg.expectedCash && holding?.quantity === '10' && holding.marketValue !== null
        && new Decimal(holding.marketValue).eq(new Decimal(holding.mark).mul(10)), 'paper native cash or valuation differs')
    }
    const journal = await v1('GET', root + '/accounting/records?type=buy')
    check(journal.financialMode === 'hypothetical_paper' && journal.total === 4, 'paper trade history unavailable')
    const leg = native[0]!
    const baseline = await v1('POST', root + '/scenarios/baseline', { asOf: new Date().toISOString(),
      mode: 'actual', asset: leg.asset, accounts: [leg.account] })
    check(baseline.holdings.some((row: Json) => row.instrument === leg.instrument && row.quantity === '10'), 'paper Scenario baseline unavailable')
    const evaluated = await v1('POST', root + '/scenarios/evaluate', { baselineToken: baseline.baselineToken, input: {} })
    check(evaluated.bridge.endingValue !== null, 'paper Scenario evaluation unavailable')
    state.paper = { root }
    return { positions: result.holdings.length, native: native.map(({ venue, asset, expectedCash }) => ({ venue, asset, expectedCash })) }
  })
  await run(31, 'Convert a frozen four-venue bundle into isolated Paper holdings', async () => {
    check(paperBundle, 'frozen scratch bundle unavailable')
    const body = { name: 'Acceptance scenario conversion', inception: new Date().toISOString(),
      clientId: randomUUID(), revision: paperBundle.revision }
    const preview = await v1('POST', paperBundle.path + '/paper/preview', body)
    check(preview.holdings.length === 4 && preview.funding.length === 4, 'conversion omitted a holding or bucket')
    const confirm = { ...body, previewDigest: preview.previewDigest }
    const paper = await v1('POST', paperBundle.path + '/paper/confirm', confirm)
    check(same(paper, await v1('POST', paperBundle.path + '/paper/confirm', confirm)), 'conversion was not idempotent')
    const result = await v1('GET', '/portfolios/' + paper.id + '/accounting?view=detail')
    check(preview.holdings.every((row: Json) => result.holdings.some((holding: Json) => row.instrumentId === holding.instrument
      && row.quantity === holding.quantity && row.basis === holding.basis)), 'converted opening inventory differs from preview')
    const frozen = await v1('GET', paperBundle.path)
    check(frozen.revision === paperBundle.revision, 'conversion rewrote source bundle')
    return { positions: result.holdings.length, native: preview.funding }
  })
  await run(32, 'Archive and restore a live-valued Paper workspace', async () => {
    check(state.paper?.root, 'verified Paper workspace unavailable')
    const root = state.paper.root
    const before = await v1('GET', root + '/accounting/records?type=buy')
    const archived = await v1('POST', root + '/archive', {})
    check(archived.archivedAt != null, 'archive status unavailable')
    const retained = await v1('GET', root + '/accounting/records?type=buy')
    check(same(before, retained), 'archiving changed the financial journal')
    const restored = await v1('POST', root + '/restore', {})
    const tracking = await v1('GET', root + '/tracking')
    check(restored.archivedAt === null && tracking.holdingsMarkets.length === 4, 'restoration lost shared holding demand')
    return { retainedTrades: retained.total, restoredMarkets: tracking.holdingsMarkets.length }
  })

  await run(33, 'Refresh inception evidence for a frozen denomination bundle', async () => {
    check(paperBundle, 'frozen scratch bundle unavailable')
    const source = await v1('GET', paperBundle.path)
    const body = { name: 'Acceptance refreshed inception conversion', inception: new Date().toISOString(),
      clientId: randomUUID(), revision: paperBundle.revision, refreshReferences: true }
    const preview = await v1('POST', paperBundle.path + '/paper/preview', body)
    check(preview.methodology === 'fresh_inception_reference' && preview.holdings.length === 4, 'refreshed inception missing')
    for (const row of preview.holdings as Json[]) {
      check(row.reference?.revision && row.reference.asOf <= preview.inception
        && new Decimal(row.quantity).mul(row.reference.price).eq(row.basis), 'inception reference or arithmetic differs')
    }
    const created = await v1('POST', paperBundle.path + '/paper/confirm', {
      ...body, inception: preview.inception, previewDigest: preview.previewDigest,
    })
    check(created.source?.scenarioId === preview.sourceScenarioId && created.source?.scenarioRevision === preview.sourceRevision,
      'paper conversion does not retain source identity')
    check(same(source, await v1('GET', paperBundle.path)), 'inception refresh rewrote frozen scenario')
    return { holdings: preview.holdings.length, methodology: preview.methodology }
  })

}

async function fourVenueScenarioBundles() {
  for (const mode of ['actual', 'scratch'] as const) await run(mode === 'actual' ? 28 : 29,
    'Evaluate and freeze the four-venue ' + mode + ' Scenario Lab bundle', async () => {
      const venues = ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']
      const legs: Array<{ venue: string; asset: string; instrument: string; mark: string; quantity?: string; account?: string }> = []
      let path: string
      if (mode === 'actual') {
        const demo = await v1('GET', '/demo')
        check(demo.portfolioId, 'four-venue Demo unavailable')
        await v1('POST', '/demo/refresh', { portfolioId: demo.portfolioId, revision: demo.revision })
        path = '/portfolios/' + demo.portfolioId + '/scenarios'
        const current = await v1('GET', '/portfolios/' + demo.portfolioId + '/accounting?view=detail')
        for (const venue of venues) {
          const holding = current.holdings.find((row: Json) => row.venue === venue && row.marketValue != null && new Decimal(row.quantity).gt(0))
          check(holding, venue + ' holdings unavailable')
          legs.push({ venue, asset: holding.asset, instrument: holding.instrument, mark: holding.mark,
            quantity: holding.quantity, account: holding.account })
        }
      } else {
        const collection = (await v1('GET', '/simulations')).collection?.id ?? (await v1('POST', '/simulations', {})).collection.id
        path = '/simulations/' + collection + '/scenarios'
        for (const venue of venues) {
          const choice = plan.markets.find((row) => row.provider === venue)
          check(choice, 'missing current scenario market for ' + venue)
          const catalog = await v1('POST', '/market-catalog/resolve', { provider: venue, market: choice.market })
          check(catalog.status === 'identified', 'unidentified scenario market for ' + venue)
          const result = await v1('GET', '/market-references?instruments=' + catalog.outcomes.map((leg: Json) => leg.id).join(','))
          const reference = result.references.find((row: Json) => row.price != null && row.availability === 'recent_reference')
          check(reference, 'current reference unavailable for ' + venue)
          legs.push({ venue, asset: reference.asset, instrument: reference.id, mark: reference.price })
        }
      }
      const asOf = new Date().toISOString()
      const components = []
      for (const asset of [...new Set(legs.map((leg) => leg.asset))]) {
        const slice = legs.filter((leg) => leg.asset === asset)
        const source = mode === 'actual' ? { mode, asset, asOf, accounts: [...new Set(slice.map((leg) => leg.account))] }
          : { mode, asset, asOf, catalog: slice.map((leg) => leg.instrument),
            buckets: slice.map((leg) => ({ id: leg.venue, venue: leg.venue, account: leg.venue, cash: '100' })) }
        const baseline = await v1('POST', path + '/baseline', source)
        components.push({ baselineToken: baseline.baselineToken, input: { operations: slice.map((leg) => ({
          bucket: mode === 'actual' ? JSON.stringify([leg.venue, leg.account]) : leg.venue,
          instrument: baseline.instrumentAliases?.[leg.instrument] ?? leg.instrument,
          kind: mode === 'actual' ? 'target_quantity' : 'buy',
          amount: mode === 'actual' ? new Decimal(leg.quantity!).mul('0.9').toDecimalPlaces(6).toFixed() : '10',
          price: leg.mark, fee: { mode: 'fixed', value: '0' },
        })) } })
      }
      const payload = { components, reportingCurrency: plan.currency }
      const preview = await v1('POST', path + '/evaluate-denominations', payload)
      const ending = known(preview.reporting?.endingValue, 'four-venue consolidated ending value')
      check(preview.components.every((row: Json) => row.status === 'calculated'), 'one native component was not calculated')
      const saved = await v1('POST', path + '/denomination-scenarios', {
        ...payload, name: 'Acceptance four-venue ' + mode, previewDigest: preview.previewDigest,
      })
      const readback = await v1('GET', path + '/denomination-scenarios/' + saved.id)
      check(readback.result?.reporting?.endingValue === ending && isDeepStrictEqual(readback.result.components, preview.components), 'saved bundle differs from preview')
      if (mode === 'scratch') {
        paperLegs = legs
        paperBundle = { path: path + '/denomination-scenarios/' + saved.id, revision: saved.revision }
      }
      return { venues, assets: preview.components.map((row: Json) => row.asset), reportingEnding: ending, reportingCurrency: plan.currency }
    })
}

async function curatedSampleJourney() {
  const expected = plan.curatedSample
  check(expected, 'curated_sample_expectations_required')
  if (args.spawn) await startServer()
  else await waitHealthy(5000)
  await run(35, 'Validate the curated Sample and research from genuine observations', async () => {
    let sample = await v1('GET', '/sample')
    if (sample.revision !== expected.revision) {
      sample = await v1('POST', '/sample', sample.portfolioId ? { resetFromPortfolioId: sample.portfolioId } : {})
    }
    check(sample.revision === expected.revision && sample.markets.length === expected.marketCount, 'curated capture identity mismatch')
    const demo = await v1('GET', '/demo')
    check(demo.portfolioId === sample.portfolioId, 'Sample and Demo identities diverged')
    const root = '/portfolios/' + sample.portfolioId
    const accounting = await v1('GET', root + '/accounting?view=detail')
    for (const bucket of expected.cash) {
      const row = accounting.cash.find((item: Json) => item.venue === bucket.venue && item.asset === bucket.asset)
      check(row?.balance != null && new Decimal(row.balance).eq(bucket.balance), bucket.venue + ' cash mismatch')
    }
    const asOf = new Date().toISOString()
    const period = { from: expected.from, asOf }
    const resolved = await v1('GET', root + '/analytics/resolved-positions?' + new URLSearchParams({ ...period, asset: 'USD' }))
    const payout = resolved.items.reduce((total: Decimal, item: Json) => total.add(item.grossPayout ?? 0), new Decimal(0))
    check(payout.eq(expected.resolvedPayout) && resolved.calibration.sampleCount >= (expected.minimumCalibrationSamples ?? 1),
      'resolved Sample payout or calibration mismatch')
    const research = await v1('GET', root + '/analytics/trade-research?' + new URLSearchParams({ ...period, currency: 'USD',
      groupBy: 'holdingDurationBand', secondaryGroupBy: 'preExitPositionSizeBand' }))
    check(research.sampleCount === expected.tradeExitCount && research.items.some((item: Json) => item.reporting?.netRealized != null),
      'curated Sample exits or converted results unavailable')
    const convertedExits = research.items.flatMap((row: Json) => row.reporting?.netRealized == null
      ? [] : [new Decimal(row.reporting.netRealized)])
    const profitableExits = convertedExits.filter((result: Decimal) => result.gt(0)).length
    const losingExits = convertedExits.filter((result: Decimal) => result.lt(0)).length
    if (expected.requirePopulatedHistory) check(profitableExits > 0 && losingExits > 0,
      'curated converted trade research lacks profitable or losing exits')
    check(research.groups.reduce((sum: number, row: Json) => sum + row.sampleCount, 0) === expected.tradeExitCount
      && research.items.some((row: Json) => row.averageEntryExecutionPrice != null && row.positionSizeBeforeExit != null),
      'curated cohort or scatter data unavailable')
    const overlap = await v1('POST', root + '/analytics/overlap', {
      currency: 'USD', asOf, dimension: 'byInstrument', basis: 'gross_acquisition_notional', left: {}, right: {},
    })
    const denominator = new Decimal(overlap.left.markedDenominator)
    check(denominator.gt(0) && overlap.ratio !== null, 'curated Sample overlap unavailable')
    const mappedWeight = denominator.minus(overlap.left.unmappedKnownValue).div(denominator)
    check(new Decimal(overlap.ratio).minus(mappedWeight).abs().lt('0.000000000001'), 'curated Sample self overlap did not reconcile')
    let refreshed = sample
    let refreshOffset: number | null = 0
    const refreshResults: Json[] = []
    const refreshedIdentities = new Set<string>()
    while (refreshOffset !== null) {
      refreshed = await v1('POST', '/demo/refresh', { portfolioId: sample.portfolioId, revision: refreshed.revision, offset: refreshOffset })
      const coverage = refreshed.refreshCoverage
      check(coverage?.offset === refreshOffset && coverage.attempted <= 4 && refreshed.portfolioId === sample.portfolioId,
        'curated refresh continuation returned inconsistent coverage')
      for (const row of refreshed.refresh) {
        const identity = JSON.stringify([row.provider, row.market])
        check(!refreshedIdentities.has(identity), 'curated refresh attempted the same market twice in one sweep')
        refreshedIdentities.add(identity)
        refreshResults.push(row)
      }
      check(coverage.nextOffset === null || coverage.nextOffset > refreshOffset, 'curated refresh did not advance')
      refreshOffset = coverage.nextOffset
    }
    check(refreshedIdentities.size === refreshed.refreshCoverage.total, 'curated refresh sweep missed a configured market')
    const after = await v1('GET', root + '/accounting?view=detail')
    const quantities = (value: Json) => value.holdings.map((row: Json) => [row.account, row.instrument, row.quantity])
      .sort((left: string[], right: string[]) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    check(same(quantities(accounting), quantities(after)), 'refreshed prices changed hypothetical quantities')
    const details: Json = {}
    const canonicalLegs: Array<{ venue: string; instrumentId: string }> = []
    for (const venue of ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']) {
      const holding = accounting.holdings.find((row: Json) => row.venue === venue && new Decimal(row.quantity).gt(0))
      check(holding, venue + ' curated holding unavailable')
      const position = await v1('GET', root + '/accounting/position-detail?' + new URLSearchParams({
        instrumentId: holding.instrument, account: holding.account,
      }))
      check(position.holdings.some((row: Json) => row.quantity === holding.quantity) && position.transactions.total > 0,
        venue + ' Sample position details are inconsistent')
      check(position.catalog?.marketId, venue + ' Sample market ID unavailable')
      const market = await v1('GET', '/markets/' + position.catalog.marketId)
      const canonicalLeg = market.outcomes.find((row: Json) => row.id === holding.instrument)?.canonicalInstrumentId
      check(canonicalLeg && market.canonicalEventId && market.canonicalMarketId, venue + ' Sample catalog did not map')
      const event = await v1('GET', '/market-events/' + position.catalog.eventId)
      check(event.canonicalEventId === market.canonicalEventId, venue + ' Sample event identity changed after refresh')
      if (expected.classificationAudit) {
        check(event.classification?.region?.value && market.classification?.region?.value === position.classification?.region?.value
          && market.classification?.subcategory === position.classification?.subcategory,
        venue + ' Sample Event, Market or Position classification contract is inconsistent')
      }
      check(['venue', 'market'].includes(market.navigation?.kind), venue + ' navigation is unqualified')
      canonicalLegs.push({ venue, instrumentId: canonicalLeg })
      details[venue] = { navigationKind: market.navigation.kind, relatedTransactions: position.transactions.total }
    }
    const prices = await v1('GET', '/market-references?instruments=' + canonicalLegs.map((row) => row.instrumentId).join(','))
    check(prices.references.length === canonicalLegs.length, 'curated Sample canonical references are incomplete')
    const through = new Date().toISOString()
    const recent = new Date(Date.parse(through) - 36 * 3_600_000).toISOString()
    let historyVenues = 0
    for (const { venue, instrumentId } of canonicalLegs) {
      const current = prices.references.find((row: Json) => row.id === instrumentId)
      check(current?.provider === venue && current.availability, venue + ' reference qualification missing')
      details[venue].currentReference = { availability: current.availability, price: current.price, source: current.source }
      try {
        const history = await v1('POST', '/market-references/history', { instrumentId, from: recent, through })
        check(Array.isArray(history.observations), venue + ' history response invalid')
        if (history.observations.length) historyVenues++
        details[venue].history = { coverage: history.coverage, observations: history.observations.length }
      } catch (error) {
        if (!/→ (502|503|504) /.test(String(error))) throw error
        details[venue].history = { coverage: 'request_unavailable', reason: (error as Error).message }
      }
    }
    check(historyVenues >= 2, 'curated historical references unavailable for multiple venues')
    const compositionScope = { ...period, basis: 'cash_inclusive', currency: 'USD', dimension: 'byVenue' }
    const latestComposition = async (basis: string) => {
      const query = { ...compositionScope, basis }
      const first = await v1('GET', root + '/analytics/allocation-history?' + new URLSearchParams(query))
      return first.total > first.items.length ? await v1('GET', root + '/analytics/allocation-history?' + new URLSearchParams({
        ...query, offset: String(first.total - first.items.length),
      })) : first
    }
    const cashComposition = await latestComposition('cash_inclusive')
    const cashPoint = cashComposition.items.findLast((item: Json) => item.rows?.length >= 4)
    if (expected.requirePopulatedHistory) check(cashPoint, 'curated cash-inclusive venue composition is unavailable')
    if (!cashPoint) check(cashComposition.items.some((item: Json) =>
      item.reason === 'complete_cash_and_inventory_unavailable' || item.missingConversions > 0),
    'curated cash-inclusive composition lacks a coverage reason')
    const composition = cashPoint ? cashComposition : await latestComposition('gross_acquisition_notional')
    const compositionPoint = cashPoint ?? composition.items.findLast((item: Json) => item.rows?.length >= 4)
    check(compositionPoint && new Decimal(compositionPoint.denominator).gt(0),
      'curated historical venue composition is unavailable in both cash and gross basis')
    const compositionTotal = compositionPoint.rows.reduce((sum: Decimal, row: Json) => sum.add(row.knownValue), new Decimal(0))
    check(new Decimal(compositionPoint.denominator).eq(compositionTotal), 'curated historical venue composition does not reconcile')
    const classification: Json[] = []
    let researchRegions: Json[] = []
    if (expected.classificationAudit) {
      const regionResearch = await v1('GET', root + '/analytics/trade-research?' + new URLSearchParams({
        ...period, currency: 'USD', groupBy: 'region',
      }))
      check(regionResearch.sampleCount === expected.tradeExitCount && regionResearch.groups.length > 1
        && regionResearch.groups.reduce((sum: number, group: Json) => sum + group.sampleCount, 0) === expected.tradeExitCount,
      'curated regional research did not reconcile')
      researchRegions = regionResearch.groups.map((group: Json) => ({ id: group.id, count: group.sampleCount }))

      const cutoff = new Date().toISOString()
      for (const [dimension, basis] of [['byRegion', 'position_count'], ['bySubcategory', 'position_count'],
        ['byContractType', 'position_count'], ['byResolutionHorizon', 'gross_acquisition_notional']]) {
        const scope = new URLSearchParams({ dimension, basis, asOf: cutoff, from: cutoff, limit: '1',
          ...(basis === 'position_count' ? {} : { currency: 'USD' }) })
        const response = await v1('GET', root + '/analytics/allocation-history?' + scope)
        const point = response.items[0]
        const subtotal = point.rows.reduce((total: Decimal, row: Json) => total.plus(row.knownValue), new Decimal(0))
        check(point.denominator != null && subtotal.gt(0) && subtotal.eq(point.denominator), dimension + ' Sample composition did not reconcile')
        if (basis === 'position_count') check(subtotal.eq(after.holdings.filter((holding: Json) =>
          new Decimal(holding.quantity).gt(0) && holding.quantityStatus !== 'partial').length), dimension + ' Sample position count differs from ledger')
        classification.push({ dimension, basis, denominator: point.denominator, groups: point.rows, missingConversions: point.missingConversions })
      }
    }
    const performance = await v1('GET', root + '/analytics/reporting-performance?' + new URLSearchParams({ ...period, currency: 'USD' }))
    check(performance.history.length > 1 && performance.native.length >= 3, 'curated performance coverage unavailable')
    const eligibleReturnPoints = performance.history.filter((point: Json) => point.twr != null).length
    if (expected.requirePopulatedHistory) check(eligibleReturnPoints > 1, 'curated consolidated returns are unavailable')
    const risk = await v1('GET', root + '/analytics/exposure?' + new URLSearchParams({ asset: 'USD', asOf }))
    check(risk.exposure.instruments.some((item: Json) => new Decimal(item.quantity).gt(0)), 'curated native exposure unavailable')
    const resolvedHoldings = resolved.items.filter((row: Json) => row.selectedOutcomeOccurred === true && row.instrument)
    check(resolvedHoldings.length > 0, 'curated winning settlement instrument unavailable')
    const marketCalibration: { sampleCount: number; excluded: Json[] } = { sampleCount: 0, excluded: [] }
    for (const resolvedHolding of resolvedHoldings) {
      const settledPosition = await v1('GET', root + '/accounting/position-detail?instrumentId=' + resolvedHolding.instrument)
      const settledMarket = await v1('GET', '/markets/' + settledPosition.catalog.marketId)
      const settledCanonical = settledMarket.outcomes.find((row: Json) => row.id === resolvedHolding.instrument)?.canonicalInstrumentId
      const historicalEntry = settledPosition.transactions.items.find((row: Json) => row.observation.type === 'buy')
      check(settledCanonical && historicalEntry, 'curated historical calibration identity unavailable')
      const observation = await v1('POST', '/market-references/calibration', {
        instruments: [settledCanonical], forecastAt: historicalEntry.observation.timestamp, resolvedThrough: asOf, method: 'historical_close',
      })
      check(observation.sampleCount + observation.excluded.length === 1, 'curated market calibration did not qualify its sample')
      marketCalibration.sampleCount += observation.sampleCount
      marketCalibration.excluded.push(...observation.excluded)
    }
    if (expected.minimumCalibrationSamples !== undefined) check(marketCalibration.sampleCount >= expected.minimumCalibrationSamples,
      'curated market calibration has insufficient verified samples')
    const hour = 3_600_000
    const gridThrough = Math.floor(Date.parse(through) / hour) * hour
    const correlation = await v1('POST', '/market-references/aligned', {
      instruments: canonicalLegs.slice(0, 2).map((row) => row.instrumentId), from: new Date(gridThrough - 24 * hour).toISOString(),
      through: new Date(gridThrough).toISOString(), frequency: 'hourly', method: 'historical_close',
      comparisonBasis: 'reporting_currency', currency: 'USD',
    })
    const recentPair = correlation.pairs[0]
    check(correlation.total === 24 && (recentPair.coefficient !== null || recentPair.reason), 'curated correlation result lacks evidence qualification')
    let pair = recentPair
    if (expected.alignedPair) {
      const aligned = await v1('POST', '/market-references/aligned', {
        ...expected.alignedPair, frequency: 'hourly', method: 'historical_close', comparisonBasis: 'native',
      })
      pair = aligned.pairs[0]
      check(pair?.coefficient != null && new Decimal(pair.coefficient).abs().lte(1) && pair.pairedChanges >= 3,
        'curated archival pair has insufficient genuine aligned changes: ' + JSON.stringify(pair))
    }
    const scenarioTrial = async () => {
      const holding = after.holdings.find((row: Json) => row.venue === 'kalshi' && row.mark != null && new Decimal(row.quantity).gt(0))
      check(holding, 'curated Sample scenario holding unavailable')
      const scenarioPath = root + '/scenarios'
      const baseline = await v1('POST', scenarioPath + '/baseline', {
        mode: 'actual', asOf: new Date().toISOString(), venue: 'kalshi', asset: 'USD', accounts: [holding.account],
      })
      check(baseline.holdings.some((row: Json) => row.instrument === holding.instrument && row.quantity === holding.quantity),
        'curated scenario baseline lost the Sample position')
      const scenario = await v1('POST', scenarioPath, {
        name: 'Acceptance curated Sample ' + randomUUID().slice(0, 8), source: baseline.baselineSource,
        baselineToken: baseline.baselineToken, input: { scope: 'tracked_holdings', operations: [] },
      })
      const frozen = await v1('POST', scenarioPath + '/evaluate', { scenarioId: scenario.id })
      check(frozen.trackedScope?.startingHoldingsValue != null
        && new Decimal(frozen.trackedScope.startingHoldingsValue).eq(frozen.trackedScope.endingHoldingsValue),
      'curated Sample scenario cannot reconcile an unchanged tracked value: ' +
          JSON.stringify({ status: frozen.status, tracked: frozen.trackedScope, availability: frozen.availability }))
      check(same(frozen, await v1('POST', scenarioPath + '/evaluate', { scenarioId: scenario.id })),
        'curated Sample scenario frozen value changed')
      return { mode: 'tracked_sample', holdingsValue: frozen.trackedScope.endingHoldingsValue }
    }
    const scenario = await scenarioTrial()
    const reference = prices.references.find((row: Json) => row.provider === 'kalshi' && row.price !== null)
    check(reference, 'curated conversion requires a genuine Kalshi mark')
    const collection = (await v1('GET', '/simulations')).collection?.id ?? (await v1('POST', '/simulations', {})).collection.id
    const scratchPath = '/simulations/' + collection + '/scenarios'
    const scratch = await v1('POST', scratchPath + '/baseline', {
      mode: 'scratch', asOf: through, asset: 'USD', catalog: [reference.id],
      buckets: [{ id: 'kalshi', venue: 'kalshi', account: 'virtual', cash: '100' }],
    })
    const source = await v1('POST', scratchPath, { name: 'Acceptance curated conversion ' + randomUUID().slice(0, 8),
      source: scratch.baselineSource, baselineToken: scratch.baselineToken,
      input: { operations: [{ bucket: 'kalshi', instrument: reference.id, kind: 'target_quantity',
        amount: '2', price: reference.price, fee: { mode: 'fixed', value: '0' } }] } })
    const conversionPath = scratchPath + '/' + source.id + '/paper/'
    const paperInput = { name: 'Acceptance curated Paper', inception: new Date().toISOString(), clientId: randomUUID(), revision: source.revision }
    const paperPreview = await v1('POST', conversionPath + 'preview', paperInput)
    const expectedCash = new Decimal(100).minus(new Decimal(reference.price).mul(2))
    check(paperPreview.holdings.length === 1 && paperPreview.holdings[0].quantity === '2'
      && new Decimal(paperPreview.funding[0].cash).eq(expectedCash), 'curated Paper conversion arithmetic differs')
    const paper = await v1('POST', conversionPath + 'confirm', { ...paperInput, inception: paperPreview.inception,
      previewDigest: paperPreview.previewDigest })
    check(paper.source?.scenarioId === source.id, 'curated Paper conversion lost its frozen scenario')
    let frozenReplay: Json = null
    if (expected.replay) {
      const path = '/simulations/' + collection + '/replays'
      const evaluation = await v1('POST', path + '/evaluate', expected.replay)
      check(evaluation.result.status === 'evaluated' && evaluation.result.summary.ending != null, 'curated associated replay has no ending value')
      const saved = await v1('POST', path, { name: 'Acceptance curated archive ' + randomUUID().slice(0, 8), previewToken: evaluation.previewToken })
      const endpoint = path + '/' + saved.id
      const frozen = await v1('GET', endpoint)
      check(same(saved.result, frozen.result), 'curated associated replay changed on read')
      const sampleAt = evaluation.configuration.through
      const point = await v1('GET', endpoint + '?at=' + encodeURIComponent(sampleAt))
      check(point.revision === saved.revision && point.snapshot, 'curated frozen replay snapshot unavailable')
      frozenReplay = { ending: frozen.result.summary.ending, cutoff: sampleAt, revision: saved.revision }
    }
    return { details, scenario, paperConversion: { positions: paperPreview.holdings.length, cash: expectedCash.toFixed() },
      frozenReplay, cashInclusiveComposition: cashPoint ? 'available' : cashComposition.items.at(-1)?.reason ?? 'qualified',
      marketCalibration: { samples: marketCalibration.sampleCount, exclusions: marketCalibration.excluded.map((row: Json) => row.reason) },
      correlation: { pairedChanges: pair.pairedChanges, coefficient: pair.coefficient, reason: pair.reason },
      compositionPoints: composition.items.length, performancePoints: performance.history.length,
      eligibleReturnPoints, classification, researchRegions,
      endingReturnQualification: performance.ending?.ineligibleReason ?? null, markets: expected.marketCount, exits: research.sampleCount, profitableExits, losingExits, payout: payout.toFixed(), calibration: resolved.calibration.sampleCount,
      overlap: overlap.ratio, refresh: { total: refreshedIdentities.size, results: refreshResults } }
  })
}

async function selectedJourneys() {
  if (args['curated-sample-only']) return curatedSampleJourney()
  if (!args['product-only'] && !args['bundle-only']) await main()
  else if (args.spawn) await startServer()
  else await waitHealthy(5000)
  if (args['product-only'] || args['product-journeys']) await productJourneys()
  if (args['bundle-only'] || args['product-journeys']) {
    await fourVenueScenarioBundles()
    await paperJourneys()
  }
  if (args['product-journeys'] && !args['product-only'] && !args['bundle-only']) await run(34, 'Align genuine historical Kalshi references', async () => {
    const instruments = (state.instruments.kalshi as string[]).slice(0, 2)
    check(instruments.length === 2, 'Kalshi instruments unavailable')
    const hour = 3_600_000
    const start = Math.floor(Date.parse(plan.history.from) / hour) * hour
    const end = Math.floor(Date.parse(plan.history.through) / hour) * hour
    const result = await v1('POST', '/market-references/aligned', { instruments, frequency: 'hourly', method: 'historical_close',
      from: new Date(start).toISOString(), through: new Date(Math.min(end, start + 366 * hour)).toISOString(), limit: 60 })
    const points = result.items.flatMap((sample: Json) => sample.references.flatMap((row: Json) => row.observation ? [row.observation] : []))
    check(points.length > 0 && result.pairs.length === 1, 'no genuine aligned historical references')
    return { points: points.length, pairedChanges: result.pairs[0].pairedChanges, coefficient: result.pairs[0].coefficient, reason: result.pairs[0].reason }
  })
}

try { await selectedJourneys() } finally {
  if (args.spawn) await stopServer()
  const report = { base, startedAt: new Date().toISOString(), steps,
    passed: steps.filter((row) => row.status === 'pass').length, failed: steps.filter((row) => row.status === 'fail').length,
    notRun: steps.filter((row) => row.status === 'not_run').length }
  if (args.report) writeFileSync(args.report, JSON.stringify(report, null, 2))
  console.log(`\n${report.passed} passed, ${report.failed} failed, ${report.notRun} not run`)
  process.exitCode = report.failed || report.notRun ? 1 : 0
}
