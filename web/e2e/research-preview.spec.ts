import { expect, test } from '@playwright/test'

const market = '10000000-0000-4000-8000-000000000002'
const resource = '**/scevia-local/v1/markets/' + market + '/research-context**'
const preview = '/research-preview.html?market=' + market
const sports = {
  schemaVersion: 1,
  category: 'sports',
  asOf: '2026-12-11T00:00:00Z',
  contract: { conditions: 'The result is the winner of the scheduled game.', url: 'https://polymarket.com/event/nfl-kc-phi-2025-02-09' },
  facts: [{ id: 'final', label: 'Final score', value: 'Philadelphia Eagles 40 · Kansas City Chiefs 22',
    sourceUrl: 'https://www.nfl.com/games/chiefs-at-eagles-2024-post-4', observedOn: '2025-02-09', availableBy: '2025-02-11T00:00:00Z' }],
  spot: null,
  coverage: 'published_evidence',
}

test('reviewed research preview retries a failed read and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  let attempts = 0
  await page.route(resource, (route) => ++attempts === 1
    ? route.fulfill({ status: 503, json: { error: { code: 'research_source_unavailable' } } })
    : route.fulfill({ json: sports }))
  await page.goto(preview)
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Super Bowl LIX result' })).toBeVisible()
  await expect(page.getByText(sports.facts[0]!.value)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('the preview omits a research panel before eligible evidence exists', async ({ page }) => {
  await page.route(resource, (route) => route.fulfill({ json: { ...sports, facts: [], coverage: 'before_evidence' } }))
  await page.goto(preview + '&asOf=2025-02-09T22%3A00%3A00Z')
  await expect(page.getByRole('status')).toHaveText('No reviewed evidence for this market and cutoff.')
  await expect(page.getByRole('heading', { name: 'Super Bowl LIX result' })).toHaveCount(0)
})
