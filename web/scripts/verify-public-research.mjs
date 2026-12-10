/** Run against a disposable, provisioned public demo with a simulation collection and no portfolio. */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:39876')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use an isolated loopback demo')
const screenshots = process.argv[3]
if (screenshots) await mkdir(screenshots, { recursive: true, mode: 0o700 })

const get = async (path) => {
  const response = await fetch(new URL('/v1/' + path, base))
  assert.equal(response.status, 200, path)
  return response.json()
}
const capabilities = await get('product-capabilities')
assert.equal(capabilities.readOnlyDemo, true)
assert.deepEqual((await get('portfolios')).items, [])
assert.equal((await get('scenario-examples/research')).complete, true)
const collection = (await get('simulations')).collection?.id
assert.ok(collection, 'Pre-provision the public demo simulation collection')

const browser = await chromium.launch({ channel: 'chrome' })
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    const shot = async (stage) => {
      if (screenshots) await page.screenshot({ path: join(screenshots, stage + '-' + width + '.png') })
    }
    await page.goto(new URL('/scenario-lab', base).href)
    const example = page.getByRole('button', { name: 'Open research example' })
    await example.waitFor()
    assert.equal(await page.getByRole('button', { name: 'Modify current portfolio' }).count(), 0)
    await shot('home')
    await example.click()
    const analyze = page.getByRole('button', { name: 'Analyze this scenario' })
    await analyze.click()
    await page.getByRole('heading', { name: 'Portfolio impact' }).waitFor()
    await shot('analyze')
    await page.getByRole('tab', { name: 'Compare', exact: true }).click()
    for (const name of ['Cross-venue research example', 'Crypto downside focus', 'Macro and sports focus']) {
      const pick = page.getByRole('checkbox', { name: 'Include ' + name + ' in the comparison' })
      await pick.waitFor()
      assert.equal(await pick.isChecked(), true, name)
    }
    await page.getByRole('heading', { name: 'Allocation by category' }).waitFor()
    assert.equal(await page.getByRole('button', { name: /Save scenario|Save changes|Save as paper/ }).count(), 0)
    await shot('compare')
    await page.getByRole('tab', { name: 'Build', exact: true }).click()
    await analyze.waitFor()
    await shot('build')
    await page.close()
    console.log('Independent public research passed at width', width)
  }
} finally {
  await browser.close()
}
