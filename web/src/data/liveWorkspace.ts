import { bundledService, DEMO_ID, FIXTURE_ID, readDemo, readPortfolioList, type WorkspaceService, type WorkspaceSnapshot } from './workspace'

export type ApiRecord = Record<string, unknown>
export const record = (value: unknown): ApiRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ApiRecord : {}
export const rows = (value: unknown): ApiRecord[] => Array.isArray(value) ? value.map(record) : []
export const str = (value: unknown): string | null => typeof value === 'string' ? value : null
export const liveEnabled = import.meta.env.DEV && import.meta.env.VITE_SCEVIA_NATIVE === '1'

export type LivePortfolio = {
  portfolioId: string
  valuation: ApiRecord
  scopes: { asset: string; exposure: ApiRecord; performance: ApiRecord | null }[]
}

export async function backendRequest(path: string, body?: object, transport: typeof fetch = fetch) {
  const response = await transport('/scevia-local/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000), cache: 'no-store',
  })
  const payload: unknown = await response.json()
  if (!response.ok) throw new Error(str(record(record(payload).error).code) ?? 'backend_unavailable')
  return payload
}

export function liveWorkspaceService(transport: typeof fetch = fetch): WorkspaceService {
  const bundled = bundledService({ latencyMs: 0 })
  const request = (path: string, body?: object) => backendRequest(path, body, transport)
  const summaries = async () => {
    const fallback = await bundled.list()
    const portfolios = readPortfolioList(await request('portfolios'))
    if (!portfolios) throw new Error('invalid_portfolio_list')
    return [...fallback, ...portfolios.filter((item) => item.mode === 'actual')]
  }
  async function load(id: string, refresh = false): Promise<WorkspaceSnapshot> {
    if (id === FIXTURE_ID) return bundled.load(id)
    const list = await summaries()
    const summary = list.find((item) => item.id === id)
    if (!summary) throw new Error('workspace_not_found')
    const checkedAt = new Date().toISOString()
    let portfolioId = id
    let refreshIssue: string | null = null
    if (id === DEMO_ID) {
      let demo = readDemo(await request('demo'))
      if (demo.status === 'initialization_required') demo = readDemo(await request('demo', {}))
      if (demo.status !== 'available' || demo.mode !== 'demo') {
        return { summary, status: 'unavailable', reason: demo.status === 'unavailable' ? demo.reason : 'real_demo_unavailable',
          financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null,
          accounts: [], streams: [], checkedAt, data: null }
      }
      portfolioId = demo.portfolioId
      if (refresh) {
        const result = record(await request('demo/refresh', { portfolioId, revision: demo.revision }))
        if (rows(result.refresh).some((row) => row.status !== 'observed')) refreshIssue = 'partial_market_refresh'
      }
    }
    const prefix = 'portfolios/' + encodeURIComponent(portfolioId)
    const valuation = record(await request(prefix + '/tracking/valuation'))
    const asOf = str(valuation.asOf)
    const financialRevision = str(valuation.financialRevision)
    const marketRevision = str(valuation.marketRevision)
    if (!asOf || !financialRevision || !marketRevision) throw new Error('invalid_valuation')
    const balances = rows(valuation.cash)
    const assets = [...new Set([...balances, ...rows(valuation.holdings)].flatMap(({ asset }) => str(asset) ?? []))].slice(0, 8)
    const starts = balances.flatMap((item) => str(item.openingInventoryAt) ?? []).sort()
    const scopes = await Promise.all(assets.map(async (asset) => {
      const query = new URLSearchParams({ asset, asOf })
      const from = starts[0]
      const [exposure, performance] = await Promise.all([
        request(prefix + '/analytics/exposure?' + query).then(record).catch(() => ({})),
        from && from < asOf ? request(prefix + '/analytics/performance?' + new URLSearchParams({ asset, asOf, from }))
          .then(record).catch(() => null) : Promise.resolve(null),
      ])
      return { asset, exposure, performance }
    }))
    const reporting = record(valuation.reporting)
    return { summary, status: 'ready', reason: refreshIssue, financialRevision, marketRevision, valuationAsOf: asOf,
      historyStart: starts[0] ?? null, accounts: [], checkedAt, data: null,
      live: { portfolioId, valuation, scopes }, streams: [
        { id: 'market', state: 'partial', asOf, checkedAt, detail: 'Shared market references with backend freshness and coverage.' },
        { id: 'valuation', state: reporting.completeValue == null ? 'partial' : 'cached_snapshot', asOf, checkedAt, detail: 'Canonical backend valuation.' },
      ] }
  }
  return {
    list: () => summaries().catch(() => bundled.list()), load,
    async refresh(current) {
      const snapshot = await load(current.summary.id, true)
      return { snapshot, changed: snapshot.financialRevision !== current.financialRevision || snapshot.marketRevision !== current.marketRevision
        || snapshot.live?.valuation.revision !== current.live?.valuation.revision }
    },
  }
}
