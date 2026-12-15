import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { backendReadStats, backendRequest, BackendError, eligiblePeriod, failureKind, liveWorkspaceService, refreshPacing, reportingValuation, resetBackendReads, pinBackendReads, forgetBackendReads, classify, MAX_RANGE_DAYS } from './liveWorkspace'
import { readValuation } from './live/contracts'
import * as fx from './live/fixtures'
import { summaryState } from '../lib/freshness'

type Route = (url: string, method: string) => Response | undefined
/** A fake backend serving the representative contract fixtures; `override` replaces individual routes. */
function backend(override: Route = () => undefined, log: string[] = []) {
  let refreshed = false
  const transport: typeof fetch = async (input, options) => {
    const url = String(input), method = options?.method ?? 'GET'
    log.push(method + ' ' + url.replace('/scevia-local/v1/', ''))
    const o = override(url, method)
    if (o) return o
    const path = url.split('?')[0], q = new URLSearchParams(url.split('?')[1] ?? '')
    if (path.endsWith('/portfolios')) return Response.json({ items: [] })
    if (path.endsWith('/demo/refresh')) { refreshed = true; return Response.json({ ...fx.demo, refresh: [{ status: 'observed' }, { status: 'partial' }] }) }
    // The authoritative Sample is GET/POST /sample (POST initializes it); /demo is its alias.
    if (path.endsWith('/sample') || path.endsWith('/demo')) return Response.json(method === 'GET' && !refreshed && !log.some((l) => l === 'POST sample' || l === 'POST demo') ? { status: 'initialization_required' } : fx.demo)
    // The Sample valued at its fixed capture: a refresh asks the backend to sweep its markets.
    if (path.endsWith('/tracking/valuation')) return Response.json({ ...fx.valuation(q.get('currency') ?? 'USD', refreshed ? 'm2' : 'm1'), valuationClock: 'authorized_capture' })
    if (path.endsWith('/analytics/scope')) return Response.json(fx.scope)
    if (path.endsWith('/analytics/denominations')) return Response.json(fx.denominations)
    if (path.endsWith('/analytics/performance')) return Response.json(fx.performance)
    if (path.endsWith('/analytics/exposure')) return Response.json(fx.exposure)
    return Response.json({ error: { code: 'not_found' } }, { status: 404 })
  }
  return transport
}
const json = (status: number, code: string) => Response.json({ error: { code } }, { status })

