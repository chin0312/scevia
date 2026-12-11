import { expect, test, type Page } from '@playwright/test'
import { POS_BY_ID, account, allocation, exposures, periodRange, periodStats, positionsFor } from '../src/lib/fixtureFinance'
import { fmt, sfmt } from '../src/lib/format'

const fresh = async (page: Page, path: string) => {
  await page.goto(path)
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(path)
}
/** Scenario Lab starts empty; examples are created only when the user picks one. */
const startExample = async (page: Page, name: string) => {
  if (!page.url().includes('/scenario-lab')) await page.goto('/scenario-lab')
  await expect(page.locator('main h1')).toBeVisible()
  const onHome = page.locator('.home-ex').getByRole('button', { name })
  if (await onHome.count()) await onHome.click()
  else { await page.getByRole('button', { name: 'New scenario' }).click(); await page.getByRole('menuitem', { name }).click() }
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name)
}
const startCurrent = async (page: Page) => {
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  await page.keyboard.press('Enter') // accept the default name
}
/** Build from scratch opens the market picker straight away. */
const startScratch = async (page: Page, close = true) => {
  await page.getByRole('button', { name: 'Build from scratch' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add markets' })
  await expect(dlg).toBeVisible()
  if (close) { await page.keyboard.press('Escape'); await expect(dlg).toHaveCount(0) }
  return dlg
}
const openAdd = async (page: Page) => { await page.getByRole('button', { name: 'Add markets…' }).first().click(); return page.getByRole('dialog', { name: 'Add markets' }) }
const addHeld = async (page: Page, ...ids: string[]) => {
  const dlg = await openAdd(page)
  for (const id of ids) await dlg.getByLabel(`Select ${POS_BY_ID[id].market} ${POS_BY_ID[id].side}`).check()
  await dlg.getByRole('button', { name: `Add ${ids.length} position${ids.length > 1 ? 's' : ''}` }).click()
}
const view = (page: Page, v: 'Build' | 'Analyze' | 'Compare') => page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: new RegExp(`^${v}`) }).click()
const summary = (page: Page, label: string | RegExp) => page.locator('#build-summary .bs-line', { hasText: label }).first().locator('.r')
const target = (page: Page, market: string) => page.getByLabel(`Target shares of ${market}`)
const rows = (page: Page) => page.locator('.builder .brow:not(.brow-h)')

test('1 · view a position in Overview, then add it to a scenario only after choosing where', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Exit sports longshots')
  await page.goto('/overview')
  const p = POS_BY_ID.shut
  await page.getByRole('row', { name: `${p.market}: open details` }).click()
  const drawer = page.getByRole('dialog', { name: p.market })
  await expect(drawer).toBeVisible()
  // Summary first; fills are one tab away.
  await expect(drawer.getByText(fmt(p.cost, 2)).first()).toBeVisible()
  await drawer.getByRole('tab', { name: 'Transactions' }).click()
  await expect(drawer.getByText('Weighted average')).toBeVisible()
  await drawer.getByRole('button', { name: 'Simulate in Scenario Lab' }).click()
  await expect(page).toHaveURL(/\/scenario-lab$/) // the request is consumed, so reload/Back can't re-add
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  await expect(add).toContainText(p.market)
  await add.getByLabel('Target scenario').selectOption({ label: 'Exit sports longshots (2 positions)' })
  await add.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Exit sports longshots')
  // starts at the current holding and mark: nothing changes until the user edits it
  await expect(target(page, p.market)).toHaveValue(String(p.shares))
  await expect(page.locator('.brow', { hasText: p.market }).getByText('No change')).toBeVisible()
  await expect(page.getByRole('status')).toContainText(p.market)
})

test('1b · cancelling an incoming add changes no scenario; already-included positions are skipped', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5'))).not.toBeNull()
  const before = await page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5'))
  await page.goto('/scenario-lab?addEvent=fed')
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  await expect(add.getByRole('checkbox')).toHaveCount(2) // both Fed contracts, across platforms
  await add.getByRole('button', { name: 'Cancel' }).click()
  await expect(add).toHaveCount(0)
  expect(JSON.parse((await page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5')))!)).toEqual(JSON.parse(before!))

  await page.goto('/scenario-lab?add=fedk') // the draft already adjusts this contract
  await page.getByRole('dialog', { name: 'Add to a scenario' }).getByLabel('Target scenario').selectOption({ label: 'Trim crypto, add to Fed (3 positions)' })
  await expect(page.getByText('Already in this scenario: left as it is')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Nothing to add' })).toBeDisabled()
})

test('2 · adjusting a scenario updates results; invalid input is caught', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  const cash = summary(page, 'Cash after trades')
  const before = await cash.innerText()
  await target(page, POS_BY_ID.btc.market).fill('0') // BTC → full exit
  await expect(cash).not.toHaveText(before)
  await expect(page.getByText('Exit', { exact: true }).first()).toBeVisible()

  const price = page.getByLabel(`Assumed price for ${POS_BY_ID.btc.market}`)
  await price.fill('1.5')
  await expect(page.getByRole('alert').first()).toContainText('between $0.01 and $0.99')
  await expect(page.getByRole('button', { name: /Save scenario|Saved/ })).toBeDisabled()
  await expect(page.getByRole('tab', { name: /^Build/ })).toContainText('1') // the Build view flags the incomplete row
  await price.fill('0.30')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await expect(page.getByRole('button', { name: 'Saved' })).toBeDisabled()
})

test('2b · a purchase beyond available cash is explored as a funded hypothetical, with the gap shown', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  await addHeld(page, 'hot')
  const hot = POS_BY_ID.hot, to = hot.shares + 5000
  expect((to - hot.shares) * hot.mark).toBeGreaterThan(account('ks').cash)
  await target(page, hot.market).fill(String(to))
  await expect(page.locator('#build-summary')).toContainText(/Needs \$[\d,.]+ more on Kalshi/)
  await expect(page.getByText('Purchases on Kalshi exceed this scenario’s cash there. They’re included as if funded.').first()).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0) // not an input error
  await expect(summary(page, 'Value at reference marks')).toContainText('$') // the trade is in the results
  await expect(page.getByRole('button', { name: 'Save scenario' })).toBeEnabled()
  // explicitly funding Kalshi removes the gap without counting the capital as a gain
  await page.getByLabel('Added capital on Kalshi').fill('10000')
  await expect(page.locator('#build-summary')).not.toContainText(/Needs \$/)
  await expect(summary(page, 'incl. added capital')).toHaveText('$10,000')
  await expect(page.locator('.assume-bar')).toContainText('$10,000')
})

test('2c · scenario create, rename, save and revert behave predictably', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  const name = page.getByLabel('Scenario name')
  await name.fill('Fed hedge')
  await name.press('Enter')
  await expect(page.locator('.page-head .caps')).toContainText('Not saved')
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await expect(page.locator('.page-head .caps')).toContainText('Saved')
  await page.getByRole('button', { name: 'Rename scenario' }).click()
  await page.getByLabel('Scenario name').fill('Fed hedge v2')
  await page.getByLabel('Scenario name').press('Enter')
  await expect(page.locator('.page-head .caps')).toContainText('Unsaved changes')
  await page.getByRole('button', { name: 'Revert' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Fed hedge')
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('v2')
  await expect(page.locator('.page-head .caps')).toContainText('Saved')
  // the entry page lists it for resuming
  await page.getByRole('option', { name: /All scenarios/ }).click()
  await expect(page.locator('#saved')).toContainText('Fed hedge')
  await page.getByRole('button', { name: 'Open Fed hedge' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Fed hedge')
})

test('3 · a hypothetical settlement constraint changes only its own scenario; Risk stays factual', async ({ page }) => {
  await fresh(page, '/risk#rel')
  await expect(page.locator('#rel')).not.toContainText('BTC')
  // The relationship semantics are one tap away, not a paragraph on the page.
  await page.locator('#rel .itip').first().click()
  await expect(page.getByRole('tooltip')).toContainText('not correlation')
  const riskWorst = await page.locator('.tile', { hasText: 'Worst-case settlement P&L' }).locator('.v').innerText()
  await page.getByRole('link', { name: 'Scenario Lab' }).click()
  await startCurrent(page)
  await page.getByRole('button', { name: 'Edit assumptions' }).click()
  const drawer = page.getByRole('dialog', { name: 'Scenario assumptions' })
  await drawer.getByLabel('Constraint: first event').selectOption({ label: 'Bitcoin above $150k, Dec 31' })
  await drawer.getByLabel('Constraint: second event').selectOption({ label: 'ETH ETF inflows > $1B (Nov)' })
  await drawer.getByRole('button', { name: 'Add constraint' }).click()
  await expect(drawer).toContainText('this scenario only')
  await drawer.getByLabel('Constraint: first event').selectOption({ label: 'Bitcoin above $150k, Dec 31' })
  await drawer.getByLabel('Constraint: second event').selectOption({ label: 'ETH ETF inflows > $1B (Nov)' })
  await expect(drawer.getByRole('button', { name: 'Add constraint' })).toBeDisabled() // duplicate pair
  await page.keyboard.press('Escape')
  await expect(page.locator('.assume-bar')).toContainText('1 hypothetical')
  await view(page, 'Analyze')
  await page.getByLabel('First event', { exact: true }).selectOption('eth')
  await page.getByLabel('Second event', { exact: true }).selectOption('btc')
  await expect(page.locator('#matrix').getByText('Mutually exclusive outcomes')).toBeVisible()
  await expect(page.locator('#matrix').getByText('Not possible')).toHaveCount(1)
  await view(page, 'Compare')
  await expect(page.locator('#c-table')).toContainText('Hypothetical constraints')
  await page.getByRole('link', { name: 'Risk' }).click()
  await expect(page.locator('.tile', { hasText: 'Worst-case settlement P&L' }).locator('.v')).toHaveText(riskWorst)
  await expect(page.locator('#payoffs')).not.toContainText('excluded by verified constraints')
})

test('4 · switching platform and period keeps summaries consistent', async ({ page }) => {
  await fresh(page, '/overview')
  await page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: /Polymarket/ }).click()
  await expect(page.locator('main .page-head .caps').getByText('Polymarket only')).toBeVisible()
  const pm = account('pm')
  const [i, d] = pm.totalValue.toFixed(2).split('.')
  await expect(page.locator('.hero-fig')).toContainText(`$${Number(i).toLocaleString('en-US')}`)
  await expect(page.locator('.hero-fig')).toContainText(`.${d}`)
  await expect(page.getByText(fmt(pm.committed), { exact: true })).toBeVisible()

  await page.goto('/analytics')
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: '1M' }).click()
  const s = periodStats('all', periodRange('1M'))
  await expect(page.locator('.summary')).toContainText(sfmt(s.netPnl, 2))
  await expect(page.locator('#highlights')).toContainText(sfmt(s.netPnl))
  await page.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: 'All', exact: true }).click()
  await expect(page.getByRole('button', { name: 'No prior period' })).toBeDisabled()
})

