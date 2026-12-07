/* Backend-connected pages against representative contract fixtures (src/data/live/fixtures.ts). These run the app with
   the development connection enabled and answer every backend request by route interception: they verify the
   presentation of the backend's contracts, not a running backend. */
import { expect, test, type Page, type Route } from '@playwright/test'
import * as fx from '../src/data/live/fixtures'

type Handler = (path: string, q: URLSearchParams, method: string) => { status?: number; body: unknown } | undefined
async function backend(page: Page, override: Handler = () => undefined) {
  const calls: string[] = []
  let refreshed = false
  await page.route('**/scevia-local/v1/**', async (route: Route) => {
    const url = new URL(route.request().url()), method = route.request().method()
    const path = url.pathname.replace('/scevia-local/v1/', ''), q = url.searchParams
    calls.push(`${method} ${path}${url.search}`)
    const o = override(path, q, method)
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (o) return reply(o.body, o.status)
    if (path === 'portfolios') return reply({ items: [] })
    if (path === 'demo/refresh') { refreshed = true; return reply({ ...fx.demo, refresh: [{ status: 'observed' }, { status: 'observed' }] }) }
    if (path === 'demo') return reply(fx.demo)
    if (path.endsWith('/tracking/valuation')) return reply(fx.valuation(q.get('currency') ?? 'USD', refreshed ? 'm2' : 'm1'))
    if (path.endsWith('/analytics/scope')) return reply(fx.scope)
    if (path.endsWith('/analytics/denominations')) return reply(fx.denominations)
    if (path.endsWith('/analytics/performance')) return reply(fx.performance)
    if (path.endsWith('/analytics/exposure')) return reply(fx.exposure)
    return reply({ error: { code: 'not_found' } }, 404)
  })
  return calls
}
async function openDemo(page: Page, path = '/overview') {
  await page.addInitScript(() => { if (!sessionStorage.getItem('scevia-workspace')) sessionStorage.setItem('scevia-workspace', JSON.stringify('demo')) })
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}

test('Overview: backend value in the reporting currency, native amounts, allocation weights and contract prices', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Portfolio overview')
  const hero = page.locator('.hero-card')
  await expect(hero.locator('.hero-fig')).toHaveText('$99.21USD') // the backend's converted value, not a fixture rate
  await expect(hero).toContainText('99.22 USDC in USDC')
  await expect(hero).toContainText('1 USDC = 0.99987 USD')
  await expect(page.locator('.tiles')).toContainText('91.35 USDC')
  await expect(page.locator('.tiles')).toContainText('7.87 USDC')
  await expect(page.locator('.tile', { hasText: 'Time-weighted return' })).toContainText('Unavailable')
  await expect(page.locator('.tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−0.8%')
  const alloc = page.locator('#allocation')
  await expect(alloc.locator('.al-row').first()).toContainText(fx.HYPE.title)
  await expect(alloc.locator('.al-row').first()).toContainText('59%')
  const btc = page.locator('#holdings tr', { hasText: fx.BTC.title })
  await expect(btc).toContainText('0.31991 USDC') // contract precision, not rounded to 0.32
  await expect(btc).toContainText('40.7%')
  await expect(page.locator('#upcoming .tl-row').first()).toContainText('Yes on Hyperliquid, within 30 days')
  await expect(page.locator('main')).not.toContainText('Sample')
  // Assets come from scope discovery and every analysis uses the valuation's cutoff.
  expect(calls.some((c) => c.includes('/analytics/scope'))).toBe(true)
  expect(calls.filter((c) => c.includes('/analytics/exposure')).every((c) => c.includes('asOf=' + encodeURIComponent(fx.AS_OF)))).toBe(true)
})

test('reporting currency: backend FX per currency, unavailable without a reference, no workspace reload', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  const loads = () => calls.filter((c) => c === 'GET demo' || /tracking\/valuation$/.test(c)).length
  const before = loads()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('EUR')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('€94.37EUR')
  expect(calls).toContain(`GET portfolios/${fx.PORTFOLIO}/tracking/valuation?currency=EUR`)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('GBP')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('Unavailable')
  await expect(page.locator('.hero-card')).toContainText('No GBP reference for USDC (missing)')
  await expect(page.locator('.hero-card')).toContainText('99.22 USDC') // native stays
  expect(loads()).toBe(before) // the workspace wasn't reloaded or re-initialized
})

