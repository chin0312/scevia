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
