/* Native onboarding against representative backend contracts (route interception, development connection enabled):
   the start state for a first-time owner, list failures, the public read-only demo, an empty Actual portfolio with its
   first-records actions and read-only wallet connection (registration, failed sync, retry), returning users, deep
   links and mobile. These verify presentation and request boundaries, not a running backend. */
import { expect, test, type Page, type Route } from '@playwright/test'
import * as fx from '../src/data/live/fixtures'

const ACTUAL = '7d1f3a52-4c6b-4e8d-9a0f-1b2c3d4e5f60'
const WALLET_ACCOUNT = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'
type Opts = { portfolios?: unknown[] | 'fail'; readOnly?: boolean; wallets?: boolean; syncFails?: number }
async function backend(page: Page, o: Opts = {}) {
  const calls: string[] = []
  let syncFails = o.syncFails ?? 0
  let listFails = o.portfolios === 'fail' ? 1 : 0
  await page.route('**/scevia-local/v1/**', async (route: Route) => {
    const url = new URL(route.request().url()), method = route.request().method()
    const path = url.pathname.replace('/scevia-local/v1/', '')
    calls.push(`${method} ${path}`)
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === 'portfolios' && method === 'GET') {
      if (listFails > 0) { listFails--; return reply({ error: { code: 'internal_error' } }, 500) }
      return reply({ items: o.portfolios === 'fail' ? [] : o.portfolios ?? [] })
    }
    if (path === 'product-capabilities') return reply({ profile: o.readOnly ? 'hosted_demo' : 'local', readOnlyDemo: !!o.readOnly, portfolioModes: ['actual', 'paper', 'sample'],
      runtime: { continuousAccountTrackingConfigured: !o.readOnly && !!o.wallets } })
    if (path === 'providers') return reply({ items: [{ providerCode: 'polymarket', liveAccess: o.wallets ? 'enabled' : 'unavailable', accountKinds: ['public_wallet'] }],
      marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: false }], jupiterPrediction: { walletTracking: 'disabled' } })
    if (path === 'sample' || path === 'demo') return reply(fx.demo)
    if (path === `portfolios/${ACTUAL}/sources/polymarket` && method === 'POST') return reply({ id: WALLET_ACCOUNT, providerCode: 'polymarket', label: 'Polymarket 0x1234…abcd', kind: 'public_wallet', createdAt: fx.AS_OF, alreadyRegistered: false }, 201)
    if (path === `provider-accounts/${WALLET_ACCOUNT}/sync`) {
      if (syncFails > 0) { syncFails--; return reply({ error: { code: 'provider_unavailable' } }, 502) }
      return reply({ providerAccountId: WALLET_ACCOUNT, status: 'complete', streams: [{ streamName: 'trades', status: 'complete', recordsPersisted: 3, unresolvedRecords: 0 }], startedAt: fx.AS_OF, finishedAt: fx.AS_OF })
    }
    if (path === `portfolios/${ACTUAL}/tracking/valuation`) return reply({ ...fx.valuation(), cash: [], holdings: [], reporting: { ...fx.valuation().reporting, completeValue: null, knownSubtotal: null, components: [] } })
    if (path === `portfolios/${ACTUAL}/analytics/scope`) return reply({ asOf: fx.AS_OF, status: 'available', accounts: [] })
    if (path === `portfolios/${ACTUAL}/analytics/denominations`) return reply({ ...fx.denominations, groups: [] })
    if (path.endsWith('/tracking/valuation')) return reply(fx.valuation())
    if (path.endsWith('/analytics/scope')) return reply(fx.scope)
    if (path.endsWith('/analytics/denominations')) return reply(fx.denominations)
    if (path.endsWith('/analytics/exposure')) return reply(fx.exposure)
    if (path.endsWith('/analytics/performance')) return reply(fx.performance)
    if (path === 'simulations' && method === 'GET') return reply({ collection: null })
    return reply({ error: { code: 'not_found' } }, 404)
  })
  return calls
}
const actual = { id: ACTUAL, name: 'Household', mode: 'actual', providerAccountCount: 0, capabilities: { financialRecords: 'owner', sourceConnection: 'owner', archiveRestore: true } }
const startHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Start with a portfolio, or research without one' })

test('first-time owner: the start state on every portfolio page; the Sample is never opened or initialized by itself', async ({ page }) => {
  const calls = await backend(page)
  await page.goto('/overview')
  await expect(startHeading(page)).toBeVisible()
  const main = page.locator('main')
  await expect(main.getByRole('button', { name: 'Create portfolio' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Create paper portfolio' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Open Scenario Lab' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Open Sample portfolio' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Portfolio: No portfolio' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Data status/ })).toHaveCount(0) // nothing to qualify
  await expect(main).not.toContainText('$0') // never a zero-filled dashboard
  // Direct navigation to each portfolio page shows the same start, never a loading or error state.
  for (const [path, label] of [['/analytics', 'Analytics'], ['/risk', 'Risk'], ['/portfolio/accounts', 'Portfolio']] as const) {
    await page.goto(path)
    await expect(startHeading(page)).toBeVisible()
    await expect(page.locator('main .page-head .caps')).toContainText(label)
  }
  expect(calls.filter((c) => /^(GET|POST) (sample|demo)$/.test(c))).toEqual([])
  // The Sample opens only when chosen.
  await page.getByRole('button', { name: 'Open Sample portfolio' }).click()
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible()
  expect(calls.some((c) => c === 'GET sample')).toBe(true)
  // The portfolio menu has no management links without a portfolio, and its own create actions.
  await page.reload()
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible() // a returning visit resumes the choice
})

