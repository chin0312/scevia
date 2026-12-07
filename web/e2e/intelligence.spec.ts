/* Workspace boundary, data freshness, history periods, current-market price references and Historical Replay. */
import { expect, test, type Page } from '@playwright/test'

const fresh = async (page: Page, path: string) => {
  await page.goto(path)
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(path)
}
const portfolioMenu = async (page: Page) => { await page.getByRole('button', { name: /^Portfolio:/ }).click(); return page.getByRole('menu', { name: 'Portfolio' }) }

test('workspaces: Sample, Demo and own portfolios are distinct; switching keeps other work', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Untitled scenario')

  const menu = await portfolioMenu(page)
  await expect(menu.getByRole('menuitemradio', { name: /Sample portfolio/ })).toHaveAttribute('aria-checked', 'true')
  await expect(menu).toContainText('Fictional markets and records')
  await expect(menu).toContainText('Real markets, virtual capital')
  await expect(menu).toContainText('Portfolios')
  await expect(menu.getByRole('menuitem', { name: /Create portfolio/ })).toBeDisabled()
  await expect(menu).toContainText('Polymarket USDC')
  await expect(menu).toContainText('Kalshi USD')
  await menu.getByRole('menuitemradio', { name: /Demo portfolio/ }).click()

  // The Scenario Lab collection is the user's, not the portfolio's: the scenario stays, on its frozen Sample start.
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Untitled scenario')
  await expect(page.getByText(/Starts from Sample portfolio as of Nov 24\. That portfolio isn’t selected now/)).toBeVisible()
  await page.getByRole('option', { name: /All scenarios/ }).click()
  await expect(page.getByRole('button', { name: 'Modify current portfolio' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Build from scratch' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Data status: Unavailable' })).toBeVisible()
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('menu', { name: 'Notifications' })).toContainText('No notifications for this portfolio.')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search Scevia' }).fill('bitcoin')
  await expect(page.getByRole('listbox', { name: 'Results' })).not.toContainText('Bitcoin above')
  await page.keyboard.press('Escape')

  // The demo has no approved real-market data here: an explicit state, never the fictional sample in its place.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Overview' }).click()
  await expect(page.getByRole('heading', { name: 'Demo portfolio isn’t available' })).toBeVisible()
  await page.getByRole('button', { name: 'Open Sample portfolio' }).click()
  await expect(page.getByRole('heading', { name: 'Portfolio overview' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Scenario Lab' }).click()
  await expect(page.getByRole('button', { name: 'Open Untitled scenario' })).toBeVisible()
})

test('data status: streams are reported separately; refresh keeps filters and inputs', async ({ page }) => {
  await fresh(page, '/analytics')
  const pill = page.getByRole('button', { name: 'Data status: Fixed sample' })
  await expect(pill).toBeVisible()
  await page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: /Kalshi/ }).click()
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: '1Y' }).click()
  await pill.click()
  const menu = page.getByRole('menu', { name: 'Data status' })
  for (const s of ['Market data', 'Account data', 'Portfolio valuation', 'Historical coverage', 'Background sync', 'Source connections']) await expect(menu).toContainText(s)
  await expect(menu).not.toContainText('Streaming')
  await expect(menu).toContainText('Not checked in this tab yet')
  await menu.getByRole('menuitem', { name: 'Refresh now' }).click()
  await expect(page.getByText('Checked. The sample portfolio has no new data')).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: /Kalshi/ })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: '1Y' })).toHaveAttribute('aria-checked', 'true')
  // The menu stays open after refreshing and reports the check.
  await expect(menu).toContainText(/Last checked just now, no new data/)
})

test('analytics: presets follow history coverage; a custom range is validated before it applies', async ({ page }) => {
  await fresh(page, '/analytics')
  const period = page.getByRole('radiogroup', { name: 'Period' })
  for (const p of ['1W', '1M', '3M', '6M', 'YTD', '1Y', 'All']) await expect(period.getByRole('radio', { name: p, exact: true })).toBeEnabled()
  await expect(page.getByText(/History from Jan 6, 2025/)).toBeVisible()
  await period.getByRole('radio', { name: 'Custom' }).click()
  const form = page.getByRole('form', { name: 'Custom period' })
  await form.getByLabel('From').fill('2026-06-01')
  await form.getByLabel('To').fill('2026-05-01')
  await form.getByRole('button', { name: 'Apply' }).click()
  await expect(form.getByRole('alert')).toHaveText('The end date must be after the start date.')
  await form.getByLabel('From').fill('2024-01-01'); await form.getByLabel('To').fill('2026-03-01')
  await form.getByRole('button', { name: 'Apply' }).click()
  await expect(form.getByRole('alert')).toContainText('History starts on')
  await form.getByLabel('From').fill('2026-01-01')
  await form.getByRole('button', { name: 'Apply' }).click()
  await expect(page.locator('main .page-head')).toContainText('Jan 2, 2026 – Mar 1, 2026')
})

test('overview: native assets in coverage, no provenance strip, and the market-price display preference', async ({ page }) => {
  await fresh(page, '/overview')
  // Healthy data: no valuation or exchange-rate strip; the only issue shown is the out-of-date Kalshi source.
  await expect(page.getByLabel('Valuation basis')).toHaveCount(0)
  await expect(page.locator('.hero-card')).not.toContainText('1 USDC =')
  await expect(page.getByLabel('Data issues')).toHaveText('Kalshi data from Nov 22')
  // Data coverage lives in Portfolio; the dashboard has no coverage card.
  await expect(page.locator('#coverage')).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: 'Entry → Price' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('radiogroup', { name: 'Market prices' }).getByRole('radio', { name: '64%' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('columnheader', { name: 'Entry → Implied' })).toBeVisible()
  await expect(page.locator('#holdings tbody tr').first()).toContainText('%')
})

test('scenario prices: frozen references are checked against the latest without changing assumptions', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.locator('.home-ex').getByRole('button').first().click()
  await page.getByRole('group', { name: 'Scenario assumptions' }).getByRole('button', { name: 'Check latest' }).click()
  const dlg = page.getByRole('dialog', { name: 'Check latest prices' })
  await expect(dlg).toContainText('No reference price has moved since this scenario started')
  await expect(dlg.getByRole('columnheader', { name: 'Your assumed price' })).toBeVisible()
  await dlg.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(dlg).toHaveCount(0)
})

