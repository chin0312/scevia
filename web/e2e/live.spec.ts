/* Backend-connected pages against representative contract fixtures (src/data/live/fixtures.ts). These run the app with
   the development connection enabled and answer every backend request by route interception: they verify the
   presentation of the backend's contracts, not a running backend. */
import { expect, test, type Page, type Route } from '@playwright/test'
import * as fx from '../src/data/live/fixtures'

type Handler = (path: string, q: URLSearchParams, method: string) => { status?: number; body: unknown } | undefined
async function backend(page: Page, override: Handler = () => undefined) {
  const calls: string[] = []
  let refreshed = false
  await page.route('**/scevia-local/v1/**', async (route: Route) => {
    const url = new URL(route.request().url()), method = route.request().method()
    const path = url.pathname.replace('/scevia-local/v1/', ''), q = url.searchParams
    calls.push(`${method} ${path}${url.search}`)
    const o = override(path, q, method)
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (o) return reply(o.body, o.status)
    if (path === 'portfolios') return reply({ items: [] })
    if (path === 'demo/refresh') { refreshed = true; return reply({ ...fx.demo, refresh: [{ status: 'observed' }, { status: 'observed' }] }) }
    // The authoritative Sample (GET /sample; /demo is its alias).
    if (path === 'sample' || path === 'demo') return reply(fx.demo)
    if (path.endsWith('/tracking/valuation')) return reply(fx.valuation(q.get('currency') ?? 'USD', refreshed ? 'm2' : 'm1'))
    if (path.endsWith('/analytics/scope')) return reply(fx.scope)
    if (path.endsWith('/analytics/denominations')) return reply(fx.denominations)
    if (path.endsWith('/analytics/performance')) return reply(fx.performance)
    if (path.endsWith('/analytics/exposure')) return reply(fx.exposure)
    if (path.endsWith('/analytics/allocation-history')) {
      const basis = q.get('basis'), dim = q.get('dimension')
      const rows = basis === 'fee_inclusive_basis' ? [{ id: 'hyperliquid', knownValue: '7.5', weight: '1' }]
        : dim === 'byVenue' ? [{ id: 'hyperliquid', knownValue: '7.87', weight: '1' }]
          : [{ id: 'Crypto', knownValue: '4.64', weight: '0.59' }, { id: 'Economics', knownValue: '3.23', weight: '0.41' }]
      return reply({ from: q.get('from'), asOf: q.get('asOf'), asset: q.get('asset'), currency: q.get('currency'), dimension: dim, basis, sampling: 'daily', total: 1, offset: 0, limit: 31,
        items: [{ asOf: q.get('asOf'), availability: 'known_marked_scope', reason: null, denominator: basis === 'fee_inclusive_basis' ? '7.5' : '7.87', rows, unmarkedPositions: 0, unavailablePositions: 0, unmappedPositions: 0, missingConversions: 0, concentration: null }] })
    }
    return reply({ error: { code: 'not_found' } }, 404)
  })
  return calls
}
async function openDemo(page: Page, path = '/overview') {
  await page.addInitScript(() => { if (!sessionStorage.getItem('scevia-workspace')) sessionStorage.setItem('scevia-workspace', JSON.stringify('demo')) })
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}

test('Overview: backend value in the reporting currency, native amounts, allocation weights and contract prices', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Portfolio overview')
  const hero = page.locator('.hero-card')
  await expect(hero.locator('.hero-fig')).toHaveText('$99.21USD') // the backend's converted value, not a fixture rate
  await expect(hero).toContainText('99.22 USDC in USDC')
  await expect(hero).toContainText('1 USDC = 0.99987 USD')
  await expect(page.locator('.tiles')).toContainText('91.35 USDC')
  // Capital committed is the backend's fee-inclusive basis of open positions (allocation history at the cutoff).
  await expect(page.locator('.tile', { hasText: 'Capital committed' }).locator('.v')).toContainText('7.50')
  // Allocation: the backend's category weights at the cutoff, ranked.
  const alloc = page.locator('#allocation')
  await expect(alloc.locator('.al-btn, .al-row').first()).toContainText('Crypto')
  await expect(alloc.locator('.al-btn, .al-row').first()).toContainText('59%')
  const btc = page.locator('#holdings tr', { hasText: fx.BTC.title })
  await expect(btc).toContainText('0.31991 USDC') // contract precision, not rounded to 0.32
  await expect(btc).toContainText('40.7%')
  await expect(page.locator('#upcoming .tl-row').first()).toContainText('Yes on Hyperliquid, within 30 days')
  await expect(page.locator('main')).not.toContainText('Sample')
  // Assets come from scope discovery and every analysis uses the valuation's cutoff.
  expect(calls.some((c) => c.includes('/analytics/scope'))).toBe(true)
  expect(calls.filter((c) => c.includes('/analytics/exposure')).every((c) => c.includes('asOf=' + encodeURIComponent(fx.AS_OF)))).toBe(true)
})

