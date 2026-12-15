/* Development connection to the authoritative backend (through the loopback-only Vite proxy, which keeps the backend
   token server-side). The backend is the engine: this file requests, validates and qualifies its results, and never
   calculates a financial figure. Each request has its own outcome, so one failed or ineligible view never empties the
   others, and a failure is never shown as empty data or replaced by the Sample. */
import { bundledService, DEMO_ID, DEMO_SUMMARY, DEV_FIXTURE_SUMMARY, FIXTURE_ID, readDemo, readPortfolioList, type WorkspaceService, type WorkspaceSnapshot, type WorkspaceSummary } from './workspace'
import { devRequested } from './devWorkspaces'
import { ContractError, readDenominations, readExposure, readPerformance, readReadiness, readScope, readValuation, revisionConflicts, scopeAssets,
  type Readiness, type Denomination, type Exposure, type Performance, type Valuation } from './live/contracts'

const READINESS_STATE = { ready: 'ready', updating: 'updating', initial_sync: 'initial_sync', temporary_interruption: 'interrupted',
  recovery_required: 'recovery_required', unsupported: 'unsupported', empty: 'ready' } as const
const positions = (n: number) => `${n} held position${n === 1 ? '' : 's'}`
/** Why held positions have no current value, most severe first, in the user's words. */
const UNPRICED: Array<[string, (n: number) => string]> = [
  ['unresolved_evidence', (n) => `${positions(n)} ${n === 1 ? 'has' : 'have'} records that need review before ${n === 1 ? 'it' : 'they'} can be valued`],
  ['provider_failure', (n) => `quotes for ${positions(n)} have failed for 30 minutes or more; retries continue automatically`],
  ['unsupported_source', (n) => `${positions(n)} can’t be quoted by an authorized source`],
  ['provider_interruption', (n) => `a provider didn’t answer for ${positions(n)}; retries are scheduled automatically`],
  ['no_tracking_demand', (n) => `${positions(n)} ${n === 1 ? 'is' : 'are'} being registered for tracking`],
  ['not_yet_acquired', (n) => `the first quotes for ${positions(n)} are on their way`],
  ['awaiting_settlement', (n) => `${positions(n)} in closed markets ${n === 1 ? 'is' : 'are'} awaiting settlement evidence`],
  ['quote_due', (n) => `${positions(n)} ${n === 1 ? 'is' : 'are'} waiting for a scheduled quote refresh`],
]
const sentence = (parts: string[]) => parts.length ? parts.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.' : ''
/** One sentence for the market stream: what the current readiness is based on and what happens next. */
export function readinessDetail(r: Readiness): string {
  const c = r.current
  if (c) {
    if (r.state === 'empty') return 'This portfolio holds nothing yet.'
    if (r.state === 'ready') return c.held ? `All ${positions(c.held)} are valued from current references${c.currency !== 'USD' ? ` and converted to ${c.currency}` : ''}.` : 'Every balance is valued.'
    const parts = UNPRICED.flatMap(([reason, text]) => c.unpriced[reason] ? [text(c.unpriced[reason]!)] : [])
    if (c.undemanded && !c.unpriced.no_tracking_demand) parts.push(`${positions(c.undemanded)} ${c.undemanded === 1 ? 'is' : 'are'} being registered for tracking`)
    if (c.fxMissing.length) parts.push(`no current ${c.fxMissing.join(', ')} to ${c.currency} rate yet; the rate collector retries automatically`)
    return sentence(parts) || 'Some records need review before the portfolio value is complete.'
  }
  // A response without per-holding detail (a portfolio valued at its fixed capture).
  return r.state === 'ready' ? 'No held market needs live quotes.' : 'Current figures are being updated.'
}
/** The history stream: recovery of past prices and rates behind period reports, separate from current figures. */
export function historyDetail(h: NonNullable<Readiness['history']>): { state: 'ready' | 'updating' | 'partial' | 'recovery_required'; detail: string } {
  const ranges = (n: number) => `${n} history range${n === 1 ? '' : 's'}`
  if (h.state === 'complete') return { state: 'ready', detail: 'Past prices and rates are complete for every position held.' }
  if (h.state === 'recovering') return { state: 'updating', detail: `${ranges(h.pending + h.running)} ${h.pending + h.running === 1 ? 'is' : 'are'} being recovered automatically. Current figures aren’t affected.` }
  if (h.state === 'limited') return { state: 'partial', detail: `Providers publish no past prices for ${ranges(h.exhausted + h.unsupported)} (for example Jupiter, whose history is its recorded trades). Those days use the last observed price, labelled in charts.` }
  return { state: 'recovery_required', detail: `${ranges(h.failed)} couldn’t be recovered after repeated attempts and will be retried. Period reports covering ${h.failed === 1 ? 'it' : 'them'} show the gap.` }
}
export const liveEnabled = import.meta.env.PROD || (import.meta.env.DEV && import.meta.env.VITE_SCEVIA_NATIVE === '1')
const apiPrefix = import.meta.env.PROD ? '/v1/' : '/scevia-local/v1/'

