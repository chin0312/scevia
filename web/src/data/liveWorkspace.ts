/* Development connection to the authoritative backend (through the loopback-only Vite proxy, which keeps the backend
   token server-side). The backend is the engine: this file requests, validates and qualifies its results, and never
   calculates a financial figure. Each request has its own outcome, so one failed or ineligible view never empties the
   others, and a failure is never shown as empty data or replaced by the Sample. */
import { bundledService, DEMO_ID, DEMO_SUMMARY, DEV_FIXTURE_SUMMARY, FIXTURE_ID, readDemo, readPortfolioList, type WorkspaceService, type WorkspaceSnapshot, type WorkspaceSummary } from './workspace'
import { ContractError, readDenominations, readExposure, readPerformance, readScope, readValuation, revisionConflicts, scopeAssets,
  type Denomination, type Exposure, type Performance, type Valuation } from './live/contracts'

export const liveEnabled = import.meta.env.DEV && import.meta.env.VITE_SCEVIA_NATIVE === '1'

/** Why a backend result isn't shown. `not_eligible` is not a failure: the evidence doesn't support the view. */
export type FailureKind = 'authorization' | 'not_found' | 'unavailable_evidence' | 'provider' | 'rate_limited' | 'backend' | 'invalid_response' | 'network' | 'not_eligible'
export const FAILURE_TEXT: Record<FailureKind, string> = {
  authorization: 'Not authorized to read this portfolio.',
  not_found: 'The backend has no such portfolio.',
  unavailable_evidence: 'The evidence for this view isn’t available.',
  provider: 'The market data provider didn’t respond.',
  rate_limited: 'Too many requests to the Scevia service just now. Try again in a minute.',
  backend: 'The backend couldn’t calculate this.',
  invalid_response: 'The backend returned a response Scevia couldn’t read.',
  network: 'The backend couldn’t be reached.',
  not_eligible: 'Not enough evidence for this view.',
}
export class BackendError extends Error {
  readonly kind: FailureKind
  readonly code: string
  readonly status: number | null
  /** The response body of a refused request, for the few routes that explain a refusal in it (e.g. import row issues). */
  readonly body: unknown
  constructor(kind: FailureKind, code: string, status: number | null = null, body: unknown = null) { super(code); this.kind = kind; this.code = code; this.status = status; this.body = body }
}
export function classify(status: number, code: string): FailureKind {
  if (status === 401 || status === 403) return 'authorization'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'
  if (/^provider_|_provider_|upstream/.test(code) || status === 502 || status === 504) return 'provider'
  if (status === 422 || status === 409) return 'unavailable_evidence'
  return 'backend'
}
export type Outcome<T> = { ok: true; value: T } | { ok: false; kind: FailureKind; code: string }
const toFailure = (e: unknown): { ok: false; kind: FailureKind; code: string } =>
  e instanceof BackendError ? { ok: false, kind: e.kind, code: e.code }
    : e instanceof ContractError ? { ok: false, kind: 'invalid_response', code: e.message }
      : { ok: false, kind: 'network', code: e instanceof Error ? e.name : 'network' }
export const failureKind = (e: unknown) => toFailure(e).kind
async function settle<T>(p: Promise<T>): Promise<Outcome<T>> { try { return { ok: true, value: await p } } catch (e) { return toFailure(e) } }

/** A backend read (no body) or write (POST, or PATCH for the few reviewed update routes). */
export async function backendRequest(path: string, body?: object, transport: typeof fetch = fetch, method?: 'PATCH'): Promise<unknown> {
  let response: Response
  try {
    response = await transport('/scevia-local/v1/' + path, {
      method: body === undefined ? 'GET' : method ?? 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000), cache: 'no-store',
    })
  } catch (e) { throw new BackendError('network', e instanceof Error ? e.name : 'network') }
  let payload: unknown
  try { payload = await response.json() } catch {
    throw response.ok ? new BackendError('invalid_response', 'invalid_json', response.status) : new BackendError(classify(response.status, ''), 'http_' + response.status, response.status)
  }
  if (!response.ok) {
    const err = payload && typeof payload === 'object' ? (payload as { error?: { code?: unknown } }).error : null
    const code = typeof err?.code === 'string' ? err.code : 'http_' + response.status
    throw new BackendError(classify(response.status, code), code, response.status, payload)
  }
  return payload
}

/** Analyses are bounded to the backend's 366 daily buckets. */
export const MAX_RANGE_DAYS = 365
/** The eligible period of one asset starts once every bucket in that asset has an opening (the latest opening), not at
 *  the earliest opening in the portfolio, and is bounded to the backend's range limit. */