test('historical replay: virtual funding, trading-close validation, funding status, repeated positions and compare', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByRole('button', { name: 'Start Historical Replay' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Historical replay 1')
  await expect(page.getByText('No virtual funds yet.')).toBeVisible()
  await page.locator('#rp-setup').getByLabel('Start', { exact: true }).fill('2026-03-01')

  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  const dlg = page.getByRole('dialog', { name: 'Add markets' })
  await expect(dlg).toContainText('Sample market data.')
  await dlg.getByRole('button', { name: 'Select Incumbent wins Springfield mayoral election YES' }).click()
  await dlg.getByRole('button', { name: 'Select Fed cuts rates at Jan 2027 FOMC YES' }).click()
  await dlg.getByRole('button', { name: 'Add 2 positions' }).click()
  // Virtual funding for each venue is offered automatically; no account is involved.
  await expect(page.getByLabel('Starting capital, Polymarket USDC')).toBeVisible()
  await expect(page.getByLabel('Starting capital, Kalshi USD')).toBeVisible()
  await page.getByLabel('Starting capital, Polymarket USDC').fill('1000')
  await page.getByLabel('Starting capital, Kalshi USD').fill('100')

  const mayor = page.getByRole('group', { name: /^Position \d: Incumbent wins/ })
  await mayor.getByLabel('Entry price').fill('0.6')
  await mayor.getByLabel('Amount').fill('300')
  await mayor.getByRole('radiogroup', { name: /Exit for/ }).getByRole('radio', { name: 'Sell on date' }).click()
  await mayor.getByLabel('Exit date').fill('2026-11-05')
  await mayor.getByLabel('Exit price').fill('0.9')
  // Trading closed on Nov 4; the Nov 5 resolution doesn't extend it.
  await expect(mayor.getByRole('alert')).toHaveText('Trading closed on Nov 4, 2026. It resolved later, on Nov 5, 2026. Hold to settlement instead.')
  await mayor.getByRole('radiogroup', { name: /Exit for/ }).getByRole('radio', { name: 'Hold to settlement' }).click()

  const fed = page.getByRole('group', { name: /^Position 2: Fed cuts rates/ })
  await fed.getByRole('radiogroup', { name: /Outcome for/ }).getByRole('radio', { name: 'NO' }).click()
  await fed.getByLabel('Entry date').fill('2026-04-01')
  await fed.getByLabel('Entry price').fill('0.5')
  await fed.getByLabel('Amount').fill('200')
  await expect(fed.getByRole('alert')).toHaveText('This market wasn’t listed until May 1, 2026.')
  await expect(page.getByRole('button', { name: 'Analyze replay' })).toBeDisabled()
  await fed.getByLabel('Entry date').fill('2026-06-01')
  await expect(fed).toContainText('Trading close isn’t recorded')
  // A second position in the same market (YES this time).
  await fed.getByRole('button', { name: /Add another position in Fed cuts/ }).click()
  const fed2 = page.getByRole('group', { name: /^Position 3: Fed cuts rates/ })
  await fed2.getByRole('radiogroup', { name: /Outcome for/ }).getByRole('radio', { name: 'YES' }).click()
  await fed2.getByLabel('Entry price').fill('0.3')
  await fed2.getByLabel('Amount').fill('30')
  await expect(page.locator('#rp-setup')).toContainText('Funding shortfall')
  await page.getByRole('button', { name: 'Analyze replay' }).click()

  await expect(page.getByText('Not enough virtual funds.')).toBeVisible()
  await expect(page.locator('#rp-results')).toContainText('Ending value in USD (not enough virtual funds)')
  await page.getByRole('button', { name: /^Add 13[0-9] USD$/ }).first().click()
  await expect(page.getByText('Not enough virtual funds.')).toHaveCount(0)
  const lines = page.locator('#rp-lines')
  await expect(lines).toContainText('Resolved YES')
  await expect(lines).toContainText('+194.00 USDC')
  await expect(lines).toContainText('Open, observed')
  // No combined history (the open USD position has no recorded prices), but the USDC side keeps its own line.
  await expect(page.locator('#rp-value')).toContainText('No combined chart')
  await expect(page.locator('#rp-value')).toContainText('Unavailable in USD')
  // Combined reporting uses reference rates automatically; an override is an explicit, labelled hypothetical rate.
  await page.locator('#rp-results').getByText('Exchange rates').click()
  await expect(page.locator('#rp-results')).toContainText('Combined using rates saved on')
  await expect(page.locator('#rp-results')).toContainText('1 USDC = 1 USD.')
  await expect(page.locator('#rp-results')).not.toContainText('Uses your own rates')
  await page.getByLabel('USD per 1 USDC').fill('0.9')
  await expect(page.locator('#rp-results')).toContainText('Uses your own rates.')

  await page.getByRole('button', { name: 'Duplicate' }).click()
  await page.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Build/ }).click()
  await page.getByLabel('Starting capital, Polymarket USDC').fill('2000')
  await page.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Compare/ }).click()
  await expect(page.locator('#rp-compare')).toContainText('These replays differ in: starting capital')
  await expect(page.locator('#rp-compare')).toContainText('No return chart: at least one replay has dates without recorded prices')
  await expect(page.locator('#rp-compare')).toContainText('not comparable')

  await page.goto('/scenario-lab')
  await expect(page.getByRole('button', { name: 'Open Historical replay 1', exact: true })).toContainText('Historical replay')
})