/** Why a backend result isn't shown. `not_eligible` is not a failure: the evidence doesn't support the view. */
export type FailureKind = 'read_only' | 'authorization' | 'not_found' | 'unavailable_evidence' | 'provider' | 'rate_limited' | 'backend' | 'invalid_response' | 'network' | 'not_eligible'
export const FAILURE_TEXT: Record<FailureKind, string> = {
  read_only: 'This public demo is read-only. Changes can’t be saved here.',
  authorization: 'Not authorized to read this portfolio.',
  not_found: 'This portfolio wasn’t found.',
  unavailable_evidence: 'The evidence for this view isn’t available.',
  provider: 'The market data provider didn’t respond.',
  rate_limited: 'Too many requests to the Scevia service just now. Try again in a minute.',
  backend: 'Scevia couldn’t calculate this just now.',
  invalid_response: 'Scevia received a response it couldn’t read.',
  network: 'Scevia couldn’t be reached. Check your connection.',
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
  // A busy refusal (the backend's computation queue is full) is transient like a rate limit: try again shortly.
  if (status === 429 || (status === 503 && code === 'service_busy')) return 'rate_limited'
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
/* Reads are shared while in flight and reused afterwards:
   - reads of a portfolio registered as stable (`pinBackendReads`: the hosted read-only Sample valued at its authorized
     capture, under that capture's revision) are reused for READ_PINNED_MS. A cutoff (`asOf=`) alone is not enough:
     Actual, Paper and a local Sample can gain evidence at a past cutoff (imports, corrections, tracking);
   - any other read (Actual, Paper, local Sample, lists, status, market data) is reused for READ_WINDOW_MS after it
     completes, which only coalesces a page's simultaneous requests.
   An explicit refresh forgets the portfolio's reads (`forgetBackendReads`); an identity change forgets all of them.
   Every mutation advances the transport's generation when it starts and when it settles; a read is only reused, and
   only stored, within the generation it started in, and reads issued while a mutation is pending are never shared.
   The cache is bounded by entry count and response size, and outstanding reads by READ_CONCURRENCY. */
const READ_WINDOW_MS = 1500
const READ_PINNED_MS = 10 * 60_000
const READ_RESULT_LIMIT = 300
const READ_BYTES_LIMIT = 24 * 1024 * 1024
const READ_CONCURRENCY = 6
/** The backend allows a bounded number of Sample refresh pages a minute. */
export const refreshPacing = { windowMs: 61_000, wait: (ms: number) => new Promise<void>((res) => setTimeout(res, ms)) }
type ReadEntry = { completedAt: number | null; p: Promise<unknown>; generation: number; ttl: number; bytes: number }
type TransportState = { reads: Map<string, ReadEntry>; generation: number; writes: number; bytes: number; active: number; queue: (() => void)[]; priority: (() => void)[]
  /** Path prefix (`portfolios/<id>`) of each portfolio whose reads are stable, with the revision they are stable under. */
  stable: Map<string, string> }
const states = new WeakMap<typeof fetch, TransportState>()
const stateOf = (transport: typeof fetch) => {
  let st = states.get(transport)
  if (!st) { st = { reads: new Map(), generation: 0, writes: 0, bytes: 0, active: 0, queue: [], priority: [], stable: new Map() }; states.set(transport, st) }
  return st
}
/** Forgets every reusable read of a transport (an identity or authorization change). In-flight reads finish for their
 *  callers but are not kept. */
export function resetBackendReads(transport: typeof fetch = fetch) {
  const st = stateOf(transport)
  st.generation++
  st.reads.clear()
  st.stable.clear()
  st.bytes = 0
}
const under = (key: string, prefix: string) => key.startsWith(prefix + '/') || key.startsWith(prefix + '?') || key === prefix
/** Forgets the reusable reads of one portfolio (an explicit refresh) and its stable registration. */
export function forgetBackendReads(prefix: string, transport: typeof fetch = fetch) {
  const st = stateOf(transport)
  st.stable.delete(prefix)
  for (const [key, entry] of st.reads) if (under(key, prefix)) forget(st, key, entry)
}
/** Registers a portfolio whose stored evidence can't change under `revision` (the hosted read-only Sample at its
 *  authorized capture): its reads are kept for READ_PINNED_MS. Another revision forgets what was kept under the earlier
 *  one. */
export function pinBackendReads(prefix: string, revision: string, transport: typeof fetch = fetch) {
  const st = stateOf(transport)
  const known = st.stable.get(prefix)
  if (known === revision) return
  if (known !== undefined) forgetBackendReads(prefix, transport)
  st.stable.set(prefix, revision)
  // Reads of this load (same generation) already describe this revision.
  for (const [key, entry] of st.reads) if (under(key, prefix) && entry.generation === st.generation) entry.ttl = READ_PINNED_MS
}
const ttlOf = (st: TransportState, key: string) => {
  for (const prefix of st.stable.keys()) if (under(key, prefix)) return READ_PINNED_MS
  return READ_WINDOW_MS
}
/** For tests and diagnostics: the reusable reads currently held for a transport. */
export const backendReadStats = (transport: typeof fetch = fetch) => { const st = stateOf(transport); return { entries: st.reads.size, bytes: st.bytes, active: st.active, queued: st.queue.length + st.priority.length, generation: st.generation } }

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

function forget(st: TransportState, key: string, entry: ReadEntry) {
  if (st.reads.get(key) !== entry) return
  st.reads.delete(key)
  st.bytes -= entry.bytes
}
/** Reads that draw a page's first screen (the workspace cutoff and scope, and the reporting-currency performance behind
 *  the Overview and Analytics headline): when reads queue, these start before the others. */
const FIRST_SCREEN = /^portfolios\/[^/]+\/(?:tracking\/(?:valuation|readiness)|analytics\/(?:scope|denominations|reporting-performance))(?:\?|$)/
async function limited<T>(st: TransportState, run: () => Promise<T>, first = false): Promise<T> {
  if (st.active >= READ_CONCURRENCY) await new Promise<void>((resolve) => (first ? st.priority : st.queue).push(resolve))
  else st.active++
  try { return await run() } finally {
    const next = st.priority.shift() ?? st.queue.shift()
    if (next) next()
    else st.active--
  }
}

export function backendRequest(path: string, body?: object, transport: typeof fetch = fetch, method?: 'PATCH' | 'DELETE'): Promise<unknown> {
  const st = stateOf(transport)
  if (body !== undefined || method === 'DELETE') {
    if (!method && isComputation(path)) return send(path, body, transport, method)
    st.generation++
    st.writes++
    st.reads.clear()
    st.bytes = 0
    return send(path, body, transport, method).finally(() => {
      st.writes--
      st.generation++
      st.reads.clear()
      st.bytes = 0
    })
  }
  // A read observed while a mutation is pending may predate or follow it; it is never shared or kept.
  if (st.writes) return limited(st, () => send(path, undefined, transport))
  const key = readKey(path)
  const hit = st.reads.get(key)
  if (hit && hit.generation === st.generation && (hit.completedAt === null || Date.now() - hit.completedAt < hit.ttl)) return hit.p
  if (hit) forget(st, key, hit)
  const generation = st.generation
  let size = 0
  const p = limited(st, () => send(path, undefined, transport, undefined, (n) => { size = n }), FIRST_SCREEN.test(path))
  const entry: ReadEntry = { completedAt: null, p, generation, ttl: ttlOf(st, key), bytes: 0 }
  st.reads.set(key, entry)
  void p.then(() => {
    // Completed after a mutation started or settled: the result may be stale, so it is not kept.
    if (st.reads.get(key) !== entry || st.generation !== generation) { forget(st, key, entry); return }
    entry.completedAt = Date.now()
    entry.bytes = size
    st.bytes += size
    st.reads.delete(key)
    st.reads.set(key, entry)
    let completed = 0
    for (const row of st.reads.values()) if (row.completedAt !== null) completed++
    for (const [candidate, row] of st.reads) {
      if (completed <= READ_RESULT_LIMIT && st.bytes <= READ_BYTES_LIMIT) break
      if (row.completedAt !== null) { forget(st, candidate, row); completed-- }
    }
  }, () => { forget(st, key, entry) })
  return p
}
async function send(path: string, body: object | undefined, transport: typeof fetch, method?: 'PATCH' | 'DELETE', measured?: (bytes: number) => void): Promise<unknown> {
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
  try {
    const text = await response.text()
    measured?.(text.length * 2)
    payload = JSON.parse(text)
  } catch {
    throw response.ok ? new BackendError('invalid_response', 'invalid_json', response.status) : new BackendError(classify(response.status, ''), 'http_' + response.status, response.status)
  }
  if (!response.ok) {
    const err = payload && typeof payload === 'object' ? (payload as { error?: { code?: unknown } }).error : null
    const code = typeof err?.code === 'string' ? err.code : 'http_' + response.status
    throw new BackendError(classify(response.status, code), code, response.status, payload)
  }
  return payload
}

/** The longest period the backend analyses (ten years of daily valuations, processed in bounded segments). */
export const MAX_RANGE_DAYS = 10 * 366 - 1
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
  /** The backend's tracking readiness read with this valuation (request-time valuations only). */
  readiness?: Readiness | null
  /** Set when these figures are the last complete valuation, held while a refresh found a provider interruption. */
  heldFrom?: { checkedAt: string; asOf: string } | null
  loadVenue?: (venue: string, history?: boolean) => Promise<LiveScope[]>
  /** The whole-portfolio scopes with their history, read on demand by the views that show per-asset history. */
  loadWhole?: () => Promise<LiveScope[]>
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
  /** `sweep`: on a refresh of a Sample valued at its fixed capture, ask the backend to refresh every Sample market.
   *  A Sample whose backend readiness reports every held quote current is kept current by the tracker and is not swept. */
  async function load(id: string, refresh = false, publish?: (snapshot: WorkspaceSnapshot) => void, sweepMarkets = refresh): Promise<WorkspaceSnapshot> {
    if (id === FIXTURE_ID) return { ...(await bundled.load(id)), summary: DEV_FIXTURE_SUMMARY }
    // The Sample's own read and the deployment's capabilities don't depend on the portfolio list: they start with it
    // (shared with the list's own Sample read) instead of one round trip after another.
    let readOnly: Promise<boolean> | undefined
    if (id === DEMO_ID) {
      void request('sample').catch(() => undefined)
      readOnly = import.meta.env.PROD ? isReadOnlyDemo() : Promise.resolve(false)
      readOnly.catch(() => undefined)
    }
    const list = await summaries()
    const summary = list.find((item) => item.id === id)
    if (!summary) throw new BackendError('not_found', 'workspace_not_found')
    const checkedAt = new Date().toISOString()
    let portfolioId = id
    let hostedReadOnly = false
    let captureRevision: string | null = null
    let refreshIssue: string | null = null
    let refreshed: LivePortfolio['refresh'] = null
    if (id === DEMO_ID) {
      // Resume the owner's Sample, or initialize it through the backend's own workflow. An unavailable Sample is its
      // own state; the fixture is never put in its place.
      let demo = readDemo(await request('sample'))
      hostedReadOnly = await readOnly!
      if (demo.status === 'initialization_required' && !hostedReadOnly) demo = readDemo(await request('sample', {}))
      if (demo.status !== 'available' || demo.mode !== 'demo') {
        return { summary, status: 'unavailable', reason: demo.status === 'unavailable' ? demo.reason : 'real_demo_unavailable',
          financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null,
          accounts: [], streams: [], checkedAt, data: null }
      }
      portfolioId = demo.portfolioId
      sampleId = demo.portfolioId
      captureRevision = demo.revision
      if (refresh && sweepMarkets && !hostedReadOnly) refreshed = await sweep(portfolioId, demo.revision)
      if (refreshed && (!refreshed.complete || Object.keys(refreshed.statuses).some((st) => st !== 'observed'))) refreshIssue = 'partial_market_refresh'
    }
    const prefix = 'portfolios/' + encodeURIComponent(portfolioId)
    // An explicit refresh reads everything again (a Sample refresh sweep has already cleared reads as a mutation).
    if (refresh) forgetBackendReads(prefix, transport)
    // The valuation fixes the cutoff; every other result is requested at that same cutoff. Scope discovery doesn't
    // depend on it, so both are read together; denominations follow and never hold the first paint.
    const scopeRead = settle(request(prefix + '/analytics/scope').then(readScope))
    // Readiness doesn't depend on the cutoff either: it is read with the valuation and used when the valuation is at
    // the request time (below).
    const readinessEarly = settle(request(prefix + '/tracking/readiness').then(readReadiness))
    const valuation = readValuation(await request(prefix + '/tracking/valuation'))
    const asOf = valuation.asOf
    // The hosted Sample is read-only and valued at its authorized capture: its reads are stable for that capture.
    if (hostedReadOnly && captureRevision && valuation.valuationClock === 'authorized_capture') pinBackendReads(prefix, captureRevision, transport)
    const denominationRead = settle(request(prefix + '/analytics/denominations?' + new URLSearchParams({ asOf })).then(readDenominations))
    // A portfolio valued at the request time reports its readiness from the backend's acquisition state (whether a
    // tracker keeps its quotes current is read from that state, not assumed). A failed read leaves the market stream to
    // the valuation's own completeness.
    const readinessRead = valuation.valuationClock === 'request_time' ? readinessEarly : Promise.resolve(null)
    const scopeRes = await scopeRead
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
    const pendingDenominations: LivePortfolio['denominations'] = { ok: false, kind: 'not_eligible', code: 'loading_scope' }
    let wholeRead: Promise<LiveScope[]> | undefined
    const loadWhole = () => {
      if (!wholeRead) {
        const read = Promise.all(assets.map((asset) => makeScope(asset, assetAccounts(asset))))
        wholeRead = read
        void read.then((rows) => {
          if (rows.some((row) => !row.exposure.ok || !row.performance.ok && row.performance.kind !== 'not_eligible')) wholeRead = undefined
        }, () => { wholeRead = undefined })
      }
      return wholeRead
    }
    const live: LivePortfolio = { portfolioId, valuation, denominations: pendingDenominations, readOnlyDemo: hostedReadOnly,
      scopes: assets.map((asset) => pendingScope(asset, assetAccounts(asset))), venues, loadVenue, loadWhole, refresh: refreshed,
      scope: scopeRes.ok ? { status: scopeRes.value.status, issue: null } : { status: 'fallback', issue: scopeRes.kind } }
    const opens = valuation.cash.flatMap((c) => c.openingInventoryAt ?? []).sort()
    const complete = valuation.reporting.completeValue != null
    const readinessRes = await readinessRead
    const readiness = readinessRes?.ok ? readinessRes.value : null
    live.readiness = readiness
    const snapshot: WorkspaceSnapshot = { summary, status: 'ready', reason: refreshIssue, financialRevision: valuation.financialRevision, marketRevision: valuation.marketRevision,
      valuationAsOf: asOf, historyStart: opens[0] ?? null, accounts: [], checkedAt, data: null, live, streams: [
        // A tracked portfolio reports the backend's readiness. Otherwise market data is recent when this load refreshed
        // every catalog entry and every held position has a usable mark.
        readiness ? { id: 'market', state: READINESS_STATE[readiness.state], asOf: readiness.asOf, checkedAt, detail: readinessDetail(readiness), classifiedBy: 'source' }
          : { id: 'market', state: refreshed?.complete && complete ? 'recent' : 'partial', asOf, checkedAt,
            detail: refreshed?.complete && complete ? 'Every market refreshed for this valuation.' : 'Shared market references with backend freshness and coverage.' },
        { id: 'valuation', state: complete ? readiness ? 'recent' : 'cached_snapshot' : 'partial', asOf, checkedAt,
          detail: readiness ? 'Valued now from the latest qualified references.' : 'Canonical backend valuation.' },
        ...(readiness?.history ? [{ id: 'history' as const, ...historyDetail(readiness.history), asOf: opens[0] ?? null, checkedAt, classifiedBy: 'source' as const }] : []),
      ] }
    publish?.(snapshot)
    // A progressive load (the workspace view) reads whole-portfolio scopes for exposure only: whole-portfolio figures
    // come from the backend's reporting-currency reads, and a platform's own history is read when that platform is
    // selected (`loadVenue`). A one-shot load returns every result.
    const [scopes, denominations] = await Promise.all([
      Promise.all(assets.map((asset) => makeScope(asset, assetAccounts(asset), undefined, !publish && !refresh))), denominationRead])
    return { ...snapshot, live: { ...live, denominations, scopes } }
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
      const snapshot = holdLastComplete(current, await load(current.summary.id, true, undefined, needsSweep(current)))
      return { snapshot, changed: snapshot.financialRevision !== current.financialRevision || snapshot.marketRevision !== current.marketRevision
        || snapshot.live?.valuation.revision !== current.live?.valuation.revision }
    },
  }
}

