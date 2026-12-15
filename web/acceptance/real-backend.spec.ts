/* Real full-stack acceptance against the running merged backend (see playwright.acceptance.config.ts): the 30
   mandatory product journeys of the final integration pass, and the Phase 10 journeys 31–36 (clean owner, whole-portfolio
   scope, closed positions, USD concentration, archival correlation, consolidated drawdown).

   Rules this suite enforces:
   - An unexpected failure fails its test: an assertion, a thrown error, any 5xx or 429 from the backend during the
     journey, or a page error. Nothing is caught and turned into a report line only.
   - Each journey ends as `pass` (the financial or state result was asserted), `unavailable` (the product correctly
     showed a qualified unavailable state; never counted as a pass) or `blocked` (an external limitation, with its exact
     reason). Blocked and unavailable outcomes are recorded separately and annotated on the test.
   - A successful HTTP response is never enough: every pass asserts what the user saw and, after a mutation, reads the
     persisted state back from the backend (through the same loopback proxy the page uses).
   - Evidence is labelled: `genuine` (provider-backed references in the authorized Sample or catalog),
     `deterministic` (hypothetical records and inputs this suite created) or `fault-injection` (a deliberately failed
     route, only in journeys 29–30).
   - One browser page for the whole run with client-side navigation, so the run stays inside the backend's rate limit
     without artificial pauses. Mutations go to the isolated integration database the backend was started with.
   Results: acceptance/report.jsonl (one line per journey) and acceptance/summary.json (counts). */
import { test, expect, type Page, type BrowserContext, type Response } from '@playwright/test'
import { writeFileSync, appendFileSync } from 'node:fs'

test.describe.configure({ mode: 'serial' })
/** Continue after a failed journey instead of skipping the rest. Failures stay failures: reported and rethrown at the end. */
const CONTINUE = process.env.ACCEPTANCE_CONTINUE === '1'
const continued: { journey: number; title: string; error: string }[] = []
type Outcome = 'pass' | 'unavailable' | 'blocked'
type Evidence = 'genuine' | 'deterministic' | 'fault-injection'
interface Result { status: Outcome; assertion: string; evidence: Evidence; blocker?: string }
interface Row extends Result { journey: number; title: string; route: string; backend: string[]; requests: number; harnessWaitMs: number }

