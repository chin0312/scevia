/*
 * CoinGecko benchmark data: asset search, asset identity and historical prices for the benchmark comparison.
 * Everything here is public market data shared by every viewer; no owner or portfolio state enters a cache key.
 *
 * Upstream use is bounded: fixed paths only (never a caller URL), a query and id whitelist, a per-call timeout and size
 * limit, shared caches bounded by entries and bytes, one in-flight request per key, at most `MAX_CONCURRENT` upstream
 * calls at once and `MAX_OUTSTANDING` distinct reads waiting, and retries only for transient failures (timeouts,
 * network errors, 5xx, and a 429 whose Retry-After is short enough to wait for). A permanent error (400, 401, 403,
 * 422) or a malformed body is reported at once as a qualified provider error. Calls count against in-process limits
 * and, where the database is writable, against the durable `coingecko_benchmarks` budget, which is separate from the
 * `coingecko` budget used by FX references and underlying context.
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
/** The longest comparison (366 days, as the report) plus the opening tolerance. */
export const MAX_RANGE_MS = 366 * 86_400_000 + OBSERVATION_TOLERANCE_MS
/** Epoch-aligned windows a maximal range can touch: floor(range / window) + 2. */
export const MAX_WINDOWS_PER_ASSET = Math.floor(MAX_RANGE_MS / WINDOW_MS) + 2
export const MAX_ATTEMPTS = 3
export const MAX_CONCURRENT = 4
export const MAX_OUTSTANDING = 64
/** Longest Retry-After the server waits for inside a request; a longer one is returned to the client. */
export const MAX_RETRY_WAIT_MS = 5000
export const benchmarkId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/)
export const benchmarkQuery = z.string().trim().min(1).max(50)
export const benchmarkCurrency = z.enum(['USD', 'EUR', 'GBP'])

export type BenchmarkErrorCode = 'benchmark_rate_limited' | 'benchmark_upstream_unavailable' | 'benchmark_upstream_rejected'
  | 'benchmark_upstream_invalid' | 'benchmark_asset_not_found' | 'benchmark_budget_exhausted' | 'benchmark_busy'
export class BenchmarkUpstreamError extends Error {
  constructor(readonly code: BenchmarkErrorCode, readonly retryAfterSeconds: number | null = null) { super(code) }
  /** Whether trying again later can succeed (a rejected or malformed request will not). */
  get retryable() { return !['benchmark_upstream_rejected', 'benchmark_asset_not_found'].includes(this.code) }
}

export interface BenchmarkAsset {
  id: string; name: string; symbol: string; marketCapRank: number | null
  /** Provider categories naming the asset as tokenized (e.g. "Tokenized Stocks"); empty for a native crypto asset. */
  tokenized: string[]
}
export interface SearchHit { id: string; name: string; symbol: string; marketCapRank: number | null }

/** LRU bounded by entry count and by an approximate byte size, with per-entry expiry. */
export class Lru<V> {
  private readonly map = new Map<string, { value: V; expires: number; bytes: number }>()
  private total = 0
  constructor(private readonly max: number, private readonly now: () => number, private readonly maxBytes = Infinity) {}
  get(key: string) {
    const hit = this.map.get(key)
    if (!hit) return undefined
    if (hit.expires <= this.now()) { this.delete(key); return undefined }
    this.map.delete(key); this.map.set(key, hit)
    return hit.value
  }
  set(key: string, value: V, ttl: number, bytes = 0) {
    this.delete(key)
    this.map.set(key, { value, expires: this.now() + ttl, bytes }); this.total += bytes
    while (this.map.size > this.max || this.total > this.maxBytes) this.delete(this.map.keys().next().value!)
  }
  private delete(key: string) { const hit = this.map.get(key); if (hit) { this.total -= hit.bytes; this.map.delete(key) } }
  get size() { return this.map.size }
  get bytes() { return this.total }
}

const searchResponse = z.object({ coins: z.array(z.object({ id: z.string(), name: z.string(), symbol: z.string(),
  market_cap_rank: z.number().int().positive().nullable().optional() })).max(200) })
const marketsResponse = z.array(z.object({ id: z.string(), name: z.string(), symbol: z.string(), market_cap_rank: z.number().int().positive().nullable().optional() })).max(50)
const coinResponse = z.object({ id: z.string(), name: z.string(), symbol: z.string(), market_cap_rank: z.number().int().positive().nullable().optional(),
  categories: z.array(z.string().nullable()).max(200).optional() })