test('Analytics: qualified ratios, unavailable TWR with its reason, and gated research views', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/analytics')
  const perf = page.locator('#value')
  await expect(perf.locator('.hl-tile', { hasText: 'Time-weighted return' })).toContainText('Unavailable')
  await expect(perf.locator('.hl-tile', { hasText: 'Time-weighted return' })).toContainText('aren’t complete enough to chain returns')
  await expect(perf.locator('.hl-tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−0.8%')
  await expect(perf.locator('.hl-tile', { hasText: 'Maximum drawdown' })).toContainText('Estimate')
  await expect(page.locator('#costs')).toContainText('8.65 USDC')
  await expect(page.locator('#costs')).toContainText('2 fills had no reported fee')
  await expect(page.locator('#research')).toContainText('closed-trade records')
})

test('Risk: distinct bid and ask, indicative depth per instrument, verified settlement only', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/risk')
  const btc = page.locator('#liquidity tr', { hasText: fx.BTC.title })
  await expect(btc).toContainText('0.31848 USDC')
  await expect(btc).toContainText('0.32134 USDC')
  await expect(btc).toContainText('0.89%')
  const hype = page.locator('#liquidity tr', { hasText: fx.HYPE.title })
  await expect(hype).toContainText('3 beyond top bid')
  await expect(page.locator('#liquidity')).toContainText('Indicative, not liquidation proceeds')
  await expect(page.locator('#settlement')).toContainText('Verified settlement range unavailable. No verified payout rule covers these markets.')
  await expect(page.locator('#settlement')).not.toContainText('Worst payout')
  await expect(page.locator('#exposure')).toContainText('59.3%')
  await expect(page.locator('.tile', { hasText: 'Effective events' }).locator('.v')).toHaveText('1.9')
})

test('failures: each result fails on its own, named, and never falls back to Sample', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/analytics/exposure') ? { status: 500, body: { error: { code: 'internal' } } }
    : path.endsWith('/analytics/performance') ? { status: 422, body: { error: { code: 'analytics_range_limit' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD') // the valuation still shows
  await expect(page.locator('#allocation')).toContainText('Allocation unavailable. The backend couldn’t calculate this.')
  await expect(page.locator('.hero-card')).toContainText('Value history unavailable. The evidence for this view isn’t available.')
  await expect(page.locator('main')).not.toContainText('Sample')
})

test('failures: authorization and invalid responses are named, not shown as empty', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/tracking/valuation') ? { status: 401, body: { error: { code: 'unauthorized' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('#ws-state-h')).toHaveText('Demo portfolio couldn’t be loaded')
  await expect(page.locator('.ws-state-card')).toContainText('Not authorized to read this portfolio.')
  await page.unrouteAll()
  await backend(page, (path) => (path.endsWith('/tracking/valuation') ? { body: { asOf: 1 } } : undefined))
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('.ws-state-card')).toContainText('returned a response Scevia couldn’t read')
})

