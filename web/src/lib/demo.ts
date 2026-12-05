/* The real-market Demo boundary (`GET /v1/demo`, `POST /v1/demo`, `POST /v1/demo/refresh`).

   A Demo is one portfolio built from captured market evidence with hypothetical transactions. It is never Sample data
   and never falls back to it: when the authorized dataset is unavailable, the Demo is unavailable. Refreshing sends the
   portfolio id and the revision it was read at; the backend refreshes each market on its own and returns the same
   portfolio (a new revision), or rejects a stale revision. This module only interprets responses; it makes no
   requests and holds no credentials. */

export type DemoMode = 'demo' | 'fixture'
export interface DemoMarketDto { provider: string; nativeMarket: string; lifecycle?: string; retrievedAt?: string; latestRetrievedAt?: string; [k: string]: unknown }
export interface DemoQuoteDto { instrument: string; price: string; observedAt: string; retrievedAt: string; effectiveAt: string; freshness: 'stale_capture' | 'recent_capture'; [k: string]: unknown }
export interface DemoTradeDto { id: string; quoteIndex: number; executionAt: string; priceAssumption: 'at_reference_time' | 'prior_observation' }
export interface DemoRefreshItem { provider: string; market: string; status: string }
export interface DemoAvailable {
  status: 'available'; portfolioId: string; mode: DemoMode; revision: string; catalogRevision: string; capturedAt: string
  marketEvidence: 'captured'; transactions: 'hypothetical'; trackingCoverage?: unknown
  markets: DemoMarketDto[]; trades: DemoTradeDto[]; quotes: DemoQuoteDto[]
  refresh?: DemoRefreshItem[]; refreshCoverage?: { attempted: number; total: number }
}
export type DemoResponse = DemoAvailable | { status: 'initialization_required' } | { status: 'unavailable'; reason: string }
export interface DemoRefreshRequest { portfolioId: string; revision: string }

/** The body for a refresh: the portfolio and the exact revision it was read at (64 hex characters). */
export function refreshRequest(d: Pick<DemoAvailable, 'portfolioId' | 'revision'>): DemoRefreshRequest | null {
  return /^[0-9a-f-]{36}$/i.test(d.portfolioId) && /^[0-9a-f]{64}$/i.test(d.revision) ? { portfolioId: d.portfolioId, revision: d.revision } : null
}

/* Per-market refresh statuses as returned by the backend. Unknown statuses are kept and shown as not refreshed. */
export type MarketRefreshOutcome = 'refreshed' | 'unchanged' | 'closed' | 'disabled' | 'identity_conflict' | 'unavailable'
export function marketRefreshOutcome(status: string): MarketRefreshOutcome {
  if (status === 'recent_reference' || status === 'available') return 'refreshed'
  if (status === 'stale_reference') return 'unchanged'
  if (status === 'closed' || status === 'terminal') return 'closed'
  if (status === 'provider_disabled') return 'disabled'
  if (status === 'identity_conflict') return 'identity_conflict'
  return 'unavailable'
}
export const REFRESH_LABEL: Record<MarketRefreshOutcome, string> = {
  refreshed: 'Updated', unchanged: 'No newer price', closed: 'Closed, not refreshed', disabled: 'Source turned off',
  identity_conflict: 'Market identity didn’t match', unavailable: 'Couldn’t refresh',
}

export type DemoRefreshResult =
  | { kind: 'refreshed'; demo: DemoAvailable; markets: { provider: string; market: string; outcome: MarketRefreshOutcome; status: string }[]; attempted: number; total: number }
  | { kind: 'changed' | 'resolution_conflict' | 'not_found' | 'limit' | 'invalid' | 'unavailable'; message: string }

/** Interprets a refresh response. A different portfolio id is rejected (refresh keeps the same portfolio), and
 *  nothing here ever substitutes Sample data. */
export function interpretRefresh(previous: Pick<DemoAvailable, 'portfolioId'>, http: number, body: unknown): DemoRefreshResult {
  const code = (body as { error?: { code?: string } } | null)?.error?.code
  if (http === 409 && code === 'demo_workspace_changed') return { kind: 'changed', message: 'The Demo changed since it was loaded. Reload it before refreshing.' }
  if (http === 409 && code === 'demo_resolution_conflict') return { kind: 'resolution_conflict', message: 'A market’s resolution disagrees with the captured evidence, so the Demo wasn’t updated.' }
  if (http === 404) return { kind: 'not_found', message: 'This Demo is no longer available.' }
  if (http === 422 && code === 'demo_quote_limit') return { kind: 'limit', message: 'The Demo has reached its price-history limit.' }
  if (http === 422) return { kind: 'invalid', message: 'The refresh request wasn’t accepted.' }
  const d = body as DemoAvailable | null
  if (http !== 200 || !d || d.status !== 'available') return { kind: 'unavailable', message: 'The Demo is unavailable right now.' }
  if (d.portfolioId !== previous.portfolioId) return { kind: 'unavailable', message: 'The refresh returned a different portfolio, so it wasn’t applied.' }
  const markets = (d.refresh ?? []).map((r) => ({ ...r, outcome: marketRefreshOutcome(r.status) }))
  return { kind: 'refreshed', demo: d, markets, attempted: d.refreshCoverage?.attempted ?? markets.length, total: d.refreshCoverage?.total ?? markets.length }
}
/** A load response: available, needs initialization, or unavailable (with the backend's reason). Never Sample. */
export function interpretDemo(http: number, body: unknown): { kind: 'available'; demo: DemoAvailable } | { kind: 'initialization_required' } | { kind: 'unavailable'; reason: string } {
  const d = body as DemoResponse | null
  if (http === 200 && d?.status === 'available') return { kind: 'available', demo: d }
  if (http === 200 && d?.status === 'initialization_required') return { kind: 'initialization_required' }
  return { kind: 'unavailable', reason: (d && 'reason' in d && typeof d.reason === 'string') ? d.reason : 'authorized_demo_dataset_unavailable' }
}