const chartResponse = z.object({ prices: z.array(z.tuple([z.number(), z.number().nullable()])).max(3000) })
const parse = <T>(schema: z.ZodType<T>, data: unknown): T => {
  const result = schema.safeParse(data)
  if (!result.success) throw new BenchmarkUpstreamError('benchmark_upstream_invalid')
  return result.data
}

export interface BenchmarkStats { upstreamCalls: number; cacheHits: number; coalesced: number; retries: number; rateLimited: number; rejected: number; busy: number }

export class BenchmarkData {
  readonly stats: BenchmarkStats = { upstreamCalls: 0, cacheHits: 0, coalesced: 0, retries: 0, rateLimited: 0, rejected: 0, busy: 0 }
  private readonly searches: Lru<SearchHit[]>
  private readonly assets: Lru<BenchmarkAsset | null>
  /** Hourly windows as interleaved [time, price, …] Float64Arrays (16 bytes a point). */
  private readonly windows: Lru<Float64Array>
  private readonly retrievedAt = new WeakMap<Float64Array, string>()
  private readonly inFlight = new Map<string, Promise<unknown>>()
  private running = 0
  private readonly queue: Array<() => void> = []
  private readonly spent = { minute: { start: 0, used: 0 }, day: { start: 0, used: 0 } }
  constructor(private readonly access: CoinGeckoAccess | null, private readonly options: {
    transport?: typeof fetch; now?: () => number; budget?: { reserve(provider: string, units?: number): Promise<void> }
    sleep?: (ms: number) => Promise<void>; timeoutMs?: number
    /** In-process call limits, applied in every mode (a read-only deployment can't record the durable budget). */
    limits?: { minute: number; day: number }
  } = {}) {
    const now = options.now ?? Date.now
    this.searches = new Lru(200, now)
    this.assets = new Lru(1000, now)
    this.windows = new Lru(400, now, 8 * 1024 * 1024)
  }