describe('live workspace service', () => {
  const readinessBody = (state: string, current: Record<string, unknown>, tracker?: { running: boolean }) => ({ asOf: fx.AS_OF, state, clock: 'request_time', held: 32, ...(tracker ? { tracker } : {}),
    markets: { ready: state === 'ready' ? 32 : 0, updating: 0, initial_sync: state === 'ready' ? 0 : 32, temporary_interruption: 0, recovery_required: 0, unsupported: 0 },
    recovery: { pending: 0, failed: 0 }, history: null,
    current: { state, held: 32, valued: state === 'ready' ? 32 : 0, unpriced: state === 'ready' ? {} : { not_yet_acquired: 32 }, undemanded: 0, currency: 'USD', fxMissing: [], completeValue: state === 'ready', ...current } })
  const requestTime = (state: string, tracker?: { running: boolean }) => (url: string) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/tracking/valuation')) return Response.json({ ...fx.valuation('USD', 'm1'), valuationClock: 'request_time' })
    if (path.endsWith('/tracking/readiness')) return Response.json(readinessBody(state, {}, tracker))
    return undefined
  }

  it('never reads Ready for an incomplete valuation when readiness, read alongside it, reports every quote current', async () => {
    // Readiness and valuation are read in parallel, so they can observe different moments: here readiness saw every
    // quote current, and the valuation (a quote expired in between) is incomplete.
    const incomplete = (url: string) => {
      const path = url.split('?')[0]!
      if (path.endsWith('/tracking/valuation')) {
        const v = fx.valuation('USD', 'm1')
        return Response.json({ ...v, valuationClock: 'request_time', reporting: { ...v.reporting, completeValue: null } })
      }
      return requestTime('ready')(url)
    }
    const snap = await liveWorkspaceService(backend(incomplete)).load('demo')
    expect(snap.live?.readiness?.current?.state).toBe('ready')
    expect(snap.live?.valuation.reporting.completeValue).toBeNull()
    expect(snap.streams.find((st) => st.id === 'valuation')?.state).toBe('partial')
    expect(summaryState(snap.streams)).toBe('partial')
  })

  it('never sweeps when the backend reports its tracking worker running, even while a quote is due', async () => {
    const log: string[] = []
    const service = liveWorkspaceService(backend(requestTime('updating', { running: true }), log))
    const snap = await service.load('demo')
    expect(snap.live?.readiness?.trackerRunning).toBe(true)
    await service.refresh(snap)
    expect(log.some((l) => l.includes('demo/refresh'))).toBe(false)
  })

  it('sweeps when the backend reports no running tracker, even if every quote is current now', async () => {
    const log: string[] = []
    const service = liveWorkspaceService(backend(requestTime('ready', { running: false }), log))
    const snap = await service.load('demo')
    expect(snap.live?.readiness?.trackerRunning).toBe(false)
    await service.refresh(snap)
    expect(log.some((l) => l.includes('demo/refresh'))).toBe(true)
  })

  it('never sweeps Sample markets on a refresh when the backend reports every held quote current', async () => {
    const log: string[] = []
    const service = liveWorkspaceService(backend(requestTime('ready'), log))
    const snap = await service.load('demo')
    expect(snap.live?.valuation.valuationClock).toBe('request_time')
    expect(snap.live?.readiness?.current?.state).toBe('ready')
    await service.refresh(snap)
    expect(log.some((l) => l.includes('demo/refresh'))).toBe(false)
    // The refresh still reads the valuation again.
    expect(log.filter((l) => l.includes('/tracking/valuation')).length).toBeGreaterThan(1)
  })

  it('sweeps Sample markets when request-time quotes are not being kept current (no tracking worker)', async () => {
    const log: string[] = []
    const service = liveWorkspaceService(backend(requestTime('initial_sync'), log))
    const snap = await service.load('demo')
    expect(snap.live?.readiness?.current?.state).toBe('initial_sync')
    await service.refresh(snap)
    expect(log.some((l) => l.includes('demo/refresh'))).toBe(true)
  })

  it('sweeps when the readiness read failed, since nothing shows the quotes are current', async () => {
    const log: string[] = []
    const noReadiness = (url: string) => (url.split('?')[0]!.endsWith('/tracking/valuation')
      ? Response.json({ ...fx.valuation('USD', 'm1'), valuationClock: 'request_time' }) : undefined)
    const service = liveWorkspaceService(backend(noReadiness, log))
    const snap = await service.load('demo')
    expect(snap.live?.readiness ?? null).toBeNull()
    await service.refresh(snap)
    expect(log.some((l) => l.includes('demo/refresh'))).toBe(true)
  })

  it('initializes and refreshes the authoritative Sample by its backend ID, keeping native values and revisions', async () => {
    const log: string[] = []
    const service = liveWorkspaceService(backend(undefined, log))
    const snap = await service.load('demo')
    expect(snap.data).toBeNull() // never the fixture read model
    expect(snap.live?.portfolioId).toBe(fx.PORTFOLIO)
    expect(snap.live?.valuation.cash[0]).toMatchObject({ asset: 'USDC', balance: '91.35431', portfolioValue: '99.221185' })
    expect(log).toContain('POST sample')
    expect(log).toContain('GET sample')
    // Every analysis is requested at the valuation's own cutoff.
    expect(log.filter((l) => l.includes('/analytics/') && !l.includes('/scope')).every((l) => l.includes('asOf=' + encodeURIComponent(fx.AS_OF)))).toBe(true)
    const r = await service.refresh(snap)
    expect(r.changed).toBe(true)
    expect(r.snapshot.reason).toBe('partial_market_refresh')
    expect(log.some((l) => l === 'POST demo/refresh')).toBe(true)
  })

  it('refreshes the whole Sample in pages: offset 0, then each returned revision and nextOffset until null', async () => {
    const log: string[] = [], bodies: { offset?: number; revision?: string }[] = []
    const tracking = [
      { providerAvailability: 'enabled', resolutionStatus: 'pending', acquisition: { quoteStatus: 'observed', consecutiveFailures: 0 } },
      { providerAvailability: 'enabled', resolutionStatus: 'resolved', acquisition: { quoteStatus: 'inactive', consecutiveFailures: 0 } },
      { providerAvailability: 'enabled', resolutionStatus: 'pending', acquisition: { quoteStatus: 'unavailable', consecutiveFailures: 3 } },
      { providerAvailability: 'unsupported', resolutionStatus: 'pending', acquisition: null },
      { providerAvailability: 'enabled', resolutionStatus: 'pending', acquisition: null },
    ]
    const transport = backend(undefined, log)
    const paged: typeof fetch = async (input, options) => {
      if (String(input).endsWith('/demo/refresh')) {
        const b = JSON.parse(String(options?.body)) as { offset: number; revision: string }
        bodies.push(b)
        const next = b.offset + 4 < 10 ? b.offset + 4 : null
        await transport(input, options) // marks the fake backend refreshed
        return Response.json({ ...fx.demo, revision: 'r'.repeat(63) + String(b.offset / 4), refresh: Array.from({ length: Math.min(4, 10 - b.offset) }, (_, i) => ({ status: i === 0 && b.offset === 8 ? 'closed' : 'observed' })),
          refreshCoverage: { attempted: Math.min(4, 10 - b.offset), total: 10, offset: b.offset, nextOffset: next }, trackingCoverage: tracking })
      }
      return transport(input, options)
    }
    const service = liveWorkspaceService(paged)
    const snap = await service.load('demo')
    const r = await service.refresh(snap)
    expect(bodies.map((b) => b.offset)).toEqual([0, 4, 8])
    expect(bodies[0].revision).toBe(fx.demo.revision)
    expect(bodies[1].revision).toBe('r'.repeat(63) + '0')
    expect(bodies[2].revision).toBe('r'.repeat(63) + '1')
    expect(r.snapshot.live?.refresh).toMatchObject({ attempted: 10, total: 10, pages: 3, complete: true, stopped: null, statuses: { observed: 9, closed: 1 },
      coverage: { observed: 1, closed: 1, failed: 1, disabled: 1, pending: 1, stale: 0, unavailable: 0 } })
    expect(r.snapshot.reason).toBe('partial_market_refresh')
  })

  it('waits out the refresh limit once and continues from the refused page', async () => {
    let n = 0
    const waits: number[] = []
    const prev = refreshPacing.wait
    refreshPacing.wait = async (ms) => { waits.push(ms) }
    const base = backend()
    const offsets: number[] = []
    const service = liveWorkspaceService(async (input, options) => {
      if (String(input).endsWith('/demo/refresh')) {
        n++
        if (n === 2) return json(429, 'rate_limited')
        const b = JSON.parse(String(options?.body)) as { offset: number }
        offsets.push(b.offset)
        await base(input, options)
        return Response.json({ ...fx.demo, refresh: [{ status: 'observed' }], refreshCoverage: { attempted: 4, total: 8, offset: b.offset, nextOffset: b.offset === 0 ? 4 : null } })
      }
      return base(input, options)
    })
    try {
      const r = await service.refresh(await service.load('demo'))
      expect(waits).toEqual([refreshPacing.windowMs])
      expect(offsets).toEqual([0, 4])
      expect(r.snapshot.live?.refresh).toMatchObject({ attempted: 8, total: 8, pages: 2, complete: true, stopped: null })
    } finally { refreshPacing.wait = prev }
  })

  it('keeps the pages already refreshed when a later page is refused again', async () => {
    let n = 0
    const prev = refreshPacing.wait
    refreshPacing.wait = async () => {}
    onTestFinished(() => { refreshPacing.wait = prev })
    const base = backend()
    const service = liveWorkspaceService(async (input, options) => {
      if (String(input).endsWith('/demo/refresh')) {
        n++
        if (n >= 2) return json(429, 'rate_limited')
        await base(input, options)
        return Response.json({ ...fx.demo, refresh: [{ status: 'observed' }], refreshCoverage: { attempted: 4, total: 16, offset: 0, nextOffset: 4 } })
      }
      return base(input, options)
    })
    const r = await service.refresh(await service.load('demo'))
    expect(r.snapshot.live?.refresh).toMatchObject({ attempted: 4, total: 16, pages: 1, complete: false, stopped: 'rate_limited' })
    expect(r.snapshot.reason).toBe('partial_market_refresh')
  })

  it('keeps an unavailable Demo separate from the static Sample', async () => {
    const service = liveWorkspaceService(async (input) => String(input).endsWith('/portfolios')
      ? Response.json({ items: [] }) : Response.json({ status: 'unavailable', reason: 'capture_missing' }))
    expect(await service.load('demo')).toMatchObject({ status: 'unavailable', data: null, reason: 'capture_missing' })
    expect((await service.load('sample')).data?.isSample).toBe(true)
  })

  it('uses scope discovery for every asset, without truncation', async () => {
    const assets = Array.from({ length: 11 }, (_, i) => 'A' + String(i).padStart(2, '0'))
    const log: string[] = []
    const service = liveWorkspaceService(backend((url) => url.includes('/analytics/scope')
      ? Response.json({ ...fx.scope, accounts: [{ id: fx.ACCOUNT, venue: 'hyperliquid', assets: [...assets, 'USDC'] }] }) : undefined, log))
    const snap = await service.load('demo')
    expect(snap.live?.scopes.map((s) => s.asset)).toHaveLength(12)
    expect(snap.live?.scope).toEqual({ status: 'available', issue: null })
    // Assets without an opening in valuation have no eligible period: performance isn't requested for them.
    expect(snap.live?.scopes.find((s) => s.asset === 'A00')?.performance).toEqual({ ok: false, kind: 'not_eligible', code: 'opening_inventory_unknown' })
    expect(log.filter((l) => l.includes('/analytics/performance'))).toHaveLength(1)
  })

  it('keeps independent results usable and names each failure', async () => {
    const service = liveWorkspaceService(backend((url) =>
      url.includes('/analytics/performance') ? json(422, 'analytics_range_limit')
        : url.includes('/analytics/scope') ? json(403, 'forbidden')
          : url.includes('/analytics/denominations') ? new Response('<html>', { status: 200 })
            : undefined))
    const live = (await service.load('demo')).live!
    expect(live.scope).toEqual({ status: 'fallback', issue: 'authorization' })
    expect(live.scopes.map((s) => s.asset)).toEqual(['USDC']) // from valuation, never from Sample
    expect(live.scopes[0].performance).toEqual({ ok: false, kind: 'unavailable_evidence', code: 'analytics_range_limit' })
    expect(live.scopes[0].exposure.ok).toBe(true)
    expect(live.denominations).toMatchObject({ ok: false, kind: 'invalid_response' })
  })

  it('distinguishes provider, backend, network and invalid responses', async () => {
    const kinds = async (r: Route) => { const s = await liveWorkspaceService(backend(r)).load('demo'); return s.live!.scopes[0].exposure }
    expect(await kinds((u) => (u.includes('/exposure') ? json(503, 'provider_unavailable') : undefined))).toMatchObject({ kind: 'provider' })
    expect(await kinds((u) => (u.includes('/exposure') ? json(500, 'internal') : undefined))).toMatchObject({ kind: 'backend' })
    expect(await kinds((u) => (u.includes('/exposure') ? Response.json({ ...fx.exposure, exposure: null }) : undefined))).toMatchObject({ kind: 'invalid_response' })
    const offline = liveWorkspaceService(async () => { throw new TypeError('Failed to fetch') })
    await offline.load('demo').then(() => { throw new Error('should fail') }, (e) => expect(failureKind(e)).toBe('network'))
    const broken = liveWorkspaceService(backend((u) => (u.includes('/tracking/valuation') ? Response.json({ asOf: 1 }) : undefined)))
    await broken.load('demo').then(() => { throw new Error('should fail') }, (e) => expect(failureKind(e)).toBe('invalid_response'))
    const denied = liveWorkspaceService(backend((u) => (u.includes('/tracking/valuation') ? json(401, 'unauthorized') : undefined)))
    await denied.load('demo').then(() => { throw new Error('should fail') }, (e) => expect(e).toBeInstanceOf(BackendError))
  })
})

