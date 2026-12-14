import { describe, expect, it } from 'vitest'
import { readReadiness, type HistoryReadiness } from './contracts'
import { historyDetail, holdLastComplete, readinessDetail } from '../liveWorkspace'
import type { WorkspaceSnapshot } from '../workspace'
import { readBenchmarkComparison } from './benchmarks'

const counts = (over: Partial<Record<string, number>> = {}) => ({ ready: 0, updating: 0, initial_sync: 0, temporary_interruption: 0,
  recovery_required: 0, unsupported: 0, ...over })

describe('tracking readiness', () => {
  const asOf = '2026-12-14T14:00:00.000Z'
  const current = (over: Record<string, unknown> = {}) => ({ state: 'ready', held: 32, valued: 32, unpriced: {}, undemanded: 0, currency: 'USD', fxMissing: [], completeValue: true, ...over })
  const history = (over: Record<string, unknown> = {}) => ({ state: 'complete', pending: 0, running: 0, failed: 0, exhausted: 0, unsupported: 0, ...over }) as HistoryReadiness
  const read = (state: string, c: Record<string, unknown> | null, h: Record<string, unknown> | null = history()) =>
    readReadiness({ asOf, state, clock: 'request_time', held: 32, markets: counts({ ready: 32 }), recovery: { pending: 0, failed: 0 }, current: c, history: h })

  it('explains current readiness from the held positions, not from market-level counts', () => {
    expect(readinessDetail(read('ready', current()))).toBe('All 32 held positions are valued from current references.')
    expect(readinessDetail(read('ready', current({ currency: 'EUR' })))).toBe('All 32 held positions are valued from current references and converted to EUR.')
    const interrupted = read('temporary_interruption', current({ state: 'temporary_interruption', valued: 30, unpriced: { provider_interruption: 2 }, completeValue: false }))
    expect(readinessDetail(interrupted)).toBe('A provider didn’t answer for 2 held positions; retries are scheduled automatically.')
    const fx = read('temporary_interruption', current({ state: 'temporary_interruption', currency: 'GBP', fxMissing: ['USDC'], completeValue: false }))
    expect(readinessDetail(fx)).toBe('No current USDC to GBP rate yet; the rate collector retries automatically.')
    const newcomer = read('initial_sync', current({ state: 'initial_sync', undemanded: 1 }))
    expect(readinessDetail(newcomer)).toBe('1 held position is being registered for tracking.')
  })

  it('treats a portfolio that holds nothing as empty, not as an incomplete valuation', () => {
    const empty = read('empty', current({ state: 'empty', held: 0, valued: 0, completeValue: false }))
    expect(empty.state).toBe('empty')
    expect(readinessDetail(empty)).toBe('This portfolio holds nothing yet.')
  })

  it('keeps history recovery separate from current figures', () => {
    expect(historyDetail(history())).toMatchObject({ state: 'ready' })
    expect(historyDetail(history({ state: 'recovering', pending: 2 }))).toEqual({ state: 'updating', detail: '2 history ranges are being recovered automatically. Current figures aren’t affected.' })
    expect(historyDetail(history({ state: 'limited', exhausted: 1 })).state).toBe('partial')
    expect(historyDetail(history({ state: 'incomplete', failed: 1 })).detail).toContain('1 history range couldn’t be recovered')
    // A failed history range never downgrades the current state the backend reported.
    expect(read('ready', current(), history({ state: 'incomplete', failed: 1 })).state).toBe('ready')
  })

  it('accepts the captured-clock response, which has no per-market counts', () => {
    const captured = readReadiness({ asOf: '2026-12-08T18:52:12.112Z', state: 'ready', clock: 'authorized_capture', held: null, markets: null, recovery: null })
    expect(captured).toMatchObject({ state: 'ready', held: null, markets: null, recovery: null, current: null, history: null })
    expect(readinessDetail(captured)).toBe('No held market needs live quotes.')
  })

  it('rejects an unknown state or malformed counts instead of showing them as ready', () => {
    expect(() => readReadiness({ asOf, state: 'fine', held: 1, markets: null, recovery: null })).toThrow()
    expect(() => read('ready', current({ held: -1 }))).toThrow()
    expect(() => read('ready', current(), history({ state: 'done' }))).toThrow()
  })
})