test('reporting currency: backend FX per currency, unavailable without a reference, no workspace reload', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  const loads = () => calls.filter((c) => c === 'GET sample' || /tracking\/valuation$/.test(c)).length
  const before = loads()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('EUR')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('€94.37EUR')
  expect(calls).toContain(`GET portfolios/${fx.PORTFOLIO}/tracking/valuation?currency=EUR`)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('GBP')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('Unavailable')
  await expect(page.locator('.hero-card')).toContainText('No GBP reference for USDC, so the value of all assets in GBP is unavailable')
  await expect(page.locator('.hero-card')).toContainText('99.22 USDC') // native stays
  expect(loads()).toBe(before) // the workspace wasn't reloaded or re-initialized
})

test('Analytics: qualified ratios, unavailable TWR with its reason, and the backend’s return windows', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/analytics')
  const perf = page.locator('#value')
  await expect(perf.locator('.hl-tile', { hasText: 'Time-weighted return' })).toContainText('Unavailable')
  await expect(perf.locator('.hl-tile', { hasText: 'Time-weighted return' })).toContainText('aren’t complete enough to chain returns')
  await expect(perf.locator('.hl-tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−0.8%')
  await expect(perf.locator('.hl-tile', { hasText: 'Maximum drawdown' })).toContainText('Estimate')
  await expect(page.locator('#costs')).toContainText('8.65 USDC')
  await expect(page.locator('#costs')).toContainText('2 fills had no reported fee')
  // The obsolete "needs the backend" gate is gone: return windows and the period comparison come from the backend.
  await expect(page.locator('#more')).toHaveCount(0)
  const windows = page.locator('#windows')
  await expect(windows).toContainText('Return windows')
  await expect(windows.getByRole('button', { name: /Compare with the preceding/ })).toBeEnabled()
})

test('Analytics: backend periodic returns with partial and unavailable months, drawdown episode, grouped attribution', async ({ page }) => {
  // Test-only response shape: the demo fixture covers minutes, so richer periods are supplied here, not in the demo.
  const per = (from: string, through: string, twr: object, partial = false) => ({ from, through, openingValue: '100', endingValue: '103', partial, knownNetExternalFlows: '0', twr, trading: { fills: 4, buys: 3, sells: 1, grossNotional: '20' }, fees: { netExecutionFees: '0.1', unknownEffects: 0, observedZeroEffects: 0 } })
  const ok = (v: string) => ({ availability: 'calculated', value: v, quality: 'reconstructed_selected_value' })
  const sub = (v: string | null, n: number, u = 0) => ({ knownSubtotal: v, eligiblePositions: n, unavailablePositions: u })
  await backend(page, (path) => path.endsWith('/analytics/performance') ? { body: { ...fx.performance,
    returns: { ...fx.performance.returns, drawdownEpisode: { peak: '2026-10-03T00:00:00Z', trough: '2026-10-20T00:00:00Z', recovery: null } },
    periodicReturns: { daily: [per('2026-12-01T00:00:00Z', '2026-12-01T23:59:59Z', ok('0.01')), per('2026-12-02T00:00:00Z', '2026-12-02T23:59:59Z', ok('-0.02'))], weekly: [],
      monthly: [per('2026-10-01T00:00:00Z', '2026-10-31T23:59:59Z', ok('0.034')), per('2026-11-01T00:00:00Z', '2026-11-30T23:59:59Z', ok('-0.012')), per('2026-12-01T00:00:00Z', '2026-12-07T00:00:00Z', { availability: 'unavailable', reason: 'insufficient_history' }, true)] },
    trackedAttribution: { scope: 'selected_tracked_inventory', instruments: [], byVenue: [{ id: 'hyperliquid', changes: { netUnrealized: sub('-1.25', 2, 1) } }] } } } : undefined)
  await openDemo(page, '/analytics')
  const card = page.locator('#periodic')
  const grid = card.getByRole('table', { name: 'Monthly returns' })
  await expect(grid).toContainText('+3.40%')
  await expect(grid).toContainText('−1.20%')
  const table = card.getByRole('table', { name: 'Periodic returns' })
  await expect(table.getByRole('row').nth(1)).toContainText('partial')
  await expect(table.getByRole('row').nth(1)).toContainText('Unavailable') // never 0%
  await card.getByRole('radio', { name: 'Daily' }).click()
  await expect(card.getByRole('list', { name: 'Returns per period' }).getByRole('listitem')).toHaveCount(2)
  await expect(card).toContainText('Maximum drawdown episode')
  await expect(card).toContainText('Not yet')
  const attr = page.locator('#attribution')
  await attr.getByRole('tab', { name: 'Platform' }).click()
  await attr.getByRole('radio', { name: 'Unrealized, after fees' }).click()
  await expect(attr.getByRole('table', { name: 'Attribution by platform' })).toContainText('2 positions, 1 unavailable')
  await attr.getByRole('tab', { name: 'Event' }).click()
  await expect(attr).toContainText('No event rows for this period.')
})

