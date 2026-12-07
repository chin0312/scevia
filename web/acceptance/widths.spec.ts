/* Visual review at the six required widths against the running backend: screenshots into acceptance/screens (not
   committed) and a layout check per page (no page overflow, no control outside its card). */
import { test } from '@playwright/test'
import { appendFileSync, mkdirSync } from 'node:fs'

const WIDTHS = [1920, 1440, 1280, 1024, 768, 375]
const PAGES = [['overview', '/overview'], ['analytics', '/analytics'], ['risk', '/risk'], ['lab', '/scenario-lab']] as const
mkdirSync('acceptance/screens', { recursive: true })

for (const [ws, label] of [['demo', 'sample'], [process.env.ACCEPTANCE_PAPER_ID ?? '', 'paper']] as const) {
  test(`widths: ${label}`, async ({ page }) => {
    test.setTimeout(300_000)
    if (!ws) return
    await page.goto('/overview')
    await page.evaluate((w) => sessionStorage.setItem('scevia-workspace', JSON.stringify(w)), ws)
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: w < 768 ? 812 : 900 })
      for (const [name, path] of PAGES) {
        await page.goto(path)
        await page.locator('main h1').first().waitFor()
        await page.waitForTimeout(2500)
        const issues = await page.evaluate(() => {
          const out: string[] = []
          const over = document.documentElement.scrollWidth - window.innerWidth
          if (over > 1) out.push(`page overflows by ${over}px`)
          for (const c of document.querySelectorAll('main .card')) {
            const r = c.getBoundingClientRect()
            for (const el of c.querySelectorAll('.seg, .tabs, select, .btn')) {
              const e = el.getBoundingClientRect()
              if (e.width > 0 && (e.left < r.left - 1 || e.right > r.right + 1)) out.push(`control outside card #${c.id}: ${(el as HTMLElement).getAttribute('aria-label') ?? (el as HTMLElement).innerText.slice(0, 30)}`)
            }
          }
          return out
        })
        appendFileSync('acceptance/widths.jsonl', JSON.stringify({ portfolio: label, width: w, page: name, issues }) + '\n')
        await page.screenshot({ path: `acceptance/screens/${label}-${name}-${w}.png`, fullPage: false })
      }
      await page.waitForTimeout(20_000) // stay under the backend's rate limit
    }
  })
}