test('data sources never claim a connection; account actions are unavailable, not simulated', async ({ page }) => {
  await fresh(page, '/overview')
  await page.getByRole('button', { name: /^Portfolio/ }).click()
  await page.getByRole('menuitem', { name: /^Sources/ }).click()
  await expect(page).toHaveURL(/\/portfolio\/sources$/)
  const main = page.locator('main')
  await expect(main).toContainText('Public wallet tracking')
  for (const b of await main.getByRole('button', { name: 'Connect' }).all()) await expect(b).toBeDisabled()
  await expect(main).not.toContainText(/demo|prototype|connected successfully/i)
})

test('Risk: table filters never change portfolio-level metrics', async ({ page }) => {
  await fresh(page, '/risk')
  const tile = page.locator('.tile', { hasText: 'Worst-case settlement P&L' }).locator('.v')
  const portfolioWorst = await tile.innerText()
  await page.getByRole('tab', { name: 'Next 30 days' }).click()
  await expect(tile).toHaveText(portfolioWorst)
  await expect(page.locator('#payoffs .po-row.t')).toContainText('Subtotal for')
  // make "Above limit" empty: raise the limit above every event
  await page.getByRole('button', { name: /Edit \d+% limit/ }).click()
  await page.getByLabel('Limit percent').fill('40')
  await page.getByRole('button', { name: 'Save limit' }).click()
  await page.getByRole('tab', { name: 'Above limit' }).click()
  await expect(page.locator('#payoffs')).toContainText('This filter only changes the table')
  await expect(page.locator('#payoffs')).toContainText(portfolioWorst)
  await expect(tile).toHaveText(portfolioWorst)
})

test('modal keeps focus inside and returns it to the trigger', async ({ page }) => {
  await fresh(page, '/risk')
  const trigger = page.getByRole('button', { name: 'Edit 15% limit' })
  await trigger.click()
  await expect(page.getByLabel('Limit percent')).toBeFocused()
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('allocation: selecting a segment filters Holdings locally and survives scope changes honestly', async ({ page }) => {
  await fresh(page, '/overview')
  const hero = await page.locator('.hero-fig').innerText()
  const seg = allocation('all', 'category').segments[0]
  await page.locator('#allocation .al-btn', { hasText: seg.key }).click()
  await expect(page.locator('#allocation .al-btn', { hasText: seg.key })).toHaveAttribute('aria-pressed', 'true')
  const bar = page.locator('#holdings .filter-bar')
  await expect(bar).toContainText(`${seg.positions.length} of ${positionsFor('all').length} positions`)
  await expect(page.locator('#holdings tbody tr.clickable')).toHaveCount(seg.positions.length)
  await expect(page.locator('.hero-fig')).toHaveText(hero) // portfolio-wide figures never change
  await bar.getByRole('button', { name: 'Clear filter' }).click()
  await expect(bar).toHaveCount(0)
  await expect(page.locator('#holdings tbody tr.clickable')).toHaveCount(positionsFor('all').length)

  // a Kalshi-only category, then switch the global scope to Polymarket
  const pmCats = new Set(positionsFor('pm').map((p) => p.category))
  const ksOnly = allocation('all', 'category').segments.find((x) => !pmCats.has(x.key as never))
  test.skip(!ksOnly, 'sample has no Kalshi-only category')
  await page.locator('#allocation .al-btn', { hasText: ksOnly!.key }).click()
  await page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: /Polymarket/ }).click()
  await expect(bar).toContainText('so all positions are shown')
  await expect(page.locator('#holdings tbody tr.clickable')).toHaveCount(positionsFor('pm').length)
})

test('section rail: one active entry; an explicit choice survives reaching the bottom', async ({ page }) => {
  await fresh(page, '/risk')
  const rail = page.getByRole('complementary', { name: 'Sections on this page' })
  await rail.getByRole('link', { name: 'Event relationships' }).click()
  await expect(page).toHaveURL(/#rel$/)
  await expect(rail.getByRole('link', { name: 'Event relationships' })).toHaveAttribute('aria-current', 'location')
  await expect(page.locator('#rel')).toBeFocused()
  await page.waitForTimeout(800) // smooth scroll settles at the bottom of the page
  await expect(rail.getByRole('link', { name: 'Resolution and capital timing' })).not.toHaveAttribute('aria-current', 'location')
  await expect(rail.locator('[aria-current]')).toHaveCount(1)

  await rail.getByRole('link', { name: 'Downside ladder' }).click()
  await expect(rail.getByRole('link', { name: 'Downside ladder' })).toHaveAttribute('aria-current', 'location')
  await expect(rail.getByRole('link', { name: 'Concentration', exact: true })).not.toHaveAttribute('aria-current', 'location')
  await expect(rail.locator('[aria-current]')).toHaveCount(1)
})

test('inspecting stays in place: Overview schedule, Risk payoffs and search open panels, not other modules', async ({ page }) => {
  await fresh(page, '/overview')
  const scenarios = await page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5'))
  const fed = exposures('all').find((e) => e.event.id === 'fed')!
  await page.getByRole('row', { name: `${POS_BY_ID.shut.market}: open details` }).focus()
  await page.keyboard.press('Enter') // keyboard opening must not also activate the panel's Close button
  await expect(page.getByRole('dialog', { name: POS_BY_ID.shut.market })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('#upcoming .tl-btn').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page).toHaveURL(/\/overview$/)
  await page.keyboard.press('Escape')

  await page.goto('/risk')
  await page.getByRole('button', { name: new RegExp(`^${fed.event.name}, 2 contracts`) }).click()
  const dlg = page.getByRole('dialog', { name: fed.event.name })
  for (const p of fed.positions) await expect(dlg).toContainText(p.market)
  await expect(page).toHaveURL(/\/risk$/)
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByRole('combobox', { name: 'Search Scevia' }).fill(POS_BY_ID.shut.market)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: POS_BY_ID.shut.market })).toBeVisible()
  await expect(page).toHaveURL(/\/risk$/)
  expect(await page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5'))).toBe(scenarios)
})

for (const vp of [{ name: 'phone', width: 375, height: 812 }, { name: 'tablet', width: 768, height: 1024 }]) {
  test(`${vp.name} layout: no page reaches past the viewport; sections stay reachable`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    for (const path of ['/overview', '/analytics', '/risk', '/scenario-lab']) {
      await page.goto(path)
      await expect(page.locator('main h1')).toBeVisible()
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(over, `${path} overflows by ${over}px`).toBeLessThanOrEqual(1)
      await expect(page.getByRole('complementary', { name: 'Sections on this page' }).getByRole('link').first()).toBeVisible()
    }
  })
}

test('platform badges use the official marks and keep their names for assistive tech', async ({ page }) => {
  await page.goto('/overview')
  const badge = page.locator('#holdings .plat').first()
  await expect(badge).toHaveAttribute('role', 'img')
  await expect(badge.locator('svg path')).toHaveCount(1)
  expect(await badge.getAttribute('aria-label')).toMatch(/^(Polymarket|Kalshi)$/)
})