test('Analytics: trade results grouped by the backend, exit fills paged on the server; consolidated reporting', async ({ page }) => {
  const fill = (i: number, realized: string | null) => ({ id: 'f' + i, at: '2026-12-0' + (1 + (i % 5)) + 'T10:00:00Z', venue: 'hyperliquid', account: 'a', market: 'm1', event: null, outcome: 'yes', title: fx.BTC.title, instrument: fx.BTC.instrument,
    quantity: '5', executionNotional: '1.6', notionalBasis: 'quantity_times_price', posted: true, fee: null, realized, costBasis: realized == null ? null : '1.4', basisPerContract: null, entryBasisBand: '0.25_to_0.50', positionSizeBand: 'under_10', realizedReturn: realized == null ? null : '0.142857' })
  const all = Array.from({ length: 30 }, (_, i) => fill(i, i % 10 === 0 ? null : '0.2'))
  const calls = await backend(page, (path, q) => {
    if (path.endsWith('/analytics/trade-research')) {
      const off = Number(q.get('offset')), lim = Number(q.get('limit'))
      return { body: { from: q.get('from'), asOf: q.get('asOf'), asset: 'USDC', groupBy: q.get('groupBy'), availability: 'available_evidence', sampleCount: 30, postedCount: 30, missingBasis: 3, missingFee: 30,
        groups: [{ id: q.get('groupBy') === 'venue' ? 'hyperliquid' : '0.25_to_0.50', secondaryId: q.get('secondaryGroupBy') === 'outcome' ? 'yes' : null, sampleCount: 30, eligibleCount: 27, winningCount: 27, excludedCount: 3, winRate: '1', knownNetRealized: '5.4' }],
        pagination: { offset: off, limit: lim, total: 30 }, items: all.slice(off, off + lim) } }
    }
    if (path.endsWith('/analytics/resolved-positions')) return { body: { sampleCount: 6, eligibleCount: 5, excludedCount: 1, wins: q.get('side') === 'no' ? 1 : 3, resolutionWinRate: q.get('side') === 'no' ? '0.2' : '0.6', items: [] } }
    if (path.endsWith('/analytics/reporting-performance')) return { body: { currency: q.get('currency'), methodology: 'consolidated_cash_flow_boundary_twr', opening: { completeValue: '100' }, ending: { completeValue: '99.22' }, twr: null, twrUnavailableReason: 'insufficient_history', native: [{ asset: 'USDC' }] } }
    return undefined
  })
  await openDemo(page, '/analytics')
  const research = page.locator('#research')
  await expect(research.getByRole('tab')).toHaveText(['Cohorts', 'Scatter', 'Matrix', 'Calibration', 'Trade results'])
  const preset = research.getByRole('radiogroup', { name: 'Cohort preset' })
  await preset.getByRole('radio', { name: 'Custom' }).click()
  await expect(research).toContainText('Hyperliquid')
  await research.getByRole('radiogroup', { name: 'Cohort display' }).getByRole('radio', { name: 'Table' }).click()
  await expect(research).toContainText('27 (3 excluded)')
  await research.getByRole('combobox', { name: 'Group by' }).selectOption('outcome')
  await expect(research.getByRole('table', { name: 'Trade results by group' })).toBeVisible()
  // The entry-price preset keeps the backend's own bands and basis.
  await preset.getByRole('radio', { name: 'Entry price' }).click()
  await research.getByRole('radiogroup', { name: 'Band basis' }).getByRole('radio', { name: 'Entry basis (with fees)' }).click()
  await expect(research).toContainText('0.25 to 0.50')
  expect(calls.some((c) => c.includes('groupBy=entryBasisBand'))).toBe(true)
  // The matrix sends the second dimension as secondaryGroupBy and draws the backend's groups as a heatmap.
  await research.getByRole('tab', { name: 'Matrix' }).click()
  await research.getByRole('combobox', { name: 'Columns' }).selectOption('outcome')
  await expect(research.getByRole('table', { name: /by Outcome/ })).toContainText('YES')
  expect(calls.some((c) => c.includes('secondaryGroupBy=outcome'))).toBe(true)
  // Calibration reads the backend's settled population (overall and per side); bands aren't derived here.
  await research.getByRole('tab', { name: 'Calibration' }).click()
  await expect(research).toContainText('60%')
  await expect(research).toContainText('3 of 5 verified settlements')
  await expect(research).toContainText('excluded, not counted as losses')
  expect(calls.some((c) => c.includes('resolved-positions?') && c.includes('side=no'))).toBe(true)
  // A preset the backend can't support yet says what it needs, never an estimate.
  await research.getByRole('tab', { name: 'Cohorts' }).click()
  await preset.getByRole('radio', { name: 'Maker/Taker' }).click()
  await expect(research).toContainText('liquidity role')
  // Trade results: the fills themselves, paged on the server.
  await research.getByRole('tab', { name: 'Trade results' }).click()
  await expect(research.getByRole('table', { name: 'Exit fills' }).locator('tbody tr')).toHaveCount(25)
  await research.getByRole('button', { name: 'Next' }).click()
  await expect(research.getByRole('table', { name: 'Exit fills' }).locator('tbody tr')).toHaveCount(5)
  expect(calls.some((c) => c.includes('trade-research?') && c.includes('offset=25'))).toBe(true)
  await expect(page.locator('#reporting')).toContainText('Unavailable')
})

