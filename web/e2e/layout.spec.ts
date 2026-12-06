/* Layout geometry: panels take the height of their own content, paired panels use the width they're given, status
   panels stay compact, and controls stay inside their containers. No universal whitespace cap: each check names the
   composition it protects. */
import { expect, test, type Locator, type Page } from '@playwright/test'

const fresh = async (page: Page, path: string) => {
  await page.goto(path)
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}
const box = async (l: Locator) => (await l.boundingBox())!
/** Empty space below an element's last in-flow child. */
const slack = (l: Locator) => l.evaluate((el) => {
  let b = el.getBoundingClientRect().top
  for (const c of el.children) { const r = c.getBoundingClientRect(); if (r.height && getComputedStyle(c).position !== 'absolute') b = Math.max(b, r.bottom) }
  return el.getBoundingClientRect().bottom - b
})
/** Every interactive descendant lies inside the element horizontally. */
const contained = (l: Locator) => l.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return [...el.querySelectorAll('button, a, input, select, [role="tab"]')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.left < r.left - 1 || b.right > r.right + 1) }).map((c) => c.textContent?.trim().slice(0, 40))
})

async function buildReplay(page: Page) {
  await fresh(page, '/scenario-lab/replay?new=1')
  await page.locator('#rp-setup').getByLabel('Start', { exact: true }).fill('2026-03-01')
  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  const dlg = page.getByRole('dialog', { name: 'Add markets' })
  await dlg.getByRole('button', { name: 'Select Incumbent wins Springfield mayoral election YES' }).click()
  await dlg.getByRole('button', { name: 'Select Fed cuts rates at Jan 2027 FOMC YES' }).click()
  await dlg.getByRole('button', { name: 'Add 2 positions' }).click()
  await page.getByLabel('Starting capital, Polymarket USDC').fill('1000')
  await page.getByLabel('Starting capital, Kalshi USD').fill('300')
  const mayor = page.getByRole('group', { name: /^Position \d: Incumbent wins/ })
  await mayor.getByLabel('Entry price').fill('0.6'); await mayor.getByLabel('Amount').fill('300')
  const fed = page.getByRole('group', { name: /^Position 2: Fed cuts rates/ })
  await fed.getByLabel('Entry date').fill('2026-06-01'); await fed.getByLabel('Entry price').fill('0.5'); await fed.getByLabel('Amount').fill('200')
  await page.getByRole('button', { name: 'Analyze replay' }).click()
  await page.locator('#rp-value').waitFor()
}

for (const width of [1440, 1280, 1024]) {
  test(`overview at ${width}: summary and breakdown panels keep their own height`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await fresh(page, '/overview')
    // Summary sits beside the dominant chart but is never stretched to its height.
    const summary = page.locator('main .grid').first().locator('> .card').nth(1)
    expect(await slack(summary)).toBeLessThan(40)
    // Allocation and upcoming resolutions share a row; neither is stretched and the row leaves no large hole.
    const [alloc, upcoming] = [page.locator('#allocation'), page.locator('#upcoming')]
    expect(await slack(alloc)).toBeLessThan(40)
    expect(await slack(upcoming)).toBeLessThan(40)
    expect(Math.abs((await box(alloc)).height - (await box(upcoming)).height)).toBeLessThan(140)
    // Data coverage is a compact strip, not a column-height card.
    expect(await slack(page.locator('#coverage'))).toBeLessThan(40)
    expect((await box(page.locator('#coverage'))).height).toBeLessThan((await box(page.locator('#allocation'))).height + 40)
  })
}

test('paired panels use the available width, and collapse by page width rather than viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await fresh(page, '/scenario-lab')
  await page.locator('.home-ex').getByRole('button').first().click()
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Analyze/ }).click()
  // At 1280 the main column is wide enough for event exposure beside the resolution timeline (it used to stack).
  const pair = page.locator('#a-events')
  const [a, b] = [await box(pair.locator('> .card').nth(0)), await box(pair.locator('> .card').nth(1))]
  expect(Math.abs(a.y - b.y)).toBeLessThan(2)
  const total = (await box(pair)).width
  expect(a.width + b.width).toBeGreaterThan(total - 4)
  // Settlement range and outcome matrix read as one joined panel.
  await expect(page.locator('#a-range').locator('xpath=..')).toHaveClass(/joined/)
  // Summary figures share one container: no card-in-card borders.
  const bordered = await page.locator('#a-summary .an-big, #a-summary .an-mini').evaluateAll((els) => els.filter((e) => getComputedStyle(e).borderTopWidth !== '0px').length)
  expect(bordered).toBe(0)
})

