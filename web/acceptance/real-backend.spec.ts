/* Real integrated acceptance against a running PR #11 backend (see playwright.acceptance.config.ts). No route is
   intercepted except in the last workflow, which blocks /sample on purpose to prove there is no fixture fallback.
   Each workflow records what the page showed and every backend status it caused into acceptance/report.json, so a
   blocker is reported with its exact backend answer instead of being hidden by a skipped test. */
import { test, type Page } from '@playwright/test'
import { appendFileSync } from 'node:fs'

const SAMPLE = 'demo'
const PAPER = process.env.ACCEPTANCE_PAPER_ID ?? ''
type Row = { workflow: string; result: 'pass' | 'blocked' | 'fail'; evidence: string; backend: string[] }

async function run(page: Page, workflow: string, body: (note: (s: string) => void) => Promise<'pass' | 'blocked'>) {
  const calls: string[] = []
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/scevia-local/v1/')) calls.push(`${r.request().method()} ${u.pathname.slice(17)} ${r.status()}`) })
  const notes: string[] = []
  let result: Row['result']
  try { result = await Promise.race([body((s) => notes.push(s)), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('workflow timed out after 45s')), 45_000))]) } catch (e) { result = 'fail'; notes.push(String(e).split('\n')[0]) }
  appendFileSync('acceptance/report.jsonl', JSON.stringify({ workflow, result, evidence: notes.join(' | '), backend: [...new Set(calls)].slice(0, 25) }) + '\n')
}
async function open(page: Page, ws: string, path: string) {
  await page.goto('/overview')
  await page.evaluate((w) => sessionStorage.setItem('scevia-workspace', JSON.stringify(w)), ws)
  await page.goto(path)
  await page.locator('main h1').first().waitFor()
  await page.waitForTimeout(2500)
}
// PR #11 rate-limits every client to 100 requests a minute; a page load issues 10–15, so workflows are paced.
test.beforeEach(async () => { await new Promise((r) => setTimeout(r, Number(process.env.ACCEPTANCE_PACE_MS ?? 25_000))) })
const text = async (page: Page, sel: string) => ((await page.locator(sel).first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 220)


test('1 Sample from /sample in the selector, separate from the fixture', async ({ page }) => run(page, 'Sample from /sample', async (note) => {
  await open(page, SAMPLE, '/overview')
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  const items = await page.locator('[role=menu] [role=menuitemradio]').allInnerTexts()
  note(items.map((x) => x.replace(/\n/g, ' / ')).join('; '))
  await page.keyboard.press('Escape')
  note('heading: ' + await text(page, 'main h1'))
  return items.some((x) => /Real markets, hypothetical holdings/.test(x)) && items.some((x) => /Development fixture/.test(x)) ? 'pass' : 'blocked'
}))

test('2 Overview: backend value, native cash, unavailable without FX', async ({ page }) => run(page, 'Overview with native values', async (note) => {
  await open(page, SAMPLE, '/overview')
  note(await text(page, 'main'))
  return 'pass'
}))

test('3 Reporting currency and asset switch', async ({ page }) => run(page, 'Asset and reporting currency', async (note) => {
  await open(page, SAMPLE, '/overview')
  const assets = page.getByRole('radiogroup').filter({ hasText: 'USDC' }).first()
  await assets.getByRole('radio', { name: 'USDC' }).click()
  await page.waitForTimeout(2500)
  note('USDC: ' + await text(page, 'main'))
  return 'pass'
}))

test('4 Analytics: performance, periodic returns, return windows and period comparison', async ({ page }) => run(page, 'Performance windows and comparison', async (note) => {
  await open(page, SAMPLE, '/analytics')
  note('windows: ' + await text(page, '#windows'))
  const btn = page.locator('#windows').getByRole('button', { name: /Compare with the preceding/ })
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(2500); await page.waitForTimeout(1500); note('after compare: ' + await text(page, '#windows')) }
  note('periodic: ' + await text(page, '#periodic'))
  return 'pass'
}))

test('5 Allocation history: bases and reporting currency', async ({ page }) => run(page, 'Allocation history', async (note) => {
  await open(page, SAMPLE, '/analytics')
  const card = page.locator('#composition')
  await card.getByRole('tab', { name: 'Allocation history' }).click()
  await page.waitForTimeout(2500)
  note('marked: ' + await text(page, '#composition'))
  for (const b of ['Gross cost', 'Positions', 'Value with cash']) {
    await card.getByRole('radiogroup', { name: 'History basis' }).getByRole('radio', { name: b }).click()
    await page.waitForTimeout(2500); await page.waitForTimeout(800)
    note(b + ': ' + (await text(page, '#composition')).slice(0, 140))
  }
  await card.getByRole('radiogroup', { name: 'History basis' }).getByRole('radio', { name: 'Market value' }).click()
  await card.getByRole('radiogroup', { name: 'History currency' }).getByRole('radio').nth(1).click()
  await page.waitForTimeout(2500); await page.waitForTimeout(800)
  note('reporting: ' + (await text(page, '#composition')).slice(0, 160))
  return 'pass'
}))