test('Risk: distinct bid and ask, indicative depth per instrument, verified settlement only', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/risk')
  const btc = page.locator('#liquidity tr', { hasText: fx.BTC.title })
  await expect(btc).toContainText('0.31848 USDC')
  await expect(btc).toContainText('0.32134 USDC')
  await expect(btc).toContainText('0.89%')
  const hype = page.locator('#liquidity tr', { hasText: fx.HYPE.title })
  await expect(hype).toContainText('3 beyond top bid')
  await expect(page.locator('#liquidity')).toContainText('Indicative, not liquidation proceeds')
  await expect(page.locator('#settlement')).toContainText('Verified settlement range unavailable. No verified payout rule covers these markets.')
  await expect(page.locator('#settlement')).not.toContainText('Worst payout')
  await expect(page.locator('#exposure')).toContainText('59.3%')
  await expect(page.locator('.tile', { hasText: 'Effective events' }).locator('.v')).toHaveText('1.9')
})

test('Overlap: compare portfolios reads the backend weighted overlap; relationships come from reviewed event detail', async ({ page }) => {
  const calls = await backend(page, (path, _q, method) => path === `market-events/${fx.BTC.event}`
    ? { body: { event: { id: fx.BTC.event, providerCode: 'hyperliquid', name: fx.BTC.title }, identity: { kind: 'canonical', nativeId: 'btc' }, navigation: { kind: 'venue', url: 'https://app.hyperliquid.xyz/' }, markets: [],
      relationships: [{ eventAId: fx.BTC.event, eventBId: fx.HYPE.event, relationshipClass: 'mutually_exclusive', review: 'confirmed' }] } }
    : (method === 'POST' && path.endsWith('/analytics/overlap')
    ? { body: { asOf: '2026-12-01T00:00:00Z', asset: 'USDC', dimension: 'byEvent', basis: 'selected_tracked_open_positions_native_marked_value_excluding_cash', ratio: '0.42', methodology: 'sum_minimum_weights_on_selected_marked_positions', coverage: 'comparable_known_subset',
      left: { markedDenominator: '10', unmarkedHoldings: 1, unmappedHoldings: 0, unmappedKnownValue: '0', unmatchedMappedWeight: '0.58' }, right: { markedDenominator: '20', unmarkedHoldings: 0, unmappedHoldings: 1, unmappedKnownValue: '2', unmatchedMappedWeight: '0.48' },
      rows: [{ id: 'e1', leftWeight: '0.42', rightWeight: '0.5', sharedWeight: '0.42' }] } } : undefined))
  await openDemo(page, '/risk')
  const card = page.locator('#overlap')
  await expect(card.getByRole('tablist', { name: 'Overlap views' }).getByRole('tab')).toHaveText(['Within portfolio', 'Compare events and markets', 'Compare portfolios', 'Relationships', 'Correlation'])
  // Underlying needs backend classification, so the level is disabled rather than guessed from titles.
  await expect(card.getByRole('radiogroup', { name: 'Overlap level' }).getByRole('radio', { name: 'Underlying' })).toBeDisabled()
  await card.getByRole('tab', { name: 'Compare portfolios' }).click()
  await expect(card.locator('.ov-big').first()).toHaveText('42.0%')
  await expect(card).toContainText('Known subset')
  expect(calls.some((c) => c.startsWith('POST ') && c.includes('/analytics/overlap'))).toBe(true)
  await card.getByRole('tab', { name: 'Relationships' }).click()
  await expect(card).toContainText('isn’t independence')
  // One event's detail was answered with a reviewed relationship; the other couldn't be read and stays unknown.
  expect(calls.some((c) => c === `GET market-events/${fx.BTC.event}`)).toBe(true)
  await expect(card).toContainText('couldn’t be checked for reviewed relationships')
  await card.getByRole('button', { name: /Mutually exclusive|exclusive/i }).first().click()
  await expect(card).toContainText('Maintainer-reviewed by the backend')
  await card.getByRole('tab', { name: 'Correlation' }).click()
  // The fixture's markets aren't catalog UUIDs, so no canonical instrument is known: nothing is compared or estimated.
  await expect(card).toContainText('nothing is carried forward or interpolated')
  await expect(card).toContainText('Choose at least two instruments')
})

test('Risk: a response without liquidity or schedule blocks shows them as unavailable, not empty', async ({ page }) => {
  const { liquidity: _l, resolutionExposure: _r, pendingEntitlements: _p, undatedPositions: _u, ...rest } = fx.exposure as Record<string, unknown>
  await backend(page, (path) => (path.endsWith('/analytics/exposure') ? { body: rest } : undefined))
  await openDemo(page, '/risk')
  await expect(page.locator('#liquidity')).toContainText('The backend didn’t return liquidity for USDC.')
  await expect(page.locator('#calendar')).toContainText('The backend didn’t return the resolution schedule for USDC.')
  await expect(page.locator('#calendar')).not.toContainText('No open positions with a scheduled date.')
})

