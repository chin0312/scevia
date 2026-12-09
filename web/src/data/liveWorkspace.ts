/* Development connection to the authoritative backend (through the loopback-only Vite proxy, which keeps the backend
   token server-side). The backend is the engine: this file requests, validates and qualifies its results, and never
   calculates a financial figure. Each request has its own outcome, so one failed or ineligible view never empties the
   others, and a failure is never shown as empty data or replaced by the Sample. */
import { bundledService, DEMO_ID, DEMO_SUMMARY, DEV_FIXTURE_SUMMARY, FIXTURE_ID, readDemo, readPortfolioList, type WorkspaceService, type WorkspaceSnapshot, type WorkspaceSummary } from './workspace'
import { devRequested } from './devWorkspaces'
import { ContractError, readDenominations, readExposure, readPerformance, readScope, readValuation, revisionConflicts, scopeAssets,
  type Denomination, type Exposure, type Performance, type Valuation } from './live/contracts'

export const liveEnabled = import.meta.env.PROD || (import.meta.env.DEV && import.meta.env.VITE_SCEVIA_NATIVE === '1')
const apiPrefix = import.meta.env.PROD ? '/v1/' : '/scevia-local/v1/'

/** Why a backend result isn't shown. `not_eligible` is not a failure: the evidence doesn't support the view. */
export type FailureKind = 'read_only' | 'authorization' | 'not_found' | 'unavailable_evidence' | 'provider' | 'rate_limited' | 'backend' | 'invalid_response' | 'network' | 'not_eligible'
export const FAILURE_TEXT: Record<FailureKind, string> = {
  read_only: 'This public demo is read-only. Changes can’t be saved here.',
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
  if (status === 403 && code === 'read_only_demo') return 'read_only'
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
/* Share in-flight reads for their entire lifetime. The short reuse window starts
   when a successful response arrives, independently of its network duration. */
const READ_WINDOW_MS = 1500
const READ_RESULT_LIMIT = 300
/** The backend allows a bounded number of Sample refresh pages a minute. */
export const refreshPacing = { windowMs: 61_000, wait: (ms: number) => new Promise<void>((res) => setTimeout(res, ms)) }
type ReadEntry = { completedAt: number | null; p: Promise<unknown> }
const reads = new WeakMap<typeof fetch, Map<string, ReadEntry>>()
const writes = new WeakMap<typeof fetch, number>()

function readKey(path: string) {
  const index = path.indexOf('?')
  if (index === -1) return path
  const query = new URLSearchParams(path.slice(index + 1))
  query.sort()
  const normalized = query.toString()
  return normalized ? path.slice(0, index) + '?' + normalized : path.slice(0, index)
}

function isComputation(path: string) {
  const route = path.split('?')[0]
  return /^(?:portfolios|simulations)\/[^/]+\/scenarios\/(?:baseline|baseline\/instruments|evaluate|evaluate-denominations|compare)$/.test(route)
    || /^portfolios\/[^/]+\/analytics\/(?:overlap|conditional-settlement)$/.test(route)
    || /^simulations\/[^/]+\/replays\/evaluate$/.test(route)
    || route === 'market-references/aligned'
}

export function backendRequest(path: string, body?: object, transport: typeof fetch = fetch, method?: 'PATCH' | 'DELETE'): Promise<unknown> {
  let mine = reads.get(transport)
  if (!mine) { mine = new Map(); reads.set(transport, mine) }
  if (body !== undefined || method === 'DELETE') {
    if (!method && isComputation(path)) return send(path, body, transport, method)
    const cache = mine
    cache.clear()
    writes.set(transport, (writes.get(transport) ?? 0) + 1)
    return send(path, body, transport, method).finally(() => {
      cache.clear()
      const pending = (writes.get(transport) ?? 1) - 1
      if (pending) writes.set(transport, pending)
      else writes.delete(transport)
    })
  }
  if (writes.has(transport)) return send(path, undefined, transport)
  const key = readKey(path)
  const hit = mine.get(key)
  if (hit && (hit.completedAt === null || Date.now() - hit.completedAt < READ_WINDOW_MS)) return hit.p
  const cache = mine
  const p = send(path, undefined, transport)
  const entry: ReadEntry = { completedAt: null, p }
  cache.set(key, entry)
  void p.then(() => {
    if (cache.get(key) !== entry) return
    entry.completedAt = Date.now()
    cache.delete(key)
    cache.set(key, entry)
    let completed = 0
    for (const row of cache.values()) if (row.completedAt !== null) completed++
    for (const [candidate, row] of cache) {
      if (completed <= READ_RESULT_LIMIT) break
      if (row.completedAt !== null) { cache.delete(candidate); completed-- }
    }
  }, () => {
    if (cache.get(key) === entry) cache.delete(key)
  })
  return p
}
async function send(path: string, body: object | undefined, transport: typeof fetch, method?: 'PATCH' | 'DELETE'): Promise<unknown> {
  let response: Response
  try {
    response = await transport(apiPrefix + path, {
      method: method === 'DELETE' ? 'DELETE' : body === undefined ? 'GET' : method ?? 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000), cache: 'no-store',
    })
  } catch (e) { throw new BackendError('network', e instanceof Error ? e.name : 'network') }
  // A successful delete answers 204 with no body.
  if (response.status === 204) return null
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
  /** The accounts that hold this asset (backend scope discovery). Sent as `accounts` so the backend values the asset
   *  over its own accounts; without it the backend selects every account and withholds the value. */
  accounts: string[]
  /** The platform this scope is limited to (its accounts are that venue's), or undefined for every venue. */
  venue?: string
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
  readOnlyDemo?: boolean
  loadVenue?: (venue: string, history?: boolean) => Promise<LiveScope[]>
  /** Per platform (backend venue code), its scopes: one per settlement asset it holds, over its own accounts. */
  venues: { venue: string; scopes: LiveScope[] }[]
  /** The last on-demand Sample refresh: the backend refreshes a bounded batch, so `attempted` is usually less than
   *  `total`; markets outside the batch keep their earlier references. Null when no refresh ran in this load. */
  refresh: { attempted: number; total: number; statuses: Record<string, number>; pages: number; complete: boolean; stopped: string | null
    coverage: Record<TrackingState, number> | null } | null
}