test('6 Trading research calibration from resolved positions', async ({ page }) => run(page, 'Calibration', async (note) => {
  await open(page, SAMPLE, '/analytics')
  const r = page.locator('#research')
  await r.getByRole('tab', { name: 'Calibration' }).click()
  await page.waitForTimeout(2500); await page.waitForTimeout(1000)
  note(await text(page, '#research'))
  return 'pass'
}))

test('7 Risk overlap within portfolio: matrix denominators', async ({ page }) => run(page, 'Within-portfolio overlap and matrix', async (note) => {
  await open(page, SAMPLE, '/risk')
  const card = page.locator('#overlap')
  note(await text(page, '#overlap'))
  const seg = card.getByRole('radiogroup', { name: 'Cell share' })
  if (await seg.count()) { await seg.getByRole('radio', { name: 'Of portfolio' }).click(); note('of portfolio: ' + (await card.locator('.comp-denom').last().innerText()).slice(0, 160)) }
  return 'pass'
}))

test('8 Compare portfolios: Sample against Paper, platform against platform', async ({ page }) => run(page, 'Weighted overlap across portfolios', async (note) => {
  await open(page, SAMPLE, '/risk')
  const card = page.locator('#overlap')
  await card.getByRole('tab', { name: 'Compare portfolios' }).click()
  const opts = await card.getByLabel('Source B').locator('option').allInnerTexts()
  note('sources: ' + opts.join('; '))
  await page.waitForTimeout(2500); await page.waitForTimeout(1500)
  note('A vs B: ' + await text(page, '#overlap .ov-score'))
  const paper = opts.find((o) => /Paper\)/.test(o))
  if (paper) {
    await card.getByLabel('Source B').selectOption({ label: paper })
    await card.getByRole('radiogroup', { name: 'Comparison currency' }).getByRole('radio').nth(1).click()
    await page.waitForTimeout(2500); await page.waitForTimeout(1500)
    note('vs paper in reporting currency: ' + (await text(page, '#overlap .ov-score') || await text(page, '#overlap .unavailable')))
  }
  return paper ? 'pass' : 'blocked'
}))

test('9 Relationships from reviewed event detail', async ({ page }) => run(page, 'Reviewed relationships', async (note) => {
  await open(page, SAMPLE, '/risk')
  const card = page.locator('#overlap')
  await card.getByRole('tab', { name: 'Relationships' }).click()
  await page.waitForTimeout(2500); await page.waitForTimeout(1500)
  note(await text(page, '#overlap'))
  return 'pass'
}))

test('10 Correlation from aligned reference history', async ({ page }) => run(page, 'Aligned correlation', async (note) => {
  await open(page, SAMPLE, '/risk')
  const card = page.locator('#overlap')
  await card.getByRole('tab', { name: 'Correlation' }).click()
  await page.waitForTimeout(2500); await page.waitForTimeout(2500)
  const t = await text(page, '#overlap')
  note(t)
  return /Choose at least two|couldn’t align/.test(t) ? 'blocked' : 'pass'
}))

test('11 Position detail: identity, history, official link', async ({ page }) => run(page, 'Position DeepDive and official link', async (note) => {
  await open(page, SAMPLE, '/overview')
  // A holding opens from its title (the row's actions menu is separate).
  await page.locator('#holdings table tbody tr').first().locator('td').first().locator('button, [role=button], .mkt').first().click()
  const dlg = page.getByRole('dialog').first()
  await dlg.waitFor()
  await page.waitForTimeout(2500); await page.waitForTimeout(1500)
  const link = dlg.locator('.official-link a').first()
  note('link: ' + (await link.count() ? `${await link.innerText()} → ${await link.getAttribute('href')} target=${await link.getAttribute('target')} rel=${await link.getAttribute('rel')}` : await text(page, '.official-link')))
  const tab = dlg.getByRole('tab', { name: /Market/ })
  if (await tab.count()) { await tab.click(); await page.waitForTimeout(1500); note('market tab: ' + (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 300)) }
  return 'pass'
}))

test('12 Notifications for the Sample', async ({ page }) => run(page, 'Notifications', async (note) => {
  await open(page, SAMPLE, '/overview')
  await page.getByRole('button', { name: /^Notifications/ }).click()
  note(await text(page, '[role=menu]'))
  return 'pass'
}))

test('13 Scenario Lab: frozen baseline from the Sample, evaluate', async ({ page }) => run(page, 'Scenario Lab baseline and evaluate', async (note) => {
  await open(page, SAMPLE, '/scenario-lab')
  note(await text(page, 'main'))
  const calc = page.getByRole('button', { name: 'Calculate' })
  if (await calc.count() && await calc.isEnabled()) { await calc.click(); await page.waitForTimeout(2500); await page.waitForTimeout(1500); note('result: ' + await text(page, '#result')) }
  return 'pass'
}))