test('notifications: the backend inbox for this portfolio only, marked read one item at a time', async ({ page }) => {
  const mine = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const items = [
    { id: mine, portfolioId: fx.PORTFOLIO, kind: 'upcoming_resolution_schedule_hint', accountId: null, marketId: 'm', occurredAt: '2026-12-06T10:00:00Z', readAt: null },
    { id: other, portfolioId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'sync_failed', accountId: 'a', marketId: null, occurredAt: '2026-12-06T09:00:00Z', readAt: null },
  ]
  const calls = await backend(page, (path) => path === 'notifications' ? { body: { items, limit: 50, offset: 0, total: 2, unread: 2 } }
    : path.startsWith('notifications/') ? { body: { readAt: '2026-12-07T00:00:00Z' } } : undefined)
  await openDemo(page, '/overview')
  const bell = page.getByRole('button', { name: 'Notifications, 1 unread' })
  await bell.click()
  const menu = page.getByRole('menu', { name: 'Notifications' })
  await expect(menu).toContainText('A held market is scheduled to resolve within 7 days')
  await expect(menu).toContainText('not a verified resolution time')
  await expect(menu).not.toContainText('An account sync failed') // another portfolio's item
  await menu.getByRole('menuitem', { name: 'Mark all read' }).click()
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible()
  expect(calls).toContain(`POST notifications/${mine}/read`)
  expect(calls.some((c) => c.includes('read-all') || c.includes(other))).toBe(false)
})

test('failures: each result fails on its own, named, and never falls back to Sample', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/analytics/exposure') || path.endsWith('/analytics/allocation-history') ? { status: 500, body: { error: { code: 'internal' } } }
    : path.endsWith('/analytics/performance') ? { status: 422, body: { error: { code: 'analytics_range_limit' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD') // the valuation still shows
  await expect(page.locator('#allocation')).toContainText('Allocation unavailable. The backend couldn’t calculate this.')
  await expect(page.locator('.hero-card')).toContainText('Value history unavailable. The evidence for this view isn’t available.')
  await expect(page.locator('main')).not.toContainText('Sample')
})

test('failures: authorization and invalid responses are named, not shown as empty', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/tracking/valuation') ? { status: 401, body: { error: { code: 'unauthorized' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('#ws-state-h')).toHaveText('Sample portfolio couldn’t be loaded')
  await expect(page.locator('.ws-state-card')).toContainText('Not authorized to read this portfolio.')
  await page.unrouteAll()
  await backend(page, (path) => (path.endsWith('/tracking/valuation') ? { body: { asOf: 1 } } : undefined))
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('.ws-state-card')).toContainText('returned a response Scevia couldn’t read')
})