test('simulation without any portfolio: scratch and replay work with virtual capital only', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitemradio', { name: /Demo portfolio/ }).click()
  await expect(page.getByRole('button', { name: 'Modify current portfolio' })).toBeDisabled()
  await page.getByLabel('Starting capital on Kalshi').fill('500')
  await page.getByRole('button', { name: 'Build from scratch' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add markets' })
  await expect(dlg).toBeVisible()
  await dlg.getByRole('tab', { name: 'Search markets' }).click()
  await expect(dlg.getByText('Fed cuts rates at Jan 2027 FOMC').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('From scratch')
  await page.goto('/scenario-lab/replay?new=1')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Historical replay')
  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  await page.getByRole('dialog', { name: 'Add markets' }).getByRole('button', { name: 'Select Fed cuts rates at Jan 2027 FOMC YES' }).click()
  await page.getByRole('dialog', { name: 'Add markets' }).getByRole('button', { name: 'Add 1 position' }).click()
  await expect(page.getByLabel('Starting capital, Kalshi USD')).toBeVisible()
})

test('responsive: the selector, data status and replay build fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await fresh(page, '/overview')
  await expect(page.getByRole('button', { name: /^Portfolio:/ })).toBeVisible()
  await page.getByRole('button', { name: /^Data status/ }).click()
  const box = await page.getByRole('menu', { name: 'Data status' }).boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(375)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /^Data status/ })).toBeFocused()
  await page.goto('/scenario-lab/replay?new=1')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Historical replay')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('information hierarchy: no generic disclaimers on dashboards; modes, policies and methodology stay reachable', async ({ page }) => {
  for (const path of ['/overview', '/analytics', '/risk', '/scenario-lab', '/scenario-lab/replay?new=1', '/portfolio/accounts', '/portfolio/transactions']) {
    await fresh(page, path)
    const main = page.locator('main')
    await expect(main.locator('.footer-note, .asof')).toHaveCount(0)
    const text = await main.innerText()
    for (const generic of [/investment advice/i, /never places trades/i, /how likely/i, /1 USDC =/, / · /, / — /, /\bn ?= ?\d/]) expect(text, `${path}: ${generic}`).not.toMatch(generic)
  }
  // The data mode is identified once, at the workspace and market-data level.
  await fresh(page, '/overview')
  await expect(page.getByRole('button', { name: /^Portfolio: Sample portfolio/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Data status/ })).toContainText('Fixed sample')
  await page.goto('/scenario-lab')
  await expect(page.locator('main .head-row')).toContainText('Sample market data')
  await page.goto('/scenario-lab/replay?new=1')
  await expect(page.locator('main .caps')).toContainText('Sample market data')
  // Material qualification stays next to the inputs it qualifies.
  await expect(page.locator('main')).toContainText('Hindsight analysis. Entry and exit prices are your assumptions, not recorded fills.')
  // Product statements and methodology live in Help, organized by concept.
  await page.getByRole('button', { name: 'Help' }).click()
  await page.getByRole('menu', { name: 'Help' }).getByRole('menuitem', { name: 'About Scevia' }).click()
  const help = page.getByRole('dialog', { name: 'Help' })
  await help.getByRole('tab', { name: 'About' }).click()
  await expect(help).toContainText('Scevia is read-only. It never places trades, holds funds or asks for private keys or seed phrases.')
  await expect(help).toContainText('not forecasts, recommendations or investment advice')
  await help.getByRole('tab', { name: 'Methodology' }).click()
  for (const section of ['Portfolio valuation', 'Performance', 'Risk', 'Scenario Lab', 'Historical Replay', 'Data coverage', 'Currency conversion']) await expect(help.getByRole('region', { name: section })).toBeVisible()
  await expect(help.getByRole('region', { name: 'Risk' })).toContainText('Worst-case settlement P&L')
  await page.keyboard.press('Escape')
  // The privacy dialog describes the actual portfolio and capabilities.
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Data & privacy' }).click()
  const privacy = page.getByRole('dialog', { name: 'Data & privacy' })
  await expect(privacy).toContainText('Sample portfolio (fictional sample data)')
  await expect(privacy).toContainText('None. This portfolio doesn’t use your accounts.')
  await expect(privacy).not.toContainText('Polymarket, Kalshi or other account')
})

test('information hierarchy: another fictional portfolio is still marked as sample data', async ({ page }) => {
  await devFresh(page, '/overview')
  await selectWorkspace(page, /Development fixture B/)
  // Its name doesn't say "sample", so the mode is shown next to it.
  await expect(page.getByRole('button', { name: /^Portfolio:/ }).locator('.chip-mode')).toHaveText('Sample')
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Data & privacy' }).click()
  await expect(page.getByRole('dialog', { name: 'Data & privacy' })).toContainText('Development fixture B (fictional sample data)')
})

/* Punctuation and spacing in rendered copy. Checked line by line on visible text, so data such as market titles is
   included but code never is; the sample's names and titles contain none of these patterns. */
const COPY_RULES: [string, RegExp][] = [
  ['space before punctuation', /[^\s] [,.;:](?=\s|$)/],
  ['double space', /\S {2,}\S/],
  ['empty parentheses', /\(\s*\)/],
  ['repeated punctuation', /(?<!\.)[,;:]{2,}|, ?,|[^.]\.\.(?!\.)/],
  ['semicolon in prose', /[A-Za-z’)%]; /],
  ['separator dot', / · /],
  ['em-dash separator', / — /],
  ['n = notation', /\bn ?= ?\d/],
  ['leading punctuation', /^\s*[,.;:]/],
  ['missing space after punctuation', /[a-z][,.;][A-Z][a-z]/],
  ['wrong plural', /(^|[^\d.,])1 (positions|events|trades|days|records|markets|contracts|fills|settlements|dates|rows)\b/],
]
const expectCleanCopy = async (loc: import('@playwright/test').Locator, where: string) => {
  const lines = (await loc.innerText()).split('\n')
  const bad = lines.flatMap((l) => COPY_RULES.filter(([, re]) => re.test(l)).map(([name]) => `${name}: “${l.trim()}”`))
  expect(bad, where).toEqual([])
}
const devFresh = async (page: Page, path: string, fx = '') => {
  await page.goto(path)
  await page.evaluate((v) => { sessionStorage.clear(); sessionStorage.setItem('scevia-dev-workspaces', '1'); if (v) sessionStorage.setItem('scevia-dev-fx', v) }, fx)
  await page.goto(path)
}
const selectWorkspace = async (page: Page, name: RegExp) => {
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  await page.getByRole('menuitemradio', { name }).click()
  await expect(page.getByRole('button', { name: /^Portfolio:/ })).toHaveAccessibleName(name)
}
const setCurrency = async (page: Page, code: string) => {
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption(code)
  return page.getByRole('dialog', { name: 'Settings' })
}

test('titles: each module has one plain title and no eyebrow that repeats it', async ({ page }) => {
  for (const [path, title] of [['/overview', 'Portfolio overview'], ['/analytics', 'Portfolio performance'], ['/risk', 'Portfolio risk'], ['/scenario-lab', 'Scenario Lab'], ['/scenario-lab/replay', 'Historical Replay']]) {
    await fresh(page, path)
    await expect(page.locator('main h1').first()).toHaveText(title)
    for (const eyebrow of await page.locator('main .page-head .caps').allInnerTexts()) expect(eyebrow.trim().toLowerCase()).not.toBe(title.toLowerCase())
  }
  // A specific replay is titled by its own name.
  await fresh(page, '/scenario-lab/replay?new=1')
  await expect(page.locator('main h1').first()).toContainText('Historical replay 1')
})