describe('benchmark comparison scope', () => {
  it('passes the selected venue so a platform is compared without switching to All platforms', async () => {
    const urls: string[] = []
    const transport = (async (input: RequestInfo | URL) => { urls.push(String(input)); return new Response('{}', { status: 500 }) }) as typeof fetch
    await readBenchmarkComparison('p1', { from: '2026-06-14T00:00:00Z', asOf: '2026-12-14T00:00:00Z', currency: 'EUR', ids: ['bitcoin'], venue: 'kalshi' }, transport).catch(() => null)
    await readBenchmarkComparison('p1', { from: '2026-06-14T00:00:00Z', asOf: '2026-12-14T00:00:00Z', currency: 'EUR', ids: ['bitcoin'], venue: null }, transport).catch(() => null)
    expect(urls[0]).toContain('venue=kalshi')
    expect(urls[1]).not.toContain('venue=')
  })
})

describe('last complete snapshot', () => {
  const at = Date.parse('2026-12-14T14:00:00.000Z')
  const snap = (complete: boolean, opts: { revision?: string; unpriced?: Record<string, number>; fxMissing?: string[]; asOf?: string; heldFrom?: unknown } = {}) => ({
    summary: { id: 'p' }, status: 'ready', reason: null, financialRevision: opts.revision ?? 'f1', marketRevision: 'm', valuationAsOf: opts.asOf ?? '2026-12-14T13:55:00.000Z',
    historyStart: null, accounts: [], checkedAt: opts.asOf ?? '2026-12-14T13:55:00.000Z', data: null,
    streams: [{ id: 'market', state: complete ? 'ready' : 'interrupted', asOf: '', checkedAt: '', detail: '' }],
    live: { heldFrom: opts.heldFrom ?? null, valuation: { asOf: opts.asOf ?? '2026-12-14T13:55:00.000Z', financialRevision: opts.revision ?? 'f1', reporting: { currency: 'USD', completeValue: complete ? '100' : null } },
      readiness: { current: { completeValue: complete, unpriced: opts.unpriced ?? {}, undemanded: 0, fxMissing: opts.fxMissing ?? [] } } },
  }) as unknown as WorkspaceSnapshot
  const later = { asOf: '2026-12-14T14:00:00.000Z' }

  it('keeps the previous complete valuation, labelled with its own time, through a provider interruption', () => {
    const held = holdLastComplete(snap(true), snap(false, { ...later, unpriced: { provider_interruption: 2 } }), at)
    expect(held.reason).toBe('last_complete_snapshot')
    expect(held.live!.valuation.reporting.completeValue).toBe('100')
    expect(held.live!.heldFrom).toMatchObject({ asOf: '2026-12-14T13:55:00.000Z' })
    expect(held.streams.find((s) => s.id === 'market')!.state).toBe('interrupted')
    expect(held.streams.find((s) => s.id === 'valuation')).toMatchObject({ state: 'cached_snapshot', asOf: '2026-12-14T13:55:00.000Z' })
    // A missing reporting-currency rate is the same kind of interruption.
    expect(holdLastComplete(snap(true), snap(false, { ...later, fxMissing: ['EUR'] }), at).reason).toBe('last_complete_snapshot')
  })

  it('shows the new figures when records changed, the cause needs review, or the hold is too old', () => {
    expect(holdLastComplete(snap(true), snap(false, { ...later, revision: 'f2', unpriced: { provider_interruption: 1 } }), at).live!.valuation.reporting.completeValue).toBeNull()
    expect(holdLastComplete(snap(true), snap(false, { ...later, unpriced: { unresolved_evidence: 1 } }), at).reason).toBeNull()
    expect(holdLastComplete(snap(true), snap(false, { ...later, unpriced: { awaiting_settlement: 1 } }), at).reason).toBeNull()
    const old = snap(true, { asOf: '2026-12-14T06:00:00.000Z', heldFrom: { asOf: '2026-12-14T06:00:00.000Z', checkedAt: '2026-12-14T06:00:00.000Z' } })
    expect(holdLastComplete(old, snap(false, { ...later, unpriced: { provider_interruption: 1 } }), at).reason).toBeNull()
  })

  it('releases the hold as soon as a complete valuation returns', () => {
    const held = holdLastComplete(snap(true), snap(false, { ...later, unpriced: { provider_interruption: 1 } }), at)
    const back = holdLastComplete(held, snap(true, later), at)
    expect(back.reason).toBeNull()
    expect(back.live!.heldFrom).toBeNull()
  })
})