  private now() { return (this.options.now ?? Date.now)() }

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
    if (this.inFlight.size >= MAX_OUTSTANDING) { this.stats.busy++; return Promise.reject(new BenchmarkUpstreamError('benchmark_busy', 2)) }
    const run = work().finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, run)
    return run
  }

  /** Run with at most MAX_CONCURRENT upstream calls at once. */
  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_CONCURRENT) await new Promise<void>((resolve) => this.queue.push(resolve))
    else this.running++
    try { return await work() } finally {
      const next = this.queue.shift()
      if (next) next(); else this.running--
    }
  }

  /** One upstream GET on a fixed path, retried only for transient failures. */
  private async get(path: string, limit: number): Promise<unknown> {
    const pro = this.access !== null && typeof this.access !== 'string'
    const origin = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3'
    const headers = this.access === null ? undefined : pro ? { 'x-cg-pro-api-key': (this.access as { proKey: string }).proKey } : { 'x-cg-demo-api-key': this.access as string }
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
    let wait = 0
    let last: BenchmarkUpstreamError = new BenchmarkUpstreamError('benchmark_upstream_unavailable')
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt) { this.stats.retries++; await sleep(wait) }
      this.take()
      if (this.options.budget) {
        try { await this.options.budget.reserve('coingecko_benchmarks') } catch { throw new BenchmarkUpstreamError('benchmark_budget_exhausted', 60) }
      }
      this.stats.upstreamCalls++
      const outcome = await this.slot(async (): Promise<{ data: unknown } | { retry: number; error: BenchmarkUpstreamError }> => {
        let response: Response
        try {
          response = await (this.options.transport ?? fetch)(origin + path, { ...(headers ? { headers } : {}), redirect: 'error', signal: AbortSignal.timeout(this.options.timeoutMs ?? 8000) })
        } catch { return { retry: 500 * 3 ** attempt, error: new BenchmarkUpstreamError('benchmark_upstream_unavailable') } }
        if (response.status === 404) { void response.body?.cancel(); throw new BenchmarkUpstreamError('benchmark_asset_not_found') }
        if ([400, 401, 403, 422].includes(response.status)) {
          void response.body?.cancel(); this.stats.rejected++
          throw new BenchmarkUpstreamError('benchmark_upstream_rejected')
        }
        if (response.status === 429) {
          this.stats.rateLimited++
          void response.body?.cancel()
          const header = Number(response.headers.get('retry-after'))
          const seconds = Number.isFinite(header) && header > 0 ? Math.min(Math.ceil(header), 3600) : 2
          const error = new BenchmarkUpstreamError('benchmark_rate_limited', seconds)
          // Never earlier than the provider permits; a long delay goes back to the client instead of blocking.
          if (seconds * 1000 > MAX_RETRY_WAIT_MS) throw error
          return { retry: seconds * 1000, error }
        }
        if (!response.ok || !response.body) { void response.body?.cancel(); return { retry: 500 * 3 ** attempt, error: new BenchmarkUpstreamError('benchmark_upstream_unavailable') } }
        const reader = response.body.getReader()
        const chunks: Uint8Array[] = []
        let bytes = 0
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            bytes += value.byteLength
            if (bytes > limit) throw new BenchmarkUpstreamError('benchmark_upstream_invalid')
            chunks.push(value)
          }
        } catch (error) {
          if (error instanceof BenchmarkUpstreamError) throw error
          return { retry: 500 * 3 ** attempt, error: new BenchmarkUpstreamError('benchmark_upstream_unavailable') }
        } finally { void reader.cancel().catch(() => undefined) }
        try { return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) } } catch { throw new BenchmarkUpstreamError('benchmark_upstream_invalid') }
      })
      if ('data' in outcome) return outcome.data
      last = outcome.error; wait = outcome.retry
    }
    throw last
  }

  /** Assets matching a name, symbol or CoinGecko id. Only listed coins with a price history (not reference-only RWA entries). */
  search(query: string): Promise<SearchHit[]> {
    const q = benchmarkQuery.parse(query).toLowerCase()
    const cached = this.searches.get(q)
    if (cached) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('search:' + q, async () => {
      const data = parse(searchResponse, await this.get('/search?query=' + encodeURIComponent(q), 256_000))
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
      const data = parse(marketsResponse, await this.get('/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=8&page=1&sparkline=false', 64_000))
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
        const data = parse(coinResponse, await this.get('/coins/' + id + '?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false', 512_000))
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
    return (await this.historyArchive(id, currency, from, to)).points
  }

  async historyArchive(id: string, currency: z.infer<typeof benchmarkCurrency>, from: number, to: number) {
    benchmarkId.parse(id); benchmarkCurrency.parse(currency)
    if (!(from < to) || to - from > 367 * 86_400_000) throw new Error('benchmark_range')
    const first = Math.floor((from - OBSERVATION_TOLERANCE_MS) / WINDOW_MS), last = Math.floor(to / WINDOW_MS)
    const windows = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.window(id, currency, first + i)))
    const out: Array<[number, number]> = []
    for (const w of windows) for (let i = 0; i < w.length; i += 2) if (w[i]! <= to) out.push([w[i]!, w[i + 1]!])
    return { points: out, retrievedAt: [...new Set(windows.flatMap((window) => this.retrievedAt.get(window) ?? []))].sort() }
  }

  private window(id: string, currency: string, index: number): Promise<Float64Array> {
    const publicHistoryFloor = this.access === null ? Math.floor(this.now() / 86_400_000) * 86_400_000 - 364 * 86_400_000 : 0
    const start = Math.max(index * WINDOW_MS, publicHistoryFloor)
    const key = [id, currency, index, start].join(':')
    const cached = this.windows.get(key)
    if (cached) { this.stats.cacheHits++; return Promise.resolve(cached) }
    return this.coalesce('window:' + key, async () => {
      const now = this.now()
      const end = Math.min((index + 1) * WINDOW_MS - 1, now)
      if (start >= end) return new Float64Array(0)
      const data = parse(chartResponse, await this.get('/coins/' + id + '/market_chart/range?vs_currency=' + currency.toLowerCase()
        + '&from=' + Math.floor(start / 1000) + '&to=' + Math.floor(end / 1000), 1_000_000))
      const prices = data.prices.filter((p): p is [number, number] => p[1] !== null && Number.isFinite(p[0]) && Number.isFinite(p[1])
        && p[0] >= start && p[0] <= end && p[0] <= now)
      const packed = new Float64Array(prices.length * 2)
      prices.forEach(([t, p], i) => { packed[2 * i] = t; packed[2 * i + 1] = p })
      const complete = (index + 1) * WINDOW_MS + OBSERVATION_TOLERANCE_MS <= now
      this.retrievedAt.set(packed, new Date(this.now()).toISOString())
      this.windows.set(key, packed, complete ? 24 * 3_600_000 : 10 * 60_000, packed.byteLength + 128)
      return packed
    })
  }

  cacheSizes() { return { searches: this.searches.size, assets: this.assets.size, windows: this.windows.size, windowBytes: this.windows.bytes, inFlight: this.inFlight.size, running: this.running, queued: this.queue.length } }
}