/** Whether a refresh asks the backend to sweep the Sample's markets. A request-time valuation alone does not show that
 *  anything keeps the quotes current (a backend without the tracking worker also values at the request time), so the
 *  sweep is skipped only when the backend reports its tracking worker running. A backend that doesn't report it is
 *  trusted only when every held quote is current. */
export function needsSweep(current: WorkspaceSnapshot): boolean {
  const live = current.live, r = live?.readiness
  if (live?.valuation.valuationClock !== 'request_time' || !r) return true
  return !(r.trackerRunning ?? r.current?.state === 'ready')
}

/** Causes that a provider or rate source will clear on its own: the records are unchanged and only quotes are missing. */
const TRANSIENT = new Set(['provider_interruption', 'provider_failure', 'quote_due', 'not_yet_acquired'])
/** The longest a complete valuation is held in place of an incomplete one. Past this the incomplete figures show. */
export const HOLD_LIMIT_MS = 6 * 3600_000
/** The last complete snapshot. When a refresh returns an incomplete valuation only because quotes or rates are
 *  interrupted (records unchanged, no unresolved evidence), the previous complete valuation stays on screen, labelled
 *  with its own valuation time, while the market stream reports the interruption. Anything else (new records, a cause
 *  that needs review, a hold older than `HOLD_LIMIT_MS`) shows the new figures as they are. */
