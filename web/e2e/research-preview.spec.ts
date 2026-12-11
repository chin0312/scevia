import { expect, test } from '@playwright/test'

const market = '10000000-0000-4000-8000-000000000002'
const resource = '**/scevia-local/v1/markets/' + market + '/research-context**'
const preview = '/research-preview.html?market=' + market
const sports = {
  schemaVersion: 2, marketId: market, eventId: '10000000-0000-4000-8000-000000000001', venue: 'polymarket',
  marketTitle: 'Super Bowl LIX Winner', nativeMarket: 'condition', nativeEvent: 'event', mode: 'retrospective',
  category: 'sports', asOf: '2026-12-11T00:00:00Z',
  association: { reviewedAt: '2026-12-10T00:00:00Z', availableBy: null },
  contract: { conditions: 'The result is the winner of the scheduled game.', url: 'https://polymarket.com/event/nfl-kc-phi-2025-02-09' },
  facts: [], spot: null, coverage: 'official_game_center',
  game: { competition: 'NFL', game: 'chiefs-at-eagles-2024-post-4', status: 'final', gameId: '882c1e9c-dc59-11ef-8d24-59614ea9df0f', reviewedKickoff: null,
    sourceUrl: 'https://www.nfl.com/games/chiefs-at-eagles-2024-post-4', scheduledAt: '2025-02-09T23:30:00Z',
    retrievedAt: '2026-12-11T00:00:00Z', away: { name: 'Kansas City Chiefs', score: 22 }, home: { name: 'Philadelphia Eagles', score: 40 } },
}

test('reviewed research preview retries a failed read and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  let attempts = 0
  await page.route(resource, (route) => ++attempts === 1
    ? route.fulfill({ json: { ...sports, marketId: 'different-market' } })
    : route.fulfill({ json: sports }))
  await page.goto(preview)
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'NFL matchup' })).toBeVisible()
  await expect(page.getByText('Final score · 22–40')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('the preview omits a research panel before eligible evidence exists', async ({ page }) => {
  await page.route(resource, (route) => route.fulfill({ status: 404 }))
  await page.goto(preview + '&asOf=2025-02-09T22%3A00%3A00Z')
  await expect(page.getByRole('status')).toHaveText('No reviewed evidence for this market and cutoff.')
  await expect(page.getByRole('heading', { name: 'NFL matchup' })).toHaveCount(0)
})