const RUN = Date.now().toString(36)
/** The 30 mandatory journeys and the Phase 10 product journeys (31 onwards). */
const JOURNEYS = 36
/** The approved Sample (PRODUCT.md / PR #26 §17): 46 markets and 97 executions. */
const SAMPLE = { markets: 46, trades: 97, providers: { polymarket: 7, kalshi: 21, jupiter: 10, hyperliquid: 8 } }
const rows: Row[] = []
let ctx: BrowserContext
let page: Page
const calls: { method: string; path: string; status: number; at: number; retried?: boolean }[] = []
/** Market searches the page showed as unavailable and a person retried (the backend's upstream search can stall). */
let searchRetries = 0
const pageErrors: string[] = []
/** The page's own backend answers for the figures journeys compare against (latest per route). */
const bodies = new Map<string, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
const KEEP = /tracking\/valuation|analytics\/performance|analytics\/reporting-performance|analytics\/overlap|accounting\/position-detail|accounting\/records$|analytics\/trade-research$|scenarios\/evaluate$|replays\/evaluate$|analytics\/settlement$/
/** Every reporting-performance answer with its query (the page asks for several cutoffs and periods). */
const reports: { asOf: string; from: string; body: any }[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
/** Allocation-history and aligned-history answers with their queries. */
const allocs: { q: URLSearchParams; body: any }[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
const aligned: { req: any; body: any }[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
const existing = new Set<string>()
const state: { sample?: string; actual?: string; paper?: string; collection?: string; holdings?: number; initial?: string } = {}

test.beforeAll(async ({ browser }) => {
  writeFileSync('acceptance/report.jsonl', '')
  ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? 'http://127.0.0.1:5174', viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  page.setDefaultTimeout(30_000)
  page.on('response', (r: Response) => { const u = new URL(r.url()); if (u.pathname.startsWith('/scevia-local/v1/')) { const path = u.pathname.slice(17); calls.push({ method: r.request().method(), path: path + u.search, status: r.status(), at: Date.now() })
    if (r.status() === 200 && path.endsWith('analytics/allocation-history')) void r.json().then((b) => allocs.push({ q: u.searchParams, body: b }), () => undefined)
    if (r.status() === 200 && path === 'market-references/aligned') void r.json().then((b) => aligned.push({ req: r.request().postDataJSON(), body: b }), () => undefined)
    if (r.status() === 200 && path.endsWith('analytics/reporting-performance')) void r.json().then((b) => reports.push({ asOf: u.searchParams.get('asOf') ?? '', from: u.searchParams.get('from') ?? '', body: b }), () => undefined)
    if (r.status() === 200 && KEEP.test(path) && (!path.endsWith('/accounting/position-detail') || u.searchParams.get('limit') !== '1')) void r.json().then((b) => { const sp = new URLSearchParams(u.search), k = path.replace(/^(portfolios|simulations)\/[^/]+\//, '') + '|' + (sp.get('asset') ?? ''); bodies.set(k, b); if (sp.get('groupBy')) bodies.set(`${k}|${sp.get('groupBy')}|${sp.get('secondaryGroupBy') ?? ''}`, b) }, () => undefined) } })
  page.on('pageerror', (e) => pageErrors.push(String(e).split('\n')[0]))
  // Every portfolio this run creates is identified by ID against the owner's list at the start, so teardown never
  // depends on names and still runs after a failed journey.
  // The acceptance owner's Sample state before the page first opens (a clean owner reports initialization_required).
  const sample = (await api<{ status: string; portfolioId?: string }>('GET', 'sample')).body
  state.initial = sample?.status
  state.sample = sample?.portfolioId
  const start = await api<{ items: { id: string }[] }>('GET', 'portfolios')
  for (const p of start.body?.items ?? []) existing.add(p.id)
})
test.afterAll(async () => {
  // Teardown, also after a failure: archive (the supported lifecycle operation) each Actual or Paper portfolio created
  // by this run. The acceptance owner and database are already separate from the demonstration environment.
  const cleanup: { id: string; status: number }[] = []
  if (page) {
    const now = await api<{ items: { id: string; mode: string; archivedAt: string | null; capabilities?: { archiveRestore: boolean } }[] }>('GET', 'portfolios').catch(() => null)
    for (const p of now?.body?.items ?? []) {
      if (existing.has(p.id) || p.archivedAt || !p.capabilities?.archiveRestore) continue
      cleanup.push({ id: p.id, status: (await api('POST', `portfolios/${p.id}/archive`, {}).catch(() => ({ status: 0 }))).status })
    }
  }
  writeFileSync('acceptance/cleanup.json', JSON.stringify({ run: RUN, archived: cleanup }, null, 2))
  const count = (s: string) => rows.filter((r) => r.status === s).length
  writeFileSync('acceptance/summary.json', JSON.stringify({ run: RUN, total: rows.length, pass: count('pass'), unavailable: count('unavailable'), blocked: count('blocked'), fail: JOURNEYS - rows.length,
    journeys: rows.map((r) => ({ journey: r.journey, title: r.title, status: r.status, evidence: r.evidence, blocker: r.blocker ?? null })),
    failed: continued.map(({ journey, title, error }) => ({ journey, title, error: error.split('\n')[0] })) }, null, 2))
  await ctx?.close()
  if (continued.length) throw new Error(`${continued.length} journey(s) failed: ${continued.map((f) => f.journey).join(', ')}\n\n${continued.map((f) => `${f.journey} ${f.title}\n${f.error}`).join('\n\n')}`)
})

/** Runs one journey. Unexpected backend statuses (5xx, 429) and page errors fail it; `allow` lists statuses a
 *  journey deliberately provokes (fault injection) or expects as a qualified refusal. */
function journey(n: number, title: string, route: string, body: () => Promise<Result>, allow: number[] = []) {
  test(`${n} ${title}`, async () => {
    test.setTimeout(n === 3 ? 240_000 : 150_000)
    const harnessWaitMs = await paceToLimit()
    const from = calls.length, errFrom = pageErrors.length, retriesFrom = searchRetries
    let r: Result
    try {
      r = await body()
      const bad = calls.slice(from).filter((c) => (c.status >= 500 || c.status === 429) && !allow.includes(c.status) && !c.retried)
      expect(bad, `unexpected backend failures in journey ${n}`).toEqual([])
      expect(pageErrors.slice(errFrom), `page errors in journey ${n}`).toEqual([])
    } catch (e) {
      const error = String(e).split('\n')[0]
      appendFileSync('acceptance/report.jsonl', JSON.stringify({ journey: n, title, route, status: 'fail', error, backend: summarize(from) }) + '\n')
      if (!CONTINUE) throw e
      // ACCEPTANCE_CONTINUE=1: record the failure in full and go on; the suite still fails in afterAll.
      continued.push({ journey: n, title, error: String(e) })
      test.info().annotations.push({ type: 'fail', description: error })
      console.log(`FAIL (continued) journey ${n} ${title}: ${error}`)
      await page.keyboard.press('Escape').catch(() => {})
      return
    }
    const row: Row = { journey: n, title, route, ...r, backend: summarize(from), requests: calls.length - from, harnessWaitMs }
    if (searchRetries > retriesFrom) { row.assertion += ` (market search shown as unavailable and retried ${searchRetries - retriesFrom}×)`; test.info().annotations.push({ type: 'retried', description: 'market search unavailable once' }) }
    rows.push(row)
    appendFileSync('acceptance/report.jsonl', JSON.stringify(row) + '\n')
    if (r.status !== 'pass') test.info().annotations.push({ type: r.status, description: r.blocker ?? r.assertion })
  })
}
const summarize = (from: number) => [...new Set(calls.slice(from).map((c) => `${c.method} ${c.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').split('?')[0]} ${c.status}`))].slice(0, 30)

/** The backend allows 100 requests a minute per client. This suite drives the UI much faster than a person, so between
 *  journeys (never inside one, and never in the product) it waits until its own rolling one-minute count leaves room
 *  for the next journey. The wait is recorded per journey as `harnessWaitMs`; a 429 inside a journey still fails it. */
const BUDGET = 100, HEADROOM = 45
/* Allocation history has its own limit (8 a minute); a page visit can read it several times (Risk: four), so the next
   journey starts only once the last minute leaves room for a full Analytics and Risk visit. */
const ALLOC_BUDGET = 8, ALLOC_HEADROOM = 8
async function paceToLimit(): Promise<number> {
  const until = (list: typeof calls, budget: number, headroom: number) =>
    list.length + headroom <= budget ? 0 : list[list.length + headroom - budget - 1].at + 60_000 - Date.now() + 250
  const now = Date.now(), recent = calls.filter((c) => c.at > now - 60_000)
  const alloc = recent.filter((c) => c.path.includes('allocation-history'))
  const wait = Math.max(0, until(recent, BUDGET, HEADROOM), until(alloc, ALLOC_BUDGET, ALLOC_HEADROOM))
  if (wait) await new Promise((res) => setTimeout(res, wait))
  return wait
}
/** The backend through the page's own loopback proxy (same authorization and allowlist as the UI). */
async function api<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, data?: object): Promise<{ status: number; body: T }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await page.request.fetch('/scevia-local/v1/' + path, { method, ...(data ? { data, headers: { 'content-type': 'application/json' } } : {}) })
  calls.push({ method, path: 'readback:' + path, status: r.status(), at: Date.now() })
  const text = await r.text()
  return { status: r.status(), body: (text ? JSON.parse(text) : null) as T }
}
const num = (s: string) => Number(s.replace(/[^0-9.\-−]/g, '').replace('−', '-'))
const main = () => page.locator('main')
/** Client-side navigation through the primary nav (no reload, so the workspace's reads are reused). */
async function go(label: 'Overview' | 'Analytics' | 'Risk' | 'Scenario Lab') {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: label }).click()
  await expect(main().locator('h1').first()).toBeVisible()
}
async function choosePortfolio(name: RegExp) {
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitemradio', { name }).first().click()
  await expect(page.getByRole('button', { name: /^Portfolio:/ })).toHaveAccessibleName(name)
  await expect(main().locator('h1').first()).toBeVisible()
}
/** A saved scenario's row or a saved replay's item, by its exact name (a copy's name contains the original's). */
/** Scenario Lab views (Build, Analyze, Compare) after a starting path is chosen on the Lab's home. */
/** The shared platform pills (All plus each venue, with open-position counts and the venue's mark). */
const scopeGroup = () => main().getByRole('radiogroup', { name: 'Platform' }).first()
const scopeRadio = (a: string) => scopeGroup().getByRole('radio', { name: new RegExp(`^${a}\\s*\\d*$`) })
const scenarioRow = (n: string, card = '#saved') => main().locator(`${card} tbody tr`).filter({ has: page.getByRole('cell', { name: n, exact: true }) })
/** The Lab home, where saved scenarios are listed (a draft returns to it with "New scenario"). */
async function labHome() {
  const fresh = main().getByRole('button', { name: 'New scenario' })
  if (await fresh.isVisible()) await fresh.click()
  await expect(main().locator('#saved')).toBeVisible({ timeout: 20_000 })
}
/** A saved scenario's action from its row's "More actions" menu. */
async function rowAction(n: string, item: string, card = '#saved') {
  await scenarioRow(n, card).getByRole('button', { name: `More actions for ${n}` }).click()
  await page.getByRole('menuitem', { name: item }).click()
}
const replayItem = (n: string) => main().locator('#replay [role=listitem]').filter({ has: page.locator('b').getByText(n, { exact: true }) })
/** A summary tile's value by its label. */
const tile = (scope: ReturnType<Page['locator']>, label: string) => scope.locator('.tile, .hl-tile').filter({ has: page.locator('.l', { hasText: new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(i)?$') }) }).locator('.v').first()
/** A backend decimal formatted the way the page shows money (grouped, two decimals). */
const money = (v: string | number) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const settled = async () => { await page.waitForLoadState('networkidle').catch(() => undefined) }

/* ─────────────── 1–3 Startup and Sample ─────────────── */
journey(1, 'Ordinary startup: merged backend and frontend', 'GET /v1/sample, /v1/portfolios', async () => {
  await page.goto('/overview')
  await expect(main().locator('h1').first()).toHaveText('Portfolio overview', { timeout: 25_000 })
  const s = await api('GET', 'sample')
  expect(s.status).toBe(200)
  expect(s.body.status).toBe('available')
  const ps = await api<{ items: { id: string; mode: string }[] }>('GET', 'portfolios')
  expect(ps.status).toBe(200)
  state.sample = s.body.portfolioId
  return { status: 'pass', evidence: 'genuine', assertion: `frontend renders; backend answers /sample (${s.body.status}) and /portfolios (${ps.body.items.length} portfolios)` }
})

journey(2, 'Initialize or resume the curated Sample', 'GET /v1/sample', async () => {
  await choosePortfolio(/Sample portfolio/)
  const s = (await api('GET', 'sample')).body
  const providers = s.markets.reduce((m: Record<string, number>, x: { provider: string }) => ({ ...m, [x.provider]: (m[x.provider] ?? 0) + 1 }), {})
  expect(s.markets.length).toBe(SAMPLE.markets)
  expect(providers).toEqual(SAMPLE.providers)
  expect(s.trades.length).toBe(SAMPLE.trades)
  // The page reads the same Sample portfolio the backend reports.
  await settled()
  expect(calls.some((c) => c.path.includes(`portfolios/${s.portfolioId}/`))).toBe(true)
  await expect(main().locator('#holdings table tbody tr').first()).toBeVisible()
  state.holdings = await main().locator('#holdings table tbody tr').count()
  // The whole portfolio by default: every open holding on every venue, in every settlement asset.
  const valuation = bodies.get('tracking/valuation|')
  expect(valuation?.holdings, 'the Sample page must have read a successful valuation').toBeDefined()
  const eligible = valuation.holdings.filter((holding: { quantity: string }) => Number(holding.quantity) > 0)
  expect(eligible.length).toBeGreaterThan(0)
  expect(state.holdings).toBe(eligible.length)
  await expect(scopeGroup().getByRole('radio', { checked: true })).toHaveText(/^All\s*\d*$/)
  return { status: 'pass', evidence: 'genuine', assertion: `Sample ${s.portfolioId.slice(0, 8)} ready: ${SAMPLE.markets} markets across four providers, ${SAMPLE.trades} executions; all ${state.holdings} open holdings shown across assets by default` }
})

journey(3, 'Refresh the Sample without losing holdings or identity', 'POST /v1/demo/refresh', async () => {
  const before = (await api('GET', 'sample')).body
  // A Sample whose backend reports its tracking worker running is kept current by that worker: a refresh re-reads the
  // valuation and does not sweep. Otherwise the refresh sweeps every Sample market.
  const readiness = (await api('GET', `portfolios/${before.portfolioId}/tracking/readiness`)).body
  const valuationReads = calls.filter((c) => (!c.path.startsWith('readback:') && c.path.includes('/tracking/valuation'))).length
  await page.getByRole('button', { name: /^Data status/ }).click()
  await page.getByRole('menuitem', { name: /Refresh now/ }).click()
  if (readiness?.tracker?.running === true) {
    await expect.poll(() => calls.filter((c) => (!c.path.startsWith('readback:') && c.path.includes('/tracking/valuation'))).length, { timeout: 60_000 }).toBeGreaterThan(valuationReads)
    await page.waitForTimeout(3_000)
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('demo/refresh'))).toBe(false)
    const after = (await api('GET', 'sample')).body
    expect(after.portfolioId).toBe(before.portfolioId)
    expect(after.markets.length).toBe(SAMPLE.markets)
    await expect(main().locator('#holdings table tbody tr').first()).toBeVisible()
    expect(await main().locator('#holdings table tbody tr').count()).toBe(state.holdings)
    return { status: 'pass', evidence: 'genuine', assertion: `Tracked Sample (tracking worker running, ${readiness.current.valued}/${readiness.current.held} current): refresh re-read the valuation without a market sweep; same portfolio id, ${state.holdings} holdings kept` }
  }
  const notice = main().getByText(new RegExp(`Refreshed all ${SAMPLE.markets} Sample markets|Refreshed [0-9]+ of ${SAMPLE.markets} Sample markets`)).first()
  await expect(notice).toBeVisible({ timeout: 130_000 })
  const after = (await api('GET', 'sample')).body
  expect(after.portfolioId).toBe(before.portfolioId)
  expect(after.markets.length).toBe(SAMPLE.markets)
  // The refresh continues through every page of markets (offset → nextOffset), not only the first batch.
  const pages = calls.filter((c) => c.method === 'POST' && c.path.startsWith('demo/refresh') && c.status < 300).length
  expect(await notice.innerText()).toContain(`Refreshed all ${SAMPLE.markets} Sample markets`)
  // The expanded capture exceeds the per-minute refresh page limit. The client waits and continues, so a
  // refused page followed by a complete sweep is the product's pacing, not a failure.
  const paced = calls.filter((c) => c.method === 'POST' && c.path.startsWith('demo/refresh') && c.status === 429)
  for (const c of paced) c.retried = true
  expect(pages).toBeGreaterThan(1)
  await expect(main().locator('#holdings table tbody tr').first()).toBeVisible()
  expect(await main().locator('#holdings table tbody tr').count()).toBe(state.holdings)
  expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('demo/refresh') && c.status < 300)).toBe(true)
  return { status: 'pass', evidence: 'genuine', assertion: `${(await notice.innerText()).slice(0, 90)}; same portfolio id, ${state.holdings} holdings kept${paced.length ? `; waited out the refresh limit ${paced.length}× and continued` : ''}` }
})

/* ─────────────── 4–7 Overview, detail, navigation, prices ─────────────── */
journey(4, 'Overview and transaction history', 'GET tracking/valuation, analytics/denominations, accounting/records', async () => {
  await go('Overview')
  const hero = main().locator('.hero-card')
  await expect(hero.getByText('Portfolio value', { exact: true }).first()).toBeVisible()
  await settled()
  // A quote can briefly fall outside its freshness window (a provider rate limit). Then the hero shows the known
  // subtotal and says why, never a complete value; the tracker recovers on its own and the page shows it after a reload.
  let interrupted = ''
  if (!bodies.get('tracking/valuation|')?.reporting?.completeValue) {
    interrupted = (await hero.innerText()).replace(/\s+/g, ' ')
    expect(interrupted).toMatch(/complete value isn’t established/)
    await expect.poll(async () => (await api<{ current?: { state?: string } }>('GET', `portfolios/${state.sample}/tracking/readiness`)).body.current?.state,
      { timeout: 300_000, intervals: [10_000] }).toBe('ready')
    await page.reload()
    await expect(hero.getByText('Portfolio value', { exact: true }).first()).toBeVisible()
    await settled()
  }
  const shown = (await hero.innerText()).replace(/\s+/g, ' ')
  // The hero is the backend's complete value in the reporting currency, to the cent.
  const val = bodies.get('tracking/valuation|')
  expect(val?.reporting?.completeValue).toBeTruthy()
  const cents = Number(val.reporting.completeValue).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  expect(shown.replace(/(\d) ?\.(\d\d)/, '$1.$2')).toContain(cents.split('.')[0])
  expect(shown).toContain('.' + cents.split('.')[1])
  const recs = (await api('GET', `portfolios/${state.sample}/accounting/records?limit=1`)).body
  expect(recs.total).toBeGreaterThanOrEqual(37)
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: /Transactions/ }).click()
  await expect(main().locator('h1').first()).toHaveText('Transactions')
  const cells = main().locator('table tbody td.mkt')
  await expect(cells.first()).toBeVisible({ timeout: 20_000 })
  await expect(cells.filter({ hasText: /Unnamed instrument/ })).toHaveCount(0, { timeout: 20_000 })
  await settled()
  const listed = await main().locator('table tbody tr').count()
  const pageRecs = bodies.get('accounting/records|')
  expect(pageRecs.total).toBe(recs.total)
  expect(listed).toBe(pageRecs.items.length)
  return { status: 'pass', evidence: 'genuine', assertion: `hero equals the backend complete value ${cents} ${val.reporting.currency}; transactions list the backend's page of ${listed} of ${recs.total} records, every instrument named${interrupted ? `; first read was an honest interruption (${interrupted.match(/\d+ holdings? without a current mark/)?.[0] ?? 'partial'}), recovered automatically` : ''}` }
})

journey(5, 'Event, Market and Position DeepDive', 'GET accounting/position-detail, markets/:id, market-events/:id', async () => {
  await go('Overview')
  await main().locator('#holdings tbody tr.clickable').first().click()
  const dlg = page.getByRole('dialog').first()
  await expect(dlg).toBeVisible()
  await dlg.getByRole('tab', { name: 'Transactions' }).click()
  await expect(dlg.locator('table tbody tr').first()).toBeVisible({ timeout: 20_000 })
  const shownTx = await dlg.locator('table tbody tr').count()
  // The ledger page read (keyed by its asset scope, if any), once its body has been read.
  const ledger = () => [...bodies.entries()].find(([k]) => k.startsWith('accounting/position-detail|'))?.[1]
  await expect.poll(() => ledger()?.transactions?.items?.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(0)
  const pd = ledger()
  expect(shownTx).toBe(pd.transactions.items.length)
  await dlg.getByRole('tab', { name: 'Market and underlying' }).click()
  await expect(dlg.locator('svg[aria-label="Recorded reference observations"]')).toBeVisible({ timeout: 20_000 })
  await dlg.getByRole('tab', { name: 'Liquidity and settlement' }).click()
  await expect(dlg.getByText(/settle|resol/i).first()).toBeVisible()
  await page.keyboard.press('Escape')
  return { status: 'pass', evidence: 'genuine', assertion: `position ledger shows the backend's ${pd.transactions.items.length} transactions; market detail opens` }
})

journey(6, 'Official event or market links', 'GET markets/:id (navigation, upstreamNavigation)', async () => {
  await go('Overview')
  const links: string[] = []
  const rowsN = Math.min(await main().locator('#holdings table tbody tr').count(), 6)
  let direct = 0, venue = 0
  for (let i = 0; i < rowsN; i++) {
    await main().locator('#holdings tbody tr.clickable').nth(i).click()
    const dlg = page.getByRole('dialog').first()
    const a = dlg.locator('.official-link a').first()
    await expect(a).toBeVisible({ timeout: 15_000 })
    const href = await a.getAttribute('href'), text = await a.innerText()
    expect(await a.getAttribute('target')).toBe('_blank')
    expect(await a.getAttribute('rel')).toMatch(/noopener/)
    const u = new URL(href!)
    expect(u.protocol).toBe('https:')
    // A homepage is never labelled as a direct market or event link.
    if (u.pathname === '/' || u.pathname === '') { expect(text).not.toMatch(/\b(market|event)\b/i); venue++ } else direct++
    links.push(`${text} → ${u.host}${u.pathname.slice(0, 40)}`)
    await page.keyboard.press('Escape')
  }
  expect(direct).toBeGreaterThan(0)
  return { status: 'pass', evidence: 'genuine', assertion: `${direct} verified direct links, ${venue} venue fallbacks labelled as such: ${links.slice(0, 4).join('; ')}` }
})

journey(7, 'Supported historical prices', 'POST market-references/history', async () => {
  await go('Overview')
  await main().locator('#holdings tbody tr.clickable').first().click()
  const dlg = page.getByRole('dialog').first()
  await dlg.getByRole('tab', { name: 'Market and underlying' }).click()
  const chart = dlg.locator('svg[aria-label="Recorded reference observations"]').first()
  const none = dlg.getByText(/No price history|history isn’t available|not enough history/i).first()
  await expect(chart.or(none)).toBeVisible({ timeout: 20_000 })
  const ok = await chart.isVisible()
  const hist = calls.filter((c) => c.path.startsWith('market-references/history')).at(-1)
  await page.keyboard.press('Escape')
  if (!ok) return { status: 'unavailable', evidence: 'genuine', assertion: 'history shown as unavailable for this market', blocker: 'no stored reference history for the first holding' }
  expect(hist?.status).toBe(200)
  return { status: 'pass', evidence: 'genuine', assertion: 'reference history chart drawn from market-references/history' }
})

/* ─────────────── 8–13 Analytics and Risk ─────────────── */
journey(8, 'Portfolio Composition and Historical Allocation', 'GET analytics/exposure, analytics/allocation-history', async () => {
  await go('Analytics')
  const card = main().locator('#composition')
  await expect(card).toBeVisible()
  await expect(card.locator('svg').first()).toBeVisible()
  await card.getByRole('tab', { name: 'Allocation history' }).click()
  const chart = card.locator('svg').first()
  await expect(chart).toBeVisible({ timeout: 20_000 })
  const ah = calls.filter((c) => c.path.includes('analytics/allocation-history')).at(-1)
  expect(ah?.status).toBe(200)
  const text = (await card.innerText()).replace(/\s+/g, ' ')
  if (/Unavailable|not enough/i.test(text) && !(await card.locator('svg path').count())) return { status: 'unavailable', evidence: 'genuine', assertion: text.slice(0, 120) }
  return { status: 'pass', evidence: 'genuine', assertion: 'composition donut and allocation history drawn from the backend' }
})

journey(9, 'Performance and attribution', 'GET analytics/reporting-performance, analytics/performance', async () => {
  await go('Analytics')
  await settled()
  // Whole portfolio by default: the backend's consolidated reporting performance in USD.
  await expect(scopeGroup().getByRole('radio', { checked: true })).toHaveText(/^All\s*\d*$/)
  const perf = main().locator('#performance')
  // The longest period, All (the page opens on the workspace's default period, 6M).
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: 'All', exact: true }).click()
  await settled()
  await expect(tile(perf, 'Time-weighted return')).not.toHaveText(/Loading|…/, { timeout: 20_000 })
  await expect(perf.locator('.hl-tile[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 })
  // The answer for the valuation's own cutoff over the longest period.
  const asOf = bodies.get('tracking/valuation|')?.asOf
  // All reaches back further than the default 6M: wait for that answer before comparing (responses are recorded
  // asynchronously, so the earliest one at the cutoff may otherwise still be the 6M read).
  const sixMonths = new Date(Date.parse(asOf) - 183 * 86_400_000).toISOString()
  await expect.poll(() => reports.some((x) => x.asOf === asOf && x.from < sixMonths), { timeout: 20_000 }).toBe(true)
  const rp = reports.filter((x) => x.asOf === asOf).sort((a, b) => a.from.localeCompare(b.from))[0]?.body
  expect(rp?.ending?.completeValue ?? rp?.ending?.knownSubtotal, 'the page read reporting performance at the valuation cutoff').toBeTruthy()
  const twrShown = (await tile(perf, 'Time-weighted return').innerText()).replace(/\s+/g, ' ')
  const last = [...rp.history].reverse().find((p: { eligible: boolean; twr: string | null }) => p.eligible && p.twr != null)
  const twr = rp.twr ?? last?.twr ?? null
  if (twr == null) { expect(twrShown).toMatch(/Unavailable/); return { status: 'unavailable', evidence: 'genuine', assertion: `consolidated TWR ${rp.twrUnavailableReason}: shown as unavailable` } }
  const pct = (Math.abs(Number(twr)) * 100).toFixed(2)
  expect(twrShown).toContain(pct + '%')
  // Attribution: the net P&L bridge from the backend's tracked results.
  await expect(main().locator('#attribution')).toContainText('Net P&L', { timeout: 20_000 })
  // One platform (Kalshi, the only USD venue): its own native performance.
  await scopeRadio('Kalshi').click()
  await settled()
  const p = bodies.get('analytics/performance|USD')
  expect(p?.ending?.value, 'the page read Kalshi USD performance').toBeTruthy()
  expect(p.attribution?.scope).toBeTruthy()
  await expect(tile(main().locator('#performance'), 'Time-weighted return')).not.toHaveText(/Loading|…/, { timeout: 20_000 })
  await scopeRadio('All').click()
  return { status: 'pass', evidence: 'genuine', assertion: `all assets: TWR ${pct}% equals the backend${rp.twr == null ? ' (through its latest eligible point)' : ''}, attribution bridge shown; Kalshi scope read its native USD performance (ending ${money(p.ending.value)} USDC) with attribution scope` }
})

journey(10, 'Trading Research and Cohort Matrix', 'GET analytics/trade-research (groupBy, secondaryGroupBy)', async () => {
  await go('Analytics')
  const r = main().locator('#research')
  await r.scrollIntoViewIfNeeded()
  // The card opens on Trade results; Cohorts is one tab away.
  await r.getByRole('tab', { name: 'Cohorts' }).click()
  await expect(r.getByRole('tab', { name: 'Cohorts' })).toHaveAttribute('aria-selected', 'true')
  await settled()
  // Whole portfolio: trade research across every asset, results in the reporting currency.
  const asset = ''
  // Attribution on the same page also reads trade research (by category): take the cohort preset's own answer.
  const cohortBody = () => bodies.get(`analytics/trade-research|${asset}|entryExecutionPriceBand|`) ?? bodies.get(`analytics/trade-research|${asset}|entryBasisBand|`)
  await expect.poll(() => cohortBody()?.groups?.length ?? 0, { message: 'the backend returned cohort groups', timeout: 30_000 }).toBeGreaterThan(0)
    .catch(() => { throw new Error('no cohort answer; trade-research reads: ' + [...bodies.keys()].filter((k) => k.includes('trade-research')).join(', ')) })
  const cohorts = cohortBody()
  const shown = (await r.innerText()).replace(/\s+/g, ' ')
  const pctOf = (w: number, e: number) => (w / e * 100).toFixed(1) + '%'
  for (const g of cohorts.groups.filter((x: { eligibleCount: number }) => x.eligibleCount > 0)) {
    expect(shown).toContain(`${g.eligibleCount} of ${g.sampleCount} fill`)
    expect(shown).toContain(pctOf(g.winningCount, g.eligibleCount))
  }
  await r.getByRole('tab', { name: 'Matrix' }).click()
  const table = r.getByRole('table').first()
  await expect(table).toBeVisible({ timeout: 20_000 })
  await settled()
  const matrix = bodies.get('analytics/trade-research|' + asset)
  expect(matrix?.groups?.some((g: { secondaryId: string | null }) => g.secondaryId), 'the matrix read two-dimensional groups').toBe(true)
  const cells = (await table.innerText()).replace(/\s+/g, ' ')
  for (const g of matrix.groups.filter((x: { eligibleCount: number }) => x.eligibleCount > 0)) expect(cells).toContain(pctOf(g.winningCount, g.eligibleCount))
  const label = await table.getAttribute('aria-label')
  await r.getByRole('tab', { name: 'Cohorts' }).click()
  return { status: 'pass', evidence: 'genuine', assertion: `${cohorts.groups.length} cohorts and a ${label} matrix; every count and win rate equals the backend (${cohorts.sampleCount} exit fills)` }
})

journey(11, 'Eligible resolved-outcome Calibration', 'GET analytics/resolved-positions, POST market-references/calibration', async () => {
  await go('Analytics')
  const r = main().locator('#research')
  await r.getByRole('tab', { name: 'Calibration' }).click()
  await expect(r.getByText(/No position settled in this period/).or(r.locator('svg, table').first())).toBeVisible({ timeout: 20_000 })
  const t = (await r.innerText()).replace(/\s+/g, ' ')
  if (/No position settled in this period/.test(t)) {
    expect(t).toMatch(/A past rate isn’t a forecast/)
    return { status: 'unavailable', evidence: 'genuine', assertion: 'calibration qualified as unavailable: no position settled in the period (never a fabricated rate)', blocker: 'no Sample position has a verified settlement in the selected period' }
  }
  await expect(r.locator('svg, table').first()).toBeVisible()
  return { status: 'pass', evidence: 'genuine', assertion: 'calibration from verified settlements rendered' }
})

journey(12, 'Within Portfolio, Weighted Overlap and exposure matrices', 'POST analytics/overlap', async () => {
  await go('Risk')
  const card = main().locator('#overlap')
  await expect(card).toBeVisible()
  await expect(card.locator('table, svg, [role=grid]').first()).toBeVisible({ timeout: 20_000 })
  await card.getByRole('tab', { name: 'Compare portfolios' }).click()
  await card.getByLabel('Source A').selectOption('all')
  await card.getByLabel('Source B').selectOption('venue:hyperliquid')
  const big = card.locator('.ov-big').first()
  await expect(big).toHaveText(/%/, { timeout: 20_000 })
  await settled()
  // The response body is stored asynchronously; wait for it rather than racing the network-idle signal.
  await expect.poll(() => typeof bodies.get('analytics/overlap|')?.ratio, { timeout: 15_000 }).toMatch(/^(string|number)$/)
  const ov = bodies.get('analytics/overlap|')
  const pct = (Number(ov.ratio) * 100).toFixed(1) + '%'
  await expect(big).toHaveText(pct)
  return { status: 'pass', evidence: 'genuine', assertion: `within-portfolio view shown; weighted overlap of the portfolio vs its Hyperliquid accounts ${pct} equals the backend ratio` }
})

journey(13, 'Qualified Correlation (no Relationships view on the backend Risk card)', 'GET market-events/:id, POST market-references/aligned', async () => {
  await go('Risk')
  const card = main().locator('#overlap')
  // The backend Risk card no longer offers a Relationships view (removed in fae8407); relationships stay in event detail.
  await expect(card.getByRole('tab', { name: 'Correlation' })).toBeVisible({ timeout: 20_000 })
  expect(await card.getByRole('tab', { name: 'Relationships' }).count(), 'no Relationships view on the backend Risk card').toBe(0)
  await card.getByRole('tab', { name: 'Correlation' }).click()
  await expect(card.getByText('Strongest co-movement')).toBeVisible({ timeout: 20_000 })
  await expect(card.getByText(/grid samples shown/)).toBeVisible({ timeout: 20_000 })
  const cor = (await card.innerText()).replace(/\s+/g, ' ')
  expect(calls.some((c) => c.path.startsWith('market-references/aligned') && c.status === 200), 'correlation read the backend’s aligned history').toBe(true)
  expect(cor).not.toMatch(/independen(t|ce) (pair|between)/)
  if (/No pair has a coefficient/.test(cor)) return { status: 'unavailable', evidence: 'genuine', assertion: 'no Relationships view on the backend Risk card; correlation qualified as unavailable: recorded history too sparse', blocker: 'the Sample’s recorded reference history gives fewer than 10 paired changes per pair' }
  const strongest = cor.slice(cor.indexOf('Strongest co-movement'), cor.indexOf('Strongest co-movement') + 200)
  expect(strongest).toMatch(/[−-]?[01]\.\d{2}/)
  return { status: 'pass', evidence: 'genuine', assertion: `no Relationships view on the backend Risk card; correlation from aligned history: ${strongest.slice(0, 120)}` }
})

/* ─────────────── 14–18 Actual and Paper ─────────────── */
journey(14, 'Create an Actual manual portfolio', 'POST /v1/portfolios', async () => {
  const name = `Acceptance actual ${RUN}`
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: 'Create portfolio' }).click()
  const dlg = page.getByRole('dialog').first()
  await dlg.getByLabel('Portfolio name').fill(name)
  await dlg.getByRole('button', { name: 'Create portfolio' }).click()
  await expect(dlg).toBeHidden({ timeout: 20_000 })
  const ps = (await api<{ items: { id: string; name: string; mode: string }[] }>('GET', 'portfolios')).body.items
  const mine = ps.find((p) => p.name === name)
  expect(mine?.mode).toBe('actual')
  state.actual = mine!.id
  return { status: 'pass', evidence: 'deterministic', assertion: `created and read back ${name} (actual)` }
})

/** Records one holding or buy through the dialog; returns whether the backend previewed it before saving (a record on
 *  an account that is created by the save can't be previewed, and the dialog says so). */
async function recordInDialog(kind: 'holding' | 'buy', query: string): Promise<boolean> {
  const dlg = page.getByRole('dialog').first()
  await dlg.getByRole('searchbox').or(dlg.getByPlaceholder(/Search/)).first().fill(query)
  // An open market (a trade at the current time needs an open trading window).
  await dlg.getByRole('checkbox', { name: 'Open markets only' }).check()
  const yes = dlg.locator('.addpos-market').filter({ hasNotText: /Trading closed|Resolved/ }).locator('.outcome-btn.yes:not([disabled])').first()
  const unavailable = dlg.getByText(/Market search isn’t available right now/)
  await expect(yes.or(unavailable).first()).toBeVisible({ timeout: 30_000 })
  if (await unavailable.isVisible()) {
    // Shown as unavailable (never an empty result); retried once as a person would, and reported.
    for (const c of calls) if (c.path.startsWith('market-catalog') && c.status >= 500) c.retried = true
    searchRetries++
    await dlg.getByRole('button', { name: 'Try again' }).click()
  }
  await expect(yes).toBeVisible({ timeout: 30_000 })
  await yes.click()
  await expect(dlg.getByLabel('Quantity')).toBeVisible({ timeout: 30_000 })
  await dlg.getByRole('textbox', { name: 'Quantity', exact: true }).fill('10')
  if (kind === 'holding') await dlg.getByLabel('Cost basis').selectOption('unknown')
  else { await dlg.getByRole('textbox', { name: 'Execution price', exact: true }).fill('0.25'); await dlg.getByRole('textbox', { name: 'Fee', exact: true }).fill('0') }
  const review = dlg.getByRole('button', { name: /Review|Preview|Continue/ }).last()
  if (await review.isVisible()) await review.click()
  const preview = dlg.getByLabel('Preview'), unpreviewable = dlg.getByText(/account is created when you save, so this record can’t be previewed/)
  await expect(preview.or(unpreviewable)).toBeVisible({ timeout: 30_000 })
  const previewed = await preview.isVisible()
  await dlg.getByRole('button', { name: kind === 'holding' ? 'Save holding' : 'Save transaction' }).click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
  return previewed
}

journey(15, 'Add a holding without mandatory cash', 'POST accounting/manual-records/preview, /confirm', async () => {
  await choosePortfolio(new RegExp(`Acceptance actual ${RUN}`))
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: /Transactions/ }).click()
  await expect(main().locator('h1').first()).toHaveText('Transactions')
  await main().getByRole('button', { name: 'Add holding…' }).click()
  const previewed = await recordInDialog('holding', 'bitcoin')
  const recs = (await api('GET', `portfolios/${state.actual}/accounting/records?limit=10`)).body
  expect(recs.total).toBe(1)
  const v = recs.items[0].adjusted
  expect(v.type).toBe('opening_position'); expect(Number(v.quantity)).toBe(10)
  expect(recs.items.some((i: { adjusted: { type: string } }) => i.adjusted.type === 'deposit' || i.adjusted.type === 'opening_cash')).toBe(false)
  return { status: 'pass', evidence: 'deterministic', assertion: `opening holding of 10 saved with unknown basis and no cash record (${previewed ? 'previewed' : 'new manual account, so saved without a preview as the dialog states'}); read back as ${v.type}` }
})

