/*
 * CoinGecko benchmark data: asset search, asset identity and historical prices for the benchmark comparison.
 * Everything here is public market data shared by every viewer; no owner or portfolio state enters a cache key.
 *
 * Upstream use is bounded: fixed paths only (never a caller URL), a query and id whitelist, a per-call timeout and size
 * limit, shared caches with bounded size, one in-flight request per key, and retries with backoff that honour
 * Retry-After on HTTP 429. Each upstream call reserves the provider budget first when one is configured.
 *
 * History is read in fixed 90-day windows aligned to the Unix epoch. CoinGecko returns hourly points for a window of at
 * most 90 days, so every window has the same granularity regardless of how long ago it was. A window that ended more
 * than two hours ago is immutable and kept for a day; the current window is kept for ten minutes.
 */
import { z } from 'zod'
import type { CoinGeckoAccess } from '../fx/coingecko.js'

export const BENCHMARK_LIMIT = 4
export const WINDOW_MS = 90 * 86_400_000
/** Hourly series: an observation more than two hours before a point is too old to stand for it. */
export const OBSERVATION_TOLERANCE_MS = 2 * 3_600_000
export const benchmarkId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/)
export const benchmarkQuery = z.string().trim().min(1).max(50)
export const benchmarkCurrency = z.enum(['USD', 'EUR', 'GBP'])

export class BenchmarkUpstreamError extends Error {
  constructor(readonly code: 'benchmark_rate_limited' | 'benchmark_upstream_unavailable' | 'benchmark_asset_not_found' | 'benchmark_budget_exhausted',
    readonly retryAfterSeconds: number | null = null) { super(code) }
}

export interface BenchmarkAsset {
  id: string; name: string; symbol: string; marketCapRank: number | null
  /** Provider categories naming the asset as tokenized (e.g. "Tokenized Stocks"); empty for a native crypto asset. */
  tokenized: string[]
}
export interface SearchHit { id: string; name: string; symbol: string; marketCapRank: number | null }

class Lru<V> {
  private readonly map = new Map<string, { value: V; expires: number }>()
  constructor(private readonly max: number, private readonly now: () => number) {}
  get(key: string) {
    const hit = this.map.get(key)
    if (!hit) return undefined
    if (hit.expires <= this.now()) { this.map.delete(key); return undefined }
    this.map.delete(key); this.map.set(key, hit)
    return hit.value
  }
  set(key: string, value: V, ttl: number) {
    this.map.delete(key); this.map.set(key, { value, expires: this.now() + ttl })
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!)
  }
  get size() { return this.map.size }
  clear() { this.map.clear() }
}

const searchResponse = z.object({ coins: z.array(z.object({ id: z.string(), name: z.string(), symbol: z.string(),
  market_cap_rank: z.number().int().positive().nullable().optional() })).max(200) })
const marketsResponse = z.array(z.object({ id: z.string(), name: z.string(), symbol: z.string(), market_cap_rank: z.number().int().positive().nullable().optional() })).max(50)
const coinResponse = z.object({ id: z.string(), name: z.string(), symbol: z.string(), market_cap_rank: z.number().int().positive().nullable().optional(),
  categories: z.array(z.string().nullable()).max(200).optional() })
const chartResponse = z.object({ prices: z.array(z.tuple([z.number(), z.number().nullable()])).max(3000) })

export interface BenchmarkStats { upstreamCalls: number; cacheHits: number; coalesced: number; retries: number; rateLimited: number }

export class BenchmarkData {
  readonly stats: BenchmarkStats = { upstreamCalls: 0, cacheHits: 0, coalesced: 0, retries: 0, rateLimited: 0 }
  private readonly searches: Lru<SearchHit[]>
  private readonly assets: Lru<BenchmarkAsset | null>
  private readonly windows: Lru<Array<[number, number]>>
  private readonly inFlight = new Map<string, Promise<unknown>>()
  constructor(private readonly access: CoinGeckoAccess, private readonly options: {
    transport?: typeof fetch; now?: () => number; budget?: { reserve(provider: string, units?: number): Promise<void> }
    sleep?: (ms: number) => Promise<void>; timeoutMs?: number
    /** In-process call limits, applied in every mode (a read-only deployment can't record the durable budget). */
    limits?: { minute: number; day: number }
  } = {}) {
    const now = options.now ?? Date.now
    this.searches = new Lru(200, now)
    this.assets = new Lru(1000, now)
    // Each window holds at most 2,161 hourly points (~35 KB); 240 windows bound the history cache near 8 MB.
    this.windows = new Lru(240, now)
  }

