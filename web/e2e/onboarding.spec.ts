/* Native onboarding against representative backend contracts (route interception, development connection enabled):
   the start state for a first-time owner, Add account (identification, confirmation, portfolio creation on confirm,
   registration, bounded reads and their outcomes, retries that never duplicate), fail-closed access, list failures,
   the public read-only demo, an empty Actual portfolio's sync states, returning users, deep links and mobile. These
   verify presentation and request boundaries, not a running backend. */
import { expect, test, type Page, type Route } from '@playwright/test'
import * as fx from '../src/data/live/fixtures'

const ACTUAL = '7d1f3a52-4c6b-4e8d-9a0f-1b2c3d4e5f60'
const CREATED = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
const WALLET_ACCOUNT = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'
const PROXY = '0x' + 'ab'.repeat(20)
const OTHER = '0x' + 'cd'.repeat(20)
type Sync = 'complete' | 'partial' | 'empty' | 'continuing'
type Opts = {
  portfolios?: unknown[] | 'fail'; readOnly?: boolean; wallets?: boolean; syncFails?: number; registerFails?: number
  /** Capabilities: answered, failing a number of times, or malformed. */ capabilities?: 'ok' | 'malformed' | number
  sync?: Sync; accounts?: unknown[]
  /** The wallet account's state in `account-sync` before any read here, and its stored records. */
  syncState?: string; recordsStored?: number
  /** The portfolio's valuation has reconstructed holdings for the wallet account (else it is empty). */
  holdings?: boolean
  /** The registration boundary refuses the account as a login wallet. */
  refuseLogin?: boolean
}
async function backend(page: Page, o: Opts = {}) {
  const calls: string[] = []
  let syncFails = o.syncFails ?? 0, registerFails = o.registerFails ?? 0
  let listFails = o.portfolios === 'fail' ? 1 : 0
  let capFails = typeof o.capabilities === 'number' ? o.capabilities : 0
  let acct = { state: o.syncState ?? 'never', recordsStored: o.recordsStored ?? 0, currentComplete: false }
  let held = !!o.holdings && !o.sync
  let lookupDown = 1
  await page.route('**/scevia-local/v1/**', async (route: Route) => {
    const url = new URL(route.request().url()), method = route.request().method()
    const path = url.pathname.replace('/scevia-local/v1/', '')
    calls.push(`${method} ${path}`)
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === 'portfolios' && method === 'GET') {
      if (listFails > 0) { listFails--; return reply({ error: { code: 'internal_error' } }, 500) }
      return reply({ items: o.portfolios === 'fail' ? [] : o.portfolios ?? [] })
    }
    if (path === 'portfolios' && method === 'POST') return reply({ id: CREATED, name: (route.request().postDataJSON() as { name: string }).name }, 201)
    if (path === 'product-capabilities') {
      if (capFails > 0) { capFails--; return reply({ error: { code: 'internal_error' } }, 500) }
      if (o.capabilities === 'malformed') return reply({ profile: 'local' })
      return reply({ profile: o.readOnly ? 'hosted_demo' : 'local', readOnlyDemo: !!o.readOnly, portfolioModes: ['actual', 'paper', 'sample'],
        // Polymarket is offered here as a local operator's evaluation venue (its acceptance hasn't passed).
        runtime: { continuousAccountTrackingConfigured: !o.readOnly && !!o.wallets, accountAcquisition: { accepted: ['jupiter'], evaluation: ['polymarket'] } } })
    }
    if (path === 'providers') return reply({ items: [{ providerCode: 'polymarket', liveAccess: o.wallets ? 'enabled' : 'unavailable', accountKinds: ['public_wallet'] }],
      marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: false }], jupiterPrediction: { walletTracking: 'disabled' } })
    if (path === 'sample' || path === 'demo') return reply(fx.demo)
    if (path === 'account-lookup') {
      const q = (route.request().postDataJSON() as { query: string }).query
      if (q === 'nobody') return reply({ venue: 'polymarket', input: 'username', candidates: [] })
      if (q === 'down' || q === PROXY && lookupDown-- > 0) return reply({ error: { code: 'identity_lookup_unavailable' } }, 502)
      if (q === '%E0') return reply({ error: { code: 'invalid_profile_url' } }, 422)
      return reply({ venue: 'polymarket', input: 'username', candidates: [
        { address: PROXY, displayName: 'household', entered: 'trading_account', enteredAddress: null, profile: 'found', createdAt: null, exact: true },
        { address: OTHER, displayName: 'household2', entered: 'trading_account', enteredAddress: null, profile: 'found', createdAt: null, exact: false }] })
    }
    if (/^portfolios\/[^/]+\/sources\/polymarket$/.test(path) && method === 'POST') {
      if (registerFails > 0) { registerFails--; return reply({ error: { code: 'internal_error' } }, 500) }
      // The registration boundary re-checks identity: a login wallet is refused whatever the client offered.
      if (o.refuseLogin) return reply({ error: { code: 'polymarket_login_wallet' } }, 422)
      return reply({ id: WALLET_ACCOUNT, providerCode: 'polymarket', label: 'Polymarket · household', kind: 'public_wallet', createdAt: fx.AS_OF, alreadyRegistered: false }, 201)
    }
    if (path === `provider-accounts/${WALLET_ACCOUNT}/sync`) {
      if (syncFails > 0) { syncFails--; acct = { ...acct, state: 'interrupted' }; return reply({ error: { code: 'sync_failed' } }, 502) }
      const sync = o.sync ?? 'complete'
      acct = sync === 'complete' ? { state: 'complete', recordsStored: 3, currentComplete: true } : sync === 'empty' ? { state: 'complete', recordsStored: 0, currentComplete: true }
        : sync === 'partial' ? { state: 'continuing', recordsStored: 40, currentComplete: true } : { state: 'continuing', recordsStored: 0, currentComplete: false }
      held = !!o.holdings
      const stream = (status: string, recordsPersisted: number, errorCode: string | null = null) => ({ streamName: 'trades', status, recordsPersisted, exactDuplicates: 0, unresolvedRecords: 0, errorCode })
      const streams = sync === 'complete' ? [stream('complete', 3)] : sync === 'empty' ? [stream('complete', 0)]
        : sync === 'partial' ? [stream('partial', 40, 'sync_deadline_exceeded')] : [stream('partial', 0, 'sync_deadline_exceeded')]
      return reply({ providerAccountId: WALLET_ACCOUNT, status: sync === 'complete' || sync === 'empty' ? 'complete' : 'partial', streams, startedAt: fx.AS_OF, finishedAt: fx.AS_OF })
    }
    if (/^portfolios\/[^/]+\/sources$/.test(path)) return reply({ items: o.accounts ?? [] })
    if (/^portfolios\/[^/]+\/account-sync$/.test(path)) return reply({ asOf: fx.AS_OF, items: [{ accountId: WALLET_ACCOUNT, providerCode: 'polymarket', paused: false, ...acct,
      historyComplete: acct.state === 'complete', historyCoverage: acct.state === 'complete' ? 'complete' : 'partial', lastSuccessAt: acct.state === 'never' ? null : '2026-12-10T10:01:00.000Z', streams: [],
      continuation: { active: acct.state === 'continuing', nextAttemptAt: null, failures: 0 } }] })
    for (const id of [ACTUAL, CREATED]) {
      if (path === `portfolios/${id}/tracking/valuation`) return reply(held
        ? { ...fx.valuation(), holdings: fx.valuation().holdings.map((h) => ({ ...h, account: WALLET_ACCOUNT })), cash: fx.valuation().cash.map((c) => ({ ...c, account: WALLET_ACCOUNT })) }
        : { ...fx.valuation(), cash: [], holdings: [], reporting: { ...fx.valuation().reporting, completeValue: null, knownSubtotal: null, components: [] } })
      if (path === `portfolios/${id}/analytics/scope`) return reply({ asOf: fx.AS_OF, status: 'available', accounts: [] })
      if (path === `portfolios/${id}/analytics/denominations`) return reply({ ...fx.denominations, groups: [] })
    }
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
const walletAccount = { id: WALLET_ACCOUNT, providerCode: 'polymarket', label: 'Polymarket · household', kind: 'public_wallet', disabledAt: null }
const startHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Track your prediction-market portfolio' })

