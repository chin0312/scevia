/* InfoTip: the popup is readable wherever its trigger sits (flush cards, reports, scrolling drawers, narrow screens),
   stays in the right layer, follows its trigger, and never outlives it. Checks are on what renders: the box is inside
   the viewport and hit-testing its corners and centre lands on the popup itself (nothing covers or clips it). */
import { expect, test, type Locator, type Page } from '@playwright/test'

const fresh = async (page: Page, path: string) => {
  await page.goto(path)
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}
const openExample = async (page: Page, tab: 'Analyze' | 'Compare') => {
  await fresh(page, '/scenario-lab')
  await page.locator('.home-ex').getByRole('button').first().click()
  if (tab === 'Compare') { await page.getByRole('button', { name: 'Save scenario' }).click(); await page.getByRole('button', { name: 'Duplicate' }).click() }
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
}
/** The open tooltip is fully inside the viewport and nothing is painted over it. */
async function readable(page: Page) {
  const tip = page.getByRole('tooltip')
  await expect(tip).toHaveCount(1)
  await expect(tip).toBeVisible()
  return tip.evaluate((el) => {
    const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight
    const pts = [[r.left + 10, r.top + 10], [r.right - 10, r.top + 10], [r.left + 10, r.bottom - 10], [r.right - 10, r.bottom - 10], [r.left + r.width / 2, r.top + r.height / 2]]
    return { inside: r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh, covered: pts.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length, host: el.parentElement!.className || el.parentElement!.tagName, top: r.top, bottom: r.bottom }
  })
}
const expectReadable = async (page: Page) => { const r = await readable(page); expect(r.inside).toBe(true); expect(r.covered).toBe(0); return r }
const hoverTip = async (trigger: Locator) => { await trigger.scrollIntoViewIfNeeded(); await trigger.hover() }

test('every analysis tip is readable above its clipping container, with a contextual name', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fresh(page, '/risk')
  // Settlement outcomes is a flush (overflow-hidden) card: the popup used to be cut off at its edge.
  const settle = page.locator('#settlement .card-h .itip')
  await expect(settle).toHaveAccessibleName('About Settlement outcomes')
  await hoverTip(settle)
  expect((await expectReadable(page)).host).toBe('BODY')
  await expect(page.getByRole('tooltip')).not.toContainText('About this')
  for (const sel of ['#payoffs .card-h .itip', '#rel .itip', '#ladder .itip', '#curve .itip']) { await hoverTip(page.locator(sel).first()); await expectReadable(page) }
  await fresh(page, '/analytics')
  for (const sel of ['#attribution .card-h .itip', '#patterns .card-h .itip']) { await hoverTip(page.locator(sel)); await expectReadable(page) }
  await openExample(page, 'Compare')
  const cmp = page.locator('.cmp-report #c-table .itip') // inside .cmp-report { overflow: hidden }
  await expect(cmp).toHaveAccessibleName('About Detailed comparison')
  await hoverTip(cmp)
  await expectReadable(page)
})

test('tip interaction: hover grace, keyboard focus, Escape, outside tap, scroll and resize, cleanup', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await fresh(page, '/risk')
  const trigger = page.locator('#settlement .card-h .itip')
  // Hover, then move onto the popup: it stays open long enough to read and select.
  await hoverTip(trigger)
  const tip = page.getByRole('tooltip')
  await tip.hover()
  await page.waitForTimeout(300)
  await expect(tip).toBeVisible()
  await page.mouse.move(5, 5)
  await expect(tip).toHaveCount(0)
  // Keyboard: focus opens and describes; Escape closes and keeps focus on the trigger.
  await trigger.focus()
  await expect(trigger).toHaveAttribute('aria-describedby', await tip.getAttribute('id') ?? 'x')
  await expectReadable(page)
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
  await expect(trigger).toBeFocused()
  // Click/tap opens it; a tap elsewhere closes it.
  await trigger.click()
  await expectReadable(page)
  await page.locator('main h1').click()
  await expect(tip).toHaveCount(0)
  // It follows its trigger while the page scrolls, and stays inside a resized viewport.
  await trigger.click()
  const before = await tip.boundingBox(), tBefore = await trigger.boundingBox()
  await page.mouse.wheel(0, 120)
  await expect.poll(async () => Math.round((await trigger.boundingBox())!.y)).not.toBe(Math.round(tBefore!.y))
  // Sample tip and trigger together: the wheel scroll can still be settling, so a trigger offset read once and compared
  // later goes stale. The tip must move by exactly what its trigger moved, at the same moment.
  await expect.poll(async () => { const t = await trigger.boundingBox(), p = await tip.boundingBox()
    return Math.round((p!.y - before!.y) - (t!.y - tBefore!.y)) }).toBe(0)
  await page.setViewportSize({ width: 420, height: 800 })
  await trigger.scrollIntoViewIfNeeded()
  await trigger.click()
  await expectReadable(page)
  // Only one tip at a time, and none outlives its page.
  await page.locator('#payoffs .card-h .itip').hover()
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await page.getByRole('link', { name: 'Analytics' }).first().click({ force: true })
  await page.locator('main h1').first().waitFor()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})

