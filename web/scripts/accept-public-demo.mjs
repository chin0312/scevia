/** Release acceptance against an isolated, provisioned public read-only demo (never production).
 *  usage: node scripts/accept-public-demo.mjs <baseUrl> <sample|independent> <foreignPortfolioId> <foreignCollectionId> [screenshotDir]
 *  - sample: the demo owner has the approved Sample and a simulation collection.
 *  - independent: the demo owner has only a simulation collection and no portfolio.
 *  API: public computations succeed, every persistence request with a valid body is refused (403 read_only_demo),
 *  another owner's resources are not found (404), and the research example's reference date is fixed.
 *  Browser (desktop 1440 and mobile 390): Sample Overview/Analytics/Risk and portfolio-based Lab (sample mode),
 *  independent Home → Build → Analyze → Compare with all three variants and a variant retry, Historical Replay
 *  (evaluated through the API from archived evidence; the page opens without saved-replay controls). */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const [baseArg, mode, foreignPortfolio, foreignCollection, shots] = process.argv.slice(2)
const base = new URL(baseArg ?? 'http://127.0.0.1:39876')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use an isolated loopback demo')
assert.ok(mode === 'sample' || mode === 'independent', 'mode: sample | independent')
assert.ok(foreignPortfolio && foreignCollection, 'Pass another owner’s portfolio and collection ids to verify isolation')
if (shots) await mkdir(shots, { recursive: true, mode: 0o700 })
const REFERENCE = '2026-12-09T16:00:00.000Z'
const results = []
const ok = (name, detail = '') => { results.push({ name, ok: true }); console.log('✓', name, detail) }