test('copy: saved cards, price check, replay errors and notifications read cleanly in every state', async ({ page }) => {
  // A scratch scenario that needs more virtual funds than it has.
  await fresh(page, '/scenario-lab')
  await page.getByLabel('Starting capital on Polymarket').fill('10')
  await page.getByRole('button', { name: 'Build from scratch' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add markets' })
  await dlg.getByLabel('Search markets').fill('Ethereum')
  await expectCleanCopy(dlg, 'add markets')
  await dlg.getByRole('button', { name: /Select Ethereum above \$5,000 on Dec 31 YES/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await page.getByLabel('Target shares of Ethereum above $5,000 on Dec 31').fill('5000')
  await page.getByLabel('Assumed price for Ethereum above $5,000 on Dec 31').fill('0.2')
  await expectCleanCopy(page.locator('main'), 'scratch scenario with a shortfall')
  // A current-portfolio scenario with its price check.
  await page.getByRole('option', { name: /All scenarios/ }).click()
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Check latest' }).click()
  const check = page.getByRole('dialog', { name: 'Check latest prices' })
  await expect(check.locator('[aria-busy="true"]')).toHaveCount(0)
  await expect(check).toContainText('no positions with reference prices to check')
  await expectCleanCopy(check, 'price check')
  await page.keyboard.press('Escape')
  // Saved cards show the value and each status as its own label.
  await page.getByRole('option', { name: /All scenarios/ }).click()
  const card = page.getByRole('button', { name: 'Open From scratch' })
  await expect(card.locator('.scn-v')).toContainText('portfolio value')
  await expect(card.locator('.scn-flags')).toContainText('Needs funding')
  await expectCleanCopy(page.locator('main'), 'Scenario Lab entry with saved cards')
  // Historical Replay with a validation error.
  await page.goto('/scenario-lab/replay?new=1')
  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  const rd = page.getByRole('dialog', { name: 'Add markets' })
  await rd.getByLabel('Search markets').fill('Fed cuts')
  await rd.getByRole('group', { name: /Fed cuts rates/ }).first().getByRole('button', { name: /NO$/ }).click()
  await expectCleanCopy(rd, 'replay picker')
  await rd.getByRole('button', { name: /^Add 1 position/ }).click()
  await page.getByRole('group', { name: /^Position 1/ }).getByLabel('Entry date').fill('2026-03-01')
  await expect(page.getByRole('group', { name: /^Position 1/ }).getByRole('alert')).toBeVisible()
  await expectCleanCopy(page.locator('main'), 'replay with errors')
  // Notifications.
  await page.getByRole('button', { name: /Notifications/ }).click()
  await expectCleanCopy(page.getByRole('menu').first(), 'notifications')
})

test('copy: the same pages read cleanly for another portfolio with one account in pUSD', async ({ page }) => {
  await devFresh(page, '/overview')
  await selectWorkspace(page, /Development fixture B/)
  for (const path of ['/overview', '/analytics', '/risk', '/scenario-lab', '/portfolio/accounts', '/portfolio/coverage']) {
    await page.getByRole('navigation').first().waitFor()
    await page.goto(path)
    await page.locator('main h1').first().waitFor()
    await expectCleanCopy(page.locator('main'), `fixture B ${path}`)
  }
  // Nothing in this portfolio is held in USDC, so only its own asset's rate is listed.
  const settings = await setCurrency(page, 'GBP')
  await settings.getByText('Rates in use').click()
  await expect(settings.getByLabel('Exchange rates in use')).toContainText('pUSD to USD')
  await expect(settings.getByLabel('Exchange rates in use')).not.toContainText('USDC')
  await expect(settings.getByLabel('Exchange rates in use')).toContainText('USD to GBP')
})

test('exchange rates: stale, missing and other providers are presented from the active rate service', async ({ page }) => {
  // Stale fiat rate: one specific warning, and the note next to figures says so.
  await devFresh(page, '/overview', 'stale')
  let s = await setCurrency(page, 'EUR')
  await expect(s.getByRole('status').filter({ hasText: 'rate is out of date' })).toHaveText('The USD to EUR rate is out of date (last observed Oct 1, 2026).')
  await expectCleanCopy(s, 'settings with a stale rate')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByLabel('Data issues')).toContainText('USD to EUR rate out of date')
  // Missing rates: a missing USD to EUR leg falls back to USD; a missing pUSD leg can't be converted at all.
  await devFresh(page, '/overview', 'missing')
  await selectWorkspace(page, /Development fixture B/)
  s = await setCurrency(page, 'EUR')
  const warnings = s.locator('.set-warn li')
  await expect(warnings).toHaveText(['No pUSD to USD rate is available, so totals that include pUSD can’t be converted.', 'No USD to EUR rate is available, so values are shown in USD.'])
  await expectCleanCopy(s, 'settings with missing rates')
  // The affected figure says so too: the total is partial without a pUSD rate.
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByLabel('Data issues')).toContainText('Partial total: no pUSD to USD rate')
  await expect(page.getByLabel('Data issues')).toContainText('Shown in USD: no USD to EUR rate')
  // Other providers: names come from the references, not from a fixed list.
  await devFresh(page, '/overview', 'alt')
  s = await setCurrency(page, 'GBP')
  await s.getByText('Rates in use').click()
  const legs = s.getByLabel('Exchange rates in use')
  await expect(legs).toContainText('USDC to USD1.0000, Example Stablecoin Index')
  await expect(legs).toContainText('USD to GBP0.7900, Example Fiat Reference')
  await expect(legs).not.toContainText(/Kraken|ECB|CoinGecko/)
})

/** Cohorts by any attribute (the Custom preset), shown as a chart or a table. */
async function customCohorts(pat: import('@playwright/test').Locator, display: 'Chart' | 'Table' = 'Table') {
  await pat.getByRole('tab', { name: 'Cohorts' }).click()
  await pat.getByRole('radiogroup', { name: 'Cohort preset' }).getByRole('radio', { name: 'Custom' }).click()
  await pat.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: display }).click()
}
async function tradeResults(page: import('@playwright/test').Page, view: 'Largest results' | 'By market' | 'Distribution' | 'Activity') {
  const pat = page.locator('#patterns')
  await pat.getByRole('tab', { name: 'Trade results' }).click()
  await pat.getByRole('radiogroup', { name: 'Trade results view' }).getByRole('radio', { name: view }).click()
}