test('refresh: a failed refresh keeps the previous backend result, labelled as not refreshed', async ({ page }) => {
  await backend(page, (path) => (path === 'demo/refresh' ? { status: 503, body: { error: { code: 'provider_unavailable' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  await page.getByRole('button', { name: /^Data status/ }).click()
  await page.getByRole('menuitem', { name: 'Refresh now' }).click()
  await expect(page.locator('.live-notes')).toContainText('The last refresh failed. These are the previous backend results')
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
})

test('the evidence tables remain reachable until the pages are verified against a running backend', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/analytics?view=evidence')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Analytics evidence')
  await expect(page.locator('.tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−0.8%') // not −0.0078%
})

const RECORD = (key: string, type: string, ts: string, extra: object = {}) => ({
  key, acquisition: 'demo', inclusion: 'included', originalReason: null, dimensions: {}, duplicateLinkStatus: null, source: { kind: 'provider', providerAccountId: 'acct-1' },
  adjusted: { type, timestamp: ts, venue: 'hyperliquid', account: 'acct-1', asset: 'USDC', quantity: null, price: null, amount: '100', fee: null, feeAsset: null, ...extra },
})
const RECORDS = [
  RECORD('r-buy', 'buy', '2026-11-20T10:00:00Z', { canonicalInstrumentId: 'inst-1', quantity: '25', price: '0.3199', amount: null }),
  RECORD('r-dep', 'deposit', '2026-11-19T10:00:00Z'),
  RECORD('r-mark', 'mark', '2026-11-21T10:00:00Z'),
]

test('records: Overview history and Portfolio › Transactions read backend records, filtered and paged on the server', async ({ page }) => {
  const calls = await backend(page, (path, q) => {
    if (!path.endsWith('/accounting/records')) return undefined
    const type = q.get('type')
    const items = type ? RECORDS.filter((r) => r.adjusted.type === type) : RECORDS
    return { body: { offset: Number(q.get('offset') ?? 0), limit: Number(q.get('limit') ?? 25), total: items.length, items } }
  })
  await openDemo(page)
  const history = page.locator('.rail .tx-card')
  await expect(history.getByRole('button', { name: /^Buy:/ })).toBeVisible()
  await expect(history.getByRole('button', { name: /^Deposit:/ })).toBeVisible()
  await expect(history).not.toContainText('Mark') // a market mark isn't a transaction
  await expect(history.getByRole('button', { name: 'Add transaction' })).toBeDisabled() // Demo records are curated
  await history.getByRole('button', { name: /View all transactions/ }).click()
  await expect(page).toHaveURL(/\/portfolio\/transactions/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transactions')
  await expect(page.locator('main')).toContainText('hypothetical demo records')
  await page.getByLabel('Type').selectOption('buy')
  await expect(page.locator('.rec-table tbody tr')).toHaveCount(1)
  expect(calls.some((c) => c.includes('/accounting/records?') && c.includes('type=buy'))).toBe(true)
  await page.locator('.rec-table tbody tr').first().getByRole('button').click()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toContainText('Not reported (unknown, not 0)')
})

test('records: a failed records request is named with a retry, never an empty list', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/accounting/records') ? { status: 503, body: { error: { code: 'backend_unavailable' } } } : undefined))
  await openDemo(page, '/portfolio/transactions')
  await expect(page.locator('main')).toContainText('Records couldn’t be loaded.')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('No records yet')
})

const MINE = '0f0e0d0c-0b0a-4988-8776-655443322110'
const WALLET = { id: 'aaaaaaaa-1111-4222-8333-444444444444', providerCode: 'polymarket', label: 'Main wallet', kind: 'public_wallet', createdAt: '2026-11-01T00:00:00Z', disabledAt: null }
const MANUAL = { id: 'bbbbbbbb-1111-4222-8333-444444444444', providerCode: 'kalshi', label: 'Manual Kalshi', kind: 'file_import', createdAt: '2026-11-02T00:00:00Z', disabledAt: null }
async function openMine(page: Page, path: string) {
  await page.addInitScript((id) => { sessionStorage.setItem('scevia-workspace', JSON.stringify(id)) }, MINE)
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}

test('management: rename the portfolio and an account, pause tracking of a wallet; a manual account can’t be paused', async ({ page }) => {
  let name = 'My book', wallet = { ...WALLET }
  const sent: { method: string; path: string; body: unknown }[] = []
  page.on('request', (r) => { if (r.url().includes('/scevia-local/v1/') && r.method() === 'PATCH') sent.push({ method: 'PATCH', path: new URL(r.url()).pathname, body: r.postDataJSON() }) })
  await backend(page, (path, _q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name, mode: 'actual', providerAccountCount: 2 }] } }
    if (path === `portfolios/${MINE}` && method === 'PATCH') { name = 'Long-term book'; return { body: { id: MINE, name } } }
    if (path === `portfolios/${MINE}/accounts/${WALLET.id}` && method === 'PATCH') { wallet = { ...wallet, label: 'Cold wallet' }; return { body: { id: WALLET.id, label: wallet.label } } }
    if (path === `portfolios/${MINE}/tracking/accounts/${WALLET.id}` && method === 'PATCH') { wallet = { ...wallet, disabledAt: '2026-12-07T09:00:00Z' as never }; return { body: { accountId: WALLET.id, status: 'paused', disabledAt: wallet.disabledAt } } }
    if (path.endsWith('/sources')) return { body: { items: [wallet, MANUAL], pagination: {} } }
    return undefined
  })
  await openMine(page, '/portfolio/accounts')
  await page.getByRole('button', { name: 'Rename portfolio…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Rename portfolio' })
  await dlg.getByLabel('Portfolio name').fill('Long-term book')
  await dlg.getByRole('button', { name: 'Save name' }).click()
  await expect(page.locator('.page-head')).toContainText('Long-term book')
  const row = page.locator('tr', { hasText: 'Main wallet' })
  await row.getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('dialog', { name: 'Rename account' }).getByLabel('Account name').fill('Cold wallet')
  await page.getByRole('dialog', { name: 'Rename account' }).getByRole('button', { name: 'Save name' }).click()
  const cold = page.locator('tr', { hasText: 'Cold wallet' })
  await expect(cold).toContainText('Tracking')
  await cold.getByRole('button', { name: 'Pause' }).click()
  await expect(cold).toContainText('Paused')
  await expect(cold.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(page.locator('tr', { hasText: 'Manual Kalshi' })).toContainText('Not tracked')
  await expect(page.locator('tr', { hasText: 'Manual Kalshi' }).getByRole('button', { name: /Pause|Resume/ })).toHaveCount(0)
  expect(sent.map((x) => x.body)).toEqual([{ name: 'Long-term book' }, { label: 'Cold wallet' }, { paused: true }])
})

test('adjustments: preview before confirming; a stale preview saves nothing and is previewed again', async ({ page }) => {
  let confirms = 0
  const bodies: unknown[] = []
  await backend(page, (path, _q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name: 'My book', mode: 'actual', providerAccountCount: 1 }] } }
    if (path.endsWith('/sources')) return { body: { items: [MANUAL], pagination: {} } }
    if (path.endsWith('/accounting/records')) return { body: { offset: 0, limit: 25, total: 1, items: [RECORDS[0]] } }
    if (path.endsWith('/adjustments/preview')) return { body: { revision: 'a'.repeat(64), affected: 1, before: [], after: [], beforeHoldings: [1, 2], afterHoldings: [1], beforeDiscrepancyCount: 0, afterDiscrepancyCount: 0 } }
    if (path.endsWith('/adjustments/confirm')) { confirms++; return confirms === 1 ? { status: 409, body: { error: { code: 'adjustment_preview_stale' } } } : { body: { applied: 1 } } }
    return undefined
  })
  page.on('request', (r) => { if (r.url().includes('/adjustments/confirm')) bodies.push(r.postDataJSON()) })
  await openMine(page, '/portfolio/transactions')
  await page.locator('.rec-table tbody tr').first().getByRole('button', { name: 'Exclude' }).click()
  const dlg = page.getByRole('dialog', { name: 'Exclude this record' })
  await expect(dlg).toContainText('2 → 1')
  await dlg.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dlg).toContainText('nothing was saved')
  await dlg.getByRole('button', { name: 'Preview again' }).click()
  await dlg.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dlg).toBeHidden()
  expect(bodies[0]).toMatchObject({ changes: [{ key: RECORDS[0].key, action: 'exclude' }], revision: 'a'.repeat(64) })
})

