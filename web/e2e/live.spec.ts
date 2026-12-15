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
    // The Sample valued at its authorized capture: a refresh asks the backend to sweep its markets. (A continuously
    // tracked Sample, valued at the request time, is never swept.)
    if (path.endsWith('/tracking/valuation')) return reply({ ...fx.valuation(q.get('currency') ?? 'USD', refreshed ? 'm2' : 'm1'), valuationClock: 'authorized_capture' })
    if (path.endsWith('/analytics/scope')) return reply(fx.scope)
    if (path.endsWith('/analytics/denominations')) return reply(fx.denominations)
    if (path.endsWith('/analytics/performance')) return reply(fx.performance)
    if (path.endsWith('/analytics/reporting-performance')) return reply(reportingPerformance(q.get('currency') ?? 'USD'))
    if (path.endsWith('/analytics/exposure')) return reply(fx.exposure)
    if (path.endsWith('/analytics/settlement')) return reply({ currency: 'USD', asOf: fx.AS_OF, result: { status: 'unavailable', reason: 'no_supported_groups' } })
    if (path.endsWith('/analytics/allocation-history')) {
      const basis = q.get('basis'), dim = q.get('dimension')
      const fee = basis === 'fee_inclusive_basis'
      const positionKey = (instrument: string) => JSON.stringify(['hyperliquid', fx.ACCOUNT, 'USDC', instrument])
      const rows = dim === 'byPosition' ? [fx.BTC, fx.HYPE].map((row, index) => ({
        id: positionKey(row.instrument), knownValue: fee ? ['2.5', '5'][index] : ['3.1991', '4.667775'][index], weight: fee ? ['0.333333', '0.666667'][index] : ['0.406657', '0.593343'][index],
      })) : dim === 'byUnderlyingSubject' ? [{ id: 'subject_nba', knownValue: '7.87', weight: '1',
        positionKeys: [fx.BTC, fx.HYPE].map((m) => positionKey(m.instrument)) }]
        : dim === 'byInstrument' ? (fee ? [{ id: fx.HYPE.instrument, knownValue: '5', weight: '0.666667' }, { id: fx.BTC.instrument, knownValue: '2.5', weight: '0.333333' }] : [{ id: fx.HYPE.instrument, knownValue: '4.667775', weight: '0.593343' }, { id: fx.BTC.instrument, knownValue: '3.1991', weight: '0.406657' }])
        : dim === 'byEvent' ? (fee ? [{ id: fx.HYPE.event, knownValue: '5', weight: '0.666667' }, { id: fx.BTC.event, knownValue: '2.5', weight: '0.333333' }] : [{ id: fx.HYPE.event, knownValue: '4.667775', weight: '0.593343' }, { id: fx.BTC.event, knownValue: '3.1991', weight: '0.406657' }])
        : basis === 'fee_inclusive_basis' ? [{ id: 'hyperliquid', knownValue: '7.5', weight: '1' }]
        : dim === 'byVenue' ? [{ id: 'hyperliquid', knownValue: '7.87', weight: '1' }]
          : [{ id: 'Crypto', knownValue: '4.64', weight: '0.59' }, { id: 'Economics', knownValue: '3.23', weight: '0.41' }]
      return reply({ from: q.get('from'), asOf: q.get('asOf'), asset: q.get('asset'), currency: q.get('currency'), dimension: dim, basis, sampling: 'daily', total: 1, offset: 0, limit: 31,
        items: [{ asOf: q.get('asOf'), availability: 'known_marked_scope', reason: null, denominator: basis === 'fee_inclusive_basis' ? '7.5' : '7.87', rows, unmarkedPositions: 0, unavailablePositions: 0, unmappedPositions: 0, missingConversions: 0, concentration: dim === 'byEvent' ? (fee ? { hhi: '0.555556', effectiveExposures: '1.8', topShares: [{ count: 1, weight: '0.666667' }, { count: 3, weight: '1' }, { count: 5, weight: '1' }] } : { hhi: '0.517426', effectiveExposures: '1.932641', topShares: [{ count: 1, weight: '0.593343' }, { count: 3, weight: '1' }, { count: 5, weight: '1' }] }) : null }] })
    }
    return reply({ error: { code: 'not_found' } }, 404)
  })
  return calls
}
/** A consolidated reporting answer: three eligible daily points, no chained TWR (insufficient history), a drawdown. */
const th = (realized: string, unrealized: string, marked: string) => ({ netRealized: { knownSubtotal: realized, unavailablePositions: 0 }, netUnrealized: { knownSubtotal: unrealized, unavailablePositions: 0 }, markedValue: { knownSubtotal: marked, unavailablePositions: 0 }, grossRealized: { knownSubtotal: realized, unavailablePositions: 0 } })
const reportingPerformance = (currency: string) => ({ currency, methodology: 'consolidated_cash_flow_boundary_twr', twr: null, twrUnavailableReason: 'insufficient_history', maximumDrawdown: { value: '-0.0128' },
  opening: { completeValue: '100' }, ending: { completeValue: '99.22', eligible: true, trackedHoldings: th('0', '-0.78', '7.87') }, native: [{ asset: 'USDC', ending: { value: '99.22' } }], cashFlowBoundaries: [],
  history: [['2026-12-04', '100', '0', '0', '8.65'], ['2026-12-05', '100.5', '0', '0.5', '9.15'], ['2026-12-06', '99.22', '-0.0128', '-0.78', '7.87']].map(([d, v, dd, u, m]) => ({ asOf: `${d}T23:59:59.999Z`, completeValue: v, knownSubtotal: v, eligible: true, twr: null, drawdown: { value: dd }, trackedHoldings: th('0', u, m) })) })
async function openDemo(page: Page, path = '/overview') {
  await page.addInitScript(() => { if (!sessionStorage.getItem('scevia-workspace')) sessionStorage.setItem('scevia-workspace', JSON.stringify('demo')) })
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
}

test('Overview: backend value and cash in the reporting currency, allocation weights and contract prices', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Portfolio overview')
  const hero = page.locator('.hero-card')
  await expect(hero.locator('.hero-fig')).toHaveText('$99.21USD') // the backend's converted value, not a fixture rate
  await expect(page.locator('.tiles')).toContainText('Hyperliquid $91')
  await page.locator('.tile', { hasText: 'Cash' }).getByRole('button', { name: 'By account' }).click()
  await expect(page.getByRole('dialog')).toContainText('$91.34') // converted account balance
  await page.keyboard.press('Escape')
  // Capital committed is the backend's fee-inclusive basis of open positions (allocation history at the cutoff).
  await expect(page.locator('.tile', { hasText: 'Capital committed' }).locator('.v')).toContainText('7.50')
  // Allocation: the backend's category weights at the cutoff, ranked.
  const alloc = page.locator('#allocation')
  await expect(alloc.locator('.al-btn, .al-row').first()).toContainText('Crypto')
  await expect(alloc.locator('.al-btn, .al-row').first()).toContainText('59%')
  const btc = page.locator('#holdings tr', { hasText: fx.BTC.title })
  await expect(btc).toContainText('0.31991') // contract precision, not rounded to 0.32
  await expect(btc).toContainText('40.7%')
  await expect(page.locator('#upcoming .tl-row').first()).toContainText('Yes on Hyperliquid, in 25 days')
  await expect(page.locator('main')).not.toContainText('Sample')
  // Assets come from scope discovery and every analysis uses the valuation's cutoff.
  expect(calls.some((c) => c.includes('/analytics/scope'))).toBe(true)
  expect(calls.filter((c) => c.includes('/analytics/exposure')).every((c) => c.includes('asOf=' + encodeURIComponent(fx.AS_OF)))).toBe(true)
})

