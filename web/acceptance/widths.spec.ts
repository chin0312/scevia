/* Visual review at the six required widths against the running backend. Each page is opened once (client-side
   navigation) and resized in place, so the review stays far under the backend's rate limit without waiting.
   Per page and width: a full-page screenshot into acceptance/screens (not committed) and layout checks — no page
   overflow, no control outside its card, side-by-side cards share top and bottom edges, open overlays inside the
   viewport. Targeted states (§11): donut and compact donut, treemap, allocation history, weighted overlap,
   correlation, research drawer, official link in the position drawer, Data status menu, portfolio
   selector, Scenario Lab, Replay, mobile overlays. Findings go to acceptance/widths.jsonl; any finding fails. */
import { test, expect, type Page } from '@playwright/test'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'

const WIDTHS = [1920, 1440, 1280, 1024, 768, 390]
mkdirSync('acceptance/screens', { recursive: true })
test.describe.configure({ mode: 'serial' })

async function layoutIssues(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = []
    const over = document.documentElement.scrollWidth - window.innerWidth
    if (over > 1) out.push(`page overflows by ${over}px`)
    const cards = [...document.querySelectorAll<HTMLElement>('main .card')].filter((c) => c.offsetParent)
    for (const c of cards) {
      const r = c.getBoundingClientRect()
      for (const el of c.querySelectorAll<HTMLElement>('.seg, .tabs, select, .btn')) {
        const e = el.getBoundingClientRect()
        if (e.width > 0 && !el.closest('.dt-wrap, .scroll-x') && (e.left < r.left - 1 || e.right > r.right + 1)) out.push(`control outside card #${c.id}: ${el.getAttribute('aria-label') ?? el.innerText.slice(0, 30)}`)
      }
    }
    // Cards laid out side by side in one grid row share their top and bottom edges.
    for (const g of document.querySelectorAll<HTMLElement>('main .grid')) {
      const kids = [...g.children].filter((k): k is HTMLElement => k instanceof HTMLElement && k.classList.contains('card') && !!k.offsetParent)
      const rows = new Map<number, DOMRect[]>()
      for (const k of kids) { const b = k.getBoundingClientRect(); const key = Math.round(b.top); rows.set(key, [...(rows.get(key) ?? []), b]) }
      for (const [top, bs] of rows) if (bs.length > 1 && Math.max(...bs.map((b) => b.bottom)) - Math.min(...bs.map((b) => b.bottom)) > 2) out.push(`ragged card row at y=${top} in .${g.className.split(' ').join('.')}`)
    }
    for (const o of document.querySelectorAll<HTMLElement>('[role=menu], [role=dialog], [role=listbox]')) {
      const b = o.getBoundingClientRect()
      if (b.width && (b.left < -1 || b.right > window.innerWidth + 1)) out.push(`overlay outside viewport: ${o.getAttribute('aria-label') ?? o.getAttribute('role')}`)
    }
    return out
  })
}

const findings: { width: number; view: string; issues: string[] }[] = []
async function look(page: Page, view: string, w: number, target?: string) {
  const overlay = /menu|drawer|status/.test(view) // open overlays are photographed in the viewport they cover
  await page.waitForLoadState('networkidle').catch(() => undefined)
  const issues = await layoutIssues(page)
  findings.push({ width: w, view, issues })
  appendFileSync('acceptance/widths.jsonl', JSON.stringify({ width: w, view, issues }) + '\n')
  const el = target ? page.locator(target).first() : null
  if (el && await el.count()) { await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: `acceptance/screens/${view}-${w}.png`, animations: 'disabled' }) }
  else await page.screenshot({ path: `acceptance/screens/${view}-${w}.png`, fullPage: !target && !overlay, animations: 'disabled' })
}
async function sized(page: Page, w: number) { await page.setViewportSize({ width: w, height: w < 768 ? 812 : 900 }); await page.waitForTimeout(150) }
const nav = async (page: Page, label: string) => {
  const link = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: label })
  if (await link.isVisible()) await link.click()
  else { await page.getByRole('button', { name: /menu/i }).first().click(); await page.getByRole('link', { name: label }).first().click() }
  await expect(page.locator('main h1').first()).toBeVisible()
}