journey(16, 'Preview, confirm and read back a manual transaction', 'POST accounting/manual-records/preview, /confirm', async () => {
  const before = (await api('GET', `portfolios/${state.actual}/accounting/records?limit=1`)).body.total
  await main().getByRole('button', { name: 'Record transaction…' }).click()
  const previewed = await recordInDialog('buy', 'bitcoin')
  expect(previewed, 'a record on an existing account is previewed by the backend before it is confirmed').toBe(true)
  const after = (await api('GET', `portfolios/${state.actual}/accounting/records?limit=50`)).body
  expect(after.total).toBe(before + 1)
  const buy = after.items.find((i: { adjusted: { type: string } }) => i.adjusted.type === 'buy')?.adjusted
  expect(Number(buy?.price)).toBe(0.25); expect(Number(buy?.quantity)).toBe(10); expect(Number(buy?.fee)).toBe(0)
  return { status: 'pass', evidence: 'deterministic', assertion: `buy of 10 at 0.25 (fee 0) confirmed from its preview; records ${before} → ${after.total}` }
})

journey(17, 'Create a Paper Portfolio', 'POST /v1/portfolios/paper', async () => {
  const name = `Acceptance paper ${RUN}`
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: 'Create paper portfolio' }).click()
  const dlg = page.getByRole('dialog').first()
  await dlg.getByLabel('Paper portfolio name').fill(name)
  await dlg.getByLabel('Inception date').fill(new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10))
  await dlg.getByLabel('Venue 1').selectOption('polymarket')
  await dlg.getByLabel('Cash 1').fill('1000')
  await dlg.getByRole('button', { name: 'Create paper portfolio' }).click()
  await expect(dlg).toBeHidden({ timeout: 20_000 })
  const mine = (await api<{ items: { id: string; name: string; mode: string }[] }>('GET', 'portfolios')).body.items.find((p) => p.name === name)
  expect(mine?.mode).toBe('paper')
  state.paper = mine!.id
  return { status: 'pass', evidence: 'deterministic', assertion: `${name} created with 1,000 USDC on Polymarket and read back as paper` }
})