test('a tip inside a scrolling drawer renders in that drawer’s layer; Escape closes the tip before the drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await openExample(page, 'Analyze')
  // A page tip sits under every overlay layer.
  await page.locator('#a-summary .itip').first().hover()
  const pageZ = await page.getByRole('tooltip').evaluate((el) => Number(getComputedStyle(el).zIndex))
  await page.mouse.move(5, 5)
  await page.getByRole('button', { name: 'Edit assumptions' }).click()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toBeVisible()
  const layerZ = await page.locator('.layer').last().evaluate((el) => Number(getComputedStyle(el).zIndex))
  expect(pageZ).toBeLessThan(layerZ)
  const trigger = drawer.locator('.itip').first()
  await hoverTip(trigger)
  const r = await expectReadable(page)
  expect(r.host).toContain('layer') // portalled into the drawer's own layer, so it's above the drawer and inert with it
  // Near the top of the drawer's scroll area there's no room above: it opens below instead of being cut off.
  await trigger.evaluate((el) => { const s = el.closest('.drawer-b'); if (s) s.scrollTop = 0 })
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await trigger.hover()
  await expectReadable(page)
  await trigger.focus()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(drawer).toBeVisible()
  await trigger.click()
  await page.keyboard.press('Escape') // tip
  await page.keyboard.press('Escape') // drawer
  await expect(drawer).toHaveCount(0)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})

test('long definitions stay readable on a 375px touch screen, including at the viewport edge', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await fresh(page, '/risk')
  for (const sel of ['#settlement .card-h .itip', '#rel .itip', '.tile .itip']) {
    const t = page.locator(sel).first()
    await t.scrollIntoViewIfNeeded()
    await t.tap()
    const r = await expectReadable(page)
    expect(r.bottom - r.top).toBeGreaterThan(20)
    await page.locator('main h1').tap()
    await expect(page.getByRole('tooltip')).toHaveCount(0)
  }
  await ctx.close()
})

test('edge cases: a new layer closes page tips, Escape after hover keeps it closed, names follow their heading', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await fresh(page, '/risk')
  const trigger = page.locator('#settlement .card-h .itip')
  // A tip open on the page closes when a modal layer opens over it, so one Escape closes the modal.
  await trigger.focus()
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Opened by hover, dismissed with Escape: focus returns to the trigger without reopening the tip.
  await page.mouse.move(5, 5)
  await trigger.blur()
  await hoverTip(trigger)
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.waitForTimeout(250)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  // The name follows the heading when the heading text changes.
  const conc = page.locator('#conc .card-h .itip')
  await expect(conc).toHaveAccessibleName('About Event concentration')
  await page.getByRole('radio', { name: 'By category' }).click()
  await expect(conc).toHaveAccessibleName('About Category concentration')
})

test('edge case: a tip closes when its trigger scrolls out of its scrolling container', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await openExample(page, 'Analyze')
  await page.getByRole('button', { name: 'Edit assumptions' }).click()
  const drawer = page.getByRole('dialog')
  const trigger = drawer.locator('.itip').first()
  await trigger.scrollIntoViewIfNeeded()
  await trigger.click()
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await page.setViewportSize({ width: 1280, height: 360 }) // the drawer body now scrolls
  await trigger.scrollIntoViewIfNeeded()
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  const scrolled = await trigger.evaluate((el) => { const s = el.closest('.drawer-b')!; s.scrollTop += el.getBoundingClientRect().bottom - s.getBoundingClientRect().top + 4; return s.getBoundingClientRect().top - el.getBoundingClientRect().bottom })
  expect(scrolled).toBeGreaterThanOrEqual(0) // the trigger is above the drawer body's visible area
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})
