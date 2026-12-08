import { expect, test } from '@playwright/test'
import { FIXTURE } from '../src/lib/fixtureFinance'
import { fmt } from '../src/lib/format'

test('Analytics composition: every dimension in one strip, two bases, chart views and drill-down', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  const value = FIXTURE.compositionOf('all', 'category', 'value')
  await expect(card).toContainText(fmt(value.denominator!))
  // Every dimension sits in one strip, primary ones first; Event, Market and Position aren't breakdown tabs.
  const strip = card.getByRole('tablist', { name: 'Group by' })
  // Country isn't a classification anywhere (the backend excludes country grouping).
  await expect(strip.getByRole('tab', { name: 'Country' })).toHaveCount(0)
  await expect(strip.getByRole('tab').first()).toHaveText('Category')
  await expect(strip.getByRole('tab').nth(4)).toHaveText('Outcome')
  await expect(strip.getByRole('tab', { name: 'Contract type' })).toBeVisible()
  await expect(card.getByRole('combobox', { name: 'More group by dimensions' })).toHaveCount(0)
  // The backend's four bases (no cash-inclusive basis on open positions), and no Table chart mode.
  await expect(card.getByRole('radiogroup', { name: 'Basis' }).getByRole('radio')).toHaveText(['Market value', 'Gross cost', 'Cost with fees', 'Positions'])
  await expect(card.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio')).toHaveText(['Donut', 'Treemap', 'Bars'])
  await expect(card.getByRole('tab', { name: 'All positions' })).toHaveCount(0)
  // Region shows Global, Non-geographic and Unclassified as their own groups.
  await strip.getByRole('tab', { name: 'Region' }).click()
  for (const g of ['Global', 'Non-geographic', 'Unclassified']) await expect(card).toContainText(g)
  await strip.getByRole('tab', { name: 'Platform' }).click()
  await card.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name: 'Bars' }).click()
  await card.getByRole('button', { name: /^Kalshi/ }).click()
  await expect(page.getByRole('dialog')).toContainText('Kalshi')
  await page.keyboard.press('Escape')
  // No concentration statistics here: they belong to Risk.
  await expect(card).not.toContainText('HHI')
})

test('Composition treemap: zoom through the hierarchy with breadcrumbs; a leaf opens the position', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  await card.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name: 'Treemap' }).click()
  const root = FIXTURE.hierarchyOf('all', ['category', 'event', 'position'], 'value')
  const top = root.children![0], ev = top.children![0]
  await card.getByRole('button', { name: new RegExp(`^${top.label}:.*Zoom in`) }).click()
  await expect(card.getByRole('navigation', { name: 'Treemap level' })).toContainText(top.label)
  await card.getByRole('button', { name: new RegExp(`^${ev.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`) }).click()
  await card.getByRole('group', { name: /Composition treemap/ }).getByRole('button').first().click()
  await expect(page.getByRole('dialog').getByRole('tablist', { name: 'Position details' })).toBeVisible()
  await page.keyboard.press('Escape')
  await card.getByRole('navigation', { name: 'Treemap level' }).getByRole('button', { name: 'All positions' }).click()
  await expect(card.getByRole('button', { name: new RegExp(`^${top.label}:`) })).toBeVisible()
})

test('Allocation history: stacked share, a selected date and drift to now', async ({ page }) => {
  await page.goto('/analytics#composition')
  const card = page.locator('#composition')
  await card.getByRole('tab', { name: 'Allocation history' }).click()
  const slider = card.getByRole('slider', { name: /Allocation history/ })
  await expect(slider).toBeVisible()
  const before = await slider.getAttribute('aria-valuetext')
  await slider.focus(); await page.keyboard.press('ArrowLeft')
  await expect(slider).not.toHaveAttribute('aria-valuetext', before!)
  await expect(card).toContainText('Drift in share')
  // History is by classification only; event and market aren't breakdown dimensions.
  await expect(card.getByRole('tab', { name: 'Event' })).toHaveCount(0)
})

test('Risk overlap: five views; Within portfolio is visual first with levels, matrix and evidence', async ({ page }) => {
  await page.goto('/risk#overlap')
  const card = page.locator('#overlap')
  await expect(card.getByRole('tablist', { name: 'Overlap views' }).getByRole('tab')).toHaveText(['Within portfolio', 'Compare events and markets', 'Compare portfolios', 'Relationships', 'Correlation'])
  const ev = FIXTURE.repeatedExposure('all', 'event', 'value')
  await expect(card).toContainText(`${(ev.split.repeated! * 100).toFixed(1)}%`)
  await expect(card.getByRole('list', { name: 'Repeated groups' }).getByRole('listitem')).toHaveCount(ev.groups.length)
  // Underlying: opaque groups are never repeated and appear as their own slice.
  await card.getByRole('radiogroup', { name: 'Overlap level' }).getByRole('radio', { name: 'Underlying' }).click()
  await expect(card).toContainText('Unclassified or no single value')
  await expect(card.getByRole('table', { name: /Underlying weight by platform/ })).toBeVisible()
  await card.locator('.ov-evidence > summary').click()
  for (const h of ['Same instrument in several accounts', 'Several positions on one event', 'Verified relationships', 'Platform comparison']) await expect(card.getByRole('heading', { name: h })).toBeVisible()
})

