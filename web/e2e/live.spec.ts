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