export function holdLastComplete(current: WorkspaceSnapshot, next: WorkspaceSnapshot, now = Date.now()): WorkspaceSnapshot {
  const prev = current.live, fresh = next.live
  if (!prev || !fresh || next.status !== 'ready') return next
  if (prev.valuation.reporting.completeValue == null || fresh.valuation.reporting.completeValue != null) return next
  if (prev.valuation.financialRevision !== fresh.valuation.financialRevision || prev.valuation.reporting.currency !== fresh.valuation.reporting.currency) return next
  const c = fresh.readiness?.current
  if (!c || c.completeValue) return next
  const causes = Object.entries(c.unpriced).filter(([, n]) => n > 0).map(([k]) => k)
  if (c.undemanded || causes.some((k) => !TRANSIENT.has(k)) || !causes.length && !c.fxMissing.length) return next
  const heldFrom = prev.heldFrom ?? { checkedAt: current.checkedAt ?? next.checkedAt ?? new Date(now).toISOString(), asOf: prev.valuation.asOf }
  if (now - Date.parse(heldFrom.asOf) > HOLD_LIMIT_MS) return next
  const market = next.streams.find((st) => st.id === 'market')
  const history = next.streams.find((st) => st.id === 'history')
  return { ...current, status: 'ready', reason: 'last_complete_snapshot', checkedAt: next.checkedAt, live: { ...prev, readiness: fresh.readiness, heldFrom },
    streams: [...(market ? [market] : []),
      { id: 'valuation', state: 'cached_snapshot', asOf: prev.valuation.asOf, checkedAt: next.checkedAt,
        detail: 'The last complete valuation, kept while current quotes are interrupted.' },
      ...(history ? [history] : [])] }
}

/** The backend's valuation in another reporting currency (backend FX; nothing converted here). Cached per portfolio,
 *  valuation revision and currency, so changing the preference never reloads the workspace. */
const reportingCache = new Map<string, Promise<Valuation>>()
export function reportingValuation(live: LivePortfolio, currency: string, transport: typeof fetch = fetch): Promise<Valuation> {
  if (live.valuation.reporting.currency === currency) return Promise.resolve(live.valuation)
  const key = [live.portfolioId, live.valuation.revision, currency].join('|')
  let p = reportingCache.get(key)
  if (!p) {
    // A request-time valuation is pinned to its own instant, so the other currency reads the same evidence even while
    // tracking keeps updating markets.
    const pinned: Record<string, string> = live.valuation.valuationClock === 'request_time' ? { asOf: live.valuation.asOf } : {}
    p = backendRequest('portfolios/' + encodeURIComponent(live.portfolioId) + '/tracking/valuation?' + new URLSearchParams({ currency, ...pinned }), undefined, transport).then(readValuation)
    p.catch(() => reportingCache.delete(key))
    if (reportingCache.size > 12) reportingCache.delete(reportingCache.keys().next().value!)
    reportingCache.set(key, p)
  }
  return p
}