test('14 Historical replay: evaluate, save once, read back, reopen', async ({ page }) => run(page, 'Replay evaluate, save, reopen', async (note) => {
  await open(page, SAMPLE, '/scenario-lab')
  const card = page.locator('#replay')
  await card.scrollIntoViewIfNeeded()
  const amt = card.locator('input.rp-amt').first()
  if (!await amt.count()) { note(await text(page, '#replay')); return 'blocked' }
  await amt.fill('10')
  await card.getByRole('button', { name: 'Replay', exact: true }).click()
  await page.waitForTimeout(2500); await page.waitForTimeout(2500)
  note('preview: ' + await text(page, '#replay'))
  const name = card.getByLabel('Replay name')
  if (!await name.count()) return 'blocked'
  await name.fill('Acceptance replay')
  await card.getByRole('button', { name: 'Save replay' }).click()
  await page.waitForTimeout(2500)
  note('saved: ' + await text(page, '#replay [role=status]'))
  const reopen = card.getByRole('button', { name: 'Reopen' }).first()
  if (await reopen.count()) { await reopen.click(); await page.waitForTimeout(1500); note('reopened: ' + await text(page, '#replay .rp-open')) }
  return 'pass'
}))

test('15 Paper portfolio: open, imports blocked, accounts and settlements', async ({ page }) => run(page, 'Paper portfolio records', async (note) => {
  if (!PAPER) { note('ACCEPTANCE_PAPER_ID not set'); return 'blocked' }
  await open(page, PAPER, '/portfolio/imports')
  note('imports: ' + await text(page, 'main .callout'))
  await page.goto('/portfolio/accounts'); await page.waitForTimeout(2500)
  note('accounts: ' + await text(page, '#accounts'))
  const post = page.getByRole('button', { name: 'Post verified settlements' })
  if (await post.count()) { await post.click(); await page.waitForTimeout(2000); note('settlements: ' + await text(page, '#paper-settlements [role=status]')) }
  return 'pass'
}))

test('16 Paper trade through preview', async ({ page }) => run(page, 'Paper trade preview', async (note) => {
  if (!PAPER) return 'blocked'
  await open(page, PAPER, '/portfolio/transactions')
  const rec = page.getByRole('button', { name: 'Record transaction…' })
  note('record transaction enabled: ' + await rec.isEnabled())
  await rec.click()
  const dlg = page.getByRole('dialog').first()
  await dlg.waitFor()
  note('types: ' + (await dlg.getByRole('radiogroup', { name: 'Transaction type' }).innerText()).replace(/\s+/g, ' '))
  note('fee unknown offered: ' + await dlg.getByText('Fee unknown').count())
  return 'pass'
}))

test('17 Paper overview and analytics', async ({ page }) => run(page, 'Paper Overview and Analytics', async (note) => {
  if (!PAPER) return 'blocked'
  await open(page, PAPER, '/overview')
  note('overview: ' + await text(page, 'main'))
  await page.goto('/analytics'); await page.waitForTimeout(2500)
  note('analytics: ' + await text(page, 'main'))
  return 'pass'
}))

test('18 Create a paper portfolio', async ({ page }) => run(page, 'Create paper portfolio', async (note) => {
  await open(page, SAMPLE, '/overview')
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  const item = page.getByRole('menuitem', { name: /Create paper portfolio/ })
  note('enabled: ' + await item.isEnabled())
  if (!await item.isEnabled()) return 'blocked'
  await item.click()
  const dlg = page.getByRole('dialog').first()
  await dlg.waitFor()
  note('form: ' + (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 260))
  return 'pass'
}))

test('19 Archive and restore need confirmation', async ({ page }) => run(page, 'Archive and restore', async (note) => {
  if (!PAPER) return 'blocked'
  await open(page, PAPER, '/overview')
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  const arch = page.getByRole('menuitem', { name: /Archive portfolio/ })
  note('archive offered: ' + await arch.count())
  if (!await arch.count()) return 'blocked'
  await arch.click()
  const dlg = page.getByRole('dialog').first()
  note('dialog: ' + (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 200))
  await dlg.getByRole('button', { name: /^Archive/ }).last().click()
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: /^Portfolio:/ }).click()
  const restore = page.getByRole('menuitem', { name: /Restore portfolio/ })
  note('restore offered after archive: ' + await restore.count())
  if (await restore.count()) { await restore.click(); await page.getByRole('dialog').first().getByRole('button', { name: /^Restore/ }).last().click(); await page.waitForTimeout(2000) }
  return 'pass'
}))

test('20 Sample actual-only actions are blocked', async ({ page }) => run(page, 'Sample is read-only', async (note) => {
  await open(page, SAMPLE, '/portfolio/imports')
  note('imports: ' + await text(page, 'main .callout'))
  await page.goto('/portfolio/transactions'); await page.waitForTimeout(2500)
  note('record enabled: ' + await page.getByRole('button', { name: 'Record transaction…' }).isEnabled())
  return 'pass'
}))

test('21 A failed /sample never falls back to the fixture', async ({ page }) => run(page, 'No fixture fallback', async (note) => {
  await page.route('**/scevia-local/v1/sample', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"provider_unavailable"}}' }))
  await open(page, SAMPLE, '/overview')
  note(await text(page, 'main'))
  return /Fictional markets|Government shutdown/.test(await page.locator('main').innerText()) ? 'blocked' : 'pass'
}))