test('visual review at six widths', async ({ page }) => {
  test.setTimeout(600_000)
  writeFileSync('acceptance/widths.jsonl', '')
  await page.setViewportSize({ width: 1920, height: 900 })
  await page.addInitScript(() => sessionStorage.setItem('scevia-workspace', JSON.stringify('demo')))
  await page.goto('/overview')
  await expect(page.locator('main #holdings')).toBeVisible({ timeout: 30_000 })

  // Overview: page, donut, portfolio selector, Data status, position drawer with official links.
  for (const w of WIDTHS) {
    await sized(page, w)
    await look(page, 'overview', w)
    await look(page, 'overview-donut', w, 'main #breakdown')
    await page.getByRole('button', { name: /^Portfolio:/ }).click()
    await look(page, 'overview-portfolio-menu', w)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^Data status/ }).click()
    await look(page, 'overview-data-status', w)
    await page.keyboard.press('Escape')
    await page.locator('main #holdings tbody tr.clickable').first().click()
    await expect(page.getByRole('dialog').locator('.official-link a').first()).toBeVisible({ timeout: 20_000 })
    await look(page, 'overview-position-drawer', w)
    await page.keyboard.press('Escape')
  }

  // Analytics: composition donut, treemap, allocation history; research with its drawer.
  await sized(page, 1920)
  await nav(page, 'Analytics')
  const comp = page.locator('main #composition')
  for (const w of WIDTHS) {
    await sized(page, w)
    await look(page, 'analytics', w)
    await comp.getByRole('radio', { name: 'Donut' }).click().catch(() => undefined)
    await look(page, 'analytics-donut', w, 'main #composition')
    await comp.getByRole('radio', { name: 'Treemap' }).click().catch(() => undefined)
    await look(page, 'analytics-treemap', w, 'main #composition')
    await comp.getByRole('tab', { name: 'Allocation history' }).click()
    await look(page, 'analytics-allocation-history', w, 'main #composition')
    await comp.getByRole('tab', { name: 'Breakdown' }).click()
    const research = page.locator('main #research')
    await research.getByRole('tab', { name: 'Cohorts' }).click()
    await research.getByRole('radio', { name: 'Table' }).click().catch(() => undefined)
    const row = research.locator('tbody tr button, tbody tr[role=button], tbody tr').first()
    if (await row.count()) { await row.click().catch(() => undefined) }
    await look(page, 'analytics-research', w, (await page.getByRole('dialog').count()) ? '[role=dialog]' : 'main #research')
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape')
    await research.getByRole('radio', { name: 'Chart' }).click().catch(() => undefined)
  }

  // Risk: within portfolio, weighted overlap, correlation.
  await sized(page, 1920)
  await nav(page, 'Risk')
  const ov = page.locator('main #overlap')
  for (const w of WIDTHS) {
    await sized(page, w)
    await look(page, 'risk', w)
    await ov.getByRole('tab', { name: 'Within portfolio' }).click()
    await look(page, 'risk-within', w, 'main #overlap')
    await ov.getByRole('tab', { name: 'Compare portfolios' }).click()
    await ov.getByLabel('Source A').selectOption('all')
    await ov.getByLabel('Source B').selectOption('venue:hyperliquid')
    // Without a known market value on a side the card offers the gross-cost comparison; take it, then expect a figure.
    const gap = ov.getByRole('button', { name: 'Compare by gross cost' })
    await expect(ov.locator('.ov-big').first().or(gap)).toBeVisible({ timeout: 20_000 })
    if (await gap.isVisible()) { await look(page, 'risk-weighted-overlap-gap', w, 'main #overlap'); await gap.click() }
    await expect(ov.locator('.ov-big').first()).toHaveText(/%/, { timeout: 20_000 })
    await look(page, 'risk-weighted-overlap', w, 'main #overlap')
    await ov.getByRole('tab', { name: 'Correlation' }).click()
    await look(page, 'risk-correlation', w, 'main #overlap')
  }

  // Scenario Lab and Replay.
  await sized(page, 1920)
  await nav(page, 'Scenario Lab')
  for (const w of WIDTHS) { await sized(page, w); await look(page, 'lab-home', w) }
  await sized(page, 1920)
  await page.locator('main').getByRole('button', { name: 'Modify current portfolio' }).click()
  await expect(page.locator('main #positions')).toBeVisible({ timeout: 30_000 })
  for (const w of WIDTHS) {
    await sized(page, w)
    await look(page, 'lab', w)
    await look(page, 'lab-draft', w, 'main #positions')
  }
  await sized(page, 1920)
  await page.goto('/scenario-lab/replay?start=1')
  await expect(page.locator('main #replay')).toBeVisible({ timeout: 30_000 })
  for (const w of WIDTHS) { await sized(page, w); await look(page, 'lab-replay', w, 'main #replay') }
  await sized(page, 1440)
  const bad = findings.filter((f) => f.issues.length)
  expect(bad, JSON.stringify(bad, null, 1)).toEqual([])
})