journey(18, 'Record and read back hypothetical Paper trades', 'POST accounting/manual-records (paper)', async () => {
  await choosePortfolio(new RegExp(`Acceptance paper ${RUN}`))
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: /Transactions/ }).click()
  await expect(main().locator('h1').first()).toHaveText('Transactions')
  await main().getByRole('button', { name: 'Record transaction…' }).click()
  const before = (await api('GET', `portfolios/${state.paper}/accounting/records?limit=1`)).body.total
  const previewed = await recordInDialog('buy', 'bitcoin')
  const recs = (await api('GET', `portfolios/${state.paper}/accounting/records?limit=50`)).body
  expect(recs.financialMode).toBe('hypothetical_paper')
  expect(recs.total).toBe(before + 1)
  const buy = recs.items.find((i: { adjusted: { type: string } }) => i.adjusted.type === 'buy')
  expect(buy?.acquisition).toBe('paper')
  expect(Number(buy.adjusted.price)).toBe(0.25); expect(Number(buy.adjusted.quantity)).toBe(10)
  return { status: 'pass', evidence: 'deterministic', assertion: `paper buy of 10 at 0.25 ${previewed ? 'previewed and ' : ''}recorded; read back as a ${recs.financialMode} record (${before} → ${recs.total})` }
}, [])