test('first-time owner: Scenario Lab and Historical Replay need no portfolio', async ({ page }) => {
  await backend(page)
  await page.goto('/overview')
  await page.getByRole('button', { name: 'Open Scenario Lab' }).click()
  await expect(page).toHaveURL(/\/scenario-lab$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Build from scratch' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Research example' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Modify your current portfolio' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Start Historical Replay' }).click()
  await expect(page).toHaveURL(/\/scenario-lab\/replay$/)
  await expect(page.locator('main')).toContainText('Add a market. Any catalog market can be replayed')
  await expect(page.locator('main')).not.toContainText('Open a portfolio to start Historical Replay')
  await page.goBack()
  await expect(page).toHaveURL(/\/scenario-lab$/)
})

test('a failed portfolio list is an error with a retry, never the start state', async ({ page }) => {
  await backend(page, { portfolios: 'fail' })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Your portfolios couldn’t be loaded' })).toBeVisible()
  await expect(startHeading(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(startHeading(page)).toBeVisible()
})

test('public read-only demo: only the Sample and Scenario Lab are offered; nothing that would be refused', async ({ page }) => {
  await backend(page, { readOnly: true })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Explore Scevia' })).toBeVisible()
  const main = page.locator('main')
  await expect(main.getByRole('button', { name: 'Open Sample portfolio' })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Open Scenario Lab' })).toBeVisible()
  await expect(main.getByRole('button', { name: /Create/ })).toHaveCount(0)
  await expect(page.getByText('Read-only demo.')).toBeVisible()
  await page.getByRole('button', { name: 'Portfolio: No portfolio' }).click()
  const menu = page.getByRole('menu', { name: 'Portfolio' })
  await expect(menu.getByRole('menuitem', { name: /Create/ })).toHaveCount(0)
  await expect(menu).not.toContainText('Paper portfolios')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Account' }).click()
  await expect(page.getByRole('menu', { name: 'Account' })).toContainText('Public demo. Nothing you do here is saved')
  await expect(page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: /Sign in/ })).toHaveCount(0)
})

test('empty Actual portfolio: first-records actions, never a zero-filled dashboard; wallet connection retries a failed sync', async ({ page }) => {
  const calls = await backend(page, { portfolios: [actual], wallets: true, syncFails: 1 })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Add the first records' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Portfolio: Household' })).toBeVisible() // the first own portfolio opens
  for (const path of ['/analytics', '/risk']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: 'Add the first records' })).toBeVisible()
  }
  const main = page.locator('main')
  await expect(main.getByRole('button', { name: 'Import CSV' })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Add holding' })).toBeVisible()
  await main.getByRole('button', { name: 'Connect wallet' }).click()
  const dlg = page.getByRole('dialog', { name: 'Connect a public wallet' })
  await expect(dlg).toContainText('never asks for a private key, seed phrase or trading access')
  const address = dlg.getByRole('textbox', { name: 'Public wallet address' })
  await address.fill('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
  await expect(dlg.getByRole('button', { name: 'Connect wallet' })).toBeDisabled()
  await address.fill('0x1234567890abcdef1234567890abcdef1234abcd')
  await dlg.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(dlg).toContainText('The wallet is added, but its first sync didn’t complete')
  await expect(dlg).toContainText('It has no records until a sync succeeds')
  await dlg.getByRole('button', { name: 'Try sync again' }).click()
  await expect(dlg).toContainText('3 records received.')
  expect(calls.filter((c) => c.endsWith('/sources/polymarket'))).toHaveLength(1) // a retried sync never registers twice
  expect(calls.filter((c) => c.endsWith('/sync'))).toHaveLength(2)
  await dlg.getByRole('button', { name: 'Done' }).click()
  await expect(dlg).toHaveCount(0)
})

test('empty Actual portfolio without authorized wallet tracking offers CSV and manual records only', async ({ page }) => {
  await backend(page, { portfolios: [actual], wallets: false })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Add the first records' })).toBeVisible()
  await expect(page.locator('main').getByRole('button', { name: 'Connect wallet' })).toHaveCount(0)
  await page.locator('main').getByRole('button', { name: 'Import CSV' }).click()
  await expect(page).toHaveURL(/\/portfolio\/imports$/)
  await expect(page.getByRole('button', { name: /Connect wallet/ })).toHaveCount(0)
})

test('returning user: a remembered portfolio resumes; one that is gone falls back to the first own portfolio; ?workspace=sample opens the Sample', async ({ page }) => {
  await backend(page, { portfolios: [actual] })
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); sessionStorage.setItem('scevia-workspace', JSON.stringify('another-owners-portfolio')) } })
  await page.goto('/overview')
  await expect(page.getByRole('button', { name: 'Portfolio: Household' })).toBeVisible()
  await page.goto('/overview?workspace=sample')
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible()
  await page.goto('/risk')
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible() // the explicit choice is remembered
})

test('mobile: the start state stacks its choices and keeps every action reachable', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await backend(page)
  await page.goto('/overview')
  await expect(startHeading(page)).toBeVisible()
  const cards = page.locator('.ws-start .start-card')
  await expect(cards).toHaveCount(4)
  const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()]
  expect(Math.round(a!.x)).toBe(Math.round(b!.x)) // one column
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Open Sample portfolio' }).scrollIntoViewIfNeeded()
  await expect(page.getByRole('button', { name: 'Open Sample portfolio' })).toBeInViewport()
})
