/* Research workflow screenshots: poor period, drawdown, cohort, concentrated exposure, settlement path, hypothetical
   change, historical comparison, and the market reference and underlying context at four widths. Usage: node scripts/review-research.mjs <baseURL> <outDir> */
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const [base = 'http://localhost:5173', out = 'review-shots'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
const shot = async (p, name, full = false) => { await p.waitForTimeout(400); await p.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 72, fullPage: full }) }
const fresh = async (p, path) => { await p.goto(base + path); await p.evaluate(() => sessionStorage.clear()); await p.goto(base + path); await p.locator('main h1').first().waitFor() }
async function at(w, h, fn) { const p = await browser.newPage({ viewport: { width: w, height: h } }); try { await fn(p) } finally { await p.close() } }

for (const [w, h] of [[1440, 900], [1024, 768], [768, 1024], [375, 812]]) await at(w, h, async (p) => {
  await fresh(p, '/analytics'); await p.locator('#performance-report').waitFor(); await shot(p, `research-analytics-full-${w}`, true)
  await fresh(p, '/risk'); await p.locator('#calendar').waitFor(); await shot(p, `research-risk-full-${w}`, true)
  // Market reference and underlying context (integration-test fixtures, development workspaces only).
  await p.goto(base + '/overview'); await p.evaluate(() => { sessionStorage.clear(); sessionStorage.setItem('scevia-dev-workspaces', '1') }); await p.goto(base + '/overview')
  await p.getByRole('button', { name: /^Portfolio:/ }).click(); await p.getByRole('menuitemradio', { name: /Development fixture E/ }).click()
  await p.locator('#holdings tbody tr', { hasText: 'average global surface' }).click(); await p.getByRole('region', { name: 'Market reference' }).waitFor(); await shot(p, `reference-detail-${w}`)
  await p.getByRole('region', { name: 'Underlying asset context' }).scrollIntoViewIfNeeded(); await shot(p, `underlying-detail-${w}`)
})
await at(1440, 900, async (p) => {
  // 1. A period of poor performance: drag across the dip, then see attribution for that range.
  await fresh(p, '/analytics')
  const chart = p.locator('#performance-report').getByRole('img', { name: /^Cumulative net P&L/ })
  const b = await chart.boundingBox()
  await p.mouse.move(b.x + b.width * 0.55, b.y + b.height / 2); await p.mouse.down(); await p.mouse.move(b.x + b.width * 0.85, b.y + b.height / 2, { steps: 8 }); await p.mouse.up()
  await p.locator('#performance-report').scrollIntoViewIfNeeded(); await shot(p, 'wf-1-range-selected')
  await p.locator('#attribution').scrollIntoViewIfNeeded(); await shot(p, 'wf-1-range-attribution')
  // 2. A significant drawdown: pick the deepest episode.
  await fresh(p, '/analytics'); await p.locator('#drawdowns tbody tr').first().click(); await p.locator('#performance-report').scrollIntoViewIfNeeded(); await shot(p, 'wf-2-drawdown-episode')
  // 3. A trading cohort: two-way matrix, then the cell's trades.
  await fresh(p, '/analytics'); await p.locator('#patterns').getByRole('tab', { name: 'Cohort matrix' }).click(); await p.locator('#patterns').scrollIntoViewIfNeeded(); await shot(p, 'wf-3-cohort-matrix')
  await p.locator('#patterns .mx-btn').first().click(); await shot(p, 'wf-3-cohort-trades'); await p.keyboard.press('Escape')
  await p.locator('#patterns').getByRole('tab', { name: 'Trade scatter' }).click(); await shot(p, 'wf-3-trade-scatter')
  // 4. A concentrated exposure.
  await fresh(p, '/risk'); await p.locator('#exposure').scrollIntoViewIfNeeded(); await shot(p, 'wf-4-exposure')
  // 5. An unfavorable settlement path.
  await p.locator('#settlement').scrollIntoViewIfNeeded(); await shot(p, 'wf-5-settlement-path')
  await p.locator('#ladder').scrollIntoViewIfNeeded(); await shot(p, 'wf-5-ladder-relationships')
  // 6. A hypothetical change: an example scenario's impact report.
  await fresh(p, '/scenario-lab'); await p.locator('.home-ex').getByRole('button').first().click()
  await p.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Analyze/ }).click(); await p.locator('#a-portfolio').waitFor(); await shot(p, 'wf-6-scenario-impact', true)
  // 7. Historical comparison.
  await fresh(p, '/scenario-lab/replay?new=1'); await p.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Analyze/ }).click().catch(() => {}); await shot(p, 'wf-7-replay-analyze', true)
  await p.getByRole('button', { name: 'Duplicate' }).click().catch(() => {})
  await p.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Compare/ }).click().catch(() => {}); await shot(p, 'wf-7-replay-compare')
})
await browser.close()
console.log('done')