test('analytics depth: performance, attribution, trading patterns and trade analysis keep one scope', async ({ page }) => {
  await fresh(page, '/analytics')
  const rail = page.getByRole('complementary', { name: 'Sections on this page' })
  for (const s of ['Performance', 'Attribution', 'Trading research']) await expect(rail.getByRole('link', { name: s, exact: true })).toBeVisible()
  // Flow-adjusted return is labelled as an estimate; metrics without evidence say why instead of showing a number.
  await expect(page.locator('#highlights')).toContainText('Time-weighted return')
  await expect(page.locator('#highlights')).toContainText('est.')
  const ret = page.locator('#returns')
  await expect(ret).toContainText('Not available for this data: annualized money-weighted return, annualized volatility')
  await ret.locator('.ret-na .itip').click()
  await expect(page.getByRole('tooltip')).toContainText('Needs dated investor cash flows from the accounting service')
  await expect(page.getByRole('tooltip')).toContainText('Needs daily valuations')
  await ret.getByRole('tab', { name: 'Return' }).click()
  await expect(ret.getByRole('img', { name: /^Flow-adjusted return/ })).toBeVisible()
  await expect(ret.getByRole('img', { name: 'Drawdown from prior peak' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Monthly returns' }).getByRole('listitem').first()).toHaveAccessibleName(/partial month/)
  // Attribution keeps fees separate and drills down with the page scope.
  await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'Side' }).click()
  await expect(page.locator('#attribution thead')).toContainText('Fees')
  await expect(page.locator('#attribution tfoot')).toContainText('Change in unrealized')
  await page.locator('#attribution tbody tr').first().click()
  await expect(page.getByRole('dialog')).toContainText(/closed trades/)
  await page.keyboard.press('Escape')
  // Patterns: any dimension, precise cohorts, sample-size qualification, hindsight only where it applies.
  const pat = page.locator('#patterns')
  await customCohorts(pat)
  await expect(pat.getByRole('columnheader', { name: 'Win rate vs. entry price' })).toBeVisible()
  await pat.getByLabel('Group by').selectOption('Exit type')
  await expect(pat).toContainText('Sold before resolution')
  await expect(pat.locator('tbody tr', { hasText: 'Sold before resolution' })).toContainText('No resolved trades')
  await expect(pat.locator('.foot')).toContainText('In hindsight')
  await pat.getByLabel('Group by').selectOption('Holding period')
  await expect(pat.locator('.foot')).toHaveCount(0)
  await pat.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Chart' }).click()
  await expect(pat).toContainText('Limited sample size')
  await pat.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Table' }).click()
  await pat.locator('tbody tr').first().click()
  await expect(page.getByRole('dialog')).toContainText(/^Holding period:/)
  await page.keyboard.press('Escape')
  // Trade results, inside Trading research.
  await tradeResults(page, 'Largest results')
  await expect(page.locator('#largest .list-btn').first()).toBeVisible()
  await page.locator('#largest').getByRole('radio', { name: 'Largest losses' }).click()
  await expect(page.locator('#largest .list-btn').first().locator('.loss')).toBeVisible()
  await tradeResults(page, 'Activity')
  await expect(page.locator('#activity')).toContainText('of entry notional')
  await expectCleanCopy(page.locator('main'), 'analytics')
})

test('analytics depth: a portfolio without closed trades shows empty states, not zeros', async ({ page }) => {
  await devFresh(page, '/overview')
  await selectWorkspace(page, /Development fixture B/)
  await page.getByRole('link', { name: 'Analytics' }).click()
  await expect(page.locator('#attribution')).toContainText('No trades closed in this period.')
  await expect(page.locator('#patterns')).toContainText('No trades closed in this period.')
  await expectCleanCopy(page.locator('main'), 'analytics, fixture B')
})

test('risk depth: basis, concentration metrics, same-path settlement and resolution windows', async ({ page }) => {
  await fresh(page, '/risk')
  const conc = page.locator('#conc')
  await expect(conc.locator('.conc-stats')).toContainText('HHI')
  await expect(conc.locator('.conc-stats')).toContainText('Effective events')
  const costTop = await conc.locator('.conc-stats dd').first().innerText()
  await conc.getByRole('radiogroup', { name: 'Concentration basis' }).getByRole('radio', { name: 'Market value' }).click()
  // The basis is stated once, by the control (no subtitle repeating it).
  await expect(conc.getByRole('radiogroup', { name: 'Concentration basis' }).getByRole('radio', { name: 'Market value' })).toHaveAttribute('aria-checked', 'true')
  await expect(conc.getByRole('button', { name: /Edit \d+% limit/ })).toHaveCount(0)
  expect(await conc.locator('.conc-stats dd').first().innerText()).not.toBe(costTop)
  await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'By account' }).click()
  await expect(conc).toContainText('Account concentration')
  await expect(conc.locator('.conc-stats')).toContainText('Effective accounts')
  // The worst-path contributions add up to the worst-case tile: one joint outcome, not each event's own worst.
  const tile = await page.locator('.tile', { hasText: 'Worst-case settlement P&L' }).locator('.v').innerText()
  const st = page.locator('#settlement')
  await expect(st.locator('.settle-stats')).toContainText(tile)
  await expect(st.locator('.foot')).toContainText('One feasible joint outcome of')
  await st.getByRole('tab', { name: 'Best case' }).click()
  await expect(st.locator('.settle-stats')).not.toContainText(tile)
  // Relationships summarize classifications without implying independence; timing keeps windows apart.
  await expect(page.locator('#rel .rel-sum')).toContainText('unclassified pair')
  const timing = page.getByRole('list', { name: 'Capital committed by resolution window' })
  await expect(timing.getByRole('listitem').first()).toContainText('Within 30 days')
  await expectCleanCopy(page.locator('main'), 'risk')
})

/* Layout regressions: separate cards never touch or overlap, the page never scrolls sideways (dense tables scroll
   inside their own wrapper), and metric tiles never clip their values. */
const cardLayoutIssues = async (page: Page) => page.evaluate(() => {
  const issues: string[] = []
  const cards = [...document.querySelectorAll('main .card')].filter((c) => !c.parentElement?.closest('.card'))
  const rects = cards.map((c) => ({ id: (c as HTMLElement).id || c.querySelector('h3')?.textContent || '?', r: c.getBoundingClientRect() })).filter((x) => x.r.height > 0)
  for (const a of rects) {
    const below = rects.filter((b) => b !== a && b.r.top >= a.r.top + 1 && Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > Math.min(a.r.width, b.r.width) * 0.5)
      .sort((x, y) => x.r.top - y.r.top)[0]
    if (below && below.r.top - a.r.bottom < 8) issues.push(`${a.id} → ${below.id}: ${Math.round(below.r.top - a.r.bottom)}px`)
  }
  for (const c of cards) {
    const r = c.getBoundingClientRect()
    for (const el of c.querySelectorAll('.seg, .tabs, select, .btn')) {
      const e = el.getBoundingClientRect()
      if (e.width > 0 && (e.left < r.left - 1 || e.right > r.right + 1)) issues.push(`control outside its card: ${(el as HTMLElement).getAttribute('aria-label') ?? el.className}`)
    }
  }
  const over = document.documentElement.scrollWidth - window.innerWidth
  if (over > 1) issues.push(`page overflows by ${over}px`)
  for (const t of document.querySelectorAll('main .hl-tile, main .tile, main .conc-stats > div, main .timing-b')) {
    const el = t as HTMLElement
    if (el.scrollWidth > el.clientWidth + 1) issues.push(`clipped: ${el.innerText.split('\n')[0]}`)
  }
  return issues
})