const scenariosIn = (page: Page) => page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5'))
const settle = async (page: Page) => { await expect(page.locator('main h1')).toBeVisible(); await expect.poll(() => scenariosIn(page)).not.toBeNull() }

test('hand-offs: the same deliberate request can be repeated; cancel, Back and reload never mutate', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await settle(page)
  const before = await scenariosIn(page)
  const p = POS_BY_ID.shut
  const addViaSearch = async () => {
    await page.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('combobox', { name: 'Search Scevia' }).fill(p.market)
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: p.market }).getByRole('button', { name: 'Add to a scenario…' }).click()
  }
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  for (let i = 0; i < 2; i++) { // same position, same page, twice
    await addViaSearch()
    await expect(add).toBeVisible()
    await expect(add).toContainText(p.market)
    await add.getByRole('button', { name: 'Cancel' }).click()
    await expect(add).toHaveCount(0)
  }
  expect(await scenariosIn(page)).toBe(before)
  await expect(page).toHaveURL(/\/scenario-lab$/)
  await page.reload()
  await settle(page)
  await expect(add).toHaveCount(0)
  await page.goBack()
  await page.goForward()
  await expect(add).toHaveCount(0)
  expect(await scenariosIn(page)).toBe(before)
})

test('hand-offs keep existing adjustments untouched', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  await settle(page)
  const slider = target(page, POS_BY_ID.fedk.market)
  await expect(slider).toHaveValue('6200')
  await page.goto('/overview')
  const row = page.getByRole('row', { name: `${POS_BY_ID.fedk.market}: open details` })
  await row.hover()
  await row.getByRole('button', { name: `Actions for ${POS_BY_ID.fedk.market}` }).click()
  await page.getByRole('menuitem', { name: 'Explore in Scenario Lab' }).press('Enter')
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  await add.getByLabel('Target scenario').selectOption({ label: 'Trim crypto, add to Fed (3 positions)' })
  await expect(add.getByText('Already in this scenario: left as it is')).toBeVisible()
  await expect(add.getByRole('button', { name: 'Nothing to add' })).toBeDisabled()
  await add.getByRole('button', { name: 'Cancel' }).click()
  await expect(slider).toHaveValue('6200')
})

test('scope: an event opened from a Polymarket-only view starts in that scope and hands off only those holdings', async ({ page }) => {
  await fresh(page, '/overview')
  await page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: /Polymarket/ }).click()
  await page.getByRole('button', { name: /Dec 2026 FOMC decision: view event exposure/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Dec 2026 FOMC decision' })
  await expect(dlg.getByRole('radiogroup', { name: 'Scope' }).getByRole('radio', { name: 'Polymarket only' })).toHaveAttribute('aria-checked', 'true')
  await expect(dlg).toContainText('You also hold this event on Kalshi')
  await expect(dlg).toContainText(fmt(POS_BY_ID.fedp.cost))
  await expect(dlg.getByRole('button', { name: `${POS_BY_ID.fedk.market}: open details` })).toHaveCount(0)
  await dlg.getByRole('radiogroup', { name: 'Scope' }).getByRole('radio', { name: 'All platforms' }).click()
  await expect(dlg.getByRole('button', { name: `${POS_BY_ID.fedk.market}: open details` })).toBeVisible()
  await dlg.getByRole('radiogroup', { name: 'Scope' }).getByRole('radio', { name: 'Polymarket only' }).click()
  await dlg.getByRole('button', { name: /Simulate in Scenario Lab/ }).click()
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  await expect(add).toContainText('Polymarket only')
  await expect(add.getByRole('checkbox')).toHaveCount(1)
  await expect(add).toContainText(POS_BY_ID.fedp.market)
})

test('analytics drill-downs keep the period and platform scope', async ({ page }) => {
  await fresh(page, '/analytics')
  await page.getByRole('radiogroup', { name: 'Platform' }).getByRole('radio', { name: 'Kalshi' }).click()
  await page.locator('#attribution tbody tr').first().click()
  const dlg = page.getByRole('dialog')
  await expect(dlg).toContainText(periodRange('6M').label)
  await expect(dlg).toContainText('Kalshi')
  for (const b of await dlg.locator('.plat').all()) await expect(b).toHaveAttribute('aria-label', 'Kalshi')
})

test('overlays: Esc closes only the top layer, focus stays in the panel, scroll lock is restored', async ({ page }) => {
  await fresh(page, '/risk')
  await page.getByRole('button', { name: /^Bitcoin above \$150k, Dec 31, 1 contract/ }).click()
  const drawer = page.getByRole('dialog', { name: 'Bitcoin above $150k, Dec 31' })
  await expect(drawer).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Search' })
  await expect(palette).toBeVisible()
  expect(await page.evaluate(() => document.querySelector('.layer-drawer')?.hasAttribute('inert'))).toBe(true)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.layer-palette'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)
  await expect(drawer).toBeVisible()
  expect(await page.evaluate(() => !!document.activeElement?.closest('.layer-drawer'))).toBe(true)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('')
})

test('overlays: nested detail panels keep focus inside the drawer and Back returns', async ({ page }) => {
  await fresh(page, '/risk')
  await page.getByRole('button', { name: /^Dec 2026 FOMC decision, 2 contracts/ }).click()
  const drawer = page.getByRole('dialog', { name: 'Dec 2026 FOMC decision' })
  await drawer.getByRole('button', { name: `${POS_BY_ID.fedk.market}: open details` }).press('Enter')
  const pos = page.getByRole('dialog', { name: POS_BY_ID.fedk.market })
  await expect(pos).toBeVisible()
  expect(await page.evaluate(() => !!document.activeElement?.closest('.layer-drawer'))).toBe(true)
  await pos.getByRole('button', { name: /Back/ }).click()
  await expect(drawer).toBeVisible()
  expect(await page.evaluate(() => !!document.activeElement?.closest('.layer-drawer'))).toBe(true)
})

test('allocation: switching grouping keeps the Holdings filter visible and reversible', async ({ page }) => {
  await fresh(page, '/overview')
  const seg = allocation('all', 'category').segments[0]
  await page.locator('#allocation .al-btn', { hasText: seg.key }).click()
  await page.locator('#allocation').getByRole('radio', { name: 'Platform' }).click()
  await expect(page.locator('#allocation')).toContainText(`Holdings are filtered by category: ${seg.key}`)
  await expect(page.locator('#holdings .filter-bar')).toContainText(seg.key)
  await page.locator('#allocation').getByRole('button', { name: 'Show by category' }).click()
  await expect(page.locator('#allocation .al-btn', { hasText: seg.key })).toHaveAttribute('aria-pressed', 'true')
  await page.locator('#allocation').getByRole('button', { name: /Show (all \d+ )?in Holdings/ }).click()
  await expect(page.locator('#holdings')).toBeFocused()
  await expect(page.getByRole('complementary', { name: 'Sections on this page' }).getByRole('link', { name: 'Holdings' })).toHaveAttribute('aria-current', 'location')
})

test('stored state: invalid data falls back safely; clearing removes only Scevia data after confirmation', async ({ page }) => {
  await page.goto('/scenario-lab')
  await page.evaluate(() => {
    sessionStorage.clear()
    sessionStorage.setItem('scevia-scenarios-v3', JSON.stringify([{ key: 'x', name: 'Restored', adjs: [{ id: 'ghost', to: 1, price: 0.5 }, { id: 'rec', to: 100, price: 0.5 }], saved: null, savedAt: null, color: '' }, { bad: true }]))
    sessionStorage.setItem('scevia-active-v3', JSON.stringify('missing'))
    sessionStorage.setItem('other-app', 'keep me')
  })
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Scenario Lab') // unknown active → entry page
  await expect(page.locator('#saved')).toContainText('Restored') // older scenario migrated, not discarded
  await page.getByRole('option', { name: /Restored/ }).click()
  // Its original starting portfolio was never recorded: a new one is set explicitly, and marked as new.
  await expect(page.getByText('Original starting portfolio unavailable.')).toBeVisible()
  await page.getByRole('button', { name: /Set a new starting portfolio from Sample portfolio/ }).click()
  await expect(rows(page)).toHaveCount(1) // dangling "ghost" reference dropped
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Data & privacy' }).click()
  const dlg = page.getByRole('dialog', { name: 'Data & privacy' })
  await dlg.getByRole('button', { name: 'Clear Scenarios & replays', exact: true }).click()
  await expect(dlg).toContainText('It can’t be undone')
  await dlg.getByRole('button', { name: 'Clear scenarios & replays', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('other-app'))).toBe('keep me')
  await expect(page.getByRole('option', { name: /Restored/ })).toHaveCount(0)
})

