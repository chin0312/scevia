import { expect, it } from 'vitest'
import { liveWorkspaceService } from './liveWorkspace'

it('initializes and refreshes real Demo using the backend ID and unchanged native values', async () => {
  const calls: Array<[string, string | undefined, unknown]> = []
  let refresh = false
  const demo = { status: 'available', portfolioId: 'canonical-demo', mode: 'demo',
    revision: 'reviewed-capture', capturedAt: '2026-12-05T00:00:00Z' }
  const transport: typeof fetch = async (input, options) => {
    const url = String(input)
    calls.push([url, options?.method, options?.body])
    if (url.endsWith('/portfolios')) return Response.json({ items: [] })
    if (url.endsWith('/demo/refresh')) {
      refresh = true
      return Response.json({ ...demo, refresh: [{ status: 'partial' }] })
    }
    if (url.endsWith('/demo')) return Response.json(options?.method === 'GET' && !refresh ? { status: 'initialization_required' } : demo)
    if (url.endsWith('/tracking/valuation')) return Response.json({
      asOf: '2026-12-06T00:00:00Z', financialRevision: 'financial', marketRevision: refresh ? 'market2' : 'market1',
      cash: [{ asset: 'USDC', portfolioValue: '99.82305' }], reporting: { completeValue: null },
    })
    return Response.json({ liquidity: { rows: [] } })
  }
  const service = liveWorkspaceService(transport)
  const snapshot = await service.load('demo')
  expect(snapshot.data).toBeNull()
  expect(snapshot.live?.valuation.cash).toEqual([{ asset: 'USDC', portfolioValue: '99.82305' }])
  expect(calls.some(([path, method]) => path.endsWith('/demo') && method === 'POST')).toBe(true)
  const result = await service.refresh(snapshot)
  expect(result.changed).toBe(true)
  expect(result.snapshot.reason).toBe('partial_market_refresh')
  const post = calls.find(([path]) => path.endsWith('/demo/refresh'))
  expect(JSON.parse(String(post?.[2]))).toEqual({ portfolioId: 'canonical-demo', revision: 'reviewed-capture' })
})

it('keeps an unavailable Demo separate from the static Sample', async () => {
  const service = liveWorkspaceService(async (input) => String(input).endsWith('/portfolios')
    ? Response.json({ items: [] }) : Response.json({ status: 'unavailable', reason: 'capture_missing' }))
  expect(await service.load('demo')).toMatchObject({ status: 'unavailable', data: null, reason: 'capture_missing' })
  expect((await service.load('sample')).data?.isSample).toBe(true)
})