test('Overlap compare portfolios: weighted-overlap donuts, Venn regions and same-source refusal', async ({ page }) => {
  await page.goto('/risk#overlap')
  const card = page.locator('#overlap')
  await card.getByRole('tab', { name: 'Compare portfolios' }).click()
  const c = FIXTURE.compareSources({ kind: 'venue', id: 'ks' }, { kind: 'venue', id: 'pm' }, 'event', 'value')
  await card.getByRole('combobox', { name: 'Source A' }).selectOption('venue:ks')
  await card.getByRole('combobox', { name: 'Source B' }).selectOption('venue:pm')
  await card.getByRole('radiogroup', { name: 'Compare by' }).getByRole('radio', { name: 'Event' }).click()
  await expect(card.locator('.ov-big')).toHaveText(`${(c.overlap!.value * 100).toFixed(1)}%`)
  // Each side's donut is on its own denominator; the unmatched slice is 1 − O.
  await expect(card.getByRole('group', { name: /shared and unmatched weight/ })).toHaveCount(2)
  await expect(card).toContainText('Not matched by B')
  await card.getByRole('radiogroup', { name: 'Comparison view' }).getByRole('radio', { name: 'Exposure difference' }).click()
  await expect(card.getByRole('list', { name: /Difference/ })).toBeVisible()
  await card.getByRole('combobox', { name: 'Source B' }).selectOption('venue:ks')
  await expect(card).toContainText('A and B are the same source')
})

test('Overlap compare events and markets: one picker, unknowns never shared, correlation uses changes', async ({ page }) => {
  await page.goto('/risk#overlap')
  const card = page.locator('#overlap')
  await card.getByRole('tab', { name: 'Compare events and markets' }).click()
  await card.getByRole('checkbox').first().uncheck(); await card.getByRole('checkbox').nth(1).uncheck()
  await card.getByRole('checkbox', { name: 'Celtics win 2027 Finals' }).check()
  await card.getByRole('checkbox', { name: 'Chiefs win Super Bowl LXI' }).check()
  const table = card.getByRole('table', { name: 'Event comparison' })
  await expect(table.getByRole('row', { name: /^Category Shared/ })).toBeVisible()
  // Both have no financial underlying, and one has no recorded geography: neither row is shared.
  await expect(table.getByRole('row', { name: /^Underlying/ })).not.toContainText('Shared')
  await expect(table.getByRole('row', { name: /^Region/ })).not.toContainText('Shared')
  await card.getByRole('radiogroup', { name: 'Compare' }).getByRole('radio', { name: 'Markets' }).click()
  await expect(card.getByRole('table', { name: 'Market comparison' })).toBeVisible()
  await card.getByRole('tab', { name: 'Correlation' }).click()
  await expect(card.getByRole('table', { name: 'Mark-change correlation' })).toBeVisible()
  await expect(card).toContainText('not price levels')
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

test('Trading research: five tabs; presets for entry price, matched YES/NO and maker/taker; chart or table', async ({ page }) => {
  await page.goto('/analytics#patterns')
  const card = page.locator('#patterns')
  await expect(card.getByRole('tablist', { name: 'Trading research view' }).getByRole('tab')).toHaveText(['Cohorts', 'Scatter', 'Matrix', 'Calibration', 'Trade results'])
  const preset = card.getByRole('radiogroup', { name: 'Cohort preset' })
  await expect(card.getByRole('list', { name: 'Entry price' })).toBeVisible()
  await expect(card.getByRole('table', { name: 'Results by entry price' })).toHaveCount(0)
  await card.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Table' }).click()
  await expect(card.getByRole('table', { name: 'Results by entry price' }).locator('tbody tr')).toHaveCount(7)
  await expect(card.getByRole('list', { name: 'Entry price' })).toHaveCount(0)
  await preset.getByRole('radio', { name: 'YES/NO' }).click()
  await expect(card).toContainText('Matched entry-price bands')
  await card.getByRole('list', { name: 'Side' }).getByRole('button').first().click()
  await expect(page.getByRole('dialog')).toContainText(/Side: (YES|NO)/)
  await page.keyboard.press('Escape')
  await preset.getByRole('radio', { name: 'Maker/Taker' }).click()
  await expect(card.getByRole('list', { name: 'Liquidity role' })).toContainText('Maker (added liquidity)')
  await card.getByRole('tab', { name: 'Trade results' }).click()
  await expect(card).toContainText('Largest gains')
  await card.getByRole('radiogroup', { name: 'Trade results view' }).getByRole('radio', { name: 'Distribution' }).click()
  await expect(card).toContainText('Return on entry per closed trade')
  // The matrix is a heatmap with a population selector; a cell opens its trades.
  await card.getByRole('tab', { name: 'Matrix' }).click()
  await card.getByRole('radiogroup', { name: 'Population' }).getByRole('radio', { name: 'Resolved' }).click()
  await card.locator('.mx-btn').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
})