test('refresh: a failed refresh keeps the previous backend result, labelled as not refreshed', async ({ page }) => {
  await backend(page, (path) => (path === 'demo/refresh' ? { status: 503, body: { error: { code: 'provider_unavailable' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  await page.getByRole('button', { name: /^Data status/ }).click()
  await page.getByRole('menuitem', { name: 'Refresh now' }).click()
  await expect(page.locator('.live-notes')).toContainText('The last refresh failed. These are the previous backend results')
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
})

test('the evidence tables remain reachable until the pages are verified against a running backend', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/analytics?view=evidence')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Analytics evidence')
  await expect(page.locator('.tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−0.8%') // not −0.0078%
})

const RECORD = (key: string, type: string, ts: string, extra: object = {}) => ({
  key, acquisition: 'demo', inclusion: 'included', originalReason: null, dimensions: {}, duplicateLinkStatus: null, source: { kind: 'provider', providerAccountId: 'acct-1' },
  adjusted: { type, timestamp: ts, venue: 'hyperliquid', account: 'acct-1', asset: 'USDC', quantity: null, price: null, amount: '100', fee: null, feeAsset: null, ...extra },
})
const RECORDS = [
  RECORD('r-buy', 'buy', '2026-11-20T10:00:00Z', { canonicalInstrumentId: 'inst-1', quantity: '25', price: '0.3199', amount: null }),
  RECORD('r-dep', 'deposit', '2026-11-19T10:00:00Z'),
  RECORD('r-mark', 'mark', '2026-11-21T10:00:00Z'),
]

test('records: Overview history and Portfolio › Transactions read backend records, filtered and paged on the server', async ({ page }) => {
  const calls = await backend(page, (path, q) => {
    if (!path.endsWith('/accounting/records')) return undefined
    const type = q.get('type')
    const items = type ? RECORDS.filter((r) => r.adjusted.type === type) : RECORDS
    return { body: { offset: Number(q.get('offset') ?? 0), limit: Number(q.get('limit') ?? 25), total: items.length, items } }
  })
  await openDemo(page)
  const history = page.locator('.rail .tx-card')
  await expect(history.getByRole('button', { name: /^Buy:/ })).toBeVisible()
  await expect(history.getByRole('button', { name: /^Deposit:/ })).toBeVisible()
  await expect(history).not.toContainText('Mark') // a market mark isn't a transaction
  await expect(history.getByRole('button', { name: 'Add transaction' })).toBeDisabled() // Demo records are curated
  await history.getByRole('button', { name: /View all transactions/ }).click()
  await expect(page).toHaveURL(/\/portfolio\/transactions/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transactions')
  await expect(page.locator('main')).toContainText('hypothetical demo records')
  await page.getByLabel('Type').selectOption('buy')
  await expect(page.locator('.rec-table tbody tr')).toHaveCount(1)
  expect(calls.some((c) => c.includes('/accounting/records?') && c.includes('type=buy'))).toBe(true)
  await page.locator('.rec-table tbody tr').first().getByRole('button').click()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toContainText('Not reported (unknown, not 0)')
})

test('records: a failed records request is named with a retry, never an empty list', async ({ page }) => {
  await backend(page, (path) => (path.endsWith('/accounting/records') ? { status: 503, body: { error: { code: 'backend_unavailable' } } } : undefined))
  await openDemo(page, '/portfolio/transactions')
  await expect(page.locator('main')).toContainText('Records couldn’t be loaded.')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('No records yet')
})

const MINE = '0f0e0d0c-0b0a-4988-8776-655443322110'
const WALLET = { id: 'aaaaaaaa-1111-4222-8333-444444444444', providerCode: 'polymarket', label: 'Main wallet', kind: 'public_wallet', createdAt: '2026-11-01T00:00:00Z', disabledAt: null }
const MANUAL = { id: 'bbbbbbbb-1111-4222-8333-444444444444', providerCode: 'kalshi', label: 'Manual Kalshi', kind: 'file_import', createdAt: '2026-11-02T00:00:00Z', disabledAt: null }
async function openMine(page: Page, path: string) {
  await page.addInitScript((id) => { sessionStorage.setItem('scevia-workspace', JSON.stringify(id)) }, MINE)
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}

test('management: rename the portfolio and an account, pause tracking of a wallet; a manual account can’t be paused', async ({ page }) => {
  let name = 'My book', wallet = { ...WALLET }
  const sent: { method: string; path: string; body: unknown }[] = []
  page.on('request', (r) => { if (r.url().includes('/scevia-local/v1/') && r.method() === 'PATCH') sent.push({ method: 'PATCH', path: new URL(r.url()).pathname, body: r.postDataJSON() }) })
  await backend(page, (path, _q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name, mode: 'actual', providerAccountCount: 2 }] } }
    if (path === `portfolios/${MINE}` && method === 'PATCH') { name = 'Long-term book'; return { body: { id: MINE, name } } }
    if (path === `portfolios/${MINE}/accounts/${WALLET.id}` && method === 'PATCH') { wallet = { ...wallet, label: 'Cold wallet' }; return { body: { id: WALLET.id, label: wallet.label } } }
    if (path === `portfolios/${MINE}/tracking/accounts/${WALLET.id}` && method === 'PATCH') { wallet = { ...wallet, disabledAt: '2026-12-07T09:00:00Z' as never }; return { body: { accountId: WALLET.id, status: 'paused', disabledAt: wallet.disabledAt } } }
    if (path.endsWith('/sources')) return { body: { items: [wallet, MANUAL], pagination: {} } }
    return undefined
  })
  await openMine(page, '/portfolio/accounts')
  await page.getByRole('button', { name: 'Rename portfolio…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Rename portfolio' })
  await dlg.getByLabel('Portfolio name').fill('Long-term book')
  await dlg.getByRole('button', { name: 'Save name' }).click()
  await expect(page.locator('.page-head')).toContainText('Long-term book')
  const row = page.locator('tr', { hasText: 'Main wallet' })
  await row.getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('dialog', { name: 'Rename account' }).getByLabel('Account name').fill('Cold wallet')
  await page.getByRole('dialog', { name: 'Rename account' }).getByRole('button', { name: 'Save name' }).click()
  const cold = page.locator('tr', { hasText: 'Cold wallet' })
  await expect(cold).toContainText('Tracking')
  await cold.getByRole('button', { name: 'Pause' }).click()
  await expect(cold).toContainText('Paused')
  await expect(cold.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(page.locator('tr', { hasText: 'Manual Kalshi' })).toContainText('Not tracked')
  await expect(page.locator('tr', { hasText: 'Manual Kalshi' }).getByRole('button', { name: /Pause|Resume/ })).toHaveCount(0)
  expect(sent.map((x) => x.body)).toEqual([{ name: 'Long-term book' }, { label: 'Cold wallet' }, { paused: true }])
})

test('adjustments: preview before confirming; a stale preview saves nothing and is previewed again', async ({ page }) => {
  let confirms = 0
  const bodies: unknown[] = []
  await backend(page, (path, _q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name: 'My book', mode: 'actual', providerAccountCount: 1 }] } }
    if (path.endsWith('/sources')) return { body: { items: [MANUAL], pagination: {} } }
    if (path.endsWith('/accounting/records')) return { body: { offset: 0, limit: 25, total: 1, items: [RECORDS[0]] } }
    if (path.endsWith('/adjustments/preview')) return { body: { revision: 'a'.repeat(64), affected: 1, before: [], after: [], beforeHoldings: [1, 2], afterHoldings: [1], beforeDiscrepancyCount: 0, afterDiscrepancyCount: 0 } }
    if (path.endsWith('/adjustments/confirm')) { confirms++; return confirms === 1 ? { status: 409, body: { error: { code: 'adjustment_preview_stale' } } } : { body: { applied: 1 } } }
    return undefined
  })
  page.on('request', (r) => { if (r.url().includes('/adjustments/confirm')) bodies.push(r.postDataJSON()) })
  await openMine(page, '/portfolio/transactions')
  await page.locator('.rec-table tbody tr').first().getByRole('button', { name: 'Exclude' }).click()
  const dlg = page.getByRole('dialog', { name: 'Exclude this record' })
  await expect(dlg).toContainText('2 → 1')
  await dlg.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dlg).toContainText('nothing was saved')
  await dlg.getByRole('button', { name: 'Preview again' }).click()
  await dlg.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dlg).toBeHidden()
  expect(bodies[0]).toMatchObject({ changes: [{ key: RECORDS[0].key, action: 'exclude' }], revision: 'a'.repeat(64) })
})