test('imports: a rejected file names its rows; an accepted one is confirmed with its review revision', async ({ page }) => {
  let n = 0
  const confirmed: string[] = []
  await backend(page, (path, q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name: 'My book', mode: 'actual', providerAccountCount: 1 }] } }
    if (path.endsWith('/sources')) return { body: { items: [WALLET], pagination: {} } }
    if (path.endsWith('/imports')) return { body: { items: [], offset: 0 } }
    if (path.endsWith('/imports/preview')) return ++n === 1 ? { status: 422, body: { rows: [], issues: [{ row: 3, code: 'invalid_quantity' }], unresolvedRows: 0, batchId: null } }
      : { body: { batchId: 'cccccccc-1111-4222-8333-444444444444', reviewRevision: 'r1', rows: [{}, {}], unresolvedRows: 1, previewSummary: { status: 'reconstructed', discrepancies: [], matchedEvents: 2 }, expiresAt: '2026-12-07T12:00:00Z', confirmedAt: null } }
    if (path.includes('/imports/') && path.endsWith('/confirm')) { confirmed.push(q.get('reviewRevision') ?? ''); return { body: { batchId: 'x', confirmedAt: '2026-12-07T11:00:00Z' } } }
    return undefined
  })
  await openMine(page, '/portfolio/imports')
  await page.getByLabel('CSV file').setInputFiles({ name: 'trades.csv', mimeType: 'text/csv', buffer: Buffer.from('id,type\n1,buy\n') })
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.locator('main')).toContainText('Row 3: invalid quantity')
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.locator('#import')).toContainText('Matched events')
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await expect.poll(() => confirmed).toEqual(['r1'])
})
