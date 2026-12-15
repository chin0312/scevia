import { test, expect, type Page } from '@playwright/test'
/* Every dropdown menu and the main dialogs stay inside the viewport: menus flip or shorten and scroll and keep the
   8px side margin from the first frame (the opening animation must not override the shift; focusing the first item
   must not scroll the page — 375×480 stands in for taller font metrics on Linux CI), dialogs keep their header
   and footer visible and scroll their body. */
const SIZES = [[1440, 900], [1280, 600], [1024, 768], [768, 1024], [375, 700], [375, 480]] as const
const PAGES = ['/overview', '/analytics', '/risk', '/scenario-lab', '/portfolio/accounts', '/portfolio/transactions', '/portfolio/imports']
async function checkMenus(page: Page, where: string, out: string[]) {
  const n = await page.locator('[aria-haspopup="menu"]:visible').count()
  for (let i = 0; i < n; i++) {
    const t = page.locator('[aria-haspopup="menu"]:visible').nth(i)
    if (!(await t.isEnabled().catch(() => false))) continue
    await t.scrollIntoViewIfNeeded().catch(() => {})
    await t.click({ timeout: 2000 }).catch(() => {})
    const m = page.locator('[role="menu"]').first()
    if (await m.isVisible().catch(() => false)) {
      const bad = await m.evaluate((el) => { const r = el.getBoundingClientRect(); const o = r.top < 0 || r.left < 7.5 || r.right > innerWidth - 7.5 || r.bottom > innerHeight + 0.5; return o ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} vw${innerWidth} vh${innerHeight}` : '' })
      if (bad) out.push(`${where} menu ${await m.getAttribute('aria-label')}: ${bad}`)
      await page.keyboard.press('Escape')
    }
  }
}
async function checkDialog(page: Page, where: string, out: string[]) {
  const d = page.locator('[role="dialog"]').last()
  if (!(await d.isVisible().catch(() => false))) return
  const bad = await d.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top < -0.5 || r.bottom > innerHeight + 0.5 || r.left < -0.5 || r.right > innerWidth + 0.5 ? `${Math.round(r.top)}..${Math.round(r.bottom)} x ${Math.round(r.left)}..${Math.round(r.right)} vh${innerHeight}` : '' })
  if (bad) out.push(`${where} dialog ${await d.getAttribute('aria-label')}: ${bad}`)
  await page.keyboard.press('Escape')
}
for (const [w, h] of SIZES) test(`menus and dialogs fit the viewport at ${w}×${h}`, async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: w, height: h })
  const out: string[] = []
  for (const p of PAGES) {
    await page.goto(p); await page.locator('main h1').first().waitFor()
    await checkMenus(page, `${w} ${p}`, out)
  }
  // Dialogs
  await page.goto('/overview'); await page.locator('main h1').first().waitFor()
  const add = page.getByRole('button', { name: 'Add transaction' }).last()
  if (await add.isVisible()) { await add.click(); await page.waitForTimeout(300); await checkDialog(page, `${w} tx+`, out) }
  await page.goto('/portfolio/transactions'); await page.getByRole('button', { name: 'Record transaction…' }).first().click(); await page.waitForTimeout(300); await checkDialog(page, `${w} record`, out)
  await page.goto('/scenario-lab'); await page.locator('main h1').first().waitFor()
  await page.getByRole('button', { name: 'Modify current portfolio' }).click(); await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Save as paper…' }).click().catch(() => {}); await page.waitForTimeout(300); await checkDialog(page, `${w} paper`, out)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'); await page.waitForTimeout(300); await checkDialog(page, `${w} search`, out)
  expect(out).toEqual([])
})

/* A menu keeps the side it opened on: scrolling the page with it open re-caps its height but never flips it, so an
   item doesn't jump away from the pointer, or from a scroll that brings it into view (which could otherwise loop). */
test('an open menu never flips sides while the page scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/scenario-lab'); await page.locator('main h1').first().waitFor()
  await page.getByRole('button', { name: 'Modify current portfolio' }).click(); await page.keyboard.press('Enter')
  const t = page.locator('main').getByRole('button', { name: 'New scenario' }).first()
  await t.waitFor()
  // A viewport that ends just under the trigger: the menu has more room above, so it opens upwards.
  const bottom = await t.evaluate((el) => el.getBoundingClientRect().bottom)
  await page.setViewportSize({ width: 1280, height: Math.ceil(bottom + 24) })
  await t.click()
  const m = page.locator('[role="menu"]').first()
  await expect(m).toBeVisible()
  const side = () => m.evaluate((el) => ((el as HTMLElement).style.top === 'auto' ? 'above' : 'below'))
  expect(await side()).toBe('above')
  // Scrolling the trigger towards the top leaves more room below; the menu stays where it opened.
  for (const dy of [40, 80, 40]) {
    await page.evaluate((y) => window.scrollBy(0, y), dy)
    await page.waitForTimeout(50)
    expect(await side(), 'the menu stays above its trigger after scrolling').toBe('above')
  }
  await page.keyboard.press('Escape')
})

/* A table row's menu is never clipped by the table's scroll wrapper: on the last row every item can be seen and
   reached, and the keyboard works inside it (a row's own key handling doesn't swallow it). */
test('the last table row’s menu is fully visible and keyboard-operable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/overview'); await page.locator('main h1').first().waitFor()
  const triggers = page.locator('main .dt-wrap [aria-haspopup="menu"]')
  await expect(triggers.first()).toBeAttached({ timeout: 20_000 })
  const last = triggers.last()
  await last.scrollIntoViewIfNeeded()
  await last.locator('xpath=ancestor::tr[1]').hover() // a row's actions show on hover or focus
  await last.click()
  const m = page.locator('[role="menu"]').first()
  await expect(m).toBeVisible()
  const hidden = await m.evaluate((el) => [...el.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((it) => {
    const r = it.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !it.contains(hit)
  }).map((it) => it.innerText))
  expect(hidden, 'menu items covered or clipped').toEqual([])
  const names = await m.locator('[role="menuitem"]').allInnerTexts()
  await expect(m.locator('[role="menuitem"]').first()).toBeFocused()
  if (names.length > 1) {
    await page.keyboard.press('ArrowDown')
    await expect(m.locator('[role="menuitem"]').nth(1)).toBeFocused()
  }
  await page.keyboard.press('Escape')
  await expect(m).toBeHidden()
  await expect(last).toBeFocused()
})