test('duplicate then reset returns to the duplicated adjustments, not an empty scenario', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  await page.getByRole('button', { name: 'Duplicate' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('(copy)')
  await target(page, POS_BY_ID.btc.market).fill('0')
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(target(page, POS_BY_ID.btc.market)).toHaveValue('4000')
})

test('Scenario Lab entry: neutral, two clear starting paths, no empty charts, nothing created until chosen', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Scenario Lab')
  await expect(page.getByRole('listbox', { name: 'Scenarios' }).getByRole('option')).toHaveCount(1)
  await expect(page.locator('#saved')).toContainText('No scenarios yet')
  await expect(page.locator('main svg[role="img"], main .stack-bars, #a-summary')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Modify your current portfolio' })).toContainText(fmt(account('all').cash))
  await expect(page.getByRole('region', { name: 'Modify your current portfolio' })).toContainText(`${positionsFor('all').length}`)
  expect(['[]', null]).toContain(await page.evaluate(() => sessionStorage.getItem('scevia-scenarios-v5')))
  await expect(page.locator('.home-ex').getByRole('button')).toHaveCount(3) // examples stay optional
  await startCurrent(page)
  const rail = page.getByRole('complementary', { name: 'Sections on this page' })
  await expect(rail.getByRole('link').first()).toHaveText('Setup')
  const order = await page.evaluate(() => ['setup', 'positions'].map((id) => document.getElementById(id)!.getBoundingClientRect().top))
  expect(order[0]).toBeLessThan(order[1])
  await expect(page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab')).toHaveCount(3)
})

test('scratch portfolio: starting capital, several searched markets, results, removal; actual portfolio untouched', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByLabel('Starting capital on Polymarket').fill('5000')
  const dlg = await startScratch(page, false)
  await expect(dlg.getByRole('tab', { name: 'Search markets' })).toHaveAttribute('aria-selected', 'true')
  await dlg.getByLabel('Search markets').fill('Ethereum')
  await expect(dlg).toContainText('Sample market data')
  await dlg.getByRole('button', { name: /Select Ethereum above \$5,000 on Dec 31 YES/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(rows(page)).toHaveCount(1)
  await expect(page.locator('.brow', { hasText: 'Ethereum' })).toContainText('Enter a target') // nothing filled in silently
  await target(page, 'Ethereum above $5,000 on Dec 31').fill('10000')
  await page.getByRole('button', { name: /Use reference 0.18/ }).click()
  // Polymarket Crypto taker fee: 0.01 × 10,000 × 0.18 × 0.82 = $14.76 (published formula, sample rate)
  await expect(summary(page, 'Cash after trades')).toHaveText('$3,185.24')
  await expect(summary(page, 'Value at reference marks')).toHaveText('$4,985') // capital isn't profit; at the reference price only the fee changes value
  await expect(page.locator('.brow', { hasText: 'Ethereum' })).toContainText('$14.76')
  await expect(summary(page, 'incl. added capital')).toHaveText('$5,000')
  await view(page, 'Analyze')
  await expect(page.locator('#a-alloc')).toContainText('Crypto')
  await expect(page.locator('#a-alloc')).toContainText('New')
  await expect(page.locator('#a-bridge')).toContainText('Added capital')
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await view(page, 'Compare')
  await expect(page.locator('#c-table')).toContainText('Empty portfolio')
  await expect(page.locator('#c-table')).toContainText('Polymarket $5,000')
  await view(page, 'Build')
  await page.getByRole('button', { name: /Remove Ethereum above/ }).click()
  await expect(rows(page)).toHaveCount(0)
  await page.goto('/overview')
  const a = account('all'), [i] = a.totalValue.toFixed(2).split('.')
  await expect(page.locator('.hero-fig')).toContainText(`$${Number(i).toLocaleString('en-US')}`)
})

test('paste link: only supported links resolve, against sample data, and the user picks the market', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  const dlg = await openAdd(page)
  await dlg.getByRole('tab', { name: 'Paste link' }).click()
  const box = dlg.getByLabel('Market link'), find = dlg.getByRole('button', { name: 'Find market' })
  await expect(find).toBeDisabled()
  for (const [url, text] of [
    ['not a link', 'doesn’t look like a link'],
    ['https://example.com/event/x', 'aren’t supported'],
    ['https://polymarket.com/event/some-real-market', 'No Polymarket market found for this reference'],
    ['https://kalshi.com/markets/kxdelisted-26', 'market data is unavailable'],
  ] as const) {
    await box.fill(url); await find.click()
    await expect(dlg).toContainText(text)
    await expect(dlg.locator('.outcome-btn')).toHaveCount(0)
  }
  await box.fill('https://kalshi.com/markets/kxfeddecision-27jan'); await find.click()
  await expect(dlg).toContainText('This link covers 2 markets')
  await dlg.getByRole('button', { name: /Select Fed holds rates at Jan 2027 FOMC NO/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(page.locator('.brow', { hasText: 'Fed holds rates at Jan 2027 FOMC' })).toContainText('New')
})

test('existing holdings, duplicates and opposing positions in the builder', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  await addHeld(page, 'btc')
  await expect(target(page, POS_BY_ID.btc.market)).toHaveValue(String(POS_BY_ID.btc.shares)) // starts at the current holding: no trade
  await expect(page.locator('.brow', { hasText: POS_BY_ID.btc.market }).getByText('No change')).toBeVisible()
  const dlg = await openAdd(page)
  await expect(dlg.getByLabel(`Select ${POS_BY_ID.btc.market} YES`)).toBeDisabled() // already in scenario
  await dlg.getByRole('tab', { name: 'Search markets' }).click()
  await dlg.getByLabel('Search markets').fill('Bitcoin')
  await expect(dlg.getByRole('button', { name: /Bitcoin above \$150k on Dec 31 YES/ })).toBeDisabled() // the same contract, reached by search
  await dlg.getByRole('button', { name: /Select Bitcoin above \$150k on Dec 31 NO/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(rows(page)).toHaveCount(2)
  await page.getByLabel('Target shares of Bitcoin above $150k on Dec 31').last().fill(String(POS_BY_ID.btc.shares))
  await page.getByLabel('Assumed price for Bitcoin above $150k on Dec 31').last().fill('0.72')
  await view(page, 'Analyze')
  await expect(page.locator('#payoff')).toContainText('if YES') // both sides held: labelled by outcome, not for/against
  await expect(page.locator('#a-exposure')).toContainText('Both sides')
})

test('constraints and fee settings are per scenario; a scratch scenario shows no unrelated event settings', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startScratch(page)
  await page.getByRole('button', { name: 'Edit assumptions' }).click()
  const drawer = page.getByRole('dialog', { name: 'Scenario assumptions' })
  await expect(drawer).not.toContainText('BTC')
  await expect(drawer).toContainText('Needs at least two events')
  await drawer.getByRole('radiogroup', { name: 'Trading fees' }).getByRole('radio', { name: 'Excluded' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.assume-bar')).toContainText('excluded')
  await page.getByRole('button', { name: 'New scenario' }).click()
  await page.getByRole('menuitem', { name: /Current portfolio/ }).click()
  await page.keyboard.press('Enter')
  await expect(page.locator('.assume-bar')).toContainText('provider estimate, taker')
  await view(page, 'Compare')
  await expect(page.locator('#c-table')).toContainText('Excluded')
  await expect(page.locator('#c-table')).toContainText('Provider estimate, taker')
})

test('unavailable values stay unavailable: beyond the event limit and without a reference price', async ({ page }) => {
  await page.goto('/scenario-lab')
  // The Lab is loaded lazily and writes its own state when it mounts; seed the legacy keys only after that, or its
  // current active key ('base') would take precedence over the legacy one on reload.
  await expect(page.getByRole('heading', { name: 'Scenario Lab', level: 1 })).toBeVisible()
  await page.evaluate(() => sessionStorage.clear())
  const markets = ['pm-eth-5k', 'ks-fedjan-cut', 'ks-fedjan-hold', 'pm-gdp-q4', 'ks-nyc-jan-warm', 'pm-lakers-2027', 'pm-sol-500', 'ks-unemp-45']
  await page.evaluate((ids) => {
    const inst = (m: string, refPrice: number | null) => ({ provider: m.startsWith('pm') ? 'pm' : 'ks', eventId: m, eventTitle: m, marketId: m, marketTitle: m, outcome: 'YES', category: 'Economics', resolves: '2027-01-31', refPrice, refAsOf: refPrice == null ? null : '2026-11-24', source: 'sample' })
    const adjs = ids.map((m) => ({ id: `x:${m}:YES`, to: 10, price: 0.3, instrument: inst(m, 0.3) }))
    adjs.push({ id: 'x:ks-wti-90:YES', to: 10, price: 0.4, instrument: inst('ks-wti-90', null) })
    sessionStorage.setItem('scevia-scenarios-v4', JSON.stringify([{ key: 'big', name: 'Many events', baseline: 'portfolio', funding: {}, assumptions: {}, adjs, saved: null, savedAt: null, color: '' }]))
    sessionStorage.setItem('scevia-active-v4', JSON.stringify('big'))
  }, markets)
  await page.reload()
  await page.getByRole('button', { name: /Set a new starting portfolio from Sample portfolio/ }).click()
  await expect(summary(page, 'Settlement range')).toHaveText('Unavailable')
  await expect(summary(page, 'Value at reference marks')).toHaveText('Unavailable')
  await view(page, 'Analyze')
  await expect(page.locator('#a-summary')).toContainText('More than 16 events')
  await expect(page.locator('#a-bridge')).toContainText('Unavailable')
  await expect(page.locator('#a-alloc')).toContainText('Allocation is unavailable')
  await view(page, 'Compare')
  await expect(page.locator('#c-table')).toContainText('change unavailable')
  await expect(page.locator('main')).not.toContainText('NaN')
})

for (const vp of [{ width: 1920, height: 1080 }, { width: 2560, height: 1440 }]) {
  test(`wide desktop ${vp.width}px: the workspace uses the width and keeps text readable`, async ({ page }) => {
    await page.setViewportSize(vp)
    for (const path of ['/overview', '/scenario-lab']) {
      await page.goto(path)
      await expect(page.locator('main h1')).toBeVisible()
      const r = await page.evaluate(() => ({ main: document.querySelector('main')!.getBoundingClientRect().width, vw: innerWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }))
      expect(r.overflow).toBeLessThanOrEqual(1)
      expect(r.main / r.vw).toBeGreaterThan(0.78)
    }
    await page.goto('/overview')
    expect(await page.locator('.summary').first().evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(761)
  })
}

test('hand-off into an empty-portfolio scenario adds from zero unless quantities are copied explicitly', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startScratch(page)
  await page.goto(`/scenario-lab?add=shut&from=Test&req=t1`)
  const add = page.getByRole('dialog', { name: 'Add to a scenario' })
  await expect(add).toContainText('starts from an empty portfolio')
  await expect(add).toContainText('Added from zero. You enter the quantity')
  await add.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(target(page, POS_BY_ID.shut.market)).toHaveValue('')
  await expect(page.getByRole('status')).toContainText('from zero')
  await page.goto(`/scenario-lab?add=btc&from=Test&req=t2`)
  await add.getByText('Copy my current quantities as purchases').click()
  await expect(add).toContainText(`Buys ${POS_BY_ID.btc.shares.toLocaleString('en-US')} shares`)
  await add.getByRole('button', { name: 'Add 1 position' }).click()
  await expect(page.locator('.brow', { hasText: POS_BY_ID.btc.market })).toContainText(`Buy ${POS_BY_ID.btc.shares.toLocaleString('en-US')}`)
})

test('switching the starting portfolio asks what to do with held positions', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Exit sports longshots')
  await page.getByRole('radiogroup', { name: 'Starting portfolio' }).getByRole('radio', { name: 'Empty portfolio' }).click()
  const dlg = page.getByRole('dialog', { name: 'Start from an empty portfolio?' })
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('radiogroup', { name: 'Starting portfolio' }).getByRole('radio', { name: 'Current portfolio' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('radiogroup', { name: 'Starting portfolio' }).getByRole('radio', { name: 'Empty portfolio' }).click()
  await dlg.getByRole('button', { name: 'Clear quantities of held positions' }).click()
  await expect(target(page, POS_BY_ID.cel.market)).toHaveValue('')
  await expect(summary(page, 'Cash after trades')).toHaveText('$0.00')
})

test('a partly typed or malformed price is never replaced by the previous value', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Hedge the shutdown')
  const cash = summary(page, 'Cash after trades')
  const withTrade = await cash.innerText()
  const price = page.getByLabel(`Assumed price for ${POS_BY_ID.shut.market}`)
  await price.fill('0.')
  await expect(page.locator('.brow', { hasText: POS_BY_ID.shut.market })).toContainText('Finish entering a price')
  await expect(cash).not.toHaveText(withTrade) // the trade is out of the results while the price is incomplete
  await expect(page.getByRole('button', { name: /Save scenario|Saved/ })).toBeDisabled()
  await price.fill('4.5e-1')
  await expect(page.getByRole('alert').first()).toContainText('Enter a price such as 0.45')
  await price.fill('0.47')
  await expect(cash).toHaveText(withTrade)
})

test('reducing the worst single-event loss is shown as an improvement', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  await addHeld(page, 'hot')
  await target(page, POS_BY_ID.hot.market).fill('2000')
  await view(page, 'Compare')
  const row = page.locator('#c-table tr', { hasText: 'Worst single-event outcome' })
  await expect(row.locator('td.is-active small')).toHaveClass(/gain/)
  await expect(row.locator('td.is-active')).toContainText('−$')
})

test('negative cash is a funding need, not a cash share; unavailable fees are labelled until a fee is chosen', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  const dlg = await startScratch(page, false)
  await dlg.getByLabel('Search markets').fill('unemployment')
  await dlg.getByRole('button', { name: /Select US unemployment above 4.5% in January YES/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await target(page, 'US unemployment above 4.5% in January').fill('1000')
  await page.getByRole('button', { name: /Use reference/ }).click()
  await expect(page.locator('#build-summary')).toContainText('Needs $220.00 more on Kalshi')
  await expect(page.locator('.brow', { hasText: 'US unemployment' })).toContainText('Unavailable')
  await expect(page.locator('#build-summary')).toContainText('+ 1 unavailable')
  await view(page, 'Analyze')
  await page.getByRole('radiogroup', { name: 'Allocation basis' }).getByRole('radio', { name: 'Incl. cash' }).click()
  await expect(page.locator('#a-alloc')).toContainText('Cash-inclusive allocation is unavailable')
  await view(page, 'Compare')
  await expect(page.locator('#c-deploy')).toContainText('needs $220 funding')
  await page.getByRole('button', { name: 'Edit assumptions' }).click()
  const drawer = page.getByRole('dialog', { name: 'Scenario assumptions' })
  await drawer.getByRole('radiogroup', { name: 'Trading fees' }).getByRole('radio', { name: 'Custom' }).click()
  await drawer.getByLabel('Custom fee, % of notional').fill('1')
  await page.keyboard.press('Escape')
  await view(page, 'Build')
  await expect(page.locator('.brow', { hasText: 'US unemployment' })).toContainText('$2.20')
})

test('multi-select add: several holdings and markets at once, outcome by outcome, without duplicates', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  const dlg = await openAdd(page)
  await dlg.getByLabel(`Select ${POS_BY_ID.btc.market} YES`).check()
  await dlg.getByLabel(`Select ${POS_BY_ID.cel.market} YES`).check()
  await dlg.getByRole('tab', { name: 'Search markets' }).click()
  await dlg.getByLabel('Search markets').fill('Fed')
  await expect(dlg).toContainText('2 markets, pick any') // a multi-market event lists each market
  await dlg.getByRole('button', { name: /Select Fed cuts rates at Jan 2027 FOMC YES/ }).click()
  await dlg.getByLabel('Search markets').fill('Bitcoin')
  await expect(dlg.getByRole('button', { name: /^Deselect Bitcoin above \$150k on Dec 31 YES/ })).toHaveAttribute('aria-pressed', 'true') // same instrument as the picked holding
  await expect(dlg.locator('.basket-chip')).toHaveCount(3)
  await dlg.getByRole('button', { name: `Remove ${POS_BY_ID.cel.market} YES from selection` }).click()
  await dlg.getByRole('button', { name: 'Add 2 positions' }).click()
  await expect(rows(page)).toHaveCount(2)
  const again = await openAdd(page)
  await expect(again.getByLabel(`Select ${POS_BY_ID.btc.market} YES`)).toBeDisabled()
  await expect(again.getByLabel(`Select ${POS_BY_ID.cel.market} YES`)).toBeEnabled()
})

test('sizing by amount or % of start describes the same position; switching the view never changes it', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByLabel('Starting capital on Polymarket').fill('10000')
  const dlg = await startScratch(page, false)
  await dlg.getByLabel('Search markets').fill('Ethereum')
  await dlg.getByRole('button', { name: /Select Ethereum above \$5,000 on Dec 31 YES/ }).click()
  await dlg.getByRole('button', { name: 'Add 1 position' }).click()
  await page.getByRole('radiogroup', { name: 'Size positions by' }).getByRole('radio', { name: '$ Amount' }).click()
  await page.getByLabel('Target amount for Ethereum above $5,000 on Dec 31').fill('1000')
  await page.getByLabel('Assumed price for Ethereum above $5,000 on Dec 31').fill('0.2')
  const row = page.locator('.brow', { hasText: 'Ethereum' })
  await expect(row).toContainText('= 5,000 shares')
  const cash = await summary(page, 'Cash after trades').innerText()
  await page.getByRole('radiogroup', { name: 'Size positions by' }).getByRole('radio', { name: '% of start' }).click()
  await expect(page.getByLabel('Target % of starting value for Ethereum above $5,000 on Dec 31')).toHaveValue('10') // $1,000 of a $10,000 start
  await page.getByRole('radiogroup', { name: 'Size positions by' }).getByRole('radio', { name: 'Shares' }).click()
  await expect(target(page, 'Ethereum above $5,000 on Dec 31')).toHaveValue('5000')
  await expect(summary(page, 'Cash after trades')).toHaveText(cash) // only the view changed
  await target(page, 'Ethereum above $5,000 on Dec 31').fill('12.5') // fractional quantities are allowed
  await expect(row).toContainText('Buy 12.5')
})

test('bulk actions: removing an adjustment restores the holding; setting the target to 0 simulates an exit; undo', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  const startCash = await summary(page, 'Starting cash').innerText()
  await page.getByLabel(`Select ${POS_BY_ID.btc.market}`).check()
  await page.getByLabel(`Select ${POS_BY_ID.fedk.market}`).check()
  const bar = page.getByRole('toolbar', { name: 'Selected positions' })
  await expect(bar).toContainText('2 selected')
  await expect(bar).toContainText('Remove restores your current holding')
  await bar.getByRole('button', { name: 'Set target to 0' }).click()
  await expect(target(page, POS_BY_ID.btc.market)).toHaveValue('0')
  await expect(page.locator('.brow', { hasText: POS_BY_ID.btc.market })).toContainText('Exit')
  await page.getByRole('status').filter({ hasText: 'Set 2 targets to 0' }).getByRole('button', { name: 'Undo' }).click()
  await expect(target(page, POS_BY_ID.btc.market)).toHaveValue('4000')
  await page.getByRole('checkbox', { name: 'Select all positions' }).check()
  await bar.getByRole('button', { name: 'Remove from scenario' }).click()
  await expect(rows(page)).toHaveCount(0)
  await expect(summary(page, 'Cash after trades')).toHaveText(startCash) // back to the current portfolio: no trades
})

test('analysis leads back to the position that causes it', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Trim crypto, add to Fed')
  await view(page, 'Analyze')
  await expect(page.locator('#a-bridge')).toContainText('Price vs. mark')
  await expect(page.locator('#a-range')).toContainText('Scenario')
  await page.locator('#a-alloc').getByRole('button', { name: 'Crypto', exact: true }).click()
  await expect(page.locator('#a-positions .filter-bar')).toContainText('Crypto')
  await page.locator('#a-positions tr', { hasText: POS_BY_ID.btc.market }).getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('tab', { name: /^Build/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByLabel(`Target shares of ${POS_BY_ID.btc.market}`)).toBeFocused()
})

test('compare: pick scenarios; different funding venues are flagged even with equal totals', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await page.getByLabel('Starting capital on Polymarket').fill('5000')
  await startScratch(page)
  await page.getByRole('option', { name: /All scenarios/ }).click()
  await page.getByLabel('Starting capital on Kalshi').fill('5000')
  await startScratch(page)
  await view(page, 'Compare')
  await expect(page.locator('#c-pick')).toContainText('different portfolios, capital, funding venues or assumptions')
  await expect(page.locator('#c-table')).toContainText('Polymarket $5,000')
  await expect(page.locator('#c-table')).toContainText('Kalshi $5,000')
  const cols = page.locator('#c-table thead th')
  await expect(cols).toHaveCount(4) // metric + actual + 2 scenarios
  await page.getByRole('checkbox', { name: 'Current portfolio actual' }).uncheck()
  await expect(cols).toHaveCount(3)
  await page.getByRole('radiogroup', { name: 'Comparison basis' }).getByRole('radio', { name: 'Change from start' }).click()
  await expect(page.locator('#c-range')).toContainText('minus each scenario’s own starting value')
})

test('portfolio records: filter, select across pages, preview and confirm a bulk exclusion, undo; portfolio figures unchanged', async ({ page }) => {
  await fresh(page, '/accounts') // old route redirects
  await expect(page).toHaveURL(/\/portfolio\/accounts$/)
  const accounts = page.locator('#accounts')
  await expect(accounts).toContainText('Wallet 0x7a…c2')
  await expect(accounts).toContainText('Wallet B') // two accounts on one venue
  await expect(accounts).toContainText('Unknown before first record')
  await accounts.locator('.acct-card', { hasText: 'Wallet B' }).getByRole('button', { name: 'Transactions' }).click()
  await expect(page).toHaveURL(/transactions\?account=pm-wallet-b/)
  await expect(page.getByRole('search', { name: 'Filter records' }).getByLabel('Account')).toHaveValue('pm-wallet-b')
  await expect(page.locator('.rec-table tbody tr')).toHaveCount(4)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByLabel('Select all records on this page').check()
  const scope = page.getByRole('toolbar', { name: 'Selected records' })
  await expect(scope).toContainText('10 selected')
  await scope.getByRole('button', { name: /Select all 21 matching/ }).click()
  await expect(scope).toContainText('21 selected')
  // Changing the filters clears the selection instead of keeping hidden records selected.
  await page.getByRole('search', { name: 'Filter records' }).getByLabel('Account').selectOption({ label: 'Wallet B on Polymarket' })
  await expect(scope).toContainText('Selection cleared because the filters changed')
  await page.getByLabel('Select all records on this page').check()
  await scope.getByRole('button', { name: 'Exclude…' }).click()
  const confirm = page.getByRole('dialog', { name: /Exclude: 4 selected records/ })
  await expect(confirm).toContainText('source records aren’t deleted')
  await expect(confirm).toContainText('Unknown amounts') // fees not reported are counted, not zero
  await expect(confirm).toContainText('Wallet B on Polymarket')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('.rec-table tr.excluded')).toHaveCount(0)
  await scope.getByRole('button', { name: 'Exclude…' }).click()
  await page.getByRole('dialog', { name: /Exclude: 4 selected records/ }).getByRole('button', { name: 'Exclude (4)' }).click()
  await expect(page.locator('.rec-table tr.excluded')).toHaveCount(4)
  await page.getByRole('button', { name: /Undo: Exclude 4 records/ }).click()
  await expect(page.locator('.rec-table tr.excluded')).toHaveCount(0)
  await page.goto('/overview')
  const a = account('all'), [i] = a.totalValue.toFixed(2).split('.')
  await expect(page.locator('.hero-fig')).toContainText(`$${Number(i).toLocaleString('en-US')}`)
})

test('imports: a supplement keeps overlaps for review; duplicate links, membership and corrections stay independent', async ({ page }) => {
  await fresh(page, '/portfolio/imports')
  await page.getByRole('button', { name: 'Import CSV…' }).first().click()
  const dlg = page.getByRole('dialog', { name: 'Import a CSV file' })
  await expect(dlg).toContainText('nothing is read from your computer or uploaded')
  await dlg.getByRole('button', { name: 'Continue' }).click()
  await expect(dlg.getByRole('radiogroup', { name: 'Import relationship' }).getByRole('radio', { name: 'Supplements its history' })).toHaveAttribute('aria-checked', 'true')
  await dlg.getByRole('button', { name: 'Continue' }).click()
  await expect(dlg).toContainText('Matches a-001')
  await dlg.getByRole('button', { name: 'Continue' }).click()
  await dlg.getByRole('button', { name: 'Import 5 rows' }).click()
  await expect(dlg).toContainText('Waiting for review')
  await dlg.getByRole('button', { name: 'Done' }).click()
  await expect(page).toHaveURL(/status=review/)
  await expect(page.locator('.rec-table tbody tr')).toHaveCount(2)
  await page.locator('.rec-table tbody tr').filter({ hasText: 'Bitcoin' }).getByRole('button', { name: /Bitcoin/ }).click()
  const drawer = page.getByRole('dialog', { name: /Buy: Bitcoin/ })
  await drawer.getByRole('button', { name: /Duplicate of a-002/ }).click()
  await expect(drawer).toContainText('Duplicate of a-002')
  await drawer.getByRole('button', { name: 'Exclude' }).click()
  await expect(drawer).toContainText('Excluded by you')
  await expect(drawer).toContainText('Duplicate of a-002') // membership doesn't erase the duplicate link
  await drawer.getByRole('button', { name: 'Restore membership' }).click()
  await expect(drawer).toContainText('Duplicate of a-002')
  await drawer.getByRole('button', { name: 'Reset duplicate link' }).click()
  await expect(drawer).toContainText('Needs review')
  // The import appears in the notification centre as local activity.
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('menu', { name: 'Notifications' })).toContainText('Imported wallet-a-history-2026-h1.csv')
})