/** Tracking states of the Sample's catalog entries, from the backend's `trackingCoverage` (never inferred from a
 *  successful refresh alone): disabled or unsupported venue, failed worker attempts, closed or resolved market
 *  (`inactive`), observed (or partial) quote, pending (no attempt yet or still being acquired), and otherwise the
 *  acquisition's own status. Whether an outcome has an eligible mark is decided by its reference, not here. */
export type TrackingState = 'observed' | 'pending' | 'closed' | 'stale' | 'unavailable' | 'disabled' | 'failed'
export function trackingSummary(tracking: unknown): Record<TrackingState, number> | null {
  if (!Array.isArray(tracking)) return null
  const out: Record<TrackingState, number> = { observed: 0, pending: 0, closed: 0, stale: 0, unavailable: 0, disabled: 0, failed: 0 }
  for (const t of tracking) {
    if (!t || typeof t !== 'object') continue
    const e = t as { providerAvailability?: unknown; resolutionStatus?: unknown; acquisition?: { quoteStatus?: unknown; consecutiveFailures?: unknown } | null }
    const q = e.acquisition?.quoteStatus
    const state: TrackingState = e.providerAvailability !== undefined && e.providerAvailability !== 'enabled' ? 'disabled'
      : typeof e.acquisition?.consecutiveFailures === 'number' && e.acquisition.consecutiveFailures > 0 ? 'failed'
        : q === 'inactive' || q === 'closed' || (e.resolutionStatus !== undefined && e.resolutionStatus !== 'pending' && e.resolutionStatus !== null) ? 'closed'
          : q === 'observed' || q === 'partial' ? 'observed' : q == null || q === 'refresh_pending' || q === 'pending' ? 'pending' : q === 'stale' ? 'stale' : 'unavailable'
    out[state]++
  }
  return out
}

