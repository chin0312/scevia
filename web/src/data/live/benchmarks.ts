/* Benchmark data from the backend: whether benchmarks are offered, asset search (CoinGecko listings) and the
   comparison of the portfolio's time-weighted return with selected assets' price returns. Every figure is the
   backend's; decimal strings become numbers for display only, and a null stays unavailable. */
import { backendRequest } from '../liveWorkspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : null)
const dec = (v: unknown) => { const n = typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) ? n : null }

export interface BenchmarkHit { id: string; name: string; symbol: string; marketCapRank: number | null }
export interface BenchmarkAsset extends BenchmarkHit { tokenized: string[] }
export interface BenchmarkPoint { t: string; value: number | null; price: string | null; observedAt: string | null }
export interface BenchmarkRow {
  id: string; status: 'compared' | 'insufficient_history' | 'no_observations' | 'not_listed'
  asset: BenchmarkAsset | null; firstObservation: string | null
  ret: number | null; excess: number | null; maxDrawdown: number | null; volatility: number | null; points: BenchmarkPoint[]
}
export interface BenchmarkComparison {
  currency: string; status: 'compared' | 'portfolio_return_unavailable'; start: string | null; end: string | null
  portfolio: { ret: number | null; maxDrawdown: number | null; volatility: number | null; points: { t: string; value: number | null }[] }
  rows: BenchmarkRow[]; minimumIntervals: number
}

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

export async function readBenchmarkComparison(portfolioId: string, q: { from: string; asOf: string; currency: string; ids: string[] }, transport: typeof fetch = fetch): Promise<BenchmarkComparison> {
  const p = new URLSearchParams({ from: q.from, asOf: q.asOf, currency: q.currency, ids: q.ids.join(',') })
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/benchmark-comparison?${p}`, undefined, transport)
  if (!isObj(r) || !isObj(r.comparison)) throw new Error('invalid_benchmark_comparison')
  const c = r.comparison
  const assets = new Map((Array.isArray(r.assets) ? r.assets : []).filter(isObj).map((a) => [str(a.id), a]))
  const results = new Map((Array.isArray(c.benchmarks) ? c.benchmarks : []).filter(isObj).map((b) => [str(b.id), b]))
  const pf = isObj(c.portfolio) ? c.portfolio : {}
  return {
    currency: str(r.currency) ?? q.currency, status: c.status === 'compared' ? 'compared' : 'portfolio_return_unavailable', start: str(c.start), end: str(c.end),
    portfolio: { ret: dec(pf.return), maxDrawdown: dec(pf.maximumDrawdown), volatility: dec(pf.volatility),
      points: (Array.isArray(pf.points) ? pf.points : []).filter(isObj).map((p) => ({ t: str(p.asOf) ?? '', value: dec(p.value) })) },
    minimumIntervals: isObj(c.volatilityConvention) && typeof c.volatilityConvention.minimumIntervals === 'number' ? c.volatilityConvention.minimumIntervals : 30,
    rows: q.ids.map((id): BenchmarkRow => {
      const a = assets.get(id), b = results.get(id)
      const asset = a && a.listed === true && hit(a) ? { ...hit(a)!, tokenized: Array.isArray(a.tokenized) ? a.tokenized.filter((x): x is string => typeof x === 'string') : [] } : null
      const status = !asset ? 'not_listed' : b?.status === 'compared' || b?.status === 'insufficient_history' ? b.status : 'no_observations'
      return { id, status, asset, firstObservation: b ? str(b.firstObservation) : null, ret: b ? dec(b.return) : null, excess: b ? dec(b.excessReturn) : null,
        maxDrawdown: b ? dec(b.maximumDrawdown) : null, volatility: b ? dec(b.volatility) : null,
        points: (b && Array.isArray(b.points) ? b.points : []).filter(isObj).map((p) => ({ t: str(p.asOf) ?? '', value: dec(p.value), price: str(p.price), observedAt: str(p.observedAt) })) }
    }),
  }
}