export function eligiblePeriod(v: Valuation, asset: string): { from: string; bounded: boolean } | { from: null; reason: string } {
  const buckets = v.cash.filter((c) => c.asset === asset)
  if (!buckets.length || buckets.some((c) => !c.openingInventoryAt)) return { from: null, reason: 'opening_inventory_unknown' }
  const latest = buckets.map((c) => c.openingInventoryAt!).sort().at(-1)!
  const end = Date.parse(v.asOf), start = Date.parse(latest)
  if (!(start < end)) return { from: null, reason: 'period_too_short' }
  const floor = end - MAX_RANGE_DAYS * 86_400_000
  return start < floor ? { from: new Date(floor).toISOString(), bounded: true } : { from: new Date(start).toISOString(), bounded: false }
}

export interface LiveScope {
  asset: string
  /** Start of the performance period, or null with the reason it isn't eligible. */
  period: { from: string; bounded: boolean } | { from: null; reason: string }
  performance: Outcome<Performance>
  exposure: Outcome<Exposure>
  /** Revisions or cutoffs that differ between this scope's results; they're shown, never silently combined. */
  conflicts: string[]
}
export interface LivePortfolio {
  portfolioId: string
  valuation: Valuation
  /** Assets come from the backend's scope discovery; `fallback` means scope failed and valuation assets were used. */
  scope: { status: 'available' | 'partial' | 'fallback'; issue: FailureKind | null }
  denominations: Outcome<{ asOf: string; groups: Denomination[]; unknownAccounts: number }>
  scopes: LiveScope[]
}

