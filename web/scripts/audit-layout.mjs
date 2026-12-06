/* Layout audit: full-page screenshots of every module at several widths, plus geometry measurements of wasted space.
   For each card it reports the empty space below its content (stretching), and for each grid row the space left
   under shorter cards (row-level). Usage: node scripts/audit-layout.mjs <baseURL> <outDir> [widths] */
import { chromium } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

const [base = 'http://localhost:5173', out = 'layout-audit', ws = '1920,1440,1280,1024,768,375'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const widths = ws.split(',').map(Number)
const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
const fresh = async (p, path) => { await p.goto(base + path); await p.evaluate(() => sessionStorage.clear()); await p.goto(base + path); await p.locator('main h1').first().waitFor() }

async function buildReplay(p) {
  await fresh(p, '/scenario-lab/replay?new=1')
  await p.locator('#rp-setup').getByLabel('Start', { exact: true }).fill('2026-03-01')
  await p.getByRole('button', { name: 'Add markets…' }).first().click()
  const dlg = p.getByRole('dialog', { name: 'Add markets' })
  await dlg.getByRole('button', { name: 'Select Incumbent wins Springfield mayoral election YES' }).click()
  await dlg.getByRole('button', { name: 'Select Fed cuts rates at Jan 2027 FOMC YES' }).click()
  await dlg.getByRole('button', { name: 'Add 2 positions' }).click()
  await p.getByLabel('Starting capital, Polymarket USDC').fill('1000')
  await p.getByLabel('Starting capital, Kalshi USD').fill('300')
  const mayor = p.getByRole('group', { name: /^Position \d: Incumbent wins/ })
  await mayor.getByLabel('Entry price').fill('0.6'); await mayor.getByLabel('Amount').fill('300')
  const fed = p.getByRole('group', { name: /^Position 2: Fed cuts rates/ })
  await fed.getByLabel('Entry date').fill('2026-06-01'); await fed.getByLabel('Entry price').fill('0.5'); await fed.getByLabel('Amount').fill('200')
}

const PAGES = [
  ['overview', (p) => fresh(p, '/overview')],
  ['analytics', (p) => fresh(p, '/analytics')],
  ['risk', (p) => fresh(p, '/risk')],
  ['lab-home', (p) => fresh(p, '/scenario-lab')],
  ['lab-build', async (p) => { await fresh(p, '/scenario-lab'); await p.locator('.home-ex').getByRole('button').first().click(); await p.waitForTimeout(300) }],
  ['lab-analyze', async (p) => { await fresh(p, '/scenario-lab'); await p.locator('.home-ex').getByRole('button').first().click(); await p.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Analyze/ }).click(); await p.locator('#a-portfolio').waitFor() }],
  ['lab-compare', async (p) => {
    await fresh(p, '/scenario-lab'); await p.locator('.home-ex').getByRole('button').first().click()
    await p.getByRole('button', { name: 'Save scenario' }).click(); await p.getByRole('button', { name: 'Duplicate' }).click(); await p.waitForTimeout(200)
    await p.getByRole('tablist', { name: 'Scenario views' }).getByRole('tab', { name: /^Compare/ }).click(); await p.waitForTimeout(300)
  }],
  ['replay-build', buildReplay],
  ['replay-analyze', async (p) => { await buildReplay(p); await p.getByRole('button', { name: 'Analyze replay' }).click(); await p.waitForTimeout(300) }],
  ['replay-compare', async (p) => { await buildReplay(p); await p.getByRole('button', { name: 'Analyze replay' }).click(); await p.getByRole('button', { name: 'Duplicate' }).click(); await p.getByRole('tablist', { name: 'Replay views' }).getByRole('tab', { name: /^Compare/ }).click(); await p.waitForTimeout(300) }],
  ['portfolio-accounts', (p) => fresh(p, '/portfolio/accounts')],
  ['portfolio-coverage', (p) => fresh(p, '/portfolio/coverage')],
]

const measure = (p) => p.evaluate(() => {
  const name = (el) => el.id || el.querySelector('h2,h3,h4,.card-h h3,.ttl')?.textContent?.trim().slice(0, 40) || el.className.toString().slice(0, 40)
  const contentBottom = (el) => { let b = el.getBoundingClientRect().top; for (const c of el.children) { const r = c.getBoundingClientRect(); if (r.height && getComputedStyle(c).position !== 'absolute') b = Math.max(b, r.bottom) } return b }
  const stretched = [], rows = []
  for (const card of document.querySelectorAll('main .card, main .start-card')) { if (card.parentElement?.classList.contains('joined')) continue
    const r = card.getBoundingClientRect(); if (!r.height) continue
    const empty = r.bottom - contentBottom(card)
    if (empty > 64) stretched.push({ card: name(card), height: Math.round(r.height), empty: Math.round(empty) })
  }
  for (const g of document.querySelectorAll('main .grid, main .split, main .joined, main .report-split, main [class*="g-"]')) {
    const kids = [...g.children].filter((c) => c.getBoundingClientRect().height)
    const tops = new Map()
    for (const k of kids) { const r = k.getBoundingClientRect(), t = Math.round(r.top); tops.set(t, [...(tops.get(t) ?? []), { k, h: r.height, w: r.width }]) }
    for (const row of tops.values()) {
      if (row.length < 2) continue
      const max = Math.max(...row.map((x) => contentBottom(x.k) - x.k.getBoundingClientRect().top))
      // Ragged bottoms: side-by-side cards whose bottom edges differ.
      const bottoms = row.map((x) => x.k.getBoundingClientRect().bottom), spread = Math.max(...bottoms) - Math.min(...bottoms)
      if (spread > 2 && row.every((x) => x.k.matches('.card, .start-card'))) rows.push({ grid: g.className.toString().slice(0, 30), card: 'ragged ' + row.map((x) => name(x.k)).join(' | '), unused: Math.round(spread), width: 0 })
      for (const x of row) { const own = contentBottom(x.k) - x.k.getBoundingClientRect().top; if (max - own > 120) rows.push({ grid: g.className.toString().slice(0, 30), card: name(x.k), unused: Math.round(max - own), width: Math.round(x.w) }) }
    }
  }
  return { page: document.documentElement.scrollHeight, overflowX: document.documentElement.scrollWidth > innerWidth + 1, stretched, rows }
})

const report = {}
for (const w of widths) {
  const p = await browser.newPage({ viewport: { width: w, height: 900 } })
  for (const [id, go] of PAGES) {
    try {
      await go(p); await p.waitForTimeout(350)
      report[`${id}@${w}`] = await measure(p)
      await p.screenshot({ path: `${out}/${id}-${w}.jpg`, type: 'jpeg', quality: 60, fullPage: true })
    } catch (e) { report[`${id}@${w}`] = { error: String(e).slice(0, 160) } }
  }
  await p.close()
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1))
await browser.close()
console.log('done')