test('manual record: the backend previews the effect, confirm is bound to that revision, a stale preview saves nothing', async ({ page }) => {
  let confirms = 0
  const confirmBodies: Record<string, unknown>[] = [], previewBodies: Record<string, unknown>[] = []
  await backend(page, (path, _q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name: 'My book', mode: 'actual', providerAccountCount: 1 }] } }
    if (path.endsWith('/sources')) return { body: { items: [MANUAL], pagination: {} } }
    if (path.endsWith('/accounting/records')) return { body: { offset: 0, limit: 25, total: 0, items: [] } }
    if (path.endsWith('/manual-records/preview')) return { body: { revision: (confirms ? 'c' : 'b').repeat(64), asOf: '2026-12-07T10:00:00Z', observation: {},
      before: { cash: [{ venue: 'kalshi', account: MANUAL.id, asset: 'USD', balance: '10' }], holdings: [] }, after: { cash: [{ venue: 'kalshi', account: MANUAL.id, asset: 'USD', balance: '35' }], holdings: [] }, discrepancies: [] } }
    if (path.endsWith('/manual-records/confirm')) { confirms++; return confirms === 1 ? { status: 409, body: { error: { code: 'manual_preview_stale_or_conflicted' } } } : { body: { key: 'import:x:2', batchId: 'x' } } }
    return undefined
  })
  page.on('request', (r) => { const u = r.url(); if (u.includes('/manual-records/confirm')) confirmBodies.push(r.postDataJSON()); if (u.includes('/manual-records/preview')) previewBodies.push(r.postDataJSON()) })
  await openMine(page, '/portfolio/transactions')
  await page.getByRole('button', { name: 'Record transaction…' }).click()
  const dlg = page.getByRole('dialog')
  await dlg.getByRole('radio', { name: 'Deposit' }).click()
  await dlg.getByLabel('Venue').selectOption({ label: 'Kalshi' })
  await dlg.getByLabel('Account', { exact: true }).selectOption(MANUAL.id)
  await dlg.getByLabel('Amount').fill('25')
  await dlg.getByRole('button', { name: 'Review' }).click()
  await expect(dlg.getByLabel('Backend preview')).toContainText('10 → 35')
  await dlg.getByRole('button', { name: 'Save transaction' }).click()
  await expect(dlg).toContainText('Nothing was saved')
  await dlg.getByRole('button', { name: 'Preview again' }).click()
  await dlg.getByRole('button', { name: 'Save transaction' }).click()
  await expect(dlg).toBeHidden()
  // The same operation and payload each time; the confirm carries the revision of the preview it was shown.
  expect(confirmBodies.map((b) => b.revision)).toEqual(['b'.repeat(64), 'c'.repeat(64)])
  expect(new Set(previewBodies.map((b) => b.clientId)).size).toBe(1)
  expect(confirmBodies[1]).toMatchObject({ accountId: MANUAL.id, event: { type: 'deposit', amount: '25' } })
})

test('imports: a rejected file names its rows; an accepted one is confirmed with its review revision', async ({ page }) => {
  let n = 0
  const confirmed: string[] = []
  await backend(page, (path, q, method) => {
    if (path === 'portfolios' && method === 'GET') return { body: { items: [{ id: MINE, name: 'My book', mode: 'actual', providerAccountCount: 1 }] } }
    if (path.endsWith('/sources')) return { body: { items: [WALLET], pagination: {} } }
    if (path.endsWith('/imports')) return { body: { items: [], offset: 0 } }
    if (path.endsWith('/imports/preview')) return ++n === 1 ? { status: 422, body: { rows: [], issues: [{ row: 3, code: 'invalid_quantity' }], unresolvedRows: 0, batchId: null } }
      : { body: { batchId: 'cccccccc-1111-4222-8333-444444444444', reviewRevision: 'r1', rows: [{}, {}], unresolvedRows: 1, previewSummary: { status: 'reconstructed', discrepancies: [], matchedEvents: 2 }, expiresAt: '2026-12-07T12:00:00Z', confirmedAt: null } }
    if (path.includes('/imports/') && path.endsWith('/confirm')) { confirmed.push(q.get('reviewRevision') ?? ''); return { body: { batchId: 'x', confirmedAt: '2026-12-07T11:00:00Z' } } }
    return undefined
  })
  await openMine(page, '/portfolio/imports')
  await page.getByLabel('CSV file').setInputFiles({ name: 'trades.csv', mimeType: 'text/csv', buffer: Buffer.from('id,type\n1,buy\n') })
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.locator('main')).toContainText('Row 3: invalid quantity')
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.locator('#import')).toContainText('Matched events')
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await expect.poll(() => confirmed).toEqual(['r1'])
})