describe('eligible period', () => {
  const v = readValuation(fx.valuation())
  it('starts at the latest opening of the asset’s buckets', () => {
    const two = { ...v, cash: [...v.cash, { ...v.cash[0], account: 'b', openingInventoryAt: '2026-12-06T10:42:00.000Z' }] }
    expect(eligiblePeriod(two, 'USDC')).toEqual({ from: '2026-12-06T10:42:00.000Z', bounded: false })
  })
  it('is bounded to the backend range limit', () => {
    // A multi-year history is analysed in full; only beyond the ten-year bound is the start moved.
    const multiYear = { ...v, cash: [{ ...v.cash[0], openingInventoryAt: '2024-01-01T00:00:00.000Z' }] }
    expect(eligiblePeriod(multiYear, 'USDC')).toEqual({ from: '2024-01-01T00:00:00.000Z', bounded: false })
    const old = { ...v, cash: [{ ...v.cash[0], openingInventoryAt: '2010-01-01T00:00:00.000Z' }] }
    expect(eligiblePeriod(old, 'USDC')).toEqual({ from: new Date(Date.parse(v.asOf) - MAX_RANGE_DAYS * 86_400_000).toISOString(), bounded: true })
  })
  it('is unavailable without an opening or with no elapsed time', () => {
    expect(eligiblePeriod({ ...v, cash: [{ ...v.cash[0], openingInventoryAt: null }] }, 'USDC')).toEqual({ from: null, reason: 'opening_inventory_unknown' })
    expect(eligiblePeriod({ ...v, cash: [{ ...v.cash[0], openingInventoryAt: fx.AS_OF }] }, 'USDC')).toEqual({ from: null, reason: 'period_too_short' })
  })
})