test('layout: analytical cards keep their spacing and nothing overflows at desktop, laptop, tablet and phone widths', async ({ page }) => {
  for (const [w, h] of [[1440, 900], [1024, 768], [768, 1024], [375, 812]]) {
    await page.setViewportSize({ width: w, height: h })
    for (const path of ['/analytics', '/risk']) {
      await fresh(page, path)
      await page.locator(path === '/analytics' ? '#patterns' : '#calendar').waitFor()
      await page.locator('main .card').last().scrollIntoViewIfNeeded()
      expect(await cardLayoutIssues(page), `${path} at ${w}px`).toEqual([])
    }
    // Highlights: 4 columns when the card is wide, 2 when narrower, 1 on a phone.
    await fresh(page, '/analytics')
    await page.locator('#highlights .hl-tile').first().waitFor()
    const tops = await page.locator('#highlights .hl-tile').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
    const perRow = tops.filter((t) => t === tops[0]).length
    // By the card's own width: 4 when wide (1024px can be either, depending on the rail), 2 on tablets, 1 on phones.
    expect(w >= 1440 ? [4] : w >= 1024 ? [2, 4] : w <= 375 ? [1] : [2], `highlight columns at ${w}px`).toContain(perRow)
  }
})

test('analytics interaction: pattern chart and table show one cohort result, with a filter applied before grouping', async ({ page }) => {
  await fresh(page, '/analytics')
  const pat = page.locator('#patterns')
  await customCohorts(pat, 'Chart')
  const bars = pat.getByRole('list', { name: /by entry price/ }).getByRole('listitem')
  await pat.getByRole('radiogroup', { name: 'Chart metric' }).getByRole('radio', { name: 'Trades' }).click()
  const n = await bars.count()
  const firstBar = await bars.first().getAttribute('aria-label')
  await pat.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Table' }).click()
  // Chart or table, never both: the same cohorts in the same order.
  await expect(bars).toHaveCount(0)
  await expect(pat.locator('tbody tr')).toHaveCount(n)
  const firstRowTrades = await pat.locator('tbody tr').first().locator('td').nth(1).innerText()
  expect(firstBar).toContain(`: ${firstRowTrades}.`)
  await pat.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Chart' }).click()
  await pat.getByLabel('Include').selectOption({ label: 'Polymarket' })
  await bars.first().click()
  const dlg = page.getByRole('dialog')
  await expect(dlg).toContainText(/Entry price: .*, Polymarket/)
  for (const b of await dlg.locator('.plat').all()) await expect(b).toHaveAttribute('aria-label', 'Polymarket')
  await page.keyboard.press('Escape')
  await expectCleanCopy(pat, 'patterns with a filter')
})

test('analytics interaction: comparison includes return metrics, rankings are complete and months keep their year', async ({ page }) => {
  await fresh(page, '/analytics')
  const cmp = page.locator('#metrics')
  await cmp.locator('summary').click()
  await expect(cmp.getByRole('row', { name: /Time-weighted return/ })).toContainText('pts')
  await expect(cmp.getByRole('row', { name: /Maximum drawdown \(sampled\)/ })).toBeVisible()
  await expect(cmp.getByRole('row', { name: /P&L drawdown \(weekly\)/ })).toBeVisible()
  // Every market is reachable: the top of the ranking first, the rest on request.
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: 'All' }).click()
  await tradeResults(page, 'Largest results')
  await expect(page.locator('#largest').getByRole('button', { name: /^View all \d+$/ })).toBeVisible()
  await tradeResults(page, 'By market')
  const markets = page.locator('#by-market tbody tr')
  await expect(markets).toHaveCount(8)
  const more = page.locator('#by-market').getByRole('button', { name: /Show all \d+ markets/ })
  const total = Number((await more.innerText()).match(/\d+/)![0])
  await more.click()
  await expect(markets).toHaveCount(total)
  await page.locator('#by-market').getByRole('radiogroup', { name: 'Sort markets by' }).getByRole('radio', { name: 'Trades' }).click()
  const counts = await markets.evaluateAll((rs) => rs.map((r) => Number((r.children[1] as HTMLElement).innerText)))
  expect(counts).toEqual([...counts].sort((a, b) => b - a))
  // A multi-year period labels months with their year; months are labelled approximate.
  await expect(page.locator('#monthly')).toContainText('approximate')
  await expect(page.locator('#monthly .heat-c').first()).toContainText(/\d{2}/)
  await tradeResults(page, 'Activity')
  await expect(page.locator('#activity')).toContainText('of entry notional')
})

test('analytics and risk in another reporting currency show converted money and no broken numbers', async ({ page }) => {
  await fresh(page, '/analytics')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('GBP')
  await page.getByRole('button', { name: 'Done' }).click()
  for (const path of ['/analytics', '/risk']) {
    await page.goto(path)
    const text = await page.locator('main').innerText()
    expect(text, path).toContain('£')
    expect(text, path).not.toMatch(/NaN|Infinity|undefined/)
  }
})