/* ─────────────── 19–23 Scenario Lab ─────────────── */
const bundleName = `Acceptance multi ${RUN}`
const bundlePath = () => `portfolios/${state.sample}/scenarios/denomination-scenarios`

journey(19, 'Evaluate an example from Live Sample holdings', 'POST scenarios/baseline, /evaluate-denominations', async () => {
  if (page.url() === 'about:blank') await page.goto('/scenario-lab')
  else {
    await choosePortfolio(/Sample portfolio/)
    await go('Scenario Lab')
  }
  const preview = page.waitForResponse(async (r) => {
    if (!r.url().endsWith('/scenarios/evaluate-denominations') || !r.ok()) return false
    const draft = r.request().postDataJSON()
    return draft.components.some((part: { input: { operations: unknown[] } }) => part.input.operations.length > 0)
  }, { timeout: 30_000 })
  await main().getByRole('button', { name: 'Halve the largest eligible position' }).click()
  await expect(main().getByLabel(/^Target shares of /)).toHaveCount(1, { timeout: 20_000 })
  const evaluated = await (await preview).json()
  expect(evaluated.components.length).toBeGreaterThan(1)
  const operations = evaluated.components.flatMap((part: { operations: { delta: string }[] }) => part.operations)
  expect(operations).toHaveLength(1)
  expect(Number(operations[0].delta)).toBeLessThan(0)
  const ending = evaluated.reporting.endingValue
  await main().getByRole('button', { name: 'Analyze this scenario' }).click()
  await expect(main().locator('#a-summary .an-big .v').first()).toContainText(ending == null ? 'Unavailable' : money(ending))
  return ending == null
    ? { status: 'unavailable', evidence: 'genuine', assertion: 'the selected holding was reduced and the page preserved unavailable consolidated valuation', blocker: 'the frozen baseline lacks complete reporting valuation at this cutoff' }
    : { status: 'pass', evidence: 'genuine', assertion: `halved one Live Sample holding and matched the backend's reporting value, ${money(ending)} ${evaluated.reporting.currency}` }
})