export function liveWorkspaceService(transport: typeof fetch = fetch): WorkspaceService {
  const bundled = bundledService({ latencyMs: 0 })
  const request = (path: string, body?: object) => backendRequest(path, body, transport)
  // One user-facing Sample: the backend's /v1/sample workspace (its /v1/demo alias and earlier reset workspaces are
  // not listed separately). Actual and Paper portfolios come from the owner's list, archived ones included and marked.
  // The bundled fixture is a labelled development fixture, listed only when this tab explicitly asked for development
  // workspaces (`?devWorkspaces=1`); normal navigation never shows it.
  let sampleId: string | null = null
  let readOnlyDemo: Promise<boolean> | undefined
  const isReadOnlyDemo = () => readOnlyDemo ??= request('product-capabilities').then(
    (value) => (value as { readOnlyDemo?: boolean } | null)?.readOnlyDemo === true,
    (error: unknown) => { readOnlyDemo = undefined; throw error },
  )
  const summaries = async (): Promise<WorkspaceSummary[]> => {
    const portfolios = readPortfolioList(await request('portfolios'))
    if (!portfolios) throw new BackendError('invalid_response', 'invalid_portfolio_list')
    if (!sampleId && portfolios.some((p) => p.mode === 'demo')) {
      const d = readDemo(await request('sample').catch(() => null))
      if (d.status === 'available') sampleId = d.portfolioId
    }
    const sample = portfolios.find((p) => p.id === sampleId)
    return [{ ...DEMO_SUMMARY, ...(sampleId ? { backendId: sampleId } : {}), ...(sample ? { capabilities: sample.capabilities, accountCount: sample.accountCount } : {}) },
      ...portfolios.filter((item) => item.mode === 'actual' || item.mode === 'paper'), ...(devRequested() ? [DEV_FIXTURE_SUMMARY] : [])]
  }
  /** A complete Sample refresh: pages from offset 0, passing back each returned revision and `nextOffset` until it is
   *  null (up to four catalog entries a page). A concurrent change (409) re-reads the current revision once; the
   *  workspace id and its hypothetical ledger are never replaced. A page refused by the refresh limit is retried once
   *  after the limit's window; a page refused again (or for another reason) ends the sweep as incomplete with what was
   *  visited so far. Statuses are per visited entry, as the backend reports them;
   *  `coverage` is the backend's tracking state of every catalog entry after the last page. */
  async function sweep(portfolioId: string, start: string): Promise<NonNullable<LivePortfolio['refresh']>> {
    type Page = { revision?: unknown; refresh?: unknown; refreshCoverage?: { attempted?: unknown; total?: unknown; nextOffset?: unknown }; trackingCoverage?: unknown }
    const run = (revision: string, offset: number) => request('demo/refresh', { portfolioId, revision, offset }) as Promise<Page>
    const statuses: Record<string, number> = {}
    let revision = start, offset: number | null = 0, attempted = 0, total = 0, pages = 0, stopped: string | null = null
    let tracking: unknown = null
    while (offset !== null && pages < 40) {
      const at: number = offset
      let page: Page
      try {
        const attempt = () => run(revision, at).catch(async (e: unknown) => {
          if (!(e instanceof BackendError) || e.status !== 409) throw e
          const again = readDemo(await request('sample'))
          if (again.status !== 'available' || again.portfolioId !== portfolioId) throw e
          revision = again.revision
          return run(revision, at)
        })
        page = await attempt().catch(async (e: unknown) => {
          // The refresh limit, not a failure: wait for the backend's window once, then continue from the same page.
          if (!(e instanceof BackendError) || e.kind !== 'rate_limited' || pages === 0) throw e
          await refreshPacing.wait(refreshPacing.windowMs)
          return attempt()
        })
      } catch (e) {
        if (pages === 0) throw e
        stopped = e instanceof BackendError ? e.kind : 'refresh_failed'
        break
      }
      pages++
      const rows = Array.isArray(page?.refresh) ? page.refresh : []
      for (const row of rows) { const st = row && typeof row === 'object' && typeof (row as { status?: unknown }).status === 'string' ? (row as { status: string }).status : 'unknown'; statuses[st] = (statuses[st] ?? 0) + 1 }
      const cov = page?.refreshCoverage
      attempted += typeof cov?.attempted === 'number' ? cov.attempted : rows.length
      if (typeof cov?.total === 'number') total = cov.total
      if (typeof page?.revision === 'string') revision = page.revision
      if (page?.trackingCoverage !== undefined) tracking = page.trackingCoverage
      offset = typeof cov?.nextOffset === 'number' && cov.nextOffset > at ? cov.nextOffset : null
    }
    return { attempted, total: total || attempted, statuses, pages, complete: offset === null && !stopped, stopped, coverage: trackingSummary(tracking) }
  }
  async function load(id: string, refresh = false, publish?: (snapshot: WorkspaceSnapshot) => void): Promise<WorkspaceSnapshot> {
    if (id === FIXTURE_ID) return { ...(await bundled.load(id)), summary: DEV_FIXTURE_SUMMARY }
    const list = await summaries()
    const summary = list.find((item) => item.id === id)
    if (!summary) throw new BackendError('not_found', 'workspace_not_found')
    const checkedAt = new Date().toISOString()
    let portfolioId = id
    let hostedReadOnly = false
    let refreshIssue: string | null = null
    let refreshed: LivePortfolio['refresh'] = null
    if (id === DEMO_ID) {
      // Resume the owner's Sample, or initialize it through the backend's own workflow. An unavailable Sample is its
      // own state; the fixture is never put in its place.
      let demo = readDemo(await request('sample'))
      hostedReadOnly = import.meta.env.PROD && await isReadOnlyDemo()
      if (demo.status === 'initialization_required' && !hostedReadOnly) demo = readDemo(await request('sample', {}))
      if (demo.status !== 'available' || demo.mode !== 'demo') {
        return { summary, status: 'unavailable', reason: demo.status === 'unavailable' ? demo.reason : 'real_demo_unavailable',
          financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null,
          accounts: [], streams: [], checkedAt, data: null }
      }
      portfolioId = demo.portfolioId
      sampleId = demo.portfolioId
      if (refresh && !hostedReadOnly) refreshed = await sweep(portfolioId, demo.revision)
      if (refreshed && (!refreshed.complete || Object.keys(refreshed.statuses).some((st) => st !== 'observed'))) refreshIssue = 'partial_market_refresh'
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
    const assetAccounts = (asset: string, venue?: string) => [...new Set(scopeRes.ok
      ? scopeRes.value.accounts.filter((a) => a.assets.includes(asset) && (!venue || a.venue === venue)).map((a) => a.id)
      : valuation.cash.filter((c) => c.asset === asset && (!venue || c.venue === venue)).map((c) => c.account))].sort()
    const makeScope = async (asset: string, accounts: string[], venue?: string, history = true): Promise<LiveScope> => {
      const period = eligiblePeriod(valuation, asset)
      const sel: Record<string, string> = accounts.length ? { accounts: accounts.join(',') } : {}
      const [exposure, performance] = await Promise.all([
        settle(request(prefix + '/analytics/exposure?' + new URLSearchParams({ asset, asOf, ...sel })).then(readExposure)),
        history && period.from !== null ? settle(request(prefix + '/analytics/performance?' + new URLSearchParams({ asset, asOf, from: period.from, ...sel })).then(readPerformance))
          : Promise.resolve<Outcome<Performance>>({ ok: false, kind: 'not_eligible', code: period.from === null ? period.reason : 'load_on_platform_selection' }),
      ])
      return { asset, accounts, venue, period, exposure, performance, conflicts: revisionConflicts(performance.ok ? performance.value : null, exposure.ok ? exposure.value : null, asOf) }
    }
    const venueList = [...new Set(scopeRes.ok ? scopeRes.value.accounts.map((a) => a.venue) : valuation.cash.map((c) => c.venue))]
    const pendingScope = (asset: string, accounts: string[], venue?: string): LiveScope => ({
      asset, accounts, venue, period: eligiblePeriod(valuation, asset), conflicts: [],
      exposure: { ok: false, kind: 'not_eligible', code: 'loading_scope' },
      performance: { ok: false, kind: 'not_eligible', code: 'loading_scope' },
    })
    const venues = venueList.map((venue) => ({ venue, scopes: assets.filter((a) => assetAccounts(a, venue).length)
      .map((asset) => pendingScope(asset, assetAccounts(asset, venue), venue)) }))
    const venueReads = new Map<string, Promise<LiveScope[]>>()
    const loadVenue = (venue: string, history = true) => {
      const key = venue + (history ? '/history' : '/exposure')
      let result = venueReads.get(key)
      if (!result) {
        const planned = venues.find((item) => item.venue === venue)?.scopes ?? []
        result = Promise.all(planned.map((row) => makeScope(row.asset, row.accounts, venue, history)))
        venueReads.set(key, result)
        void result.then((rows) => {
          if (rows.some((row) => !row.exposure.ok || !row.performance.ok && row.performance.kind !== 'not_eligible')) venueReads.delete(key)
        }, () => venueReads.delete(key))
      }
      return result
    }
    const live: LivePortfolio = { portfolioId, valuation, denominations, readOnlyDemo: hostedReadOnly,
      scopes: assets.map((asset) => pendingScope(asset, assetAccounts(asset))), venues, loadVenue, refresh: refreshed,
      scope: scopeRes.ok ? { status: scopeRes.value.status, issue: null } : { status: 'fallback', issue: scopeRes.kind } }
    const opens = valuation.cash.flatMap((c) => c.openingInventoryAt ?? []).sort()
    const complete = valuation.reporting.completeValue != null
    const snapshot: WorkspaceSnapshot = { summary, status: 'ready', reason: refreshIssue, financialRevision: valuation.financialRevision, marketRevision: valuation.marketRevision,
      valuationAsOf: asOf, historyStart: opens[0] ?? null, accounts: [], checkedAt, data: null, live, streams: [
        // Market data is recent when this load refreshed every catalog entry and every held position has a usable mark.
        { id: 'market', state: refreshed?.complete && complete ? 'recent' : 'partial', asOf, checkedAt,
          detail: refreshed?.complete && complete ? 'Every market refreshed for this valuation.' : 'Shared market references with backend freshness and coverage.' },
        { id: 'valuation', state: complete ? 'cached_snapshot' : 'partial', asOf, checkedAt, detail: 'Canonical backend valuation.' },
      ] }
    publish?.(snapshot)
    const scopes = await Promise.all(assets.map((asset) => makeScope(asset, assetAccounts(asset), undefined, !publish && !refresh)))
    return { ...snapshot, live: { ...live, scopes } }
  }
  return {
    list: () => summaries().catch(() => [DEMO_SUMMARY, ...(devRequested() ? [DEV_FIXTURE_SUMMARY] : [])]), load: (id, publish) => load(id, false, publish),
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
