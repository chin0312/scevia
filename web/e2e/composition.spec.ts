import { expect, test } from '@playwright/test'
import { FIXTURE } from '../src/lib/fixtureFinance'
import { fmt } from '../src/lib/format'

test('Analytics composition: dimension and basis change the denominator; a row opens its positions', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  const value = FIXTURE.compositionOf('all', 'event', 'value')
  await expect(card).toContainText(fmt(value.denominator!))
  await card.getByRole('combobox', { name: 'Basis' }).selectOption('cashInclusive')
  await expect(card.getByRole('listitem').filter({ hasText: 'Cash' })).toBeVisible()
  await card.getByRole('combobox', { name: 'Group by' }).selectOption('platform')
  await expect(card).toContainText('Kalshi')
  await card.getByRole('combobox', { name: 'Basis' }).selectOption('value')
  await card.getByRole('button', { name: /Kalshi/ }).click()
  await expect(page.getByRole('dialog')).toContainText('Platform · Market value')
})

test('Risk overlap: levels shown separately with their own counts', async ({ page }) => {
  await page.goto('/risk#overlap')
  const card = page.locator('#overlap')
  for (const h of ['Same instrument in several accounts', 'Several positions on one event', 'Verified relationships', 'Thematic (category)', 'Venue comparison']) await expect(card.getByRole('heading', { name: h })).toBeVisible()
  const ov = FIXTURE.overlapOf('all')
  if (ov.event[0]) await expect(card).toContainText(ov.event[0].label)
})

test('Trading research calibration: resolved trades only, YES and NO bins', async ({ page }) => {
  await page.goto('/analytics#patterns')
  const card = page.locator('#patterns')
  await card.getByRole('tab', { name: 'Calibration' }).click()
  const table = card.getByRole('table', { name: 'Calibration by entry price' })
  await expect(table.locator('tbody tr')).toHaveCount(7)
  await card.getByRole('radio', { name: 'YES and NO' }).click()
  await expect(table.locator('tbody tr')).toHaveCount(14)
  await expect(card).toContainText('exits before resolution are excluded')
})