journey(21, 'Save and read back a multi-denomination Scenario', 'POST /evaluate-denominations, /denomination-scenarios', async () => {
  await main().getByRole('button', { name: 'Edit draft name' }).click()
  const name = main().getByLabel('Scenario name')
  await name.fill(bundleName)
  await name.press('Enter')
  await main().getByRole('button', { name: 'Save scenario' }).click()
  await expect.poll(async () => (await api<{ items: { name: string }[] }>('GET', bundlePath())).body.items.some((x) => x.name === bundleName), { timeout: 20_000 }).toBe(true)
  await labHome()
  // Saved multi-asset scenarios are listed first on the Lab home.
  await expect(main().locator('#saved').getByRole('radio', { name: 'Multi-asset' })).toBeChecked()
  const row = scenarioRow(bundleName)
  await expect(row).toBeVisible({ timeout: 20_000 })
  const list = (await api<{ items: { id: string; name: string }[] }>('GET', bundlePath())).body.items
  const bundle = list.find((entry) => entry.name === bundleName)
  expect(bundle).toBeTruthy()
  const reopened = (await api('GET', bundlePath() + '/' + bundle!.id)).body.result
  expect(reopened.components.length).toBeGreaterThan(1)
  // Reopen it in Build from its own frozen baseline, then analyze: the same reporting value as the saved result.
  const open = row.getByRole('button', { name: /^Open/ })
  if (await open.isEnabled()) await open.click()
  else await main().getByRole('button', { name: /^Resume/ }).first().click()
  await expect(main().locator('h1').first()).toContainText(bundleName, { timeout: 20_000 })
  await main().getByRole('button', { name: 'Analyze this scenario' }).click()
  const ending = reopened.reporting.endingValue
  await expect(main().locator('#a-summary .an-big .v').first()).toContainText(ending == null ? 'Unavailable' : money(ending), { timeout: 30_000 })
  await labHome()
  return { status: 'pass', evidence: 'genuine', assertion: `saved, listed on the Lab home and reopened in Build from its frozen baseline across ${reopened.components.length} settlement assets; analysis matches the saved reporting value${ending == null ? '' : ' ' + money(ending)}` }
})

journey(22, 'Duplicate and compare saved bundles', 'POST /denomination-scenarios/:id/duplicate, /compare, /delete', async () => {
  await labHome()
  const saved = main().locator('#saved')
  const row = scenarioRow(bundleName)
  await rowAction(bundleName, 'Duplicate')
  await page.getByRole('dialog').getByRole('button', { name: 'Duplicate' }).click()
  const copyName = bundleName + ' (copy)'
  const copy = scenarioRow(copyName)
  await expect(copy).toBeVisible({ timeout: 20_000 })
  await row.getByRole('checkbox').check()
  await copy.getByRole('checkbox').check()
  const compared = page.waitForResponse((r) => r.url().endsWith('/denomination-scenarios/compare') && r.ok())
  await saved.getByRole('button', { name: 'Compare 2' }).click()
  const response = await (await compared).json()
  expect(response.items).toHaveLength(2)
  expect(response.items[0].result.reporting.endingValue).toBe(response.items[1].result.reporting.endingValue)
  await rowAction(copyName, 'Delete…')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete scenario' }).click()
  await expect(copy).toBeHidden({ timeout: 20_000 })
  return { status: 'pass', evidence: 'genuine', assertion: 'duplicate has the same frozen reporting result, and the confirmed deletion removes the copy' }
})

journey(20, 'Build and evaluate an independent Scenario', 'POST simulations/:c/scenarios/baseline, /baseline/instruments, /evaluate-denominations', async () => {
  await labHome()
  await main().getByRole('button', { name: /Build from scratch/ }).click()
  await main().locator('#positions').getByRole('button', { name: 'Add markets…' }).first().click()
  const dlg = page.getByRole('dialog')
  await dlg.getByRole('searchbox').or(dlg.getByPlaceholder(/Search/)).first().fill('bitcoin')
  await dlg.locator('.addpos-event').filter({ hasText: 'Polymarket' }).locator('.outcome-btn.yes:not([disabled])').first().click({ timeout: 40_000 })
  const added = main().getByRole('textbox', { name: /^Target shares of / })
  await expect(dlg.getByText(/in scenario/i).first()).toBeVisible({ timeout: 30_000 })
  await dlg.getByRole('button', { name: 'Done' }).click()
  await expect(added).toBeVisible({ timeout: 20_000 })
  const price = main().getByRole('textbox', { name: /^Assumed price for / })
  if (await price.inputValue() === '') {
    await main().locator('#setup').getByRole('button', { name: 'Apply' }).click()
    await main().getByRole('button', { name: /Use reference / }).first().click({ timeout: 20_000 })
  }
  await expect(price).not.toHaveValue('')
  await added.fill('20')
  await main().getByRole('button', { name: 'Edit assumptions' }).click()
  await page.getByRole('dialog').getByRole('radio', { name: 'Excluded' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
  await main().getByRole('button', { name: 'Analyze this scenario' }).click()
  await expect(main().locator('#a-summary .an-big .v').first()).toContainText('USD')
  const name = `Acceptance scratch ${RUN}`
  await main().getByRole('button', { name: 'Edit draft name' }).click()
  const title = main().getByLabel('Scenario name')
  await title.fill(name)
  await title.press('Enter')
  await main().getByRole('button', { name: 'Save scenario' }).click()
  const col = (await api('GET', 'simulations')).body.collection.id
  state.collection = col
  await expect.poll(async () => (await api<{ items: { name: string }[] }>('GET', `simulations/${col}/scenarios/denomination-scenarios`)).body.items.some((x) => x.name === name), { timeout: 20_000 }).toBe(true)
  return { status: 'pass', evidence: 'genuine', assertion: `virtual 1,000 USDC on Polymarket, a catalog market added to the frozen baseline, 20 contracts bought; saved in the simulation collection and read back` }
})

journey(23, 'Convert an eligible Scenario into a Paper Portfolio', 'POST simulations/:c/scenarios/denomination-scenarios/:id/paper/preview, /confirm', async () => {
  await labHome()
  // Independent scenarios (built from scratch in the simulation collection) have their own list.
  await expect(scenarioRow(`Acceptance scratch ${RUN}`, '#saved-independent')).toBeVisible({ timeout: 20_000 })
  await rowAction(`Acceptance scratch ${RUN}`, 'Create paper portfolio…', '#saved-independent')
  const dlg = page.getByRole('dialog')
  await dlg.getByRole('button', { name: 'Preview' }).click()
  await expect(dlg.getByText('Opening positions')).toBeVisible({ timeout: 30_000 })
  await dlg.getByRole('button', { name: 'Create paper portfolio' }).click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
  const mine = (await api<{ items: { name: string; mode: string }[] }>('GET', 'portfolios')).body.items.find((p) => p.name === `Acceptance scratch ${RUN} (paper)`)
  expect(mine?.mode).toBe('paper')
  return { status: 'pass', evidence: 'genuine', assertion: 'scenario opened as a paper portfolio from its eligible frozen references (preview → confirm); read back as paper' }
})

/* ─────────────── 24–25 Historical Replay ─────────────── */
journey(24, 'Construct an independent Historical Replay', 'POST simulations/:c/replays/evaluate', async () => {
  await choosePortfolio(/Sample portfolio/)
  await go('Scenario Lab')
  const back = main().getByRole('button', { name: 'All scenarios' })
  if (await back.isVisible()) await back.click()
  await main().getByRole('button', { name: 'Start Historical Replay' }).click()
  const rp = main().locator('#replay')
  await rp.scrollIntoViewIfNeeded()
  const from = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)
  await rp.getByLabel('From').fill(from)
  // Fund first: an added position joins the funding for its venue.
  await rp.getByLabel('Funding 1 venue').selectOption('hyperliquid')
  await rp.getByLabel(/Funding 1 starting capital/).fill('500')
  const hold = rp.getByRole('button', { name: /^\+ BTC touches/ }).first()
  await expect(hold).toBeVisible({ timeout: 30_000 })
  await hold.click()
  await expect(rp.getByLabel(/^Funding \d venue/)).toHaveCount(1)
  await rp.getByRole('textbox', { name: /^Amount for/ }).fill('100')
  await rp.getByRole('combobox', { name: /^Price for/ }).selectOption('assumed')
  await rp.getByRole('textbox', { name: /^Assumed price for/ }).fill('0.3')
  await rp.getByRole('combobox', { name: /^Fee for/ }).selectOption('zero')
  await rp.getByRole('checkbox', { name: /trading window isn’t verified/ }).check()
  await rp.getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(rp.getByText('Value over time')).toBeVisible({ timeout: 30_000 })
  const ending = await tile(rp, 'Ending value').innerText()
  expect(ending).not.toMatch(/Unavailable/)
  await settled()
  const rv = bodies.get('replays/evaluate|'), res = rv?.result ?? rv
  expect(res?.summary?.ending, 'the backend evaluated the replay').toBeTruthy()
  expect(res.funding.status, 'the position is funded by its own virtual bucket').toBe('funded')
  expect(res.funding.buckets.map((b: { capital: string }) => Number(b.capital))).toEqual([500])
  expect(ending).toContain(money(res.summary.ending))
  await expect(rp.getByText('Not enough funding')).toHaveCount(0)
  return { status: 'pass', evidence: 'genuine', assertion: `100 USDC of a Hyperliquid outcome at an assumed 0.30 from 500 USDC virtual funding (backend: funded); ending ${ending.replace(/\s+/g, ' ')} equals the backend summary` }
})

journey(25, 'Evaluate, save, reopen and compare frozen Replays', 'POST replays, GET /:id, PATCH, /duplicate, /compare, DELETE', async () => {
  const rp = main().locator('#replay'), name = `Acceptance replay ${RUN}`
  const ending = await tile(rp, 'Ending value').innerText()
  await rp.getByLabel('Replay name').fill(name)
  await rp.getByRole('button', { name: 'Save replay' }).click()
  await expect(rp.getByText(/read back unchanged/)).toBeVisible({ timeout: 20_000 })
  const items = (await api<{ items: { id: string; name: string; revision: number }[] }>('GET', `simulations/${state.collection}/replays`)).body.items
  const it = items.find((x) => x.name === name)!
  const back = (await api('GET', `simulations/${state.collection}/replays/${it.id}`)).body
  expect(Number(back.result.summary.ending)).toBeCloseTo(num(ending), 1)
  await rp.getByRole('radio', { name: 'Saved' }).click()
  const row = replayItem(name)
  await row.getByRole('button', { name: 'Reopen' }).click()
  await expect(rp.locator('.rp-open').getByText('frozen result')).toBeVisible({ timeout: 20_000 })
  await row.getByRole('button', { name: 'Duplicate' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Duplicate' }).click()
  const copy = replayItem(`${name} (copy)`)
  await expect(copy).toBeVisible({ timeout: 20_000 })
  await row.getByRole('checkbox').check(); await copy.getByRole('checkbox').check()
  await rp.getByRole('button', { name: /^Compare 2 replays/ }).click()
  await expect(rp.getByRole('table', { name: 'Replay comparison' })).toBeVisible({ timeout: 20_000 })
  await copy.getByRole('button', { name: 'Delete…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete replay' }).click()
  await expect(copy).toBeHidden({ timeout: 20_000 })
  const names = (await api<{ items: { name: string }[] }>('GET', `simulations/${state.collection}/replays`)).body.items.map((x) => x.name)
  expect(names).toContain(name); expect(names).not.toContain(`${name} (copy)`)
  return { status: 'pass', evidence: 'genuine', assertion: `saved once with readback (ending ${back.result.summary.ending} matches), reopened, duplicated, compared, copy deleted with confirmation` }
})

/* ─────────────── 26–28 Lifecycle, notifications, isolation ─────────────── */
/** The actual portfolio's archive time as the backend lists it (null when active). */
const archivedAt = async () => (await api<{ items: { id: string; archivedAt: string | null }[] }>('GET', 'portfolios')).body.items.find((p) => p.id === state.actual)?.archivedAt ?? null
journey(26, 'Portfolio and source lifecycle actions', 'POST portfolios/:id/archive, /restore; GET sources', async () => {
  await choosePortfolio(new RegExp(`Acceptance actual ${RUN}`))
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: 'Archive portfolio…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive portfolio' }).click()
  await expect.poll(archivedAt, { timeout: 20_000 }).not.toBeNull()
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: 'Restore portfolio…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore portfolio' }).click()
  await expect.poll(archivedAt, { timeout: 20_000 }).toBeNull()
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitem', { name: /Sources/ }).click()
  await expect(main().locator('h1').first()).toBeVisible()
  const src = calls.filter((c) => c.path.startsWith(`portfolios/${state.actual}/sources`)).at(-1)
  expect(src?.status).toBe(200)
  return { status: 'pass', evidence: 'deterministic', assertion: 'archive and restore confirmed and read back from the portfolio list (archivedAt set, then cleared); sources listed' }
})