test('imports: the same file into two accounts keeps both; importing it again into one account replaces it', async ({ page }) => {
  await fresh(page, '/portfolio/imports')
  const importInto = async (target: string, name?: string) => {
    await page.getByRole('button', { name: 'Import CSV…' }).first().click()
    const dlg = page.getByRole('dialog', { name: 'Import a CSV file' })
    await dlg.getByText('wallet-c-export.csv').click()
    await dlg.getByRole('button', { name: 'Continue' }).click()
    await dlg.getByLabel('Account for import').selectOption(target)
    if (name) { await dlg.getByRole('radiogroup', { name: 'Venue' }).getByRole('radio', { name: 'Kalshi' }).click(); await dlg.getByLabel('New account name').fill(name) }
    await dlg.getByRole('button', { name: 'Continue' }).click(); await dlg.getByRole('button', { name: 'Continue' }).click()
    await dlg.getByRole('button', { name: /^(Import|Replace with) 3 rows/ }).click()
    await dlg.getByRole('button', { name: 'Done' }).click()
  }
  await importInto('new', 'Same name')
  await page.goto('/portfolio/imports')
  await importInto('new', 'Same name') // two accounts may share a label; identity is not the name
  await page.goto('/portfolio/imports')
  const history = page.locator('#imports tbody tr')
  await expect(history.filter({ hasText: 'wallet-c-export.csv' })).toHaveCount(2)
  await page.goto('/portfolio/accounts')
  await expect(page.locator('.acct-card', { hasText: 'Same name' })).toHaveCount(2)
  await expect(page.locator('.acct-card', { hasText: 'Same name' }).first()).toContainText('Kalshi')
  await page.goto('/portfolio/imports')
  await history.filter({ hasText: 'wallet-c-export.csv' }).first().getByRole('button', { name: 'Replace…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Import a CSV file' })
  await dlg.getByRole('button', { name: 'Continue' }).click()
  await expect(dlg).toContainText('Continuing replaces that batch')
  await dlg.getByRole('button', { name: 'Continue' }).click(); await dlg.getByRole('button', { name: 'Continue' }).click()
  await dlg.getByRole('button', { name: 'Replace with 3 rows' }).click()
  await dlg.getByRole('button', { name: 'Done' }).click()
  await page.goto('/portfolio/imports')
  await expect(history.filter({ hasText: 'Superseded' })).toHaveCount(1)
  await page.goto('/portfolio/transactions?q=Solana')
  await expect(page.locator('.rec-table tbody tr')).toHaveCount(2) // one per account, nothing overwritten
})