test('provider readiness: filters, groups and sources follow the portfolio’s own venues, categories and assets', async ({ page }) => {
  await devFresh(page, '/overview')
  // A single-venue portfolio has no platform filter.
  await selectWorkspace(page, /Development fixture B/)
  await expect(page.getByRole('radiogroup', { name: 'Platform' })).toHaveCount(0)
  // Two venues (one fictional), two accounts on one venue, a new category, an uncategorized market, pUSD and USDC.
  await selectWorkspace(page, /Development fixture E/)
  const plat = page.getByRole('radiogroup', { name: 'Platform' })
  await expect(plat.getByRole('radio')).toHaveText([/^All/, /^Polymarket/, /^Example venue \(fixture\)/])
  await expect(page.getByRole('radio', { name: /Kalshi/ })).toHaveCount(0)
  await plat.getByRole('radio', { name: /Example venue/ }).click()
  await expect(page.locator('main .page-head')).toContainText('Example venue (fixture) only')
  await expect(page.locator('#holdings tbody tr')).toHaveCount(2)
  await expectCleanCopy(page.locator('main'), 'overview, fixture E venue scope')
  // Risk groups by the categories and venues in the data.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Risk' }).click()
  await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'By category' }).click()
  await expect(page.locator('#conc')).toContainText('Weather, climate and natural science')
  await expect(page.locator('#conc')).toContainText('Uncategorized')
  await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'By platform' }).click()
  await expect(page.locator('#conc')).toContainText('Example venue (fixture)')
  await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'By account' }).click()
  await expect(page.locator('#conc')).toContainText('Example wallet A')
  await expect(page.locator('#conc')).toContainText('Example wallet B')
  expect(await page.locator('main').innerText()).not.toMatch(/NaN|Infinity|undefined/)
  // Position sizes are grouped per settlement asset, never on one mixed scale.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Analytics' }).click()
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: 'All' }).click()
  await customCohorts(page.locator('#patterns'))
  await page.locator('#patterns').getByLabel('Group by').selectOption('Position size')
  await expect(page.locator('#patterns tbody')).toContainText('USDC')
  await expect(page.locator('#patterns tbody')).toContainText('pUSD')
  await expect(page.locator('#patterns tbody')).not.toContainText('asset unknown')
  // Connection methods come from capabilities; a fixture venue's isn't operational. Coverage names the provider.
  await page.goto('/portfolio/sources')
  const add = page.locator('#add-source')
  await expect(add).toContainText('Track an Example venue wallet (fixture)')
  for (const b of await add.getByRole('button').all()) await expect(b).toBeDisabled()
  await page.goto('/portfolio/coverage')
  await expect(page.locator('#coverage')).toContainText('via Example RPC (fixture)')
  await page.goto('/overview')
  expect(await cardLayoutIssues(page)).toEqual([])
})


/* Research workflows: a selection in a chart recalculates the page for that range; a drawdown episode, a month, an
   attribution group, a cohort cell and a trade point each lead to their scoped evidence. */
test('research: selecting a range or a drawdown episode recalculates the whole Analytics page for that period', async ({ page }) => {
  await fresh(page, '/analytics')
  const report = page.locator('#performance-report')
  const before = await report.locator('#highlights .hl-tile').first().locator('.v').innerText()
  // Drag across the main chart.
  const chart = report.getByRole('img', { name: /^Cumulative net P&L/ })
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(report.getByText('Selected range')).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: 'Custom' })).toHaveAttribute('aria-checked', 'true')
  const after = await report.locator('#highlights .hl-tile').first().locator('.v').innerText()
  expect(after).not.toBe(before)
  // The page caption, attribution and trading research use the same range.
  const caption = (await page.locator('main .page-head .caps').textContent())!
  await page.locator('#attribution tbody tr').first().click()
  await expect(page.getByRole('dialog')).toContainText(caption.split(',')[0])
  await page.keyboard.press('Escape')
  await report.getByRole('button', { name: 'Reset range' }).click()
  await expect(report.getByText('Selected range')).toHaveCount(0)
  // A drawdown episode becomes the period; its depth is the maximum drawdown of that period.
  const ep = report.locator('#drawdowns tbody tr').first()
  const depth = await ep.locator('td').nth(3).innerText()
  await ep.click()
  await expect(report.locator('#highlights .hl-tile').nth(2).locator('.v')).toContainText(depth.replace('+', ''))
  // A month in the heatmap becomes the period too.
  await report.getByRole('button', { name: /Reset range/ }).click()
  await report.getByRole('list', { name: 'Monthly returns' }).getByRole('listitem').nth(1).click()
  await expect(report.getByText('Selected range')).toBeVisible()
})

test('research: the bridge reconciles, cohorts cross two attributes, and a trade point opens that trade', async ({ page }) => {
  await fresh(page, '/analytics')
  const bridge = page.locator('#attribution').getByRole('img', { name: /^Net P&L bridge/ })
  const name = (await bridge.getAttribute('aria-label'))!
  const num = (label: string) => { const m = name.match(new RegExp(`${label} ([+−-]?\\$[\\d,]+)`)); return m ? Number(m[1].replace(/[$,+]/g, '').replace('−', '-')) : NaN }
  expect(num('Realized before fees') + num('Fees on closed trades') + num('Change in unrealized')).toBeCloseTo(num('Net P&L'), -1)
  const research = page.locator('#patterns')
  await research.getByRole('tab', { name: 'Matrix' }).click()
  await research.getByLabel('Columns').selectOption('Side')
  const cell = research.locator('.mx-btn').first()
  const label = (await cell.getAttribute('aria-label'))!
  const n = Number(label.match(/(\d+) trades?/)![1])
  await cell.click()
  await expect(page.getByRole('dialog').locator('.pos-li, .list-row, tbody tr').first()).toBeVisible()
  await expect(page.getByRole('dialog')).toContainText(/Entry price: .*, Side: (YES|NO)/)
  expect(n).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await research.getByRole('tab', { name: 'Scatter' }).click()
  const pt = research.locator('.sc-pt').first()
  const market = (await pt.getAttribute('aria-label'))!.split(':')[0]
  await pt.click()
  await expect(page.getByRole('dialog')).toContainText(market)
  await page.keyboard.press('Escape')
  await expectCleanCopy(page.locator('main'), 'analytics research')
})

test('research: concentration profile, settlement range and scheduled curve open their evidence', async ({ page }) => {
  await fresh(page, '/risk')
  const curve = page.locator('#curve')
  await expect(curve.getByRole('img', { name: /largest \d+ events? hold half/ })).toBeVisible()
  await curve.locator('.cc-pt').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  const st = page.locator('#settlement')
  await expect(st.getByRole('img', { name: /Feasible settlement value of holdings and cash: worst/ })).toBeVisible()
  await expect(page.locator('#settlement-area #rel')).toBeVisible()
  await expect(page.locator('#calendar').getByRole('img', { name: /scheduled to resolve by each date/ })).toBeVisible()
  expect(await cardLayoutIssues(page)).toEqual([])
})

