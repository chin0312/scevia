/* Phase 10 MVP parity on the Development fixture: four venues with their official marks, Region without Country,
   the backend's composition bases, and a summary for the selected period (no hard-coded "last visit"). */
import { expect, test } from '@playwright/test'
import { FIXTURE, POSITIONS } from '../src/lib/fixtureFinance'
import { count } from '../src/lib/text'

test('four venues: platform filter with official marks; a venue scope shows only its own holdings', async ({ page }) => {
  await page.goto('/overview')
  const plat = page.getByRole('radiogroup', { name: 'Platform' })
  const names = ['All', 'Polymarket', 'Kalshi', 'Jupiter', 'Hyperliquid']
  await expect(plat.getByRole('radio')).toHaveCount(names.length)
  for (const [i, n] of names.entries()) await expect(plat.getByRole('radio').nth(i)).toHaveAccessibleName(new RegExp(`^${n}`))
  // Every venue pill carries its mark (an SVG), not initials.
  for (const n of names.slice(1)) await expect(plat.getByRole('radio', { name: new RegExp(`^${n}`) }).locator('svg')).toHaveCount(1)
  await plat.getByRole('radio', { name: /^Jupiter/ }).click()
  await expect(page.locator('#holdings tbody tr')).toHaveCount(POSITIONS.filter((p) => p.platform === 'jupiter').length)
  await plat.getByRole('radio', { name: /^Hyperliquid/ }).click()
  await expect(page.locator('#holdings tbody tr')).toHaveCount(POSITIONS.filter((p) => p.platform === 'hyperliquid').length)
})

test('summary: covers the selected period, never a stored last visit', async ({ page }) => {
  await page.goto('/overview')
  const summary = page.locator('.ov-summary')
  await expect(summary).toContainText('the start of the selected period')
  await expect(summary).not.toContainText('last visit')
})

test('region: no Country anywhere; a region drills down to its events, and the treemap is Region → Event → Position', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  await expect(card.getByRole('tab', { name: 'Country' })).toHaveCount(0)
  await card.getByRole('tablist', { name: 'Group by' }).getByRole('tab', { name: 'Region' }).click()
  const top = FIXTURE.compositionOf('all', 'region', 'value').rows.find((r) => r.ids.length > 1)!
  await card.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name: 'Bars' }).click()
  await card.getByRole('button', { name: new RegExp(`^${top.label}`) }).first().click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByRole('region', { name: 'By event' }).or(dlg.locator('section[aria-label="By event"]')).first()).toBeVisible()
  await expect(dlg).not.toContainText('Country')
  await page.keyboard.press('Escape')
  await card.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name: 'Treemap' }).click()
  await expect(card.getByRole('combobox').or(card.getByRole('radiogroup', { name: /Hierarch/ })).first()).toBeVisible()
  await expect(card).toContainText('Region, event, position')
  await expect(card).not.toContainText('country')
})

test('composition bases: positions are counted, never shown as money', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  await card.getByRole('radiogroup', { name: 'Basis' }).getByRole('radio', { name: 'Positions' }).click()
  await expect(card).toContainText(`Number of open positions: ${count(POSITIONS.length, 'position')}`)
})