test('manual records: explicit outcome, any account (including a connected one), unknown fee stays unknown', async ({ page }) => {
  await fresh(page, '/portfolio/transactions')
  await page.getByRole('button', { name: 'Record transaction…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Record transaction' })
  await dlg.getByLabel('Search markets').fill('Fed cuts rates at Dec 2026')
  await dlg.getByRole('button', { name: /Select Fed cuts rates at Dec 2026 FOMC NO/ }).first().click()
  await expect(dlg.getByRole('group', { name: 'Chosen market' })).toContainText('Fed cuts rates at Dec 2026 FOMC')
  await expect(dlg.getByLabel('Execution price')).toHaveValue('') // the current reference is context, never the price paid
  await dlg.getByLabel('Account').selectOption({ label: 'Main account on Kalshi' })
  await dlg.getByLabel('Quantity').fill('250')
  await dlg.getByLabel('Execution price').fill('0.70')
  await expect(dlg.getByRole('button', { name: 'Review' })).toBeDisabled() // the fee is entered or marked unknown
  await dlg.getByText('Fee unknown').click()
  await dlg.getByRole('button', { name: 'Review' }).click()
  const review = page.getByRole('dialog', { name: 'Review transaction' })
  await review.getByRole('button', { name: 'Save transaction' }).click()
  const row = page.locator('.rec-table tbody tr', { hasText: 'Manual' }).first()
  await expect(row).toContainText('Fed cuts rates at Dec 2026 FOMC')
  await expect(row).toContainText('NO')
  await expect(row).toContainText('Main account')
  await expect(row).toContainText('not reported')
})

