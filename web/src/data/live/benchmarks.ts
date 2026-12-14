/* Benchmark data from the backend: whether benchmarks are offered, asset search (CoinGecko listings) and the
   comparison of the portfolio's time-weighted return with selected assets' price returns. Every figure is the
   backend's; decimal strings become numbers for display only, and a null stays unavailable. */
import { backendRequest, forgetBackendReads } from '../liveWorkspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : null)
const dec = (v: unknown) => { const n = typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) ? n : null }

export interface BenchmarkHit { id: string; name: string; symbol: string; marketCapRank: number | null }
export interface BenchmarkAsset extends BenchmarkHit { tokenized: string[] }
export interface BenchmarkPoint { t: string; value: number | null; price: string | null; observedAt: string | null }
/** Why a statistic is withheld: a scheduled date without a price, fewer than the minimum full days, or a level of zero. */
export type StatReason = 'observation_gaps' | 'insufficient_duration' | 'complete_loss' | null
export interface SeriesStats {
  ret: number | null; maxDrawdown: number | null; maxDrawdownReason: StatReason; volatility: number | null; volatilityReason: StatReason
  observed: number; scheduled: number
}
export type BenchmarkStatus = 'compared' | 'missing_opening' | 'missing_ending' | 'no_observations' | 'not_compared' | 'not_listed' | 'error'
export interface BenchmarkRow extends SeriesStats {
  id: string; status: BenchmarkStatus
  asset: BenchmarkAsset | null; firstObservation: string | null; lastObservation: string | null
  /** A later UTC date (YYYY-MM-DD) from which this asset and the period end both have prices. */
  suggestedFrom: string | null
  /** The latest report date (instant) with a price when the end has none. */
  suggestedThrough: string | null
  excess: number | null; points: BenchmarkPoint[]
  /** Provider failure for this asset only (status `error`). */
  error: string | null; retryable: boolean
}
export interface BenchmarkComparison {
  currency: string; status: 'compared' | 'portfolio_return_unavailable'
  portfolioReason: 'opening_not_eligible' | 'no_eligible_point_after_opening' | 'nonpositive_opening_index' | null
  /** Effective interval: the period opening to the latest point with an eligible portfolio return. */
  start: string | null; end: string | null
  /** The report's cutoff, which `end` precedes when the latest points aren't eligible. */
  requestedEnd: string | null
  portfolio: SeriesStats & { points: { t: string; value: number | null }[] }
  rows: BenchmarkRow[]; minimumIntervals: number; retryAfterSeconds: number | null
}

const REASONS = ['observation_gaps', 'insufficient_duration', 'complete_loss'] as const
const reason = (v: unknown): StatReason => (REASONS as readonly unknown[]).includes(v) ? v as StatReason : null
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)
const stats = (o: Obj): SeriesStats => ({ ret: dec(o.return), maxDrawdown: dec(o.maximumDrawdown), maxDrawdownReason: reason(o.maximumDrawdownReason),
  volatility: dec(o.volatility), volatilityReason: reason(o.volatilityReason), observed: int(o.observed), scheduled: int(o.scheduled) })
const STATUSES = ['compared', 'missing_opening', 'missing_ending', 'no_observations', 'not_compared'] as const

let enabled: Promise<{ enabled: boolean; maxAssets: number }> | null = null
/** Whether the backend offers benchmarks (`product-capabilities.benchmarks`). Read once per page load. */
export const benchmarksOffered = (transport: typeof fetch = fetch) => (enabled ??= (backendRequest('product-capabilities', undefined, transport) as Promise<unknown>).then(
  (c) => { const b = isObj(c) && isObj(c.benchmarks) ? c.benchmarks : null; return { enabled: b?.enabled === true, maxAssets: typeof b?.maxAssets === 'number' ? b.maxAssets : 0 } },
  () => { enabled = null; return { enabled: false, maxAssets: 0 } }))
export const resetBenchmarksOffered = () => { enabled = null }

const hit = (h: unknown): BenchmarkHit | null => {
  if (!isObj(h)) return null
  const id = str(h.id), name = str(h.name), symbol = str(h.symbol)
  return id && name && symbol ? { id, name, symbol, marketCapRank: typeof h.marketCapRank === 'number' ? h.marketCapRank : null } : null
}