  private now() { return (this.options.now ?? Date.now)() }
  private readonly spent = { minute: { start: 0, used: 0 }, day: { start: 0, used: 0 } }
  /** Count one upstream call against the in-process minute and UTC-day limits, or refuse it without spending. */
  private take() {
    const limits = this.options.limits ?? { minute: 60, day: 3000 }
    const now = this.now()
    const windows = { minute: Math.floor(now / 60_000) * 60_000, day: Math.floor(now / 86_400_000) * 86_400_000 }
    for (const w of ['minute', 'day'] as const) if (this.spent[w].start !== windows[w]) this.spent[w] = { start: windows[w], used: 0 }
    for (const w of ['minute', 'day'] as const) {
      if (this.spent[w].used >= limits[w]) throw new BenchmarkUpstreamError('benchmark_budget_exhausted', Math.ceil((windows[w] + (w === 'minute' ? 60_000 : 86_400_000) - now) / 1000))
    }
    this.spent.minute.used++; this.spent.day.used++
  }

  private coalesce<T>(key: string, work: () => Promise<T>): Promise<T> {
    const pending = this.inFlight.get(key)
    if (pending) { this.stats.coalesced++; return pending as Promise<T> }
    const run = work().finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, run)
    return run
  }

  /** One upstream GET on a fixed path. Retries a 429, a 5xx or a network failure twice with backoff. */
  private async get(path: string, limit: number): Promise<unknown> {
    const pro = typeof this.access !== 'string'
    const origin = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3'
    const headers = pro ? { 'x-cg-pro-api-key': (this.access as { proKey: string }).proKey } : { 'x-cg-demo-api-key': this.access as string }
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
    let retryAfter: number | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) { this.stats.retries++; await sleep(Math.min(5000, retryAfter !== null ? retryAfter * 1000 : 500 * 3 ** (attempt - 1))) }
      this.take()
      if (this.options.budget) {
        try { await this.options.budget.reserve('coingecko') } catch { throw new BenchmarkUpstreamError('benchmark_budget_exhausted', 60) }
      }
      this.stats.upstreamCalls++
      let response: Response
      try {
        response = await (this.options.transport ?? fetch)(origin + path, { headers, redirect: 'error', signal: AbortSignal.timeout(this.options.timeoutMs ?? 8000) })
      } catch { retryAfter = null; continue }
      if (response.status === 404) { void response.body?.cancel(); throw new BenchmarkUpstreamError('benchmark_asset_not_found') }
      if (response.status === 429) {
        this.stats.rateLimited++
        const header = Number(response.headers.get('retry-after'))
        retryAfter = Number.isFinite(header) && header > 0 ? Math.min(header, 60) : 2
        void response.body?.cancel()
        if (attempt === 2) throw new BenchmarkUpstreamError('benchmark_rate_limited', retryAfter)
        continue
      }
      if (!response.ok || !response.body) { void response.body?.cancel(); retryAfter = null; continue }
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > limit) throw new BenchmarkUpstreamError('benchmark_upstream_unavailable')
          chunks.push(value)
        }
      } catch (error) {
        if (error instanceof BenchmarkUpstreamError) throw error
        continue
      } finally { void reader.cancel().catch(() => undefined) }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new BenchmarkUpstreamError('benchmark_upstream_unavailable') }
    }
    throw new BenchmarkUpstreamError('benchmark_upstream_unavailable', retryAfter)
  }

  /** Assets matching a name, symbol or CoinGecko id. Only listed coins with a price history (not reference-only RWA entries). */
  search(query: string): Promise<SearchHit[]> {
    const q = benchmarkQuery.parse(query).toLowerCase()
    const cached = this.searches.get(q)
    if (cached) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('search:' + q, async () => {
      const data = searchResponse.parse(await this.get('/search?query=' + encodeURIComponent(q), 256_000))
      const hits = data.coins.filter((c) => benchmarkId.safeParse(c.id).success).slice(0, 10)
        .map((c) => ({ id: c.id, name: c.name.slice(0, 120), symbol: c.symbol.slice(0, 24).toUpperCase(), marketCapRank: c.market_cap_rank ?? null }))
      this.searches.set(q, hits, 10 * 60_000)
      return hits
    })
  }

  /** Largest assets by market capitalisation, offered as search suggestions. */
  suggestions(): Promise<SearchHit[]> {
    const cached = this.searches.get('\u0000suggestions')
    if (cached) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('suggestions', async () => {
      const data = marketsResponse.parse(await this.get('/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=8&page=1&sparkline=false', 64_000))
      const hits = data.filter((c) => benchmarkId.safeParse(c.id).success)
        .map((c) => ({ id: c.id, name: c.name.slice(0, 120), symbol: c.symbol.slice(0, 24).toUpperCase(), marketCapRank: c.market_cap_rank ?? null }))
      this.searches.set('\u0000suggestions', hits, 60 * 60_000)
      return hits
    })
  }

  /** The asset's identity and its provider-reported tokenization categories, or null when CoinGecko doesn't list it. */
  asset(id: string): Promise<BenchmarkAsset | null> {
    benchmarkId.parse(id)
    const cached = this.assets.get(id)
    if (cached !== undefined) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('asset:' + id, async () => {
      try {
        const data = coinResponse.parse(await this.get('/coins/' + id + '?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false', 512_000))
        const asset = { id: data.id, name: data.name.slice(0, 120), symbol: data.symbol.slice(0, 24).toUpperCase(), marketCapRank: data.market_cap_rank ?? null,
          tokenized: (data.categories ?? []).filter((c): c is string => !!c && /^Tokenized /.test(c)).slice(0, 4) }
        this.assets.set(id, asset, 24 * 3_600_000)
        return asset
      } catch (error) {
        if (error instanceof BenchmarkUpstreamError && error.code === 'benchmark_asset_not_found') { this.assets.set(id, null, 3_600_000); return null }
        throw error
      }
    })
  }

  /** Hourly prices in `currency` covering [from, to], assembled from cached epoch-aligned 90-day windows. */
  async history(id: string, currency: z.infer<typeof benchmarkCurrency>, from: number, to: number): Promise<Array<[number, number]>> {
    benchmarkId.parse(id); benchmarkCurrency.parse(currency)
    if (!(from < to) || to - from > 367 * 86_400_000) throw new Error('benchmark_range')
    const first = Math.floor((from - OBSERVATION_TOLERANCE_MS) / WINDOW_MS), last = Math.floor(to / WINDOW_MS)
    const windows = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.window(id, currency, first + i)))
    return windows.flat().filter(([t]) => t <= to)
  }

  private window(id: string, currency: string, index: number): Promise<Array<[number, number]>> {
    const key = [id, currency, index].join(':')
    const cached = this.windows.get(key)
    if (cached) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('window:' + key, async () => {
      const now = this.now()
      const start = index * WINDOW_MS, end = Math.min((index + 1) * WINDOW_MS - 1, now)
      if (start > now) return []
      const data = chartResponse.parse(await this.get('/coins/' + id + '/market_chart/range?vs_currency=' + currency.toLowerCase()
        + '&from=' + Math.floor(start / 1000) + '&to=' + Math.floor(end / 1000), 1_000_000))
      const prices = data.prices.filter((p): p is [number, number] => p[1] !== null && p[0] >= start && p[0] <= end && p[0] <= now)
      const complete = (index + 1) * WINDOW_MS + OBSERVATION_TOLERANCE_MS <= now
      this.windows.set(key, prices, complete ? 24 * 3_600_000 : 10 * 60_000)
      return prices
    })
  }

  cacheSizes() { return { searches: this.searches.size, assets: this.assets.size, windows: this.windows.size, inFlight: this.inFlight.size } }
}