describe('reporting currency', () => {
  it('asks the backend for the currency and caches it per revision, without reloading the workspace', async () => {
    const log: string[] = []
    const live = (await liveWorkspaceService(backend(undefined, log)).load('demo')).live!
    const before = log.length
    const t = backend(undefined, log)
    const eur = await reportingValuation(live, 'EUR', t)
    expect(eur.reporting).toMatchObject({ currency: 'EUR', completeValue: '94.367285' })
    await reportingValuation(live, 'EUR', t)
    // A request-time valuation is read in another currency at its own instant, so both describe the same evidence.
    const pinned = live.valuation.valuationClock === 'request_time' ? '&asOf=' + encodeURIComponent(live.valuation.asOf) : ''
    expect(log.slice(before)).toEqual(['GET portfolios/' + fx.PORTFOLIO + '/tracking/valuation?currency=EUR' + pinned])
    const gbp = await reportingValuation(live, 'GBP', t)
    expect(gbp.reporting.completeValue).toBeNull() // no reference: unavailable, never converted at parity
    expect(await reportingValuation(live, 'USD', t)).toBe(live.valuation)
  })
})

describe('request coalescing', () => {
  it('shares slow pending reads by normalized query and starts expiration on completion', async () => {
    vi.useFakeTimers()
    try {
      let finish!: (response: Response) => void
      const transport = vi.fn<typeof fetch>(() => new Promise((resolve) => { finish = resolve }))
      const first = backendRequest('portfolios/p/tracking/valuation?currency=USD&asset=USDC', undefined, transport)
      vi.advanceTimersByTime(5000)
      const second = backendRequest('portfolios/p/tracking/valuation?asset=USDC&currency=USD', undefined, transport)
      expect(second).toBe(first)
      expect(transport).toHaveBeenCalledTimes(1)
      finish(Response.json({ available: true }))
      await first
      expect(backendRequest('portfolios/p/tracking/valuation?currency=USD&asset=USDC', undefined, transport)).toBe(first)
      vi.advanceTimersByTime(1501)
      const next = backendRequest('portfolios/p/tracking/valuation?currency=USD&asset=USDC', undefined, transport)
      expect(transport).toHaveBeenCalledTimes(2)
      finish(Response.json({ available: true }))
      await next
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a stable portfolio\'s reads across navigation until a mutation, a new revision, a refresh or expiry', async () => {
    vi.useFakeTimers()
    try {
      const transport = vi.fn<typeof fetch>(async () => Response.json({ available: true }))
      pinBackendReads('portfolios/p', 'capture-1', transport)
      const path = 'portfolios/p/analytics/performance?asset=USD&asOf=2026-12-08T18%3A52%3A12.112Z&from=x'
      const first = backendRequest(path, undefined, transport)
      await first
      vi.advanceTimersByTime(5 * 60_000)
      expect(backendRequest(path, undefined, transport)).toBe(first)
      expect(transport).toHaveBeenCalledTimes(1)
      await backendRequest('portfolios/p/scenarios', {}, transport) // a mutation
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(3)
      vi.advanceTimersByTime(10 * 60_000 + 1) // expiry
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(4)
      pinBackendReads('portfolios/p', 'capture-1', transport) // the same revision keeps what was read
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(4)
      pinBackendReads('portfolios/p', 'capture-2', transport) // another capture
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(5)
      forgetBackendReads('portfolios/p', transport) // an explicit refresh
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(6)
      vi.advanceTimersByTime(1501) // no longer stable: only coalesced
      await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(7)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an explicit cutoff alone is not proof of immutability: other portfolios and market reads are only coalesced', async () => {
    vi.useFakeTimers()
    try {
      const transport = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
      pinBackendReads('portfolios/sample', 'capture-1', transport)
      const paths = ['portfolios/actual/analytics/exposure?asset=USD&asOf=2026-11-01T00%3A00%3A00.000Z', 'portfolios/sample2/accounting?asOf=t',
        'market-events/e1', 'portfolios']
      for (const path of paths) await backendRequest(path, undefined, transport)
      await Promise.all(paths.map((path) => backendRequest(path, undefined, transport))) // within the window: shared
      expect(transport).toHaveBeenCalledTimes(4)
      vi.advanceTimersByTime(1501)
      for (const path of paths) await backendRequest(path, undefined, transport)
      expect(transport).toHaveBeenCalledTimes(8)
      // An identity change forgets the stable registration too.
      await backendRequest('portfolios/sample/analytics/exposure?asset=USD&asOf=t', undefined, transport)
      resetBackendReads(transport)
      await backendRequest('portfolios/sample/analytics/exposure?asset=USD&asOf=t', undefined, transport)
      vi.advanceTimersByTime(1501)
      await backendRequest('portfolios/sample/analytics/exposure?asset=USD&asOf=t', undefined, transport)
      expect(transport).toHaveBeenCalledTimes(11)
    } finally {
      vi.useRealTimers()
    }
  })

  it('retains unrelated results after computations, clears them after writes, and retries failures', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ version: 1 }))
      .mockResolvedValueOnce(Response.json({ preview: true }))
      .mockResolvedValueOnce(Response.json({ saved: true }))
      .mockResolvedValueOnce(json(503, 'temporarily_unavailable'))
      .mockResolvedValueOnce(Response.json({ version: 2 }))
    await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ version: 1 })
    await backendRequest('portfolios/p/scenarios/evaluate', {}, transport)
    await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ version: 1 })
    expect(transport).toHaveBeenCalledTimes(2)
    await backendRequest('portfolios/p/scenarios', {}, transport)
    await expect(backendRequest('portfolios', undefined, transport)).rejects.toMatchObject({ status: 503 })
    await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ version: 2 })
    expect(transport).toHaveBeenCalledTimes(5)
  })
})