const api = async (method, path, body) => {
  const r = await fetch(new URL('/v1/' + path, base), { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let json = null; try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: r.status, json }
}
const get = async (path) => { const r = await api('GET', path); assert.equal(r.status, 200, path); return r.json }

/* ── API ── */
assert.equal((await get('product-capabilities')).readOnlyDemo, true); ok('public read-only runtime')
const portfolios = (await get('portfolios')).items
const sample = await api('GET', 'sample')
if (mode === 'independent') { assert.deepEqual(portfolios, []); assert.notEqual(sample.json?.status, 'available'); ok('no personal or Sample portfolio for this owner') }
else { assert.equal(sample.json?.status, 'available'); ok('approved Sample available', sample.json.portfolioId) }
const example = await get('scenario-examples/research')
assert.equal(example.complete, true); assert.equal(example.referenceDate, REFERENCE)
assert.equal(example.markets.length, 9); assert.equal(new Set(example.markets.map((m) => m.provider)).size, 4); assert.equal(example.variants.length, 3)
ok('research example complete', `${example.markets.length} markets, ${new Set(example.markets.map((m) => m.category)).size} categories, reference ${example.referenceDate}`)
const collection = (await get('simulations')).collection?.id
assert.ok(collection, 'pre-provisioned simulation collection'); ok('simulation collection provisioned')
const sc = `simulations/${collection}/scenarios`

// Freeze the example at its reference date, one baseline per settlement asset, as the Lab does.
const venues = [...new Set(example.markets.map((m) => m.provider))]
const buckets = venues.map((venue) => ({ id: `v-${venue}`, venue, asset: example.markets.find((m) => m.provider === venue).asset, cash: example.capital[venue] }))
const assets = [...new Set(buckets.map((b) => b.asset))].sort()
const baselines = []
for (const asset of assets) {
  const r = await api('POST', `${sc}/baseline`, { mode: 'scratch', asset, asOf: REFERENCE,
    buckets: buckets.filter((b) => b.asset === asset).map((b) => ({ id: b.id, venue: b.venue, account: `virtual-${b.id}`, cash: b.cash })),
    catalog: example.markets.filter((m) => m.asset === asset).map((m) => m.instrument) })
  assert.equal(r.status, 200, 'baseline ' + asset)
  assert.equal(r.json.asOf, REFERENCE, 'the baseline is frozen at the reference date')
  baselines.push({ asset, json: r.json })
}
const mark = (i) => baselines.flatMap((b) => b.json.instruments).find((x) => x.id === i)?.mark
assert.ok(example.markets.every((m) => mark(m.instrument) != null), 'every market priced at the reference date')
ok('baselines frozen at the reference date', `${assets.length} assets, 9/9 priced`)
const evaluations = {}
for (const v of example.variants) {
  const components = baselines.map((b) => ({ baselineToken: b.json.baselineToken, input: { funding: [], marks: [], rules: [], constraints: [], outcomes: [],
    operations: example.markets.filter((m) => m.asset === b.asset && Number(v.amounts[m.key] ?? 0) > 0).map((m) => ({
      bucket: `v-${m.provider}`, instrument: m.instrument, kind: 'buy_notional', amount: v.amounts[m.key], price: mark(m.instrument), fee: { mode: 'excluded' } })) } }))
  const t0 = Date.now(), r = await api('POST', `${sc}/evaluate-denominations`, { components })
  assert.equal(r.status, 200, 'evaluate ' + v.id)
  assert.ok(r.json.reporting?.endingValue != null, 'complete ending value for ' + v.id)
  evaluations[v.id] = { components, digest: r.json.previewDigest, ms: Date.now() - t0 }
  ok(`variant ${v.id} evaluated`, `${r.json.reporting.currency} ${Number(r.json.reporting.endingValue).toFixed(2)} in ${Date.now() - t0} ms`)
}

// Historical Replay evaluates publicly from archived evidence (one fully evidenced market at a dated entry).
const replayMarket = example.markets.find((m) => m.key === 'hottest-year')
const replay = await api('POST', `simulations/${collection}/replays/evaluate`, { version: 1, from: '2026-12-01T00:00:00.000Z', through: REFERENCE, mode: 'retrospective', currency: 'USD',
  buckets: [{ id: 'r', venue: replayMarket.provider, asset: replayMarket.asset, capital: '500' }],
  positions: [{ id: 'p1', bucket: 'r', instrumentId: replayMarket.instrument, remainder: 'hold',
    entry: { at: '2026-12-08T16:00:00.000Z', execution: { mode: 'reference', maxAgeSeconds: 86_400 }, fee: { mode: 'zero' }, size: { mode: 'amount', value: '100' } } }] })
assert.equal(replay.status, 200, 'replay evaluate'); assert.equal(replay.json.result.status, 'evaluated', 'replay complete'); assert.ok(replay.json.previewToken)
ok('Historical Replay evaluated', `${replayMarket.key}, ${replay.json.result.status}`)

// Persistence is refused with valid, correctly scoped bodies.
const balanced = evaluations.balanced
const refused = [
  ['save scenario bundle', 'POST', `${sc}/denomination-scenarios`, { name: 'Acceptance probe', components: balanced.components, previewDigest: balanced.digest }],
  ['save single scenario', 'POST', sc, { name: 'Acceptance probe', source: { mode: 'scratch', asset: assets[0], asOf: REFERENCE, buckets: [], catalog: [] }, input: balanced.components[0].input, baselineToken: balanced.components[0].baselineToken }],
  ['save replay', 'POST', `simulations/${collection}/replays`, { name: 'Acceptance probe', previewToken: replay.json.previewToken }],
  ['create simulation collection', 'POST', 'simulations', {}],
  ['initialize Sample', 'POST', 'sample', {}],
  ['refresh Sample', 'POST', 'demo/refresh', {}],
  ...(mode === 'sample' ? [['rename Sample portfolio', 'PATCH', `portfolios/${sample.json.portfolioId}`, { name: 'Renamed' }]] : []),
]
for (const [name, method, path, body] of refused) {
  const r = await api(method, path, body)
  assert.equal(r.status, 403, name); assert.equal(r.json?.error?.code, 'read_only_demo', name)
}
ok('persistence refused', refused.map((x) => x[0]).join(', '))
for (const path of [`portfolios/${foreignPortfolio}/tracking/valuation`, `portfolios/${foreignPortfolio}/analytics/scope`, `simulations/${foreignCollection}/scenarios/denomination-scenarios`]) {
  const r = await api('GET', path); assert.equal(r.status, 404, path)
}
const foreignEval = await api('POST', `simulations/${foreignCollection}/scenarios/evaluate-denominations`, { components: balanced.components })
assert.equal(foreignEval.status, 404, 'another owner’s collection can’t evaluate')
ok('another owner’s resources are not found')

/* ── Browser ── */
const browser = await chromium.launch({ channel: 'chrome' })
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.setDefaultTimeout(60_000)
    const errors = []; page.on('pageerror', (e) => errors.push(e.message))
    const baselinesAt = []; page.on('request', (r) => { if (r.url().endsWith('/scenarios/baseline') && r.url().includes('/simulations/')) baselinesAt.push(r.postDataJSON()?.asOf) })
    const shot = async (stage) => { if (shots) await page.screenshot({ path: join(shots, `${mode}-${stage}-${width}.jpg`), fullPage: true, type: 'jpeg', quality: 70 }) }
    const placeholders = async (where) => {
      const text = await page.locator('main').innerText()
      const hit = text.match(/.{0,50}\b(Unavailable|Unclassified|Unverified|Unknown|Unsupported|N\/A|Not implemented)\b.{0,50}/)
      assert.equal(hit, null, `${where}: ${hit?.[0]}`)
    }
    const noPersistence = async (where) => assert.equal(await page.getByRole('button', { name: /^(Save|Rename|Duplicate|Delete)\b/ }).count(), 0, where)

    if (mode === 'sample') {
      let hero = null
      for (const [path, title] of [['/overview', 'Portfolio overview'], ['/analytics', 'Portfolio performance'], ['/risk', 'Portfolio risk']]) {
        await page.goto(new URL(path, base).href)
        await page.getByRole('heading', { level: 1, name: title }).waitFor()
        await page.waitForLoadState('networkidle')
        await placeholders(title)
        if (path === '/overview') hero = await page.locator('main .hero-card .hero-fig').first().textContent()
        await shot(path.slice(1))
      }
      assert.match(hero ?? '', /^\$[\d,]+\.\d+USD$/, 'Sample Overview shows a complete portfolio value')
      ok(`Sample Overview, Analytics, Risk at ${width}`, `value ${hero?.replace(/\s+/g, ' ')}`)
      await page.goto(new URL('/scenario-lab', base).href)
      await page.getByRole('button', { name: 'Modify current portfolio' }).click()
      await page.getByRole('tablist', { name: 'Scenario views' }).waitFor()
      await noPersistence('portfolio-based Lab')
      ok(`portfolio-based Lab opens without persistence controls at ${width}`)
    }

    // Independent research: Home → Build → Analyze → Compare, all variants, one failed variant evaluation retried.
    await page.goto(new URL('/scenario-lab', base).href)
    const open = mode === 'independent' ? page.getByRole('button', { name: 'Open research example' }) : page.getByRole('button', { name: 'Cross-venue research example' })
    await open.waitFor()
    if (mode === 'independent') assert.equal(await page.getByRole('button', { name: 'Modify current portfolio' }).count(), 0)
    await shot('home')
    await open.click()
    const analyze = page.getByRole('button', { name: 'Analyze this scenario' })
    await analyze.waitFor()
    await page.waitForLoadState('networkidle')
    assert.ok(baselinesAt.length > 0 && baselinesAt.every((a) => a === REFERENCE), 'the Lab freezes only at the reference date')
    await noPersistence('Build')
    await shot('build')
    await analyze.click()
    await page.getByRole('heading', { name: 'Portfolio impact' }).waitFor()
    await page.waitForLoadState('networkidle')
    await placeholders('Analyze')
    await shot('analyze')
    let failOnce = true
    await page.route('**/scenarios/evaluate-denominations', (route) => {
      const ops = route.request().postDataJSON().components.flatMap((c) => c.input.operations)
      if (failOnce && ops.length && ops.length < 9) { failOnce = false; return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'service_unavailable', message: 'Temporarily unavailable.' } }) }) }
      return route.continue()
    })
    await page.getByRole('tab', { name: 'Compare', exact: true }).click()
    await page.getByText('The research variants couldn’t be calculated.').waitFor()
    await page.getByRole('button', { name: 'Try again' }).click()
    for (const v of example.variants) {
      const name = v.id === 'balanced' ? example.name : v.name
      const pick = page.getByRole('checkbox', { name: `Include ${name} in the comparison` })
      await pick.waitFor(); assert.equal(await pick.isChecked(), true, name)
    }
    await page.getByRole('heading', { name: 'Allocation by category' }).waitFor()
    await page.waitForLoadState('networkidle')
    await placeholders('Compare'); await noPersistence('Compare')
    await shot('compare')
    ok(`independent research journey at ${width}`, 'variant retry recovered, three variants compared')

    if (mode === 'sample') {
      await page.goto(new URL('/scenario-lab/replay?new=1', base).href)
      await page.getByRole('heading', { level: 1, name: /Historical replay/i }).waitFor()
      await noPersistence('Replay')
      assert.equal(await page.getByRole('radio', { name: 'Saved' }).count(), 0, 'no saved-replay view in public mode')
      await shot('replay')
      ok(`Historical Replay opens without persistence controls at ${width}`)
    }
    assert.deepEqual(errors, [], 'no page errors')
    await page.close()
  }
} finally { await browser.close() }
console.log(`\n${results.length} checks passed (${mode})`)
