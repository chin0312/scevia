import { describe, expect, it } from 'vitest'
import { fmtRatio } from '../../lib/format'
import { ensureCollection, evaluateReplay, evaluateScenario, readReplay, readScenario, saveReplay, saveScenario } from './simulations'

/* A fake backend implementing the documented simulation contracts (frozen baseline; replay preview frozen at
   evaluation). Values follow the documented Demo run: scratch scenario froze 100 USDC, replay froze 99.15501 USDC. */
function backend() {
  const store = { collection: null as string | null, scenarios: new Map<string, object>(), replays: new Map<string, object>(), previews: new Map<string, object>() }
  const calls: string[] = []
  let evaluations = 0
  const evaluation = () => ({ methodology: 'm', status: 'calculated', asset: 'USDC', mode: 'scratch', baselineAsOf: '2026-12-06T10:46:52.000Z', revisions: {},
    availability: { funding: 'complete', settlement: 'unavailable' }, additionalCapitalRequired: null,
    bridge: { startingValue: '100', endingValue: '100', fees: '0' },
    settlement: { before: { result: { status: 'unavailable' } }, verified: { result: { status: 'unavailable' } }, conditional: { result: { status: 'exact' } } } })
  const replayResult = (ending: string) => ({ summary: { currency: 'USDC', starting: '100', ending, investmentGain: (Number(ending) - 100).toFixed(5), twr: null, totalReturn: '-0.0084499', maximumDrawdown: '-0.0121', performanceQuality: 'carry_forward_reference_estimate', endingReferenceQuality: 'observed' }, history: [] })
  const t: typeof fetch = async (input, init) => {
    const path = String(input).replace('/scevia-local/v1/', ''), method = init?.method ?? 'GET', body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push(`${method} ${path}`)
    const json = (v: unknown, status = 200) => Response.json(v, { status })
    if (path === 'simulations') { if (method === 'POST') store.collection ??= 'c0ffee00-0000-4000-8000-000000000001'; return json({ collection: store.collection ? { id: store.collection } : null }) }
    const m = /^simulations\/([^/]+)\/(scenarios|replays)(?:\/([^/]+))?$/.exec(path)
    if (!m || m[1] !== store.collection) return json({ error: { code: 'not_found' } }, 404)
    const [, , kind, rest] = m
    if (kind === 'scenarios' && rest === 'evaluate') { evaluations++; return json(evaluation()) }
    if (kind === 'scenarios' && !rest && method === 'POST') { const id = 'a0000000-0000-4000-8000-00000000000' + store.scenarios.size; const row = { id, name: body.name, revision: 1, source: body.source, input: body.input, baseline: { asset: 'USDC', asOf: '2026-12-06T10:46:52.000Z', cash: '100' } }; store.scenarios.set(id, row); return json(row, 201) }
    if (kind === 'scenarios' && rest) return store.scenarios.has(rest) ? json(store.scenarios.get(rest)) : json({ error: { code: 'not_found' } }, 404)
    if (kind === 'replays' && rest === 'evaluate') { const token = 'b0000000-0000-4000-8000-00000000000' + store.previews.size; store.previews.set(token, replayResult('99.15501')); return json({ previewToken: token, expiresAt: '2026-12-06T11:01:52.000Z', configuration: body, result: store.previews.get(token) }) }
    if (kind === 'replays' && !rest && method === 'POST') { const r = store.previews.get(body.previewToken); if (!r) return json({ error: { code: 'replay_preview_unavailable' } }, 409); const id = 'd0000000-0000-4000-8000-00000000000' + store.replays.size; const row = { id, name: body.name, revision: 1, result: r }; store.replays.set(id, row); return json(row, 201) }
    if (kind === 'replays' && rest) return store.replays.has(rest) ? json(store.replays.get(rest)) : json({ error: { code: 'not_found' } }, 404)
    return json({ error: { code: 'not_found' } }, 404)
  }
  return { t, calls, store, evaluations: () => evaluations }
}

describe('independent simulations (backend engine)', () => {
  it('creates the simulation-only collection once', async () => {
    const b = backend()
    const id = await ensureCollection(b.t)
    expect(await ensureCollection(b.t)).toBe(id)
    expect(b.calls.filter((c) => c === 'POST simulations')).toHaveLength(1)
  })
  it('evaluates an independent scratch scenario, saves it and reads back the same frozen baseline', async () => {
    const b = backend(), c = await ensureCollection(b.t)
    const source = { mode: 'scratch', asset: 'USDC', asOf: '2026-12-06T10:46:52Z', buckets: [{ id: 'hypothetical:1', venue: 'hyperliquid', account: 'virtual', cash: '100' }] }
    const ev = await evaluateScenario(c, { source, input: {} }, b.t)
    expect(ev).toMatchObject({ status: 'calculated', asset: 'USDC', endingValue: '100', settlement: { verified: 'unavailable', conditional: 'exact' } })
    const saved = await saveScenario(c, { name: 'Demo markets', source, input: {} }, b.t)
    const back = await readScenario(c, saved.id, b.t)
    expect(back.baseline).toEqual(saved.baseline)
    expect(back.source).toEqual(source)
    expect(b.evaluations()).toBe(1) // reading back never re-evaluates
  })
  it('freezes a replay preview on save and reads back the identical result', async () => {
    const b = backend(), c = await ensureCollection(b.t)
    const preview = await evaluateReplay(c, { version: 1, from: '2026-11-20T00:00:00Z', through: '2026-12-06T00:00:00Z', buckets: [{ id: 'b', venue: 'hyperliquid', asset: 'USDC', capital: '100' }], positions: [] }, b.t)
    expect(preview.summary.ending).toBe('99.15501')
    expect(fmtRatio(preview.summary.totalReturn, 2)).toBe('−0.84%')
    expect(preview.summary.twr).toBeNull()
    const saved = await saveReplay(c, 'Demo replay', preview.previewToken, b.t)
    expect((await readReplay(c, saved.id, b.t)).summary).toEqual(preview.summary)
    await expect(saveReplay(c, 'x', 'b0000000-0000-4000-8000-000000000099', b.t)).rejects.toMatchObject({ kind: 'unavailable_evidence', code: 'replay_preview_unavailable' })
  })
})