test('holdings: the row menu records against the holding, filters its transactions and hands off to the Lab', async ({ page }) => {
  await fresh(page, '/overview')
  const name = POS_BY_ID.fedk.market
  const row = page.getByRole('row', { name: `${name}: open details` })
  await row.hover()
  await row.getByRole('button', { name: `Actions for ${name}` }).click()
  const menu = page.getByRole('menu', { name: `Actions for ${name}` })
  // An open menu stays visible when the pointer leaves its row.
  await page.mouse.move(4, 4)
  await expect(menu).toBeVisible()
  for (const item of ['View position details', 'View related transactions', 'Explore in Scenario Lab']) await expect(menu.getByRole('menuitem', { name: item })).toBeVisible()
  // A connected account's quantities come from its source: it offers review, not an edit.
  await expect(menu.getByRole('menuitem', { name: 'Review records' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Record sale' })).toHaveCount(0)
  await menu.getByRole('menuitem', { name: 'View related transactions' }).click()
  await expect(page).toHaveURL(/\/portfolio\/transactions\?q=/)
  await expect(page.locator('.rec-table tbody tr').first()).toContainText(name)
})

for (const vp of [{ width: 375, height: 812 }, { width: 768, height: 1024 }, { width: 1100, height: 900 }, { width: 1440, height: 900 }]) {
  test(`top bar: every utility is reachable and its menus paint above the page at ${vp.width}px`, async ({ page }) => {
    await page.setViewportSize(vp)
    for (const path of ['/risk', '/portfolio/transactions']) {
      await fresh(page, path)
      await page.mouse.wheel(0, 500)
      for (const name of [/^Notifications/, /^Portfolio/, /^Help$/, /^Account$/]) {
        await page.getByRole('button', { name }).first().click()
        const menu = page.getByRole('menu').first()
        await expect(menu).toBeVisible()
        const r = await menu.evaluate((m) => { const b = m.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(b.height - 4, 40)); return { top: !!hit && m.contains(hit), left: b.left, right: b.right } })
        expect(r.top, `${name} menu at ${vp.width}px on ${path}`).toBe(true)
        expect(r.left).toBeGreaterThanOrEqual(0); expect(r.right).toBeLessThanOrEqual(vp.width)
        await page.keyboard.press('Escape')
      }
      await expect(page.getByRole('button', { name: 'Search' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
    }
  })
}

test('settings: workspace preferences take effect; a section reset keeps the others; reset all asks first', async ({ page }) => {
  await fresh(page, '/overview')
  await page.getByRole('button', { name: 'Settings' }).click()
  const dlg = page.getByRole('dialog', { name: 'Settings' })
  await expect(dlg.getByRole('tab')).toHaveText(['General', 'Analytics', 'Risk', 'Scenario Lab', 'Notifications'])
  await expect(dlg).not.toContainText('Data & privacy') // personal data lives in the account menu
  await dlg.getByRole('radiogroup', { name: 'Default platform scope' }).getByRole('radio', { name: 'Kalshi' }).click()
  await dlg.getByRole('tab', { name: 'Notifications' }).click()
  await dlg.getByRole('radiogroup', { name: 'Resolution alerts' }).getByRole('radio', { name: 'Off' }).click()
  await dlg.getByRole('tab', { name: 'Risk' }).click()
  await dlg.getByLabel('Concentration limit').fill('30')
  await dlg.getByRole('tab', { name: 'Notifications' }).click()
  await dlg.getByRole('button', { name: 'Restore Notifications defaults' }).click()
  await expect(dlg.getByRole('radiogroup', { name: 'Resolution alerts' }).getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true')
  await dlg.getByRole('radiogroup', { name: 'Resolution alerts' }).getByRole('radio', { name: 'Off' }).click()
  await dlg.getByRole('button', { name: 'Done' }).click()
  await page.goto('/overview')
  await expect(page.locator('main .page-head .caps').getByText('Kalshi only')).toBeVisible() // the Notifications reset kept General
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('menu', { name: 'Notifications' })).not.toContainText('scheduled to resolve')
  await page.keyboard.press('Escape')
  await page.goto('/risk')
  await expect(page.locator('main')).toContainText('30% limit') // and kept Risk
  await page.getByRole('button', { name: 'Settings' }).click()
  await dlg.getByRole('button', { name: 'Reset all…' }).click()
  await expect(dlg).toContainText('Your scenarios and records stay as they are.')
  await dlg.getByRole('button', { name: 'Reset all preferences' }).click()
  await dlg.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('main')).toContainText('15% limit')
})

test('notifications: stable identities, individual and aggregate read state that survives a reload, filters, empty state', async ({ page }) => {
  await fresh(page, '/overview')
  const bell = page.getByRole('button', { name: /^Notifications/ })
  const unread = async () => Number((await bell.getAttribute('aria-label'))!.match(/(\d+) unread/)?.[1] ?? 0)
  const n0 = await unread()
  expect(n0).toBeGreaterThan(2)
  await bell.click()
  const menu = page.getByRole('menu', { name: 'Notifications' })
  const first = menu.locator('.notif-item').first()
  const title = (await first.locator('b').innerText()).trim()
  await first.getByRole('menuitem', { name: /^Mark/ }).click()
  expect(await unread()).toBe(n0 - 1) // only that one
  await page.reload()
  expect(await unread()).toBe(n0 - 1)
  await bell.click()
  await menu.getByRole('menuitemradio', { name: /^Unread/ }).click()
  await expect(menu).not.toContainText(title)
  await menu.getByRole('menuitem', { name: 'Mark all read' }).click()
  await expect(menu).toContainText('You’re all caught up')
  await expect(bell).toHaveAttribute('aria-label', 'Notifications')
  await menu.getByRole('menuitem', { name: 'Notification preferences' }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: 'Notifications' })).toHaveAttribute('aria-selected', 'true')
})

test('search: workspace content and actions, grouped, with context that tells same-named items apart', async ({ page }) => {
  await fresh(page, '/overview')
  await page.keyboard.press('ControlOrMeta+k')
  const dlg = page.getByRole('dialog', { name: 'Search' })
  const box = dlg.getByRole('combobox', { name: 'Search Scevia' })
  await expect(dlg).toContainText('Suggested')
  await box.fill('bitcoin')
  await expect(dlg.locator('.palette-g')).toContainText(['Positions', 'Events', 'Transactions'])
  const recs = dlg.getByRole('option', { name: /Buy: Bitcoin above \$150k on Dec 31 YES/ })
  await expect(recs).toHaveCount(2)
  await expect(recs.nth(0)).toContainText(/Wallet 0x7a…c2|Wallet B/)
  await expect(recs.nth(1)).toContainText(/Wallet 0x7a…c2|Wallet B/)
  await box.fill('import')
  await box.press('Enter')
  await expect(page).toHaveURL(/\/portfolio\/imports/)
  await expect(page.getByRole('dialog', { name: 'Import a CSV file' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search Scevia' }).fill('cost basis')
  await page.getByRole('option', { name: /Methodology/ }).click()
  await expect(page.getByRole('dialog', { name: 'Help' }).getByRole('tab', { name: 'Methodology' })).toHaveAttribute('aria-selected', 'true')
})

test('account: guest state is honest; data clearing is grouped, confirmed and leaves other groups alone', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startExample(page, 'Hedge the shutdown')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('radiogroup', { name: 'Default platform scope' }).getByRole('radio', { name: 'Polymarket' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Account' }).click()
  const menu = page.getByRole('menu', { name: 'Account' })
  await expect(menu).toContainText('Guest')
  await expect(menu.getByRole('menuitem', { name: /Sign in/ })).toHaveCount(0) // no control that doesn't work
  await expect(menu.getByRole('menuitem', { name: /Settings/ })).toHaveCount(0)
  await menu.getByRole('menuitem', { name: 'Data & privacy' }).click()
  const dlg = page.getByRole('dialog', { name: 'Data & privacy' })
  await dlg.getByRole('button', { name: 'Clear Preferences', exact: true }).click()
  await expect(dlg).toContainText('Your other data stays')
  await dlg.getByRole('button', { name: 'Clear preferences', exact: true }).click()
  await page.goto('/overview')
  await expect(page.locator('main .page-head .caps').getByText('Polymarket only')).toHaveCount(0) // preference gone
  await page.goto('/scenario-lab')
  await expect(page.getByRole('listbox', { name: 'Scenarios' })).toContainText('Hedge the shutdown') // scenario kept
})

test('help: guides link into the app; feedback goes to the project’s issue tracker', async ({ page }) => {
  await fresh(page, '/overview')
  await page.getByRole('button', { name: 'Help' }).click()
  const menu = page.getByRole('menu', { name: 'Help' })
  await expect(menu.getByRole('menuitem', { name: /^Search/ })).toHaveCount(0) // search has one entry point
  await expect(menu.getByRole('menuitem', { name: /Send feedback/ })).toHaveAttribute('href', 'https://github.com/chin0312/scevia/issues')
  await menu.getByRole('menuitem', { name: 'User guide' }).click()
  const help = page.getByRole('dialog', { name: 'Help' })
  await help.getByRole('button', { name: 'Open transactions →' }).click()
  await expect(page).toHaveURL(/\/portfolio\/transactions$/)
})

test('records: a refused storage write keeps the in-memory changes and says they aren’t saved', async ({ page }) => {
  await fresh(page, '/portfolio/transactions?account=pm-main')
  await page.evaluate(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k: string, v: string) { if (k === 'scevia-records-v2') throw new Error('quota'); return orig.call(this, k, v) } })
  await page.getByLabel('Select record a-005').check()
  await page.getByRole('toolbar', { name: 'Selected records' }).getByRole('button', { name: 'Exclude…' }).click()
  await page.getByRole('dialog', { name: /Exclude: 1 selected record/ }).getByRole('button', { name: 'Exclude (1)' }).click()
  await expect(page.locator('main')).toContainText('Changes aren’t being saved')
  await page.getByLabel('Select record a-004').check() // a second change: the first one is still there
  await page.getByRole('toolbar', { name: 'Selected records' }).getByRole('button', { name: 'Exclude…' }).click()
  await page.getByRole('dialog', { name: /Exclude: 1 selected record/ }).getByRole('button', { name: 'Exclude (1)' }).click()
  await expect(page.locator('.rec-table tr.excluded')).toHaveCount(2)
})

test('records: excluding an original shows its linked duplicate as indirectly affected', async ({ page }) => {
  await fresh(page, '/portfolio/transactions?q=Fed%20rate%20cut')
  await page.locator('.rec-table tbody tr', { hasText: 'Fed rate cut' }).first().getByRole('button', { name: /Fed rate cut/ }).click()
  const drawer = page.getByRole('dialog', { name: /Buy: Fed rate cut/ })
  await drawer.getByRole('button', { name: /^Duplicate of/ }).click()
  await expect(drawer).toContainText('Duplicate of a-007') // the first row (a-006) is linked to a-007
  await page.keyboard.press('Escape')
  await page.getByLabel('Select record a-007').check()
  await page.getByRole('toolbar', { name: 'Selected records' }).getByRole('button', { name: 'Exclude…' }).click()
  const dlg = page.getByRole('dialog', { name: /Exclude: 1 selected record/ })
  await expect(dlg).toContainText('Also affected')
  await expect(dlg).toContainText('1 will need review')
  await dlg.getByRole('button', { name: 'Exclude (1)' }).click()
  await expect(page.locator('.rec-table tbody tr', { hasText: 'Needs review' })).toHaveCount(1)
})

test('accounts: a renamed account shows the same name in the portfolio menu, search, records and Scenario Lab', async ({ page }) => {
  await fresh(page, '/portfolio/accounts')
  await page.getByRole('button', { name: 'Rename Wallet 0x7a…c2' }).click()
  await page.getByLabel('Account name').fill('Trading wallet')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: /^Portfolio/ }).click()
  await expect(page.getByRole('menu', { name: 'Portfolio' })).toContainText('Trading wallet')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search Scevia' }).fill('celtics')
  await expect(page.getByRole('option', { name: /Celtics win 2027 NBA Finals/ }).first()).toContainText('Trading wallet')
  await page.keyboard.press('Escape')
  await page.goto('/scenario-lab')
  await startExample(page, 'Exit sports longshots')
  await expect(page.locator('.brow', { hasText: POS_BY_ID.cel.market })).toContainText('Trading wallet')
})

test('records: filters changed by search clear the selection; an undone import removes its notification', async ({ page }) => {
  await fresh(page, '/portfolio/transactions')
  await page.getByLabel('Select all records on this page').check()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search Scevia' }).fill('a-003')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/q=a-003/)
  await expect(page.getByRole('toolbar', { name: 'Selected records' })).toContainText('Selection cleared because the filters changed')
  await page.goto('/portfolio/imports')
  await page.getByRole('button', { name: 'Import CSV…' }).first().click()
  const dlg = page.getByRole('dialog', { name: 'Import a CSV file' })
  await dlg.getByText('wallet-c-export.csv').click()
  await dlg.getByRole('button', { name: 'Continue' }).click()
  await dlg.getByLabel('Account for import').selectOption({ label: 'Wallet B on Polymarket (imported)' })
  await dlg.getByRole('radiogroup', { name: 'Import relationship' }).getByRole('radio', { name: 'Independent records' }).click()
  await dlg.getByRole('button', { name: 'Continue' }).click(); await dlg.getByRole('button', { name: 'Continue' }).click()
  await dlg.getByRole('button', { name: 'Import 3 rows' }).click(); await dlg.getByRole('button', { name: 'Done' }).click()
  const bell = page.getByRole('button', { name: /^Notifications/ })
  await bell.click()
  await expect(page.getByRole('menu', { name: 'Notifications' })).toContainText('Imported wallet-c-export.csv')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Undo: Imported wallet-c-export.csv/ }).click()
  await bell.click()
  await expect(page.getByRole('menu', { name: 'Notifications' })).not.toContainText('Imported wallet-c-export.csv')
})

test('save as paper: frozen scenario marks and proposed inception are separate; no negative cash; creation stays gated', async ({ page }) => {
  await fresh(page, '/scenario-lab')
  await startCurrent(page)
  await page.getByRole('button', { name: 'Save as paper…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Save as paper portfolio' })
  await expect(dlg).toContainText('Frozen as of')
  await expect(dlg).toContainText('they aren’t current prices')
  await expect(dlg).toContainText('Proposed inception')
  await expect(dlg).toContainText('unknown, not 0')
  await expect(dlg.getByRole('columnheader', { name: 'Scenario mark' })).toBeVisible()
  await expect(dlg).not.toContainText('-$')
  await expect(dlg.getByRole('button', { name: 'Create paper portfolio' })).toBeDisabled()
})