journey(27, 'Notifications', 'GET /v1/notifications', async () => {
  const n = (await api('GET', 'notifications?limit=50&offset=0')).body
  await page.getByRole('button', { name: /^Notifications/ }).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  if (n.total === 0) { await expect(menu.getByText(/No notifications|nothing new/i)).toBeVisible(); await page.keyboard.press('Escape'); return { status: 'unavailable', evidence: 'genuine', assertion: 'no notifications; empty state shown' } }
  const shown = await menu.locator('[role=menuitem], li').count()
  expect(shown).toBeGreaterThanOrEqual(Math.min(n.total, 1))
  await page.keyboard.press('Escape')
  return { status: 'pass', evidence: 'genuine', assertion: `${n.total} notification(s), ${n.unread} unread, listed from the backend` }
})

journey(28, 'Sample, Actual and Paper isolation', 'GET portfolios/:id/tracking/valuation, /scenarios', async () => {
  const sampleRecs = (await api('GET', `portfolios/${state.sample}/accounting/records?limit=1`)).body.total
  const actualRecs = (await api('GET', `portfolios/${state.actual}/accounting/records?limit=1`)).body.total
  const paperRecs = (await api('GET', `portfolios/${state.paper}/accounting/records?limit=1`)).body.total
  expect(actualRecs).toBe(2); expect(paperRecs).toBeGreaterThanOrEqual(1)
  const actualScen = (await api<{ items: unknown[] }>('GET', `portfolios/${state.actual}/scenarios`)).body.items.length
  expect(actualScen).toBe(0)
  await choosePortfolio(/Sample portfolio/)
  await go('Overview')
  await expect(main().locator('#holdings table tbody tr').first()).toBeVisible()
  expect(await main().locator('#holdings table tbody tr').count()).toBe(state.holdings)
  return { status: 'pass', evidence: 'deterministic', assertion: `Sample keeps ${sampleRecs} records and ${state.holdings} holdings; the actual portfolio has only its own 2 records and no Sample scenarios; paper has ${paperRecs}` }
})

/* ─────────────── 31–36 Phase 10: clean workspace, whole-portfolio scope, research ─────────────── */
journey(31, 'Clean owner and selector hygiene', 'GET /v1/sample, /v1/portfolios', async () => {
  const list = (await api<{ items: { id: string; name: string; mode: string; archivedAt: string | null }[] }>('GET', 'portfolios')).body.items
  // Nothing from an earlier acceptance run stays active, and the development fixture is never offered.
  const leftovers = list.filter((p) => /^Acceptance (actual|paper|scratch)/.test(p.name) && !p.name.includes(RUN) && !p.archivedAt)
  expect(leftovers.map((p) => p.name)).toEqual([])
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  const offered = await page.getByRole('menuitemradio').allInnerTexts()
  await page.keyboard.press('Escape')
  expect(offered.some((t) => /fixture/i.test(t))).toBe(false)
  expect(offered.some((t) => /Sample portfolio/.test(t))).toBe(true)
  return { status: 'pass', evidence: 'deterministic', assertion: `owner started as ${state.initial}; selector offers ${offered.length} portfolios, no development fixture and no earlier acceptance leftovers` }
})

journey(32, 'One platform scope shared across pages', 'GET analytics/exposure, analytics/performance (venue)', async () => {
  await go('Overview')
  const scope = () => scopeGroup()
  await expect(scope().getByRole('radio', { checked: true })).toHaveText(/^All\s*\d*$/)
  // Platform-first: All and the four venues, each with its official mark and its open-position count.
  for (const v of ['Polymarket', 'Kalshi', 'Jupiter', 'Hyperliquid']) await expect(scopeRadio(v).locator('svg')).toHaveCount(1)
  // One reporting currency: every row is valued in it, and the rows span all four venues.
  const rows = await main().locator('#holdings table tbody tr').allInnerTexts()
  const venues = new Set(rows.flatMap((t) => t.match(/\b(Polymarket|Kalshi|Jupiter|Hyperliquid)\b/g) ?? []))
  expect([...venues].sort()).toEqual(['Hyperliquid', 'Jupiter', 'Kalshi', 'Polymarket'])
  for (const t of rows) expect(t).not.toMatch(/\b(USDC|JUPUSD|PUSD)\b/)
  const n = Number((await scopeRadio('Hyperliquid').innerText()).match(/(\d+)\s*$/)![1])
  await scopeRadio('Hyperliquid').click()
  await expect(main().locator('#holdings table tbody tr')).toHaveCount(n)
  // Polymarket also settles in USDC: the Hyperliquid scope is the venue, never the asset.
  for (const t of await main().locator('#holdings table tbody tr').allInnerTexts()) expect(t).not.toMatch(/Polymarket/)
  await go('Risk')
  await expect(scope().getByRole('radio', { checked: true })).toHaveText(/^Hyperliquid\s*\d*$/)
  await expect(main().locator('.page-head')).toContainText('Hyperliquid')
  await scopeRadio('All').click()
  await go('Overview')
  await expect(main().locator('#holdings table tbody tr')).toHaveCount(state.holdings!)
  return { status: 'pass', evidence: 'genuine', assertion: `all ${state.holdings} holdings across four venues in one reporting currency; Hyperliquid chosen on Overview (${n} holdings, no Polymarket USDC) carries to Risk, and back to All` }
})

