import { describe, expect, it } from 'vitest'
import { readReadiness } from './contracts'
import { readinessDetail } from '../liveWorkspace'
import { readBenchmarkComparison } from './benchmarks'

const counts = (over: Partial<Record<string, number>> = {}) => ({ ready: 0, updating: 0, initial_sync: 0, temporary_interruption: 0,
  recovery_required: 0, unsupported: 0, ...over })

describe('tracking readiness', () => {
  it('reads the backend state and explains it without inventing counts', () => {
    const ready = readReadiness({ asOf: '2026-12-14T14:00:00.000Z', state: 'ready', clock: 'request_time', held: 32, markets: counts({ ready: 32 }),
      recovery: { pending: 0, failed: 0 } })
    expect(ready).toMatchObject({ state: 'ready', held: 32 })
    expect(readinessDetail(ready)).toBe('Every held market has a current quote.')
    const interrupted = readReadiness({ asOf: '2026-12-14T14:00:00.000Z', state: 'temporary_interruption', held: 32,
      markets: counts({ ready: 30, temporary_interruption: 2 }), recovery: { pending: 0, failed: 0 } })
    expect(readinessDetail(interrupted)).toContain('2 of 32 held markets')
    const failed = readReadiness({ asOf: '2026-12-14T14:00:00.000Z', state: 'recovery_required', held: 32,
      markets: counts({ ready: 32 }), recovery: { pending: 0, failed: 1 } })
    expect(readinessDetail(failed)).toBe('1 history range couldn’t be recovered after repeated attempts. Values use the last qualified reference with its age.')
  })

  it('accepts the captured-clock response, which has no per-market counts', () => {
    const captured = readReadiness({ asOf: '2026-12-08T18:52:12.112Z', state: 'ready', clock: 'authorized_capture', held: null, markets: null, recovery: null })
    expect(captured).toMatchObject({ state: 'ready', held: null, markets: null, recovery: null })
    expect(readinessDetail(captured)).toBe('No held market needs live quotes.')
  })

  it('rejects an unknown state instead of showing it as ready', () => {
    expect(() => readReadiness({ asOf: '2026-12-14T14:00:00.000Z', state: 'fine', held: 1, markets: null, recovery: null })).toThrow()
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