/* Research workspace polish and Phase 10A compatibility. */
test('time chart: a click on a month bar opens its trades, a drag selects a range, and leaving the plot doesn’t cancel it', async ({ page }) => {
  await fresh(page, '/analytics')
  const report = page.locator('#performance-report')
  const chart = report.getByRole('img', { name: /^Cumulative net P&L/ })
  // A month bar receives its own click (the hit area is beneath the data).
  // The tallest month bar that lies fully inside the plot.
  const cb = (await chart.boundingBox())!
  const boxes = (await report.locator('.tbar.hoverable').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })))
    .filter((r) => r.x > cb.x + 60 && r.x + r.width < cb.x + cb.width - 12).sort((a, b) => b.height - a.height)
  const bb = boxes[0]
  await page.mouse.click(bb.x + bb.width / 2, bb.y + Math.max(2, bb.height / 2))
  await expect(page.getByRole('dialog')).toContainText(/Trades closed in/)
  await page.keyboard.press('Escape')
  await expect(report.getByText('Selected range')).toHaveCount(0)
  // A drag that starts on a bar is a selection, not a click, and continues when the pointer leaves the plot.
  const box = (await chart.boundingBox())!
  await page.mouse.move(bb.x + bb.width / 2, bb.y + Math.max(2, bb.height / 2))
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y - 40, { steps: 6 })
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(report.getByText('Selected range')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Ticks follow the duration of the selected range and keep the year on the first tick.
  const ticks = await chart.locator('.axis text[text-anchor="middle"], .axis text[text-anchor="start"]').allTextContents()
  expect(ticks.join(' ')).toMatch(/20\d\d/)
  expect(ticks.join(' ')).not.toMatch(/Week of/)
})

test('time chart: keyboard inspection, Shift + arrows and Enter select a range, and touch taps inspect', async ({ page }) => {
  await fresh(page, '/analytics')
  const report = page.locator('#performance-report')
  const chart = report.getByRole('img', { name: /^Cumulative net P&L/ })
  await chart.focus()
  await page.keyboard.press('Home')
  await expect(report.locator('.tchart .tip').first()).toBeVisible()
  // The readout stays inside the chart.
  const tip = (await report.locator('.tchart .tip').first().boundingBox())!, wrap = (await report.locator('.tchart').first().boundingBox())!
  expect(tip.x).toBeGreaterThanOrEqual(wrap.x - 1)
  expect(tip.x + tip.width).toBeLessThanOrEqual(wrap.x + wrap.width + 1)
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Enter')
  await expect(report.getByText('Selected range')).toBeVisible()
  await report.getByRole('button', { name: 'Reset range' }).click()
  // A touch tap inspects the nearest observation (pointer events with a touch pointer type).
  const box = (await chart.boundingBox())!
  await chart.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 7, button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true })
  await chart.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 7, button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true })
  await expect(report.locator('.tchart .tip').first()).toBeVisible()
  await expect(report.getByText('Selected range')).toHaveCount(0)
})

test('research and risk polish: shared filter, per-metric matrix samples, statistics on request, like-for-like settlement range', async ({ page }) => {
  await fresh(page, '/analytics')
  const research = page.locator('#patterns')
  await expect(research.getByRole('tab')).toHaveText(['Cohorts', 'Scatter', 'Matrix', 'Calibration', 'Trade results'])
  await research.getByLabel('Include').selectOption({ label: 'YES trades' })
  await expect(research.locator('.tool-n')).toHaveText(/^\d+ of \d+ trades$/)
  await research.getByRole('tab', { name: 'Matrix' }).click()
  await expect(research.getByLabel('Include')).toHaveValue('side:YES')
  await research.getByRole('radiogroup', { name: 'Matrix metric' }).getByRole('radio', { name: 'Resolved win rate' }).click()
  await expect(research.locator('.mx-btn').first()).toHaveAttribute('aria-label', /resolved trades? of \d+ trades?|resolved trade/)
  await research.getByRole('tab', { name: 'Scatter' }).click()
  expect((await research.locator('.scatter .axis text').allTextContents()).join(' ')).not.toContain('$')
  for (const label of await research.locator('.sc-pt').evaluateAll((ps) => ps.map((p) => p.getAttribute('aria-label')))) expect(label).not.toContain('entry $')
  // Statistics are collapsed until asked for.
  const stats = page.locator('#metrics')
  await expect(stats.locator('table, .dt').first()).toBeHidden()
  await stats.locator('summary').click()
  await expect(stats.locator('table, .dt').first()).toBeVisible()
  await fresh(page, '/risk')
  const range = page.locator('#settlement .settle-range')
  await expect(range.getByRole('definition')).toHaveCount(3)
  await expect(range.getByRole('img', { name: /today’s marked value of the same holdings/ })).toBeVisible()
})

test('market reference and underlying context appear in position details, labelled as integration-test fixtures', async ({ page }) => {
  await devFresh(page, '/overview')
  await selectWorkspace(page, /Development fixture E/)
  await page.locator('#holdings tbody tr', { hasText: 'average global surface' }).click()
  await page.getByRole('dialog').getByRole('tab', { name: 'Market and underlying' }).click()
  const ref = page.getByRole('dialog').getByRole('region', { name: 'Market reference' })
  await expect(ref).toContainText('Integration-test fixture')
  await expect(ref).toContainText('0.415 USDC')
  await expect(ref).toContainText('830.5 shares')
  await expect(ref).toContainText('2.4% of the price')
  await expect(ref).toContainText('Midpoint (indicative)')
  // Prices keep the source's precision, shared across bid, ask and spread so distinct prices never look equal.
  await expect(ref).toContainText('0.410 USDC')
  await expect(ref).toContainText('0.420 USDC')
  // Provenance opens on demand while the reference is current.
  await expect(ref.getByText(/Observed Nov 24, 2026, 13:59 UTC/)).toBeHidden()
  await ref.getByText('Source and timing').click()
  await expect(ref.getByText(/Observed Nov 24, 2026, 13:59 UTC/)).toBeVisible()
  const ctx = page.getByRole('dialog').getByRole('region', { name: 'Underlying asset context' })
  await expect(ctx).toContainText('isn’t used for settlement')
  await expect(ctx).toContainText('hypothetical assumption, not a verified payout')
  await expect(ctx).not.toContainText('isn’t a forecast')
  await page.keyboard.press('Escape')
  // A holding without a canonical instrument id has no reference section (nothing is invented).
  await page.locator('#holdings tbody tr', { hasText: 'Government shutdown' }).first().click()
  await page.getByRole('dialog').getByRole('tab', { name: 'Market and underlying' }).click()
  await expect(page.getByRole('dialog')).toContainText('No market reference or underlying context is recorded')
  await expect(page.getByRole('dialog').getByRole('region', { name: 'Market reference' })).toHaveCount(0)
})