it('does not reuse reads observed while a mutation was pending', async () => {
  let commit!: (response: Response) => void
  const transport = vi.fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise((resolve) => { commit = resolve }))
    .mockResolvedValueOnce(Response.json({ revision: 'before' }))
    .mockResolvedValueOnce(Response.json({ revision: 'after' }))
  const write = backendRequest('portfolios/p/scenarios', {}, transport)
  await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ revision: 'before' })
  commit(Response.json({ saved: true }))
  await write
  await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ revision: 'after' })
})

it('reads the Sample with the portfolio list, and readiness with the valuation, not one round trip after another', async () => {
  const active = new Set<string>()
  const concurrent = new Map<string, string[]>()
  const base = backend(undefined, [])
  // Each response arrives a little later, so reads issued together are outstanding together.
  const transport: typeof fetch = async (input, options) => {
    const path = (options?.method ?? 'GET') + ' ' + String(input).replace('/scevia-local/v1/', '').split('?')[0]!.replace(/portfolios\/[^/]+\//, 'portfolios/:id/')
    concurrent.set(path, [...active])
    active.add(path)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active.delete(path)
    return base(input, options)
  }
  await liveWorkspaceService(transport).load('demo')
  // The Sample read starts while the portfolio list is outstanding (or the reverse), not after it.
  expect([...concurrent.get('GET sample')!, ...concurrent.get('GET portfolios')!]).toEqual(expect.arrayContaining([expect.stringMatching(/^GET (sample|portfolios)$/)]))
  // Readiness is requested with the valuation: one of them is outstanding when the other starts.
  expect([...concurrent.get('GET portfolios/:id/tracking/readiness')!, ...concurrent.get('GET portfolios/:id/tracking/valuation')!])
    .toEqual(expect.arrayContaining([expect.stringMatching(/tracking\/(readiness|valuation)$/)]))
})

it('publishes valuation before exposure settles and acquires platform history on selection', async () => {
  const paths: string[] = []
  let release!: () => void
  const hold = new Promise<void>((resolve) => { release = resolve })
  const base = backend(undefined, paths)
  const transport: typeof fetch = async (input, options) => {
    if (String(input).includes('/analytics/exposure')) await hold
    return base(input, options)
  }
  const service = liveWorkspaceService(transport)
  let published!: (snapshot: Awaited<ReturnType<typeof service.load>>) => void
  const initial = new Promise<Awaited<ReturnType<typeof service.load>>>((resolve) => { published = resolve })
  const full = service.load('demo', published)
  const first = await initial
  expect(first.live?.valuation.holdings).toBeDefined()
  expect(first.live?.scopes[0]?.exposure).toMatchObject({ code: 'loading_scope' })
  expect(paths.some((path) => path.includes('/analytics/performance'))).toBe(false)
  release()
  const later = await full
  expect(later.live?.scopes[0]?.exposure.ok).toBe(true)
  expect(paths.some((path) => path.includes('/analytics/performance'))).toBe(false)
  await later.live?.loadVenue?.(later.live.venues[0]!.venue)
  expect(paths.some((path) => path.includes('/analytics/performance'))).toBe(true)
})

describe('request cache correctness', () => {
  it('reads a busy refusal as a transient limit, not a calculation failure', () => {
    expect(classify(503, 'service_busy')).toBe('rate_limited')
    expect(classify(503, 'temporarily_unavailable')).toBe('backend')
  })
  const pinnedPath = 'portfolios/p/analytics/exposure?asset=USD&asOf=2026-12-08T18%3A52%3A12.112Z'
  it('never keeps a read that started before a mutation and completed after it committed', async () => {
    let answer!: (response: Response) => void
    const transport = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(Response.json({ saved: true }))
      .mockResolvedValueOnce(Response.json({ revision: 'after' }))
    const stale = backendRequest(pinnedPath, undefined, transport)
    await backendRequest('portfolios/p/scenarios', {}, transport)
    answer(Response.json({ revision: 'before' }))
    await expect(stale).resolves.toEqual({ revision: 'before' })
    await expect(backendRequest(pinnedPath, undefined, transport)).resolves.toEqual({ revision: 'after' })
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it('does not keep a read issued while a mutation is pending, even after the mutation fails', async () => {
    let reject!: (response: Response) => void
    const transport = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((resolve) => { reject = resolve }))
      .mockResolvedValueOnce(Response.json({ revision: 'during' }))
      .mockResolvedValueOnce(Response.json({ revision: 'later' }))
    const write = backendRequest('portfolios/p/scenarios', {}, transport)
    await expect(backendRequest(pinnedPath, undefined, transport)).resolves.toEqual({ revision: 'during' })
    reject(Response.json({ error: { code: 'conflict' } }, { status: 409 }))
    await expect(write).rejects.toMatchObject({ status: 409 })
    await expect(backendRequest(pinnedPath, undefined, transport)).resolves.toEqual({ revision: 'later' })
  })

  it('retries a failed read instead of sharing its failure', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 'busy' } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: 1 }))
    await expect(backendRequest(pinnedPath, undefined, transport)).rejects.toMatchObject({ status: 503 })
    await expect(backendRequest(pinnedPath, undefined, transport)).resolves.toEqual({ ok: 1 })
  })

  it('keeps results of different scopes and cutoffs apart (rapid navigation and scope changes)', async () => {
    const transport = vi.fn<typeof fetch>(async (input) => Response.json({ url: String(input) }))
    const a = 'portfolios/p/analytics/exposure?asset=USD&asOf=t1'
    const b = 'portfolios/p/analytics/exposure?asset=USD&asOf=t1&accounts=x'
    const c = 'portfolios/q/analytics/exposure?asset=USD&asOf=t1'
    const d = 'portfolios/p/analytics/exposure?asset=USD&asOf=t2'
    const results = await Promise.all([a, b, c, d, a, b].map((path) => backendRequest(path, undefined, transport)))
    expect(transport).toHaveBeenCalledTimes(4)
    expect(new Set(results.map((r) => (r as { url: string }).url)).size).toBe(4)
    expect(results[4]).toBe(results[0])
  })

  it('bounds outstanding reads and starts queued reads as earlier ones finish', async () => {
    const pending: ((r: Response) => void)[] = []
    const transport = vi.fn<typeof fetch>(() => new Promise((resolve) => { pending.push(resolve) }))
    const reads = Array.from({ length: 9 }, (_, i) => backendRequest('portfolios/p/x' + i, undefined, transport))
    await Promise.resolve()
    expect(transport).toHaveBeenCalledTimes(6)
    expect(backendReadStats(transport).queued).toBe(3)
    pending.shift()!(Response.json({ i: 0 }))
    await reads[0]
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(7))
    const all = Promise.all(reads)
    await vi.waitFor(() => {
      while (pending.length) pending.shift()!(Response.json({}))
      expect(transport).toHaveBeenCalledTimes(9)
    })
    while (pending.length) pending.shift()!(Response.json({}))
    await all
    expect(backendReadStats(transport).active).toBe(0)
  })

  it('starts a queued first-screen read before earlier queued secondary reads', async () => {
    const pending: ((r: Response) => void)[] = []
    const transport = vi.fn<typeof fetch>(() => new Promise((resolve) => { pending.push(resolve) }))
    const secondary = Array.from({ length: 8 }, (_, i) => backendRequest('portfolios/p/analytics/exposure?asset=A' + i, undefined, transport))
    const hero = backendRequest('portfolios/p/analytics/reporting-performance?from=a&asOf=b&currency=USD', undefined, transport)
    await Promise.resolve()
    expect(transport).toHaveBeenCalledTimes(6)
    pending.shift()!(Response.json({}))
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(7))
    // The freed slot goes to the reporting read, although two exposure reads were queued before it.
    expect(String(transport.mock.calls[6]![0])).toContain('/analytics/reporting-performance')
    const all = Promise.all([...secondary, hero])
    await vi.waitFor(() => {
      while (pending.length) pending.shift()!(Response.json({}))
      expect(transport).toHaveBeenCalledTimes(9)
    })
    while (pending.length) pending.shift()!(Response.json({}))
    await all
    expect(backendReadStats(transport).active).toBe(0)
  })

  it('forgets every reusable read on an identity reset, without reusing reads already in flight', async () => {
    let answer!: (r: Response) => void
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ owner: 'a' }))
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(Response.json({ owner: 'b' }))
    await backendRequest(pinnedPath, undefined, transport)
    resetBackendReads(transport)
    expect(backendReadStats(transport).entries).toBe(0)
    const inflight = backendRequest('portfolios', undefined, transport)
    resetBackendReads(transport)
    answer(Response.json({ owner: 'a' }))
    await inflight
    await expect(backendRequest('portfolios', undefined, transport)).resolves.toEqual({ owner: 'b' })
  })

  it('bounds the bytes of kept results', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024)
    const transport = vi.fn<typeof fetch>(async () => Response.json({ big }))
    for (let i = 0; i < 12; i++) await backendRequest(`portfolios/p/analytics/exposure?asOf=t&asset=A${i}`, undefined, transport)
    const stats = backendReadStats(transport)
    expect(stats.bytes).toBeLessThanOrEqual(24 * 1024 * 1024)
    expect(stats.entries).toBeLessThan(12)
    // The oldest result was evicted and is read again; the newest is still reused.
    await backendRequest('portfolios/p/analytics/exposure?asOf=t&asset=A11', undefined, transport)
    expect(transport).toHaveBeenCalledTimes(12)
    await backendRequest('portfolios/p/analytics/exposure?asOf=t&asset=A0', undefined, transport)
    expect(transport).toHaveBeenCalledTimes(13)
  })
})