/* Fixture, Sample, Actual and Paper side by side: the same pages and composition at every width. The Actual and Paper
   portfolios are created for this review through the backend and archived afterwards; the fixture is the
   development-only workspace (`?devWorkspaces=1`), never offered otherwise. */
test('portfolio modes at six widths', async ({ page }) => {
  // The harness (never the product) waits between page visits so each capture stays inside the backend's per-minute
  // limits (allocation history: 8 a minute) and shows data rather than the qualified rate-limited state.
  test.setTimeout(1_500_000)
  const run = Date.now().toString(36)
  const api = async (path: string, data?: object) => { const r = await page.request.fetch('/scevia-local/v1/' + path, { method: data ? 'POST' : 'GET', ...(data ? { data, headers: { 'content-type': 'application/json' } } : {}) }); expect(r.status(), path).toBeLessThan(300); return r.json() }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/overview')
  await page.waitForTimeout(61_000) // the previous review's reads leave this client's one-minute budget (100) spent
  const actual = await api('portfolios', { name: `Widths actual ${run}` })
  const paper = await api('portfolios/paper', { name: `Widths paper ${run}`, clientId: crypto.randomUUID(), inception: new Date(Date.now() - 7 * 86_400_000).toISOString(), funding: [{ venue: 'polymarket', asset: 'USDC', cash: '1000' }] })
  try {
    // Backend portfolios first; the fixture last, since its development flag switches this session's workspace service.
    const modes: [string, string, string][] = [['sample', 'demo', ''], ['actual', actual.id, ''], ['paper', paper.id, ''], ['fixture', 'sample', '?devWorkspaces=1']]
    for (const [mode, id, q] of modes) {
      await page.evaluate((v) => { sessionStorage.setItem('scevia-workspace', JSON.stringify(v)); if (v !== 'sample') sessionStorage.removeItem('scevia-dev-workspaces') }, id)
      for (const [path, label] of [['/overview', 'overview'], ['/analytics', 'analytics'], ['/risk', 'risk']] as const) {
        if (mode !== 'fixture') await page.waitForTimeout(61_000)
        await page.goto(path + q)
        await expect(page.locator('main h1').first()).toBeVisible({ timeout: 30_000 })
        // The portfolio itself, never its unavailable state.
        await expect(page.getByText(/isn’t available/)).toHaveCount(0)
        await page.waitForLoadState('networkidle').catch(() => undefined)
        await expect(page.getByText(/Too many requests/)).toHaveCount(0)
        for (const w of WIDTHS) { await sized(page, w); await look(page, `mode-${mode}-${label}`, w) }
        await sized(page, 1440)
      }
    }
  } finally {
    for (const p of [actual, paper]) await page.request.fetch(`/scevia-local/v1/portfolios/${p.id}/archive`, { method: 'POST', data: {}, headers: { 'content-type': 'application/json' } })
  }
  const bad = findings.filter((f) => f.view.startsWith('mode-') && f.issues.length)
  expect(bad, JSON.stringify(bad, null, 1)).toEqual([])
})