/** Assets matching a name, symbol or CoinGecko id; an empty query lists the largest assets as suggestions. */
export async function searchBenchmarks(q: string, transport: typeof fetch = fetch): Promise<BenchmarkHit[]> {
  const r = await backendRequest(`benchmarks/search${q ? `?q=${encodeURIComponent(q)}` : ''}`, undefined, transport)
  return (isObj(r) && Array.isArray(r.items) ? r.items : []).map(hit).filter((x): x is BenchmarkHit => !!x)
}

export async function readBenchmarkComparison(portfolioId: string, q: { from: string; asOf: string; currency: string; ids: string[]; venue?: string | null }, transport: typeof fetch = fetch): Promise<BenchmarkComparison> {
  const p = new URLSearchParams({ from: q.from, asOf: q.asOf, currency: q.currency, ids: q.ids.join(','), ...(q.venue ? { venue: q.venue } : {}) })
  p.sort()
  const path = `portfolios/${encodeURIComponent(portfolioId)}/analytics/benchmark-comparison?${p}`
  const r = await backendRequest(path, undefined, transport)
  if (!isObj(r) || !isObj(r.comparison)) throw new Error('invalid_benchmark_comparison')
  // A response where some asset failed must not be reused (a pinned Sample keeps reads for minutes): retrying refetches.
  if (Array.isArray(r.assets) && r.assets.some((a) => isObj(a) && a.listed === null)) forgetBackendReads(path, transport)
  const c = r.comparison
  const assets = new Map((Array.isArray(r.assets) ? r.assets : []).filter(isObj).map((a) => [str(a.id), a]))
  const results = new Map((Array.isArray(c.benchmarks) ? c.benchmarks : []).filter(isObj).map((b) => [str(b.id), b]))
  const pf = isObj(c.portfolio) ? c.portfolio : {}
  const reasons = ['opening_not_eligible', 'no_eligible_point_after_opening', 'nonpositive_opening_index'] as const
  return {
    currency: str(r.currency) ?? q.currency, status: c.status === 'compared' ? 'compared' : 'portfolio_return_unavailable',
    portfolioReason: (reasons as readonly unknown[]).includes(c.portfolioReason) ? c.portfolioReason as BenchmarkComparison['portfolioReason'] : null,
    start: str(c.start), end: str(c.end), requestedEnd: str(c.requestedEnd),
    portfolio: { ...stats(pf), points: (Array.isArray(pf.points) ? pf.points : []).filter(isObj).map((p) => ({ t: str(p.asOf) ?? '', value: dec(p.value) })) },
    minimumIntervals: isObj(c.volatilityConvention) && typeof c.volatilityConvention.minimumIntervals === 'number' ? c.volatilityConvention.minimumIntervals : 30,
    retryAfterSeconds: typeof r.retryAfterSeconds === 'number' && r.retryAfterSeconds > 0 ? r.retryAfterSeconds : null,
    rows: q.ids.map((id): BenchmarkRow => {
      const a = assets.get(id), b = results.get(id) ?? {}
      const asset = a && a.listed === true && hit(a) ? { ...hit(a)!, tokenized: Array.isArray(a.tokenized) ? a.tokenized.filter((x): x is string => typeof x === 'string') : [] } : null
      const failed = a && a.listed === null && typeof a.error === 'string'
      const status: BenchmarkStatus = failed ? 'error' : !asset ? 'not_listed'
        : (STATUSES as readonly unknown[]).includes(b.status) ? b.status as BenchmarkStatus : 'no_observations'
      return { id, status, asset, ...stats(b), firstObservation: str(b.firstObservation), lastObservation: str(b.lastObservation),
        suggestedFrom: str(b.suggestedFrom), suggestedThrough: str(b.suggestedThrough), excess: dec(b.excessReturn),
        error: failed ? a.error as string : null, retryable: failed ? a.retryable === true : false,
        points: (Array.isArray(b.points) ? b.points : []).filter(isObj).map((p) => ({ t: str(p.asOf) ?? '', value: dec(p.value), price: str(p.price), observedAt: str(p.observedAt) })) }
    }),
  }
}