test('first-time owner: one primary action on every portfolio page; the Sample is never opened or initialized by itself', async ({ page }) => {
  const calls = await backend(page, { wallets: true })
  await page.goto('/overview')
  await expect(startHeading(page)).toBeVisible()
  const main = page.locator('main')
  await expect(main.locator('.btn-primary')).toHaveCount(1)
  await expect(main.getByRole('button', { name: 'Add account' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'or create an empty portfolio' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Create paper portfolio' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Open Scenario Lab' })).toBeEnabled()
  await expect(main.getByRole('button', { name: 'Open Sample portfolio' })).toBeEnabled()
  await expect(main).toContainText('Add Polymarket automatically')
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
  expect(calls.filter((c) => c.startsWith('POST '))).toEqual([]) // nothing is created by visiting
  // The Sample opens only when chosen.
  await page.getByRole('button', { name: 'Open Sample portfolio' }).click()
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible()
  expect(calls.some((c) => c === 'GET sample')).toBe(true)
  await page.reload()
  await expect(page.getByRole('button', { name: /Portfolio: Sample portfolio/ })).toBeVisible() // a returning visit resumes the choice
})

test('first-time owner: Add account identifies the account, creates the portfolio only on confirm, and a retry never duplicates', async ({ page }) => {
  const calls = await backend(page, { wallets: true, registerFails: 1, sync: 'partial', holdings: true })
  await page.goto('/overview')
  await page.locator('main').getByRole('button', { name: 'Add account' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add account' })
  await expect(dlg).toContainText('never asks for a wallet’s private key, seed phrase or signature')
  await expect(dlg.getByRole('button', { name: /Kalshi/ })).toBeVisible()
  await dlg.getByRole('button', { name: /^Polymarket/ }).click()
  const id = page.getByRole('dialog', { name: 'Add a Polymarket account' })
  const input = id.getByRole('textbox', { name: 'Username, profile link or address' })
  await input.fill('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
  await expect(id.getByRole('alert')).toContainText('Never share it')
  await input.fill('nobody')
  await id.getByRole('button', { name: 'Continue' }).click()
  await expect(id).toContainText('No Polymarket profile matched')
  await input.fill('household')
  await id.getByRole('button', { name: 'Continue' }).click()
  await expect(id).toContainText('2 accounts match. Choose yours.')
  await id.getByRole('button', { name: 'Continue' }).click() // nothing is chosen for the person
  await expect(id.getByRole('radio', { checked: true })).toHaveCount(0)
  await id.getByRole('radio', { name: /household2/ }).check()
  await id.getByRole('button', { name: 'Continue' }).click()
  const confirm = page.getByRole('dialog', { name: 'Confirm account' })
  await expect(confirm).toContainText(OTHER)
  await expect(confirm.getByRole('textbox', { name: 'Portfolio name' })).toHaveValue('My portfolio')
  expect(calls.filter((c) => c.startsWith('POST portfolios'))).toEqual([]) // nothing persisted before confirming
  await confirm.getByRole('button', { name: 'Add account' }).click()
  await expect(confirm).toContainText('Nothing was added.')
  await confirm.getByRole('button', { name: 'Add account' }).click()
  const progress = page.getByRole('dialog', { name: 'Account added' })
  // Ready from reconstructed holdings, with history still read in the background: never "synchronized".
  await expect(progress).toContainText('Current portfolio available.')
  await expect(progress).toContainText('Older history is still being read in the background')
  await expect(progress).not.toContainText('records read')
  expect(calls.filter((c) => c === 'POST portfolios')).toHaveLength(1) // the retry reused the portfolio it created
  expect(calls.filter((c) => c.endsWith('/sources/polymarket'))).toHaveLength(2)
  expect(calls.filter((c) => c.endsWith('/sync'))).toHaveLength(1)
  await progress.getByRole('button', { name: 'View portfolio' }).click()
  await expect(page.getByRole('button', { name: 'Portfolio: My portfolio' })).toBeVisible()
})

test('Add account: an interrupted read retries the read only; no activity is stated as such', async ({ page }) => {
  const calls = await backend(page, { portfolios: [actual], wallets: true, syncFails: 1, sync: 'empty', accounts: [] })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Add the first account' })).toBeVisible()
  await page.locator('main').getByRole('button', { name: 'Add account' }).click()
  await page.getByRole('dialog', { name: 'Add account' }).getByRole('button', { name: /^Polymarket/ }).click()
  const id = page.getByRole('dialog', { name: 'Add a Polymarket account' })
  await id.getByRole('textbox').fill('household')
  await id.getByRole('button', { name: 'Continue' }).click()
  await id.getByRole('radio', { name: /^household 0x/ }).check()
  await id.getByRole('button', { name: 'Continue' }).click()
  const confirm = page.getByRole('dialog', { name: 'Confirm account' })
  await expect(confirm.getByRole('combobox', { name: 'Add to portfolio' })).toHaveValue(ACTUAL)
  await confirm.getByRole('button', { name: 'Add account' }).click()
  const result = page.getByRole('dialog', { name: 'Account added' })
  await expect(result).toContainText('Synchronization interrupted.')
  await result.getByRole('button', { name: 'Try again' }).click()
  await expect(result).toContainText('No investment activity found.')
  await expect(result).not.toContainText('synchronized')
  expect(calls.filter((c) => c.endsWith('/sources/polymarket'))).toHaveLength(1) // a retried read never registers twice
  expect(calls.filter((c) => c.endsWith('/sync'))).toHaveLength(2)
  expect(calls.filter((c) => c === 'POST portfolios')).toHaveLength(0)
  await result.getByRole('button', { name: 'Done' }).click()
  await expect(result).toHaveCount(0)
})

test('access is fail-closed: a failed or malformed capability answer grants no owner controls until a retry confirms it', async ({ page }) => {
  await backend(page, { capabilities: 1, wallets: true })
  await page.goto('/overview')
  await expect(page.getByText('Couldn’t confirm your access')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Explore Scevia' })).toBeVisible()
  await expect(page.locator('main').getByRole('button', { name: /Add account|Create/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Portfolio: No portfolio' }).click()
  await expect(page.getByRole('menu', { name: 'Portfolio' }).getByRole('menuitem', { name: /Create/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(startHeading(page)).toBeVisible()
  await expect(page.getByText('Couldn’t confirm your access')).toHaveCount(0)
  await expect(page.locator('main').getByRole('button', { name: 'Add account' })).toBeVisible()
})

test('access is fail-closed: a malformed capability answer is never owner', async ({ page }) => {
  await backend(page, { capabilities: 'malformed' })
  await page.goto('/overview')
  await expect(page.getByText('Couldn’t confirm your access')).toBeVisible()
  await expect(page.locator('main').getByRole('button', { name: /Add account|Create/ })).toHaveCount(0)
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

test('empty Actual portfolio: states what it waits for from its accounts and their latest read, never a zero-filled dashboard', async ({ page }) => {
  // History still being read (the run stopped at its time budget and continues).
  await backend(page, { portfolios: [actual], wallets: true, accounts: [walletAccount], syncState: 'continuing' })
  await page.goto('/overview')
  await expect(page.getByRole('button', { name: 'Portfolio: Household' })).toBeVisible() // the first own portfolio opens
  await expect(page.getByRole('heading', { level: 1, name: 'Reading investment history' })).toBeVisible()
  await expect(page.locator('main')).toContainText('Reading history in the background')
  await expect(page.locator('main')).not.toContainText('$0')
  for (const path of ['/analytics', '/risk']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: 'Reading investment history' })).toBeVisible()
  }
})

test('empty Actual portfolio: an interrupted read is retried from the page without registering again', async ({ page }) => {
  const calls = await backend(page, { portfolios: [actual], wallets: true, accounts: [walletAccount], syncState: 'interrupted', syncFails: 1 })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Synchronization interrupted' })).toBeVisible()
  await page.locator('main').getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => calls.filter((c) => c.endsWith('/sync')).length).toBe(1)
  expect(calls.filter((c) => c.endsWith('/sources/polymarket'))).toHaveLength(0)
  // The same status is in Portfolio › Accounts.
  await page.goto('/portfolio/accounts')
  await expect(page.locator('#accounts')).toContainText('Interrupted')
  await expect(page.locator('#accounts').getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('identification: a refused account is never added as entered; a directory outage only offers a retry', async ({ page }) => {
  const calls = await backend(page, { portfolios: [actual], wallets: true, refuseLogin: true })
  await page.goto('/overview')
  await page.locator('main').getByRole('button', { name: 'Add account' }).click()
  await page.getByRole('dialog', { name: 'Add account' }).getByRole('button', { name: /^Polymarket/ }).click()
  const id = page.getByRole('dialog', { name: 'Add a Polymarket account' })
  const input = id.getByRole('textbox')
  await input.fill('%E0')
  await id.getByRole('button', { name: 'Continue' }).click()
  await expect(id).toContainText('That link isn’t a Polymarket profile')
  await expect(id.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  // An address the directory couldn't check: a retry, never "use the address as entered".
  await input.fill(PROXY)
  await id.getByRole('button', { name: 'Continue' }).click()
  await expect(id).toContainText('didn’t answer, so the account couldn’t be confirmed. Nothing was added.')
  await expect(id).not.toContainText('as entered')
  await id.getByRole('button', { name: 'Try again' }).click()
  await expect(id).toContainText('2 accounts match')
  await id.getByRole('radio', { name: /household2/ }).check()
  await id.getByRole('button', { name: 'Continue' }).click()
  const confirm = page.getByRole('dialog', { name: 'Confirm account' })
  await confirm.getByRole('button', { name: 'Add account' }).click()
  await expect(confirm).toContainText('This is a login wallet.')
  expect(calls.filter((c) => c.endsWith('/sync'))).toHaveLength(0)
})

test('empty Actual portfolio: an account never read, and records that resolved to nothing, are named, never an empty account', async ({ page }) => {
  await backend(page, { portfolios: [actual], wallets: true, accounts: [walletAccount], syncState: 'never' })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Records not read yet' })).toBeVisible()
  await expect(page.locator('main').getByRole('button', { name: 'Read records' })).toBeVisible()
  await page.unroute('**/scevia-local/v1/**')
  await backend(page, { portfolios: [actual], wallets: true, accounts: [walletAccount], syncState: 'complete', recordsStored: 12 })
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing to value yet' })).toBeVisible()
  await expect(page.locator('main')).toContainText('12 records read, none usable yet')
  await expect(page.locator('main')).not.toContainText('No investment activity')
})

test('empty Actual portfolio without authorized wallet tracking offers CSV and manual records only', async ({ page }) => {
  await backend(page, { portfolios: [actual], wallets: false })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Add the first account' })).toBeVisible()
  await page.locator('main').getByRole('button', { name: 'Add account' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add account' })
  await expect(dlg.getByRole('button', { name: /^Polymarket/ })).toHaveCount(0)
  await expect(dlg.getByRole('button', { name: /Kalshi/ })).toBeVisible()
  await dlg.getByRole('button', { name: /Another venue/ }).click()
  await page.getByRole('dialog', { name: 'Confirm account' }).getByRole('button', { name: 'Continue to import' }).click()
  await expect(page).toHaveURL(/\/portfolio\/imports$/)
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