journey(33, 'Recently closed positions and activity', 'GET tracking/valuation, accounting/records', async () => {
  await go('Overview')
  const h = main().locator('#holdings')
  const closed = (bodies.get('tracking/valuation|')?.holdings ?? []).filter((x: { quantity: string }) => Number(x.quantity) === 0).length
  expect(closed).toBeGreaterThan(0)
  await h.getByRole('tab', { name: 'Closed positions' }).click()
  await expect(h.locator('table tbody tr')).toHaveCount(closed, { timeout: 20_000 })
  await h.getByRole('tab', { name: 'Activity' }).click()
  await expect(h.locator('button.list-btn').first()).toBeVisible({ timeout: 20_000 })
  const activity = await h.locator('button.list-btn').count()
  await h.getByRole('tab', { name: 'Open positions' }).click()
  return { status: 'pass', evidence: 'genuine', assertion: `${closed} closed positions (quantity 0 in the backend valuation) listed; ${activity} recent records in Activity` }
})

journey(34, 'Whole-portfolio event concentration in USD', 'GET analytics/allocation-history (byEvent, currency)', async () => {
  await go('Risk')
  await expect(scopeGroup().getByRole('radio', { checked: true })).toHaveText(/^All\s*\d*$/)
  await settled()
  const a = allocs.filter((x) => x.q.get('dimension') === 'byEvent' && x.q.get('currency') === 'USD').at(-1)?.body
  const conc = a?.items?.at(-1)?.concentration
  expect(conc, 'the page read USD event concentration').toBeTruthy()
  const top = conc.topShares.find((t: { count: number }) => t.count === 1)
  const shown = await tile(main(), 'Largest single event').innerText()
  expect(shown).toBe((Number(top.weight) * 100).toFixed(1) + '%')
  await expect(main().locator('#conc .conc-stats')).toContainText(`Effective events${Number(conc.effectiveExposures).toFixed(1)}`)
  // Whole-portfolio settlement follows the backend: outcomes only when every position's outcome rule applies,
  // otherwise an explanation and no partial portfolio payout.
  const settle = bodies.get('analytics/settlement|')
  expect(settle?.result?.status, 'the page read the whole-portfolio settlement').toBeTruthy()
  const exact = settle.result.status === 'exact'
  await expect(main().locator('#settlement')).toHaveCount(exact ? 1 : 0)
  await expect(main().locator('#settlement-area').getByText(/^Portfolio settlement needs outcome rules/)).toHaveCount(exact ? 0 : 1)
  return { status: 'pass', evidence: 'genuine', assertion: `largest event ${shown} and ${Number(conc.effectiveExposures).toFixed(1)} effective events equal the backend's USD concentration; settlement ${exact ? 'outcomes shown (backend exact)' : `narrowed with an explanation (backend ${settle.result.reason})`}` }
})

journey(35, 'Archival correlation of a held and a closed outcome', 'POST market-references/aligned (custom window)', async () => {
  await go('Risk')
  const card = main().locator('#overlap')
  await card.getByRole('tab', { name: 'Correlation' }).click()
  await card.getByRole('radio', { name: 'Custom window' }).click()
  await card.getByLabel('From (UTC)').fill('2026-12-04T10:00')
  await card.getByLabel('Through (UTC)').fill('2026-12-06T16:00')
  const want = [/BTC touches 55,000 .*\(YES\)/, /Bitcoin dip to \$40,000 .*\(YES\)/]
  const labels = card.locator('label:has(input[type=checkbox])')
  await expect(labels.filter({ hasText: 'closed position' }).first()).toBeVisible({ timeout: 20_000 })
  for (let i = 0; i < await labels.count(); i++) {
    const l = labels.nth(i), t = await l.innerText()
    await l.locator('input[type=checkbox]').setChecked(want.some((w) => w.test(t)))
  }
  const strongest = card.locator('[role=listitem]').filter({ hasText: /Bitcoin dip to \$40,000/ }).first()
  await expect(strongest).toBeVisible({ timeout: 30_000 })
  await settled()
  const r = aligned.filter((x) => x.req?.from === '2026-12-04T10:00:00.000Z' && x.req?.through === '2026-12-06T16:00:00.000Z' && x.req?.instruments?.length === 2).at(-1)
  const pair = r?.body?.pairs?.[0]
  expect(pair?.coefficient, 'the backend returned a coefficient for the archival window').toBeTruthy()
  const c = Number(pair.coefficient)
  expect(c).toBeLessThan(-0.7); expect(c).toBeGreaterThan(-0.8)
  expect(pair.pairedChanges).toBe(39)
  await expect(strongest).toContainText(c.toFixed(2).replace('-', '−'))
  return { status: 'pass', evidence: 'genuine', assertion: `Dec 4 10:00 to Dec 6 16:00 UTC: ${c.toFixed(4)} over ${pair.pairedChanges} paired hourly changes, from the backend (held HL outcome × closed Polymarket outcome)` }
})

journey(36, 'Consolidated history and drawdown', 'GET analytics/reporting-performance', async () => {
  await go('Analytics')
  const perf = main().locator('#performance')
  await expect(perf.locator('svg').first()).toBeVisible({ timeout: 20_000 })
  await expect(perf.locator('[aria-label^="Drawdown from prior peak"]').first()).toBeVisible({ timeout: 20_000 })
  await settled()
  const asOf = bodies.get('tracking/valuation|')?.asOf
  const withDd = reports.filter((x) => x.body?.maximumDrawdown != null && x.asOf <= asOf).sort((a, b) => b.asOf.localeCompare(a.asOf) || a.from.localeCompare(b.from))[0]
  expect(withDd, 'the backend returned a drawdown for the period').toBeTruthy()
  const mdd = (Math.abs(Number(withDd.body.maximumDrawdown)) * 100).toFixed(2) + '%'
  await expect(tile(perf, 'Maximum drawdown')).toContainText(mdd)
  const label = withDd.asOf === asOf ? 'at the cutoff' : `through ${withDd.asOf}, the latest eligible point (labelled)`
  if (withDd.asOf !== asOf) await expect(perf.locator('#trailing')).toContainText('through')
  return { status: 'pass', evidence: 'genuine', assertion: `value, cumulative return and drawdown charts from ${withDd.body.history.length} backend points; maximum drawdown ${mdd} ${label}` }
})

/* ─────────────── 29–30 Failures (fault injection, labelled) ─────────────── */
journey(29, 'Provider failures, stale data and unavailable states', 'GET market-catalog (fault injection), Data status', async () => {
  await page.getByRole('button', { name: /^Data status/ }).click()
  const status = (await page.getByRole('menu').innerText()).replace(/\s+/g, ' ')
  expect(status).toMatch(/Partial|Stale|Current|as of/)
  await page.keyboard.press('Escape')
  // Fault injection: the catalog search fails; the picker states it, never an empty or invented list.
  await page.route('**/scevia-local/v1/market-catalog?*', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"provider_unavailable"}}' }))
  await go('Scenario Lab')
  const modify = main().getByRole('button', { name: 'Modify current portfolio' })
  await expect(modify.or(main().locator('#positions')).first()).toBeVisible({ timeout: 30_000 })
  if (await modify.isVisible()) await modify.click()
  await main().locator('#positions').getByRole('button', { name: 'Add markets…' }).first().click()
  const dlg = page.getByRole('dialog')
  // A scenario from the current portfolio opens the picker on its holdings; the catalog is the other tab.
  const searchTab = dlg.getByRole('tab', { name: 'Search markets' })
  if (await searchTab.isVisible()) await searchTab.click()
  await dlg.getByRole('searchbox').or(dlg.getByPlaceholder(/Search/)).first().fill('bitcoin')
  await expect(dlg.getByText(/couldn’t|unavailable|try again/i).first()).toBeVisible({ timeout: 20_000 })
  await expect(dlg.locator('.outcome-btn')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.unroute('**/scevia-local/v1/market-catalog?*')
  return { status: 'pass', evidence: 'fault-injection', assertion: `data status qualified (${status.slice(0, 70)}); a failed catalog search shows a failure, never a list` }
}, [503])

journey(30, 'No synthetic fallback when the authoritative backend fails', 'GET /v1/sample (fault injection)', async () => {
  await page.route('**/scevia-local/v1/sample', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"provider_unavailable"}}' }))
  await page.evaluate(() => sessionStorage.setItem('scevia-workspace', JSON.stringify('demo')))
  await page.goto('/overview')
  await expect(main()).toBeVisible()
  await settled()
  const t = await main().innerText()
  // The failure is stated and nothing is put in its place: no holdings, no figures, no fixture markets. Opening the
  // fixture stays an explicit, labelled choice (a button), never automatic.
  expect(t).toMatch(/Sample portfolio couldn’t be loaded/)
  expect(t).toMatch(/Nothing is substituted/)
  await expect(main().locator('#holdings, .hero-card, .tile')).toHaveCount(0)
  expect(t).not.toMatch(/2026 hottest year on record|Dec 2026 FOMC decision|Shutdown before Feb 1|Fictional markets/) // fixture event names
  await expect(page.getByRole('button', { name: /^Portfolio:/ })).toHaveAccessibleName(/Sample portfolio/)
  await page.unroute('**/scevia-local/v1/sample')
  return { status: 'pass', evidence: 'fault-injection', assertion: 'a failed /sample shows a failure state; no fixture or invented data appears' }
}, [503])
