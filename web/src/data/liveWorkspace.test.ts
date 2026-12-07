import { describe, expect, it } from 'vitest'
import { BackendError, eligiblePeriod, failureKind, liveWorkspaceService, reportingValuation } from './liveWorkspace'
import { readValuation } from './live/contracts'
import * as fx from './live/fixtures'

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
    if (path.endsWith('/tracking/valuation')) return Response.json(fx.valuation(q.get('currency') ?? 'USD', refreshed ? 'm2' : 'm1'))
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
    const old = { ...v, cash: [{ ...v.cash[0], openingInventoryAt: '2024-01-01T00:00:00.000Z' }] }
    expect(eligiblePeriod(old, 'USDC')).toEqual({ from: '2025-12-06T10:46:52.000Z', bounded: true })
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
    expect(log.slice(before)).toEqual(['GET portfolios/' + fx.PORTFOLIO + '/tracking/valuation?currency=EUR'])
    const gbp = await reportingValuation(live, 'GBP', t)
    expect(gbp.reporting.completeValue).toBeNull() // no reference: unavailable, never converted at parity
    expect(await reportingValuation(live, 'USD', t)).toBe(live.valuation)
  })
})