test('Overview: closed positions are backend episodes, paged and filtered on the server; the drawer scopes transactions to the episode', async ({ page }) => {
  const ep = { id: 'b'.repeat(32), venue: 'hyperliquid', account: fx.ACCOUNT, asset: 'USDC', instrument: fx.BTC.instrument, status: 'closed', opening: 'recorded_entry',
    openedAt: '2026-12-01T10:00:00Z', closedAt: fx.AS_OF, lastActivityAt: fx.AS_OF, closing: 'exit', entries: 1, exits: 1, acquiredQuantity: '5', releasedQuantity: '5', quantity: '0',
    grossAcquisitionCost: '1', acquisitionFees: null, feeInclusiveAcquisitionCost: null, exitFees: null, fees: null, exitProceeds: '1.25', grossRealized: '0.25', netRealized: null,
    returnOnCost: null, grossReturnOnCost: '0.25', durationMs: '86400000', settlement: { status: 'not_held_to_settlement', resolvedAt: null, entitled: '0', paid: '0', pending: '0', paidAt: null },
    eligibility: 'fee_unavailable', history: 'declared_complete', amountEvidence: ['provider_reported'], title: fx.BTC.title, outcome: 'yes', market: null, event: null, category: 'Crypto', reporting: null }
  const events = [{ eventId: 'e1', type: 'buy', at: '2026-12-01T10:00:00Z', quantityDelta: '5', realized: null, price: '0.2', evidence: 'provider_reported' },
    { eventId: 'e2', type: 'sell', at: fx.AS_OF, quantityDelta: '-5', realized: '0.25', price: '0.25', evidence: 'provider_reported' }]
  const calls = await backend(page, (path, q) => {
    if (path.endsWith('/analytics/position-episodes')) return { body: { from: q.get('from'), asOf: q.get('asOf'), reportingCurrency: null,
      activity: { executions: [], distinctMarkets: 1, distinctEvents: 0 }, statistics: [], reporting: null, openEpisodes: 0, historyCoverage: { declaredComplete: 1, notDeclared: 0 },
      pagination: { offset: Number(q.get('offset') ?? 0), limit: 25, total: 1 }, items: [ep] } }
    if (path.endsWith('/accounting/position-detail')) return { body: { asOf: fx.AS_OF, mode: 'sample', episodes: [{ ...ep, events }], episode: ep.id,
      transactions: { total: 1, offset: 0, items: [{ key: 'record-1', inclusion: 'included',
        observation: { type: 'sell', timestamp: fx.AS_OF, asset: 'USDC', quantity: '5', price: '0.25', amount: '1.25', fee: null } }] } } }
    return undefined
  })
  await openDemo(page)
  await page.getByRole('tab', { name: 'Closed positions' }).click()
  const table = page.getByRole('table', { name: 'Closed positions' })
  await expect(table.locator('tbody tr')).toHaveCount(1)
  // A result that needs an unknown fee is excluded and says why, instead of showing a figure.
  await expect(table).toContainText('unknown fees')
  await page.getByRole('combobox', { name: 'Result' }).selectOption('Profitable')
  await expect.poll(() => calls.some((c) => c.includes('position-episodes?') && c.includes('result=profitable'))).toBe(true)
  await table.getByRole('button', { name: fx.BTC.title }).click()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toContainText('−5 contracts at 0.25')
  await drawer.getByRole('tab', { name: 'Transactions' }).click()
  const history = drawer.getByRole('table', { name: 'Position transactions' })
  await expect(history).toContainText('1.25 USDC')
  await expect(history.getByLabel('Fee not recorded')).toBeVisible()
  const call = calls.find((entry) => entry.includes('position-detail?') && entry.includes('limit=25'))
  const query = new URLSearchParams(call?.split('?')[1])
  expect(query.get('account')).toBe(fx.ACCOUNT)
  expect(query.get('instrumentId')).toBe(fx.BTC.instrument)
  expect(query.get('episode')).toBe(ep.id)
  expect(query.get('asOf')).toBe(fx.AS_OF)
})