test('lab home: workflows keep their own height and compare is one report', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fresh(page, '/scenario-lab')
  for (const card of await page.locator('.start-card').all()) expect(await slack(card)).toBeLessThan(40)
  await page.locator('.home-ex').getByRole('button').first().click()
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await page.getByRole('button', { name: 'Duplicate' }).click()
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Compare/ }).click()
  const report = page.locator('.cmp-report')
  for (const id of ['#c-pick', '#c-range', '#c-deploy', '#c-alloc', '#c-table']) await expect(report.locator(id)).toBeVisible()
  await expect(report.locator('.card')).toHaveCount(0)
  await expect(report.locator('.cmp-keys > div')).toHaveCount(3)
  expect(await contained(report)).toEqual([])
})

test('risk: exposure is one panel; ladder and relationships share a container; controls stay inside', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fresh(page, '/risk')
  const conc = page.locator('#conc')
  await expect(conc.locator('#curve')).toBeVisible()
  await expect(conc.getByRole('radiogroup', { name: 'Sort exposures' }).or(conc.getByRole('group', { name: 'Sort exposures' }))).toBeVisible()
  expect(await contained(conc)).toEqual([])
  // Relationships: each material relationship stays listed with its class and, for combined events, the outcome.
  const rel = page.locator('#rel')
  await expect(rel.locator('details.rel')).not.toHaveCount(0)
  await expect(rel).toContainText('Confirmed equivalent')
  await expect(rel).toContainText(/If it resolves (YES|NO): /)
  const [l, r] = [await box(page.locator('#ladder')), await box(rel)]
  expect(Math.abs(l.y - r.y)).toBeLessThan(2)
})

test('analytics: a short drawdown list never leaves an empty half', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fresh(page, '/analytics')
  const minor = page.locator('.perf-minor')
  const rows = await page.locator('#drawdowns tbody tr').count()
  if (rows >= 2) {
    const [m, d] = [await box(page.locator('#monthly')), await box(page.locator('#drawdowns'))]
    expect(Math.abs(m.y - d.y)).toBeLessThan(2)
    expect(Math.abs(m.height - d.height)).toBeLessThan(140)
  } else await expect(minor).toHaveClass(/perf-stack/)
})

test('replay: one-asset results stay compact, no redundant total, no reserved chart height when unavailable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await buildReplay(page)
  const kpis = page.locator('.rp-kpis > .rp-kpi')
  // Two assets: one figure each plus their total; no drawdown card when it can't be measured, one line says why.
  await expect(kpis).toHaveCount(3)
  await expect(page.locator('.rp-kpis')).not.toContainText('Largest drawdown')
  await expect(page.getByText('Largest drawdown: unavailable')).toBeVisible()
  // The sample has no price history: the open USD position can't be valued over time, so that asset gets a compact
  // statement instead of an empty chart. The USDC side (all cash after its market resolved) still has its own line.
  const value = page.locator('#rp-value')
  await expect(value).toContainText('No combined chart')
  await expect(value.locator('[data-native="USD"] svg')).toHaveCount(0)
  await expect(value.locator('[data-native="USD"]')).toContainText('Unavailable in USD')
  expect((await box(value.locator('[data-native="USD"]'))).height).toBeLessThan(80)
})

test('replay: a native history stays visible when the combined chart cannot be drawn', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await buildReplay(page)
  // Give the Kalshi (USD) market a recorded history and take the Polymarket (USDC) market's away, so only one asset
  // can be valued over time: the combined chart is unavailable, the USD history isn't.
  await page.evaluate(() => {
    for (const k of Object.keys(sessionStorage)) {
      if (!k.startsWith('scevia-replay')) continue
      const v = JSON.parse(sessionStorage.getItem(k)!)
      const walk = (o: unknown) => {
        if (Array.isArray(o)) { o.forEach(walk); return }
        if (!o || typeof o !== 'object') return
        const m = o as Record<string, unknown> & { observations?: { YES: unknown[]; NO: unknown[] } }
        if (typeof m.marketId === 'string' && m.observations) {
          if (m.provider === 'pm') { m.observations = { YES: [], NO: [] }; m.resolution = null }
          else m.observations.YES = Array.from({ length: 30 }, (_, i) => ({ at: new Date(Date.UTC(2026, 4, 1 + i * 7)).toISOString(), price: 0.45 + (i % 4) * 0.02 }))
        }
        Object.values(m).forEach(walk)
      }
      walk(v); sessionStorage.setItem(k, JSON.stringify(v))
    }
  })
  await page.reload()
  const tab = page.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Analyze/ })
  if (await tab.count()) await tab.click()
  const value = page.locator('#rp-value')
  await expect(value).toContainText('No combined chart')
  await expect(value.locator('[data-native="USD"] svg').first()).toBeVisible()
  await expect(value.locator('[data-native="USDC"]')).toContainText('Unavailable in USDC')
})

test('long values stay readable inside their figures at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await fresh(page, '/scenario-lab')
  await page.locator('.home-ex').getByRole('button').first().click()
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Analyze/ }).click()
  const overflow = await page.locator('#a-summary .v').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > e.closest('#a-summary')!.getBoundingClientRect().right + 1).length)
  expect(overflow).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})