export function liveWorkspaceService(transport: typeof fetch = fetch): WorkspaceService {
  const bundled = bundledService({ latencyMs: 0 })
  const request = (path: string, body?: object) => backendRequest(path, body, transport)
  // One user-facing Sample: the backend's /v1/sample workspace (its /v1/demo alias and earlier reset workspaces are
  // not listed separately). Actual and Paper portfolios come from the owner's list, archived ones included and marked.
  // The bundled fixture stays selectable as a labelled development fixture.
  let sampleId: string | null = null
  const summaries = async (): Promise<WorkspaceSummary[]> => {
    const portfolios = readPortfolioList(await request('portfolios'))
    if (!portfolios) throw new BackendError('invalid_response', 'invalid_portfolio_list')
    if (!sampleId && portfolios.some((p) => p.mode === 'demo')) {
      const d = readDemo(await request('sample').catch(() => null))
      if (d.status === 'available') sampleId = d.portfolioId
    }
    const sample = portfolios.find((p) => p.id === sampleId)
    return [{ ...DEMO_SUMMARY, ...(sampleId ? { backendId: sampleId } : {}), ...(sample ? { capabilities: sample.capabilities, accountCount: sample.accountCount } : {}) },
      ...portfolios.filter((item) => item.mode === 'actual' || item.mode === 'paper'), DEV_FIXTURE_SUMMARY]
  }
  async function load(id: string, refresh = false): Promise<WorkspaceSnapshot> {
    if (id === FIXTURE_ID) return { ...(await bundled.load(id)), summary: DEV_FIXTURE_SUMMARY }
    const list = await summaries()
    const summary = list.find((item) => item.id === id)
    if (!summary) throw new BackendError('not_found', 'workspace_not_found')
    const checkedAt = new Date().toISOString()
    let portfolioId = id
    let refreshIssue: string | null = null
    if (id === DEMO_ID) {
      // Resume the owner's Sample, or initialize it through the backend's own workflow. An unavailable Sample is its
      // own state; the fixture is never put in its place.
      let demo = readDemo(await request('sample'))
      if (demo.status === 'initialization_required') demo = readDemo(await request('sample', {}))
      if (demo.status !== 'available' || demo.mode !== 'demo') {
        return { summary, status: 'unavailable', reason: demo.status === 'unavailable' ? demo.reason : 'real_demo_unavailable',
          financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null,
          accounts: [], streams: [], checkedAt, data: null }
      }
      portfolioId = demo.portfolioId
      sampleId = demo.portfolioId
      if (refresh) {
        const result = await request('demo/refresh', { portfolioId, revision: demo.revision }) as { refresh?: unknown }
        if (Array.isArray(result?.refresh) && result.refresh.some((row) => !row || typeof row !== 'object' || (row as { status?: unknown }).status !== 'observed')) refreshIssue = 'partial_market_refresh'
      }
    }
    const prefix = 'portfolios/' + encodeURIComponent(portfolioId)
    // The valuation fixes the cutoff; every other result is requested at that same cutoff.
    const valuation = readValuation(await request(prefix + '/tracking/valuation'))
    const asOf = valuation.asOf
    const [scopeRes, denominations] = await Promise.all([
      settle(request(prefix + '/analytics/scope').then(readScope)),
      settle(request(prefix + '/analytics/denominations?' + new URLSearchParams({ asOf })).then(readDenominations)),
    ])
    const assets = scopeRes.ok ? scopeAssets(scopeRes.value) : [...new Set(valuation.cash.map((c) => c.asset))].sort()
    const scopes = await Promise.all(assets.map(async (asset): Promise<LiveScope> => {
      const period = eligiblePeriod(valuation, asset)
      const [exposure, performance] = await Promise.all([
        settle(request(prefix + '/analytics/exposure?' + new URLSearchParams({ asset, asOf })).then(readExposure)),
        period.from !== null ? settle(request(prefix + '/analytics/performance?' + new URLSearchParams({ asset, asOf, from: period.from })).then(readPerformance))
          : Promise.resolve<Outcome<Performance>>({ ok: false, kind: 'not_eligible', code: period.reason }),
      ])
      return { asset, period, exposure, performance, conflicts: revisionConflicts(performance.ok ? performance.value : null, exposure.ok ? exposure.value : null, asOf) }
    }))
    const live: LivePortfolio = { portfolioId, valuation, denominations, scopes,
      scope: scopeRes.ok ? { status: scopeRes.value.status, issue: null } : { status: 'fallback', issue: scopeRes.kind } }
    const opens = valuation.cash.flatMap((c) => c.openingInventoryAt ?? []).sort()
    const complete = valuation.reporting.completeValue != null
    return { summary, status: 'ready', reason: refreshIssue, financialRevision: valuation.financialRevision, marketRevision: valuation.marketRevision,
      valuationAsOf: asOf, historyStart: opens[0] ?? null, accounts: [], checkedAt, data: null, live, streams: [
        { id: 'market', state: 'partial', asOf, checkedAt, detail: 'Shared market references with backend freshness and coverage.' },
        { id: 'valuation', state: complete ? 'cached_snapshot' : 'partial', asOf, checkedAt, detail: 'Canonical backend valuation.' },
      ] }
  }
  return {
    list: () => summaries().catch(() => bundled.list()), load,
    async create(name) {
      const r = await request('portfolios', { name }) as { id?: unknown; name?: unknown }
      if (typeof r?.id !== 'string' || typeof r.name !== 'string') throw new BackendError('invalid_response', 'invalid_portfolio')
      return { id: r.id, name: r.name, mode: 'actual', blurb: 'No accounts yet', accountCount: 0 }
    },
    async createPaper(input) { return (await import('./live/paper')).createPaperPortfolio(input, transport) },
    async archive(id) {
      const r = await request('portfolios/' + encodeURIComponent(id) + '/archive', {}) as { archivedAt?: unknown }
      return typeof r?.archivedAt === 'string' ? r.archivedAt : new Date().toISOString()
    },
    async restore(id) { await request('portfolios/' + encodeURIComponent(id) + '/restore', {}) },
    async rename(id, name) {
      const r = await backendRequest('portfolios/' + encodeURIComponent(id), { name }, transport, 'PATCH') as { name?: unknown }
      if (typeof r?.name !== 'string') throw new BackendError('invalid_response', 'invalid_portfolio')
      return r.name
    },
    async refresh(current) {
      const snapshot = await load(current.summary.id, true)
      return { snapshot, changed: snapshot.financialRevision !== current.financialRevision || snapshot.marketRevision !== current.marketRevision
        || snapshot.live?.valuation.revision !== current.live?.valuation.revision }
    },
  }
}

/** The backend's valuation in another reporting currency (backend FX; nothing converted here). Cached per portfolio,
 *  valuation revision and currency, so changing the preference never reloads the workspace. */
const reportingCache = new Map<string, Promise<Valuation>>()
export function reportingValuation(live: LivePortfolio, currency: string, transport: typeof fetch = fetch): Promise<Valuation> {
  if (live.valuation.reporting.currency === currency) return Promise.resolve(live.valuation)
  const key = [live.portfolioId, live.valuation.revision, currency].join('|')
  let p = reportingCache.get(key)
  if (!p) {
    p = backendRequest('portfolios/' + encodeURIComponent(live.portfolioId) + '/tracking/valuation?' + new URLSearchParams({ currency }), undefined, transport).then(readValuation)
    p.catch(() => reportingCache.delete(key))
    if (reportingCache.size > 12) reportingCache.delete(reportingCache.keys().next().value!)
    reportingCache.set(key, p)
  }
  return p
}