test('Analytics: trading statistics and the daily realized calendar read the backend; an incomplete day has no figure', async ({ page }) => {
  const stats = { closed: 3, eligible: 2, excluded: [{ reason: 'fee_unavailable', count: 1 }], profitable: 1, losing: 1, breakeven: 0, winRate: '0.5', netRealized: '7',
    sumOfGains: '18', sumOfLosses: '11', averageGain: '18', averageLoss: '-11', largestGain: '18', largestLoss: '-11', profitFactor: '1.636363636', profitFactorReason: null, expectancy: '3.5',
    returnOnCost: { episodes: 2, value: '0.1', averageEpisodeReturn: '0.12' }, holding: { measured: 2, unmeasured: 0, meanMs: '86400000', medianMs: '86400000' },
    gross: { episodes: 2, realized: '9' }, fees: { episodes: 2, unknown: 0, total: '2' } }
  const asset = (a: string, status: string, net: string | null, rep: string | null) => ({ asset: a, status, netRealized: net, trading: net ?? '0', settlement: '0', other: '0',
    postings: status === 'executions_without_realization' ? 0 : 1, unknownPostings: 0, executions: 1, reporting: { netRealized: rep, missingReference: rep == null ? 1 : 0 } })
  const calls = await backend(page, (path, q) => {
    if (path.endsWith('/tracking/valuation')) {
      const report = fx.valuation(q.get('currency') ?? 'USD')
      return { body: { ...report, cash: report.cash.map((row) => ({ ...row, openingInventoryAt: '2026-12-04T10:40:00.000Z' })) } }
    }
    if (path.endsWith('/analytics/reporting-performance')) return { status: 503, body: { error: { code: 'unavailable' } } }
    if (path.endsWith('/analytics/position-episodes')) return { body: { from: q.get('from'), asOf: q.get('asOf'), reportingCurrency: 'USD',
      tradingRealized: { amount: '4', known: 1, missing: 0, net: null, unrealized: null, unrealizedChange: null,
        points: [{ at: q.get('from'), amount: '0' }, { at: q.get('asOf'), amount: '4' }] },
      activity: { reportingVolume: { total: '20', complete: true, sides: { buy: { amount: '10', complete: true }, sell: { amount: '10', complete: true } } }, executions: [{ asset: 'USDC', executions: 4, buys: 2, sells: 2, completeSetConversions: 0, excludedUnposted: 0, distinctInstruments: 2, activeDays: 3,
        firstExecutionAt: '2026-12-02T10:00:00Z', lastExecutionAt: '2026-12-04T10:00:00Z',
        volume: { total: '20', buy: '10', sell: '10', measuredExecutions: 4, unavailableExecutions: 0, completeness: 'complete', qualification: 'recorded' },
        amountEvidence: [{ evidence: 'provider_reported', executions: 4, volume: '20' }], fees: { knownExecutionFees: '0.2', executionsWithUnknownFee: 0, completeness: 'complete' },
        reporting: { total: '20', buy: '10', sell: '10', missingReference: 0, completeness: 'complete' } }], distinctMarkets: 2, distinctEvents: 1 },
      statistics: [{ asset: 'USDC', ...stats }], reporting: { currency: 'USD', missingReference: 0, completeness: 'complete', statistics: stats },
      openEpisodes: 1, historyCoverage: { declaredComplete: 1, notDeclared: 0 }, pagination: { offset: 0, limit: 25, total: 0 }, items: [] } }
    if (path.endsWith('/analytics/realized-calendar')) return { body: { month: q.get('month'), from: '2026-12-01T00:00:00.000Z', through: q.get('asOf'), firstActivityAt: '2026-12-02T10:00:00Z',
      historyCoverage: { declaredComplete: 1, total: 1 }, reporting: { currency: 'USD', missingReference: 1, netRealized: null, knownSubtotal: null, postings: 1, completeness: 'no_known_amounts' },
      totals: [{ asset: 'USDC', netRealized: '1', knownSubtotal: '1', postings: 1, completeness: 'complete', realizedDays: 1, unknownPostings: 0 }],
      days: [{ day: '2026-12-02', reporting: { netRealized: null, postings: 0, completeness: 'no_realization' }, assets: [asset('USDC', 'executions_without_realization', null, null)] },
        { day: '2026-12-05', reporting: { netRealized: '0', postings: 0, completeness: 'no_realization' }, assets: [asset('USDC', 'executions_without_realization', '0', '0')] },
        { day: '2026-12-06', reporting: { netRealized: null, postings: 1, completeness: 'no_known_amounts' }, assets: [asset('USDC', 'complete', '1', null)] }] } }
    // The day drill-down lists the actual postings: two partial exits (+0.4 and +0.6), never the position's total.
    if (path.endsWith('/analytics/realized-day')) return { body: { day: q.get('day'), summary: { day: q.get('day'), assets: [asset('USDC', 'complete', '1', null)] },
      pagination: { total: 2, offset: 0, limit: 25 }, items: ['0.4', '0.6'].map((realized, k) => ({ eventId: 'e' + k, kind: 'trading', type: 'sell', at: `2026-12-06T0${k + 1}:00:00.000Z`,
        venue: 'polymarket', account: 'a', asset: 'USDC', instrument: 'i1', quantityDelta: '-2', price: '0.7', fee: null, feeAsset: null, realized, resultKnown: true, reporting: null,
        episodes: [], market: 'm1', title: 'Partial exit market', outcome: 'yes' })) } }
    return undefined
  })
  await openDemo(page, '/analytics')
  const card = page.locator('#performance-report')
  await expect(card.locator('.hl-tile', { hasText: 'Realized P&L' })).toContainText('+$4.00')
  await expect(card.getByRole('tab', { name: 'Realized P&L' })).toHaveAttribute('aria-selected', 'true')
  await expect(card.getByLabel('Trading highlights')).toContainText('50%')
  await expect(page.locator('#closed-positions')).not.toHaveAttribute('open', '')
  expect(calls.some((call) => call.includes('view=items'))).toBe(false)
  await expect(page.locator('#performance')).toContainText('Closed positions')
  const details = page.locator('#trading-detail')
  await expect(details).not.toHaveAttribute('open', '')
  await page.getByRole('link', { name: 'Trading statistics', exact: true }).click()
  await expect(details).toHaveAttribute('open', '')
  await expect(details.getByRole('row', { name: /^Profit factor/ })).toContainText('1.64')
  await expect(details.getByRole('row', { name: /^Position win rate/ })).toContainText('50%')
  const statsTable = details.getByRole('table', { name: 'Trading activity and daily results' })
  await expect(statsTable.getByRole('row', { name: /^Buy volume/ })).toContainText('$10.00')
  await expect(statsTable.getByRole('row', { name: /^Sell volume/ })).toContainText('$10.00')
  await expect(statsTable).not.toContainText('·')
  expect(await card.evaluate((el) => Boolean(el.compareDocumentPosition(document.querySelector('#pnl-calendar')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
  const cal = page.locator('#pnl-calendar')
  // A day without a USD reference has no figure; a day before the Analytics period can't be opened.
  await expect(cal.getByRole('gridcell', { name: /^Dec 6, 2026: result in the day breakdown, incomplete/ })).toContainText('—')
  await expect(cal.getByRole('gridcell', { name: /^Dec 5, 2026:.*0\.00/ })).toContainText('$0.00')
  await expect(cal.getByRole('gridcell', { name: /^Dec 2, 2026: outside the period/ })).toBeDisabled()
  await expect(cal).not.toContainText('+1.00 USDC')
  await cal.getByRole('gridcell', { name: /^Dec 6, 2026/ }).click()
  await expect(cal).not.toContainText('+1.00 USDC')
  const postings = cal.getByRole('table', { name: /^Postings on Dec 6, 2026/ })
  await expect(postings.getByRole('row')).toHaveCount(3)
  await expect(postings.locator('tbody tr').first().locator('td').last()).toHaveText('—')
  await expect(postings.locator('tbody tr').last().locator('td').last()).toHaveText('—')
  // Statistics read the summary view once; the calendar is bounded by the same period.
  expect(calls.some((c) => c.includes('position-episodes?') && c.includes('view=summary'))).toBe(true)
  expect(calls.some((c) => c.includes('realized-calendar?') && c.includes('month=2026-12') && c.includes('from='))).toBe(true)
  expect(calls.some((c) => c.includes('realized-day?') && c.includes('day=2026-12-06'))).toBe(true)
})

test('reporting currency: backend FX per currency, no figure or zero P&L without a reference, recovery to USD, no workspace reload', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  const loads = () => calls.filter((c) => c === 'GET sample' || /tracking\/valuation$/.test(c)).length
  const before = loads()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('EUR')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('€94.37EUR')
  // The converted read is pinned to the USD read's instant so both describe the same evidence.
  expect(calls.some((c) => c.startsWith(`GET portfolios/${fx.PORTFOLIO}/tracking/valuation?currency=EUR`))).toBe(true)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Reporting currency').selectOption('GBP')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('—')
  await expect(page.locator('.hero-card')).toContainText('No qualified GBP reference for USDC, so the whole portfolio can’t be valued or its P&L measured in GBP')
  // One reporting currency: no native amounts are offered in place of the missing GBP value.
  await expect(page.locator('.hero-card')).not.toContainText('99.22 USDC')
  // Missing conversion is never a zero result (Issue #18): no P&L figure, no direction.
  for (const label of [/^Realized P&L/, /^Unrealized P&L/]) await expect(page.locator('.tile').filter({ has: page.locator('.l', { hasText: label }) }).locator('.v')).toHaveText('—')
  await expect(page.locator('.hero-card')).not.toContainText('£0.00')
  expect(loads()).toBe(before) // the workspace wasn't reloaded or re-initialized
  // Recovery: one action returns to a supported reporting currency.
  await page.locator('.hero-card').getByRole('button', { name: 'Report in USD' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
})

test('Analytics: the performance report reads the backend; unavailable TWR stays unavailable; unsupported sections are gone', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/analytics')
  const hl = page.locator('#highlights')
  await expect(hl.locator('.hl-tile', { hasText: 'Time-weighted return' }).locator('.v')).toHaveText('—')
  await expect(hl.locator('.hl-tile', { hasText: 'Maximum drawdown' }).locator('.v')).toHaveText('−1.28%')
  await expect(page.locator('#returns svg').first()).toBeVisible()
  // Sections the backend can't support aren't shown as placeholders.
  for (const id of ['#costs', '#windows', '#periodic', '#more']) await expect(page.locator(id)).toHaveCount(0)
})

test('Analytics: the attribution bridge comes from the same trading results as Analytics and Overview', async ({ page }) => {
  await backend(page, (path, query) => path.endsWith('/analytics/position-episodes') ? { body: {
    items: [], activity: { distinctMarkets: 0, distinctEvents: 0, executions: [] },
    tradingRealized: { amount: '0', known: 0, missing: 0, net: '-1.23', unrealized: '-1.23', unrealizedChange: '-1.23',
      attribution: { exits: '0', grossExits: '0', exitFees: '0', otherRealized: '0' }, points: [],
      netPoints: [{ at: query.get('from'), amount: '0' }, { at: query.get('asOf'), amount: '-1.23' }] },
  } } : undefined)
  await openDemo(page, '/analytics')
  const attr = page.locator('#attribution')
  await expect(attr).toContainText('Change in unrealized')
  await expect(page.locator('#highlights .hl-tile').first()).toContainText('−$1.23')
  await expect(attr.getByRole('group', { name: 'Net P&L bridge' }).or(attr.locator('.attr-bridge'))).toContainText('−$1.23')
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Overview' }).click()
  // Analytics has its own Net P&L tab: wait for Overview's hero before choosing its chart.
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  await page.getByRole('tab', { name: 'Net P&L' }).click()
  await expect(page.locator('.hero-fig')).toHaveText('−$1.23USD')
  await expect(page.getByRole('img', { name: 'Cumulative net P&L' })).toBeVisible()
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
    return undefined
  })
  await openDemo(page, '/analytics')
  const research = page.locator('#research')
  await expect(research.getByRole('tab')).toHaveText(['Trade results', 'Cohorts', 'Scatter', 'Matrix', 'Calibration'])
  await expect(research.getByRole('tab', { name: 'Trade results' })).toHaveAttribute('aria-selected', 'true')
  await research.getByRole('tab', { name: 'Cohorts' }).click()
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
  // Maker/Taker needs a fill role the venue reported. With no reported role in scope it isn't offered (no guessed split),
  // and the Liquidity role grouping is absent from Custom cohorts and the matrix.
  await research.getByRole('tab', { name: 'Cohorts' }).click()
  await expect(preset.getByRole('radio', { name: 'Maker/Taker' })).toHaveCount(0)
  await preset.getByRole('radio', { name: 'Custom' }).click()
  await expect(research.getByLabel('Group by').locator('option', { hasText: 'Liquidity role' })).toHaveCount(0)
  await preset.getByRole('radio', { name: 'Entry price' }).click()
  // Trade results: the fills themselves, paged on the server.
  await research.getByRole('tab', { name: 'Trade results' }).click()
  await expect(research.getByRole('table', { name: 'Exit fills' }).locator('tbody tr')).toHaveCount(25)
  await research.getByRole('button', { name: 'Next' }).click()
  await expect(research.getByRole('table', { name: 'Exit fills' }).locator('tbody tr')).toHaveCount(5)
  // Execution activity is read from the episode statistics card, not repeated in Trade research.
  await expect(research.getByRole('table', { name: 'Recorded executions' })).toHaveCount(0)
  expect(calls.some((c) => c.includes('trade-research?') && c.includes('offset=25'))).toBe(true)
  // Attribution: realized results grouped by the backend's trade research, in the reporting currency.
  const attr = page.locator('#attribution')
  await expect(attr.getByRole('table')).toContainText('+$5.40')
})

test('Analytics: one calendar drills from annual P&L to monthly returns and daily activity', async ({ page }) => {
  await backend(page, (path, q) => {
    if (path.endsWith('/analytics/reporting-performance')) {
      const report = reportingPerformance('USD')
      return { body: { ...report, history: report.history.map((point, index) => ({ ...point, asOf: index === 0 ? q.get('from') : index === 2 ? q.get('asOf') : point.asOf, twr: ['0', '0.005', '-0.0078'][index] })) } }
    }
    if (path.endsWith('/analytics/realized-periods')) {
      return { body: { items: [{ period: q.get('group') === 'year' ? '2026' : q.get('group') === 'week' ? '2026-11-30' : '2026-12', totals: [],
        reporting: { postings: 1, netRealized: '0', knownSubtotal: '0', completeness: 'complete' } }] } }
    }
    if (path.endsWith('/analytics/realized-calendar')) return { body: { days: [], totals: [] } }
  })
  await openDemo(page, '/analytics')
  const calendar = page.locator('#pnl-calendar')
  await expect(calendar.getByRole('radio', { name: 'Daily' })).toBeChecked()
  await calendar.getByRole('radio', { name: 'Weekly' }).click()
  const weekly = calendar.getByRole('list', { name: 'Weekly realized P&L' }).getByRole('listitem')
  await expect(weekly).toContainText('Nov 30–Dec 6')
  await weekly.click()
  await expect(calendar.getByRole('grid', { name: /December 2026/ })).toBeVisible()
  await calendar.getByRole('radio', { name: 'Annually' }).click()
  const annual = calendar.getByRole('list', { name: 'Annual realized P&L' }).getByRole('listitem')
  await expect(annual).toContainText('0.00 USD')
  await annual.click()
  await expect(calendar.getByRole('radio', { name: 'Monthly' })).toBeChecked()
  await calendar.getByRole('radio', { name: 'Return' }).click()
  const december = calendar.getByRole('list', { name: 'Monthly returns' }).getByRole('listitem')
  await expect(december).toContainText('−0.78%')
  await page.setViewportSize({ width: 390, height: 900 })
  await december.click()
  await expect(calendar.getByRole('radio', { name: 'Daily' })).toBeChecked()
  await expect(calendar.getByRole('grid', { name: /December 2026/ })).toBeVisible()
  await page.goto('/analytics#monthly')
  await expect(calendar.getByRole('radio', { name: 'Monthly' })).toBeChecked()
})

test('Analytics: older history loads only through the annual calendar and drills to its year', async ({ page }) => {
  const calls = await backend(page, (path, q) => {
    if (path.endsWith('/tracking/valuation')) {
      const valuation = fx.valuation(q.get('currency') ?? 'USD')
      return { body: { ...valuation, cash: valuation.cash.map((row) => ({ ...row, openingInventoryAt: '2024-01-01T00:00:00Z' })) } }
    }
    if (path.endsWith('/analytics/realized-periods')) {
      const year = q.get('group') === 'year'
      return { body: { items: (year ? ['2024', '2025', '2026'] : ['2025-03']).map((period) => ({ period, totals: [],
        reporting: { postings: 1, netRealized: '2', knownSubtotal: '2', completeness: 'complete' } })) } }
    }
  })
  await openDemo(page, '/analytics')
  await page.getByRole('radio', { name: 'All', exact: true }).click()
  // Valuation reports now cover the whole history (segmented up to ten years), so All starts at the first record.
  await expect(page.getByText('History from Jan 1, 2024', { exact: false })).toBeVisible()
  const calendar = page.locator('#pnl-calendar')
  await expect(calendar.getByRole('radio', { name: 'Daily' })).toBeChecked()
  expect(calls.some((call) => call.includes('/analytics/realized-periods'))).toBe(false)
  await calendar.getByRole('radio', { name: 'Annually' }).click()
  await calendar.getByRole('listitem').filter({ hasText: '2025' }).click()
  await expect(calendar.getByRole('radio', { name: 'Monthly' })).toBeChecked()
  await expect(calendar.getByRole('listitem', { name: /Mar 2025/ })).toBeVisible()
  expect(calls.some((call) => call.includes('/analytics/realized-periods') && call.includes('group=year') && call.includes('2023-12-31T23%3A59%3A59.999Z'))).toBe(true)
  expect(calls.some((call) => call.includes('/analytics/realized-periods') && call.includes('group=month') && call.includes('2025-12-31'))).toBe(true)
})

test('Analytics: an earlier valuation cannot stand in for missing period-end P&L', async ({ page }) => {
  await backend(page, (path) => {
    if (!path.endsWith('/analytics/reporting-performance')) return
    const report = reportingPerformance('USD')
    report.history[2].trackedHoldings.netUnrealized.unavailablePositions = 1
    return { body: report }
  })
  await openDemo(page, '/analytics')
  const summary = page.locator('#highlights')
  await expect(summary).toContainText('Realized P&L')
  await expect(summary.locator('.hl-tile', { hasText: 'Net P&L' }).locator('.v')).toHaveText('—')
  await expect(page.locator('#returns').getByRole('tab', { name: 'Net P&L' })).toBeVisible()
  await expect(page.getByText(/Over this period you made/)).toHaveCount(0)
})

test('Risk: backend event concentration on committed capital and market value; verified settlement only', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/risk')
  // Tiles use the backend's event concentration on the fee-inclusive basis.
  await expect(page.locator('.tile', { hasText: 'Capital committed' }).locator('.v')).toContainText('7.50')
  await expect(page.locator('.tile', { hasText: 'Largest single event' }).locator('.v')).toHaveText('66.7%')
  const conc = page.locator('#conc')
  await conc.getByRole('radiogroup', { name: 'Basis' }).getByRole('radio', { name: 'Market value' }).click()
  await expect(conc.locator('.conc-stats')).toContainText('Effective events1.9')
  await expect(conc).toContainText('59.3%')
  // No verified payout rule covers these markets: no payout is modelled or guessed.
  await expect(page.locator('#settlement-area')).toContainText('Portfolio settlement needs outcome rules')
  await expect(page.locator('#settlement')).toHaveCount(0)
  await expect(page.locator('#payoffs')).toHaveCount(0)
  await expect(page.locator('.rail a[href="#settlement"]')).toHaveCount(0)
  await expect(page.locator('#ladder')).toContainText('7.50')
  // Liquidity appears only where the backend observed order books: indicative top-of-book coverage, never proceeds.
  await expect(page.locator('#liquidity')).toContainText('Covered at top bid')
})

test('Risk: reviewed payouts remain visible without a cost basis or current valuation', async ({ page }) => {
  const positions = [fx.BTC, fx.HYPE].map(({ instrument, market }) => ({
    instrument, market, venue: 'hyperliquid', account: fx.ACCOUNT, asset: 'USDC', supported: true,
  }))
  await backend(page, (path, q) => {
    if (path.endsWith('/analytics/allocation-history') && q.get('dimension') === 'byPosition') {
      return { body: { items: [], total: 0, offset: 0, limit: 1 } }
    }
    if (path.endsWith('/analytics/settlement')) {
      const outcome = (payout: string) => ({ contributions: positions.map((position) => ({ ...position, payout })) })
      return { body: { currency: 'USD', asOf: fx.AS_OF, positions,
        result: { status: 'exact', worst: outcome('0'), best: outcome('10'), feasibleCountExact: '2' } } }
    }
  })
  await openDemo(page, '/risk')
  const settlement = page.locator('#settlement')
  await expect(settlement.getByRole('img', { name: /Feasible settlement value of holdings: worst / })).toBeVisible()
  await expect(settlement).toContainText('Gross payout')
  await expect(settlement.getByRole('columnheader', { name: 'Outcome' })).toBeVisible()
  await expect(settlement).not.toContainText(/Today|Settlement P&L|Change from current value/)
})

test('Overlap: compares backend weighted exposure and offers correlation without standalone relation tabs', async ({ page }) => {
  const btcEvent = { event: { id: fx.BTC.event, providerCode: 'hyperliquid', name: fx.BTC.title }, identity: { kind: 'canonical', nativeId: 'btc' }, navigation: { kind: 'venue', url: 'https://app.hyperliquid.xyz/' }, markets: [],
    relationships: [{ eventAId: fx.BTC.event, eventBId: fx.HYPE.event, relationshipClass: 'mutually_exclusive', review: 'confirmed' }] }
  // Held events' details are read together (one batch); only the BTC event is readable.
  const calls = await backend(page, (path, q, method) => path.endsWith('/analytics/exposure') ? { body: {
    ...fx.exposure, exposure: { ...fx.exposure.exposure, instruments: fx.exposure.exposure.instruments.map((row) =>
      row.instrument === fx.BTC.instrument ? { ...row, lifecycle: 'closed' } : row) },
  } } : path === `market-events/${fx.BTC.event}` ? { body: btcEvent }
    : path === 'market-events/details' ? { body: { items: (q.get('ids') ?? '').split(',').map((id) => (id === fx.BTC.event ? { id, status: 'available', detail: btcEvent } : { id, status: 'not_found' })) } }
    : (method === 'POST' && path.endsWith('/analytics/overlap')
    ? { body: { asOf: '2026-12-01T00:00:00Z', asset: 'USDC', dimension: 'byEvent', basis: 'selected_tracked_open_positions_native_marked_value_excluding_cash', ratio: '0.42', methodology: 'sum_minimum_weights_on_selected_marked_positions', coverage: 'comparable_known_subset',
      left: { markedDenominator: '10', unmarkedHoldings: 1, unmappedHoldings: 0, unmappedKnownValue: '0', unmatchedMappedWeight: '0.58' }, right: { markedDenominator: '20', unmarkedHoldings: 0, unmappedHoldings: 1, unmappedKnownValue: '2', unmatchedMappedWeight: '0.48' },
      rows: [{ id: 'e1', leftWeight: '0.42', rightWeight: '0.5', sharedWeight: '0.42' }] } } : undefined))
  await openDemo(page, '/risk')
  const card = page.locator('#overlap')
  await expect(card.getByRole('tablist', { name: 'Overlap views' }).getByRole('tab')).toHaveText(['Within portfolio', 'Compare portfolios', 'Correlation'])
  // Classification follows the backend's subject and exact position keys, even when the titles differ.
  await card.getByRole('radiogroup', { name: 'Overlap level' }).getByRole('radio', { name: 'Underlying' }).click()
  await expect(card).toContainText('NBA')
  expect(calls.some((c) => c.includes('dimension=byUnderlyingSubject'))).toBe(true)
  await card.getByRole('tab', { name: 'Compare portfolios' }).click()
  await expect(card.locator('.ov-big').first()).toHaveText('42.0%')
  await expect(card).toContainText('Known subset')
  expect(calls.some((c) => c.startsWith('POST ') && c.includes('/analytics/overlap'))).toBe(true)
  await card.getByRole('tab', { name: 'Correlation' }).click()
  // The fixture's markets aren't catalog UUIDs, so no canonical instrument is known: nothing is compared or estimated.
  await expect(card).toContainText('nothing is carried forward or interpolated')
  await expect(card).toContainText('Choose at least two instruments')
})

test('Risk: the resolution calendar uses each holding’s scheduled date, labelled as a schedule', async ({ page }) => {
  await backend(page)
  await openDemo(page, '/risk')
  const cal = page.locator('#calendar')
  await expect(cal.getByRole('list', { name: 'Next resolutions' })).toContainText('Dec 31')
  await expect(cal.getByRole('list', { name: 'Capital committed by resolution window' })).toContainText('Within 30 days')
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
  await expect(page.locator('#allocation')).toContainText('Couldn’t load allocation. Scevia couldn’t calculate this just now. Try again')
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
  await expect(page.locator('.ws-state-card')).toContainText('received a response it couldn’t read')
})

test('refresh: a failed refresh keeps the previous backend result, labelled as not refreshed', async ({ page }) => {
  await backend(page, (path) => (path === 'demo/refresh' ? { status: 503, body: { error: { code: 'provider_unavailable' } } } : undefined))
  await openDemo(page)
  await expect(page.locator('.hero-fig')).toHaveText('$99.21USD')
  await page.getByRole('button', { name: /^Data status/ }).click()
  await page.getByRole('menuitem', { name: 'Refresh now' }).click()
  await expect(page.locator('.live-notes')).toContainText('The last refresh failed. These are the previous results')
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
  await expect(history.getByRole('button', { name: 'Add transaction' })).toHaveCount(0) // the Sample's records are curated: not offered
  await history.getByRole('button', { name: /View all transactions/ }).click()
  await expect(page).toHaveURL(/\/portfolio\/transactions/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transactions')
  await expect(page.locator('main')).toContainText('These are simulated trades on real markets, kept apart from your actual portfolios')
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
  await page.getByRole('button', { name: 'Rename Main wallet' }).click()
  await page.getByRole('dialog', { name: 'Rename account' }).getByLabel('Account name').fill('Cold wallet')
  await page.getByRole('dialog', { name: 'Rename account' }).getByRole('button', { name: 'Save name' }).click()
  const cold = page.locator('.acct-card', { hasText: 'Cold wallet' })
  await expect(cold).toContainText('Tracking')
  await cold.getByRole('button', { name: 'Pause' }).click()
  await expect(cold).toContainText('Paused')
  await expect(cold.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(page.locator('.acct-card', { hasText: 'Manual Kalshi' })).toContainText('Not tracked')
  await expect(page.locator('.acct-card', { hasText: 'Manual Kalshi' }).getByRole('button', { name: /Pause|Resume/ })).toHaveCount(0)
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
  await expect(dlg.getByLabel('Preview')).toContainText('10 → 35')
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

const TOKEN = 'f'.repeat(64)
const result = (ending: string, change: string | null, status = 'calculated') => ({ status, asset: 'USDC', mode: 'actual', baselineAsOf: fx.AS_OF, availability: { funding: 'available', fees: 'unavailable', underfunded: status === 'underfunded' },
  bridge: { startingValue: '99.221185', addedCapital: '0', withdrawnCapital: '0', executionEffect: '-0.1', fees: null, remarkEffect: '0', endingValue: ending, normalizedChange: change },
  funding: [{ bucket: 'b1', actualOrScratchStartingCash: '91.35431', purchases: '0', grossSales: '3.0', fees: null, endingCash: '94.35431', shortfall: '0' }],
  operations: [], positions: [{ bucket: 'b1', instrument: fx.BTC.instrument, initialQuantity: '10', quantity: '0', mark: '0.31991', value: '0', basis: null, unrealized: null }],
  settlement: { verified: { coverage: 'complete_selected_scope', cashInclusive: { worst: '94.35', best: '101.35' }, result: { status: 'exact' } }, conditional: {} }, additionalCapitalRequired: '0', knownAdditionalCapitalRequired: '0' })
const bundle = (ending: string) => ({
  previewDigest: TOKEN,
  components: [result(ending, '-0.003')],
  reporting: { currency: 'USD', startingValue: '99.221185', endingValue: ending, investmentGain: '-0.321185', fees: null, references: { USDC: { rate: '1' } } },
})
const LAB_BASELINE = { methodology: 'weighted-average-scenario-v1', mode: 'actual', asset: 'USDC', asOf: fx.AS_OF, baselineToken: TOKEN,
  buckets: [{ id: 'b1', venue: 'hyperliquid', account: 'acct', cash: '91.35431', pending: '0', inventoryComplete: true }],
  holdings: [{ bucket: 'b1', instrument: fx.BTC.instrument, quantity: '10', quantityKnown: true, basis: '2.8793', mark: '0.31991' }], instruments: [{ id: fx.BTC.instrument, mark: '0.31991', outcome: 'YES' }], revisions: {} }
/** The Lab with one held position, an empty saved list, and an evaluation answered by `evaluate` (async allowed). */
async function labDraft(page: Page, evaluate: (route: Route, n: number) => Promise<void>, extra: Handler = () => undefined) {
  await backend(page, (path, q, method) => {
    if (path.endsWith('/scenarios/baseline')) return { body: LAB_BASELINE }
    if (path.endsWith('/denomination-scenarios')) return { body: { items: [] } }
    if (path.endsWith('/scenarios')) return { body: { items: [] } }
    return extra(path, q, method)
  })
  let n = 0
  await page.route('**/scenarios/evaluate-denominations', (route) => evaluate(route, n++))
  await openDemo(page, '/scenario-lab')
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  await page.getByRole('dialog').getByRole('checkbox', { name: /^Select / }).first().check()
  await page.getByRole('button', { name: 'Add 1 position' }).click()
}
const answer = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const target = (page: Page) => page.getByLabel(/^Target shares of /)

test('Scenario Lab: an older response never replaces the latest draft’s result, and a stale result is labelled as updating', async ({ page }) => {
  const slow: (() => void)[] = []
  await labDraft(page, async (route) => {
    const ops = (route.request().postDataJSON() as { components: { input: { operations: { amount?: string; kind: string }[] } }[] }).components[0].input.operations
    const op = ops[0]
    if (!op) return answer(route, bundle('99.221185'))
    // The first edit (target 5) answers last; the latest edit (target 0, an exit) answers first.
    if (op.kind !== 'exit') { await new Promise<void>((r) => slow.push(r)); return answer(route, bundle('77.7')) }
    return answer(route, bundle('98.9'))
  })
  await target(page).fill('5')
  await expect.poll(() => slow.length).toBe(1)
  await target(page).fill('0')
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  slow.forEach((r) => r()); await page.waitForTimeout(300)
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  await expect(page.getByText(/77\.70/)).toHaveCount(0)
  // Editing again shows the previous figures labelled as updating until the new answer arrives.
  await page.route('**/scenarios/evaluate-denominations', async (route) => { await new Promise((r) => setTimeout(r, 1500)); return answer(route, bundle('97.5')) })
  await target(page).fill('2')
  await expect(page.getByRole('status').filter({ hasText: 'Updating for your latest changes' })).toBeVisible()
  await expect(page.getByText(/97\.50/).first()).toBeVisible({ timeout: 6000 })
  await expect(page.getByRole('status').filter({ hasText: 'Updating for your latest changes' })).toHaveCount(0)
})

test('Scenario Lab: a failed evaluation is shown with a retry and recovers; an expired baseline asks to freeze again', async ({ page }) => {
  let fail = true
  await labDraft(page, async (route) => {
    const ops = (route.request().postDataJSON() as { components: { input: { operations: unknown[] } }[] }).components[0].input.operations
    if (!ops.length) return answer(route, bundle('99.221185'))
    if (fail) return answer(route, { error: { code: 'service_unavailable', message: 'Temporarily unavailable.' } }, 503)
    return answer(route, bundle('98.9'))
  })
  await target(page).fill('0')
  await expect(page.getByText('Not calculated.').first()).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Try again' }).first().click()
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  await page.route('**/scenarios/evaluate-denominations', (route) => answer(route, { error: { code: 'baseline_preview_expired', message: 'Expired.' } }, 409))
  await target(page).fill('3')
  await expect(page.getByRole('button', { name: 'Freeze it again' })).toBeVisible()
})

test('Scenario Lab: a background portfolio refresh keeps the scenario’s frozen start and offers an explicit refresh', async ({ page }) => {
  let captures = 0
  page.on('request', (r) => { if (r.url().endsWith('/scenarios/baseline')) captures++ })
  await labDraft(page, (route) => answer(route, bundle('98.9')))
  await target(page).fill('0')
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  const before = captures
  await page.getByRole('button', { name: /^Data status/ }).click()
  await page.getByRole('menuitem', { name: 'Refresh now' }).click()
  await expect(page.getByText('Newer portfolio data is available.')).toBeVisible()
  expect(captures).toBe(before)
  await expect(target(page)).toHaveValue('0')
  await page.getByRole('button', { name: 'Refresh the start' }).click()
  await expect.poll(() => captures).toBe(before + 1)
  await expect(target(page)).toHaveValue('0')
})

test('Scenario Lab in the public read-only demo: computations work, persistence actions are hidden', async ({ page }) => {
  await labDraft(page, (route) => answer(route, bundle('98.9')), (path) => (path === 'product-capabilities' ? { body: { readOnlyDemo: true } } : undefined))
  await target(page).fill('0')
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0)
})

test('Scenario Lab: a frozen backend baseline, an explicit change with an unknown fee, a backend result, save and compare', async ({ page }) => {
  const evaluations: unknown[] = []
  let saved = [{ id: '11111111-2222-4333-8444-555555555555', name: 'Trim HYPE', revision: 1, updatedAt: '2026-12-06T12:00:00Z' }]
  await backend(page, (path, _q, method) => {
    if (path.endsWith('/scenarios/baseline')) return { body: { methodology: 'weighted-average-scenario-v1', mode: 'actual', asset: 'USDC', asOf: fx.AS_OF, baselineToken: TOKEN,
      buckets: [{ id: 'b1', venue: 'hyperliquid', account: 'acct', cash: '91.35431', pending: '0', inventoryComplete: true }],
      holdings: [{ bucket: 'b1', instrument: fx.BTC.instrument, quantity: '10', quantityKnown: true, basis: '2.8793', mark: '0.31991' }], instruments: [{ id: fx.BTC.instrument, mark: '0.31991', outcome: 'YES' }], revisions: {} } }
    if (path.endsWith('/scenarios/evaluate-denominations')) return { body: bundle('98.9') }
    if (path.endsWith('/denomination-scenarios/compare')) return { body: { compatibleAssets: true, sameReportingAssumptions: true, items: saved.map((s, i) => ({ ...s, result: bundle(i ? '98.9' : '100.1') })) } }
    if (path.endsWith('/denomination-scenarios') && method === 'POST') { const s = { id: '99999999-2222-4333-8444-555555555555', name: 'Exit BTC', revision: 1, updatedAt: '2026-12-07T12:00:00Z' }; saved = [...saved, s]; return { status: 201, body: s } }
    if (path.endsWith('/denomination-scenarios')) return { body: { items: saved } }
    const one = saved.find((s) => path.endsWith(`/denomination-scenarios/${s.id}`))
    if (one && method === 'GET') return { body: { ...one, frozen: { components: [] }, result: bundle(one.name === 'Trim HYPE' ? '100.1' : '98.9') } }
    if (path.endsWith('/scenarios')) return { body: { items: [] } }
    return undefined
  })
  page.on('request', (r) => { if (r.url().endsWith('/scenarios/evaluate-denominations')) evaluations.push(r.postDataJSON()) })
  await openDemo(page, '/scenario-lab')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Scenario Lab')
  // The home may preview the unchanged baseline. No adjustment is applied until Build.
  await expect(page.locator('.start-card')).toHaveCount(3)
  expect(evaluations).not.toContainEqual(expect.objectContaining({ components: expect.arrayContaining([
    expect.objectContaining({ input: expect.objectContaining({ operations: expect.arrayContaining([expect.anything()]) }) }),
  ]) }))
  await page.getByRole('button', { name: 'Modify current portfolio' }).click()
  await expect(page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab')).toHaveText(['Build', 'Analyze', 'Compare'])
  await page.getByRole('button', { name: 'Add markets…' }).first().click()
  await page.getByRole('dialog').getByRole('checkbox', { name: /^Select / }).first().check()
  await page.getByRole('button', { name: 'Add 1 position' }).click()
  await page.getByLabel(/^Target shares of /).fill('0')
  await page.getByRole('button', { name: 'Analyze this scenario' }).click()
  await expect(page.getByText(/98\.90/).first()).toBeVisible()
  await expect.poll(() => evaluations).toEqual(expect.arrayContaining([expect.objectContaining({
    components: expect.arrayContaining([expect.objectContaining({
      baselineToken: TOKEN, input: expect.objectContaining({ operations: expect.arrayContaining([expect.objectContaining({ price: '0.31991' })]) }),
    })]),
  })]))
  await page.getByRole('button', { name: 'Edit draft name' }).click()
  await page.getByLabel('Scenario name').fill('Exit BTC')
  await page.getByLabel('Scenario name').press('Enter')
  await page.getByRole('button', { name: 'Save scenario' }).click()
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: 'Compare' }).click()
  // Compare compares; managing saved scenarios (rename, delete…) lives on the Lab's home, not in a second list here.
  await expect(page.locator('#saved')).toHaveCount(0)
  // The Lab's Compare view: the scenario being edited (saved as Exit BTC) next to the other saved scenario and the start.
  const pick = page.getByRole('region', { name: 'Scenarios to compare' })
  await expect(pick.getByLabel('Include Exit BTC in the comparison')).toBeChecked()
  await expect(pick.getByLabel('Include Trim HYPE in the comparison')).toBeChecked()
  await expect(pick.getByText(/^Start, /).first()).toBeVisible()
  await expect(page.getByLabel('Value at reference marks, absolute')).toContainText(/Trim HYPE\s*100 USD/)
  await expect(page.getByRole('heading', { name: 'Capital deployment' })).toBeVisible()
  // Composition stays available when a category is missing: those positions keep their own group.
  await expect(page.getByRole('heading', { name: 'Composition' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Category composition by scenario' })).toBeVisible()
  await page.getByRole('radio', { name: 'Platform' }).check()
  await expect(page.getByRole('group', { name: 'Platform composition by scenario' })).toBeVisible()
  await page.getByRole('radio', { name: 'Category' }).check()
  await expect(page.getByRole('heading', { name: /Detailed comparison/ })).toBeVisible()
  await page.getByRole('radio', { name: '% of own start' }).check()
  await expect(page.getByLabel('Value at reference marks, % of own start')).toContainText('−0.3%')
})

test('Historical Replay has its own page, entered from the Lab’s home; nothing is evaluated until built', async ({ page }) => {
  const calls = await backend(page)
  await openDemo(page, '/scenario-lab')
  await page.getByRole('button', { name: 'Start Historical Replay' }).click()
  await expect(page).toHaveURL(/\/scenario-lab\/replay/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Historical Replay')
  await expect(page.locator('#replay')).toContainText('Virtual funding')
  expect(calls.some((c) => c.includes('/replays/evaluate'))).toBe(false)
})

test('Scenario Lab without any portfolio: the native research example opens, analyzes and compares its evaluated variants', async ({ page }) => {
  const COLL = '77777777-2222-4333-8444-555555555555'
  const A = fx.BTC.instrument, B = fx.HYPE.instrument
  const example = { id: 'cross-venue-research', version: 'test', name: 'Cross-venue research example', referenceDate: '2026-12-09T16:00:00.000Z', complete: true,
    capital: { hyperliquid: '300' },
    markets: [{ key: 'a', provider: 'hyperliquid', nativeMarket: '1', instrument: A, asset: 'USDC', category: 'Crypto' }, { key: 'b', provider: 'hyperliquid', nativeMarket: '2', instrument: B, asset: 'USDC', category: 'Sports' }],
    variants: [{ id: 'balanced', name: 'Balanced', description: '', amounts: { a: '100', b: '100' } }, { id: 'tilt', name: 'Crypto tilt with a deliberately long research variant name', description: '', amounts: { a: '200', b: '0' } }] }
  const baselines: { mode?: string; asOf?: string }[] = []
  let failVariants = true
  // One evaluation per request: each purchase buys at the frozen mark and is held at that mark.
  const evaluation = (ops: { instrument: string; amount?: string }[]) => {
    const spent = ops.reduce((s, o) => s + Number(o.amount ?? 0), 0)
    const positions = ops.map((o) => ({ bucket: 'v-hyperliquid', instrument: o.instrument, initialQuantity: '0', initialValue: '0', initialBasis: '0', quantity: String(Number(o.amount) / 0.5), mark: '0.5', value: o.amount, basis: o.amount, unrealized: '0', resolvesAt: '2027-01-01T00:00:00.000Z' }))
    return { previewDigest: TOKEN, components: [{ status: 'calculated', asset: 'USDC', mode: 'scratch', baselineAsOf: example.referenceDate, availability: { funding: 'available', fees: 'available', underfunded: false },
      bridge: { startingValue: '300', addedCapital: '0', withdrawnCapital: '0', executionEffect: '0', fees: '0', remarkEffect: '0', endingValue: '300', normalizedChange: '0' },
      funding: [{ bucket: 'v-hyperliquid', actualOrScratchStartingCash: '300', startingCash: '300', purchases: String(spent), grossSales: '0', fees: '0', endingCash: String(300 - spent), shortfall: '0' }],
      operations: ops.map((o) => ({ instrument: o.instrument, delta: String(Number(o.amount) / 0.5), feeStatus: 'excluded', feeAmount: '0', realized: '0' })), positions,
      settlement: { verified: { coverage: 'complete_selected_scope', cashInclusive: { worst: String(300 - spent), best: String(300 + spent) }, result: { status: 'exact' } }, conditional: {} },
      additionalCapitalRequired: '0', knownAdditionalCapitalRequired: '0' }],
      jointSettlement: { before: { status: 'exact', reason: null, worst: '300', best: '300', payoutWorst: '0', payoutBest: '0', cash: '300' },
        verified: { status: 'exact', reason: null, worst: String(300 - spent), best: String(300 + spent * 400), payoutWorst: '0', payoutBest: String(spent * 401), cash: String(300 - spent) } },
      reporting: { currency: 'USD', startingValue: '300', endingValue: '300', investmentGain: '0', fees: '0', references: { USDC: { rate: '1' } } } }
  }
  await backend(page, (path, _q, method) => {
    if (path === 'sample' || path === 'demo') return { body: { status: 'unavailable', reason: 'not_provisioned' } }
    if (path === 'scenario-examples/research') return { body: example }
    if (path === 'simulations') return { body: { collection: { id: COLL } } }
    if (path.endsWith('/scenarios/baseline') && method === 'POST') return { body: { methodology: 'weighted-average-scenario-v1', mode: 'scratch', asset: 'USDC', asOf: example.referenceDate, baselineToken: TOKEN,
      buckets: [{ id: 'v-hyperliquid', venue: 'hyperliquid', account: 'virtual-v-hyperliquid', cash: '300', pending: '0', inventoryComplete: true }], holdings: [],
      instruments: [{ id: A, mark: '0.5', outcome: 'YES' }, { id: B, mark: '0.5', outcome: 'YES' }], revisions: {} } }
    if (path.endsWith('/denomination-scenarios') || path.endsWith('/scenarios')) return { body: { items: [] } }
    return undefined
  })
  page.on('request', (r) => { if (r.url().endsWith('/scenarios/baseline')) baselines.push(r.postDataJSON()) })
  await page.route('**/scenarios/evaluate-denominations', async (route) => {
    const ops = (route.request().postDataJSON() as { components: { input: { operations: { instrument: string; amount?: string }[] } }[] }).components[0].input.operations
    // The Compare variants fail once, then succeed on retry.
    if (failVariants && ops.length === 1) return answer(route, { error: { code: 'service_unavailable', message: 'Temporarily unavailable.' } }, 503)
    return answer(route, evaluation(ops))
  })
  await openDemo(page, '/scenario-lab')
  // The native Lab, not the development fixture: research and scratch starts only, no portfolio-based start.
  await expect(page.getByRole('button', { name: 'Modify current portfolio' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Open research example' }).click()
  // Frozen at the example's archived reference date, never silently at present prices.
  await expect.poll(() => baselines.map((b) => b.asOf)).toContain(example.referenceDate)
  expect(baselines.every((b) => b.mode === 'scratch' && b.asOf === example.referenceDate)).toBe(true)
  await page.getByRole('button', { name: 'Analyze this scenario' }).click()
  await expect(page.getByRole('heading', { name: 'Portfolio impact' })).toBeVisible()
  await page.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: 'Compare' }).click()
  // A failed variant evaluation is named with a retry and never shown as an empty comparison.
  await expect(page.getByText('The research variants couldn’t be calculated.')).toBeVisible()
  failVariants = false
  await page.getByRole('button', { name: 'Try again' }).click()
  const pick = page.getByRole('region', { name: 'Scenarios to compare' })
  await expect(pick.getByLabel('Include Crypto tilt with a deliberately long research variant name in the comparison')).toBeChecked()
  await expect(page.getByRole('heading', { name: 'Capital deployment' })).toBeVisible()
  // Settlement range labels: names, worst and best values never overlap at desktop, narrow desktop and phone widths.
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const chart = page.locator('#c-range svg')
    await expect(chart).toBeVisible()
    const overlaps = await chart.evaluate((svg) => svg.querySelectorAll('g[opacity]').length && [...svg.querySelectorAll('g[opacity]')].flatMap((g) => {
      const name = g.querySelector('text.name') as SVGTextElement, clip = name.getAttribute('clip-path')
      const nameBox = name.getBoundingClientRect()
      const right = clip ? Math.min(nameBox.right, svg.querySelector(clip.slice(4, -1) + ' rect')!.getBoundingClientRect().right) : nameBox.right
      const labels = [...g.querySelectorAll('text.lbl')].map((t) => t.getBoundingClientRect())
      const sameLine = (b: DOMRect) => b.bottom > nameBox.top + 1 && b.top < nameBox.bottom - 1
      return [...labels.filter((b) => sameLine(b) && b.left < right - 1), ...labels.filter((b, i) => labels.some((c, j) => j > i && b.left < c.right && c.left < b.right && b.top < c.bottom && c.top < b.bottom))]
        .map((b) => `${Math.round(b.left)}<${Math.round(right)}`)
    }))
    expect(overlaps, `width ${width}`).toEqual([])
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  // No placeholder states anywhere on the page, including the shell (no portfolio means no data status to report).
  await expect(page.getByRole('button', { name: /^Data status/ })).toHaveCount(0)
  await expect(page.getByText(/Unavailable|Unclassified|Unknown/)).toHaveCount(0)
})

test('Analytics: benchmarks are requested only once selected, compared on the report’s dates, and an asset without history is offered a later start', async ({ page }) => {
  const twr = ['0', '0.005', '-0.0078']
  const withReturn = () => { const r = reportingPerformance('USD'); return { ...r, twr: '-0.0078', twrUnavailableReason: null, history: r.history.map((p, i) => ({ ...p, twr: twr[i], index: String(1 + Number(twr[i])) })) } }
  const point = (asOf: string, value: string | null, price: string | null) => ({ asOf, value, price, observedAt: price ? asOf.slice(0, 11) + '23:00:00.000Z' : null })
  const days = ['2026-12-04', '2026-12-05', '2026-12-06'].map((d) => `${d}T23:59:59.999Z`)
  const calls = await backend(page, (path, q) => {
    if (path === 'product-capabilities') return { body: { readOnlyDemo: false, benchmarks: { provider: 'coingecko', enabled: true, maxAssets: 4 } } }
    if (path.endsWith('/analytics/reporting-performance')) return { body: withReturn() }
    if (path === 'benchmarks/search') return { body: { items: q.get('q') ? [{ id: 'bitcoin', name: 'Bitcoin', symbol: 'BTC', marketCapRank: 1 }, { id: 'late-coin', name: 'Late Coin', symbol: 'BTC', marketCapRank: null }, { id: 'flaky', name: 'Flaky', symbol: 'FLK', marketCapRank: null }] : [{ id: 'bitcoin', name: 'Bitcoin', symbol: 'BTC', marketCapRank: 1 }] } }
    if (path.endsWith('/analytics/benchmark-comparison')) {
      const ids = q.get('ids')!.split(',')
      return { body: { currency: 'USD', assets: ids.map((id) => (id === 'flaky' ? { id, listed: null, error: 'benchmark_upstream_unavailable', retryable: true } : { id, name: id === 'bitcoin' ? 'Bitcoin' : 'Late Coin', symbol: 'BTC', marketCapRank: null, tokenized: [], listed: true })),
        comparison: { status: 'compared', start: days[0], end: days[2], schedule: days, volatilityConvention: { minimumIntervals: 30 },
          portfolio: { return: '-0.0078', maximumDrawdown: '-0.0128', volatility: null, points: days.map((t, i) => ({ asOf: t, value: twr[i] })) },
          benchmarks: ids.map((id) => (id === 'bitcoin'
            ? { id, status: 'compared', firstObservation: days[0], return: '-0.1', excessReturn: '0.0922', maximumDrawdown: '-0.12', volatility: null, points: days.map((t, i) => point(t, ['0', '0.02', '-0.1'][i]!, ['100', '102', '90'][i]!)) }
            : id === 'flaky' ? null
              : { id, status: 'missing_opening', firstObservation: '2026-12-04T22:00:00.000Z', suggestedFrom: '2026-12-05', suggestedThrough: null, return: null, excessReturn: null, maximumDrawdown: null, volatility: null, observed: 2, scheduled: 3, points: days.map((t) => point(t, null, null)) })).filter(Boolean) } } }
    }
    return undefined
  })
  await openDemo(page, '/analytics')
  await expect(page.getByRole('button', { name: 'Compare with an asset' })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Return', exact: true }).click()
  const open = page.getByRole('button', { name: 'Compare with an asset' })
  await expect(open).toBeVisible()
  expect(calls.some((c) => c.includes('benchmark'))).toBe(false)
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Compare with an asset' })
  await expect(dialog.getByText('Largest by market capitalization')).toBeVisible()
  await dialog.getByRole('searchbox', { name: 'Search assets' }).fill('btc')
  // Two assets share a symbol; each shows its CoinGecko id.
  await expect(dialog.getByRole('listitem', { name: /CoinGecko ID late-coin/ })).toBeVisible()
  await dialog.getByRole('listitem', { name: 'Bitcoin, BTC, CoinGecko ID bitcoin' }).click()
  await expect(page.getByRole('tab', { name: 'Return' })).toHaveAttribute('aria-selected', 'true')
  const table = page.getByRole('table', { name: /Portfolio and benchmarks/ })
  await expect(table.getByRole('row', { name: /Bitcoin \(BTC\)/ })).toContainText('−10.00%')
  await expect(table.getByRole('row', { name: /Bitcoin \(BTC\)/ })).toContainText('+9.22 pp')
  await expect(table.getByRole('row', { name: /^Portfolio/ })).toContainText('−0.78%')
  await page.getByRole('button', { name: 'Add benchmark' }).click()
  await dialog.getByRole('searchbox', { name: 'Search assets' }).fill('late')
  await dialog.getByRole('listitem', { name: /CoinGecko ID late-coin/ }).click()
  await expect(page.getByText(/has no price at the start of this period; its first price in the period is Dec 4, 2026, 22:00 UTC/)).toBeVisible()
  await expect(table.getByRole('row', { name: /Late Coin/ })).toHaveCount(0)
  // The recovery offers a candidate period from the backend's hint; it is checked again, not guaranteed.
  await expect(page.getByRole('button', { name: /^Try Dec 5 – / })).toBeVisible()
  await expect(page.getByText(/Every selected asset is checked again for it/)).toBeVisible()
  await page.getByRole('button', { name: 'Remove Late Coin (BTC) benchmark' }).click()
  await expect(page.getByText(/has no price at the start/)).toHaveCount(0)
  // One asset's provider failure leaves the others compared and offers a retry.
  await page.getByRole('button', { name: 'Add benchmark' }).click()
  await dialog.getByRole('searchbox', { name: 'Search assets' }).fill('flaky')
  await dialog.getByRole('listitem', { name: /CoinGecko ID flaky/ }).click()
  await expect(page.getByText(/couldn’t be loaded from CoinGecko/)).toBeVisible()
  await expect(table.getByRole('row', { name: /Bitcoin \(BTC\)/ })).toContainText('−10.00%')
  const before = calls.filter((c) => c.includes('benchmark-comparison')).length
  await page.locator('.bm-note').getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => calls.filter((c) => c.includes('benchmark-comparison')).length).toBeGreaterThan(before)
  await page.getByRole('button', { name: 'Remove Flaky (FLK) benchmark' }).click()
  expect(calls.filter((c) => c.includes('benchmark-comparison')).every((c) => /currency=USD/.test(c))).toBe(true)
  // The selection is kept for this portfolio in the browser session.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Remove Bitcoin (BTC) benchmark' })).toBeVisible()
  await expect(table.getByRole('row', { name: /Bitcoin \(BTC\)/ })).toContainText('−10.00%')
})

test('Analytics: without the benchmark capability there is no benchmark control, and a stored selection requests nothing', async ({ page }) => {
  // A selection kept from earlier in the session must not trigger a comparison while the capability is off.
  await page.addInitScript(() => {
    for (let i = 0; i < sessionStorage.length; i++) if (sessionStorage.key(i)?.startsWith('scevia-benchmarks:')) return
    const seed = JSON.stringify([{ id: 'bitcoin', slot: 0, name: 'Bitcoin', symbol: 'BTC' }])
    const orig = Storage.prototype.getItem
    Storage.prototype.getItem = function (k: string) { return k.startsWith('scevia-benchmarks:') ? orig.call(this, k) ?? seed : orig.call(this, k) }
  })
  const calls = await backend(page)
  await openDemo(page, '/analytics')
  await expect(page.locator('#returns svg').first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Compare with an asset|Add benchmark/ })).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(calls.filter((c) => c.includes('benchmark'))).toEqual([])
})