test('Scenario Lab: a frozen backend baseline, an explicit change with an unknown fee, a backend result, save and compare', async ({ page }) => {
  const TOKEN = 'f'.repeat(64)
  const evaluations: unknown[] = []
  const result = (ending: string, change: string | null, status = 'calculated') => ({ status, asset: 'USDC', mode: 'actual', baselineAsOf: fx.AS_OF, availability: { funding: 'available', fees: 'unavailable', underfunded: status === 'underfunded' },
    bridge: { startingValue: '99.221185', addedCapital: '0', executionEffect: '-0.1', fees: null, remarkEffect: '0', endingValue: ending, normalizedChange: change },
    funding: [{ bucket: 'b1', actualOrScratchStartingCash: '91.35431', purchases: '0', grossSales: '3.0', fees: null, endingCash: '94.35431', shortfall: '0' }],
    operations: [], positions: [{ bucket: 'b1', instrument: fx.BTC.instrument, initialQuantity: '10', quantity: '0', mark: '0.31991', value: '0', basis: null, unrealized: null }],
    settlement: { verified: { coverage: 'complete_selected_scope', cashInclusive: { worst: '94.35', best: '101.35' }, result: { status: 'exact' } }, conditional: {} }, additionalCapitalRequired: '0', knownAdditionalCapitalRequired: '0' })
  let saved = [{ id: '11111111-2222-4333-8444-555555555555', name: 'Trim HYPE', revision: 1, updatedAt: '2026-12-06T12:00:00Z' }]
  await backend(page, (path, _q, method) => {
    if (path.endsWith('/scenarios/baseline')) return { body: { methodology: 'weighted-average-scenario-v1', mode: 'actual', asset: 'USDC', asOf: fx.AS_OF, baselineToken: TOKEN,
      buckets: [{ id: 'b1', venue: 'hyperliquid', account: 'acct', cash: '91.35431', pending: '0', inventoryComplete: true }],
      holdings: [{ bucket: 'b1', instrument: fx.BTC.instrument, quantity: '10', basis: '2.8793', mark: '0.31991' }], instruments: [{ id: fx.BTC.instrument, mark: '0.31991', outcome: 'YES' }], revisions: {} } }
    if (path.endsWith('/scenarios/evaluate')) return { body: result('98.9', '-0.003') }
    if (path.endsWith('/scenarios/compare')) return { body: { compatibility: { sameAsset: true, sameFinancialBaseline: false, sameFeeMethodology: true }, items: saved.map((s, i) => ({ id: s.id, name: s.name, revision: 1, result: result(i ? '98.9' : '100.1', i ? '-0.003' : null, i ? 'calculated' : 'underfunded') })) } }
    if (path.endsWith('/scenarios') && method === 'POST') { const s = { id: '99999999-2222-4333-8444-555555555555', name: 'Exit BTC', revision: 1, updatedAt: '2026-12-07T12:00:00Z' }; saved = [...saved, s]; return { status: 201, body: s } }
    if (path.endsWith('/scenarios')) return { body: { items: saved } }
    return undefined
  })
  page.on('request', (r) => { if (r.url().endsWith('/scenarios/evaluate')) evaluations.push(r.postDataJSON()) })
  await openDemo(page, '/scenario-lab')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Scenario Lab')
  const change = page.getByLabel(/^Change for /)
  await change.selectOption('exit')
  await expect(page.getByLabel(/^Price for /)).toHaveValue('0.31991') // the frozen mark, editable
  await expect(page.getByLabel(/^Fee for /)).toHaveValue('unavailable') // never assumed zero
  await page.locator('#draft').getByRole('button', { name: 'Calculate' }).click()
  await expect(page.locator('#result')).toContainText('98.90')
  await expect(page.locator('#result')).toContainText('Unknown') // fees
  expect(evaluations[0]).toMatchObject({ baselineToken: TOKEN, input: { operations: [{ kind: 'exit', price: '0.31991', fee: { mode: 'unavailable' } }] } })
  await page.getByLabel('Scenario name').fill('Exit BTC')
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await expect(page.locator('#saved')).toContainText('Exit BTC')
  await page.getByLabel('Compare Trim HYPE').check()
  await page.getByLabel('Compare Exit BTC').check()
  await page.getByRole('button', { name: /^Compare/ }).click()
  await expect(page.locator('#saved')).toContainText('same financial baseline')
  await expect(page.locator('#saved tr', { hasText: 'Not enough cash' })).toContainText('Unavailable') // underfunded: no % change
})
