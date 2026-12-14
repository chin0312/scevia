/**
 * Source-specific FX reference scheduling.
 *
 * Each authorized source has its own cadence, retry state and backoff, so one failing source (for example a
 * temporarily unavailable JUPUSD reference) never delays another. Health reports the actual last qualified
 * observation per source, not merely that the loop is running.
 *
 * Cadences follow each source's publication frequency and Scevia's freshness window (`maxAge` in reference.ts):
 * - ECB euro reference rates: one business-day publication around 16:00 CET; checked at the publication window.
 * - Kraken USDC/USD hourly OHLC: the last closed hourly bar; checked every 15 minutes (window: 24 h).
 * - CoinGecko exact-token PUSD and JUPUSD: aggregated market price updated about every minute; checked every
 *   20 minutes (window: 6 h), two CoinGecko credits per hour per asset.
 */
export type FxSourceId = 'ecb' | 'kraken_usdc' | 'coingecko_pusd' | 'coingecko_jupusd'

export interface FxSourceStatus {
  source: FxSourceId
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  /** The newest qualified observation the source returned (its own clock, not ours). */
  lastObservedAt: string | null
  consecutiveFailures: number
  lastFailure: string | null
  nextAttemptAt: string
}

export interface FxSource {
  id: FxSourceId
  /** Successful-refresh interval, or a function of the result (ECB follows its publication window). */
  next: (now: Date, observedAt: string | null) => number
  run: (signal: AbortSignal) => Promise<string | null>
}

const minute = 60_000
const backoff = (failures: number) => Math.min(60 * minute, 2 * minute * 2 ** Math.min(failures - 1, 5))
const code = (error: unknown) => error instanceof Error && /^[a-z0-9_:.-]{1,80}$/i.test(error.message) ? error.message
  : error instanceof Error && error.name === 'ZodError' ? 'invalid_provider_evidence'
    : error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'source_timeout' : 'source_unavailable'

export class FxCollector {
  private readonly state = new Map<FxSourceId, FxSourceStatus>()

  constructor(private readonly sources: FxSource[], private readonly clock: () => Date = () => new Date()) {
    const now = this.clock().toISOString()
    for (const source of sources) this.state.set(source.id, { source: source.id, lastAttemptAt: null, lastSuccessAt: null,
      lastObservedAt: null, consecutiveFailures: 0, lastFailure: null, nextAttemptAt: now })
  }

  status(): FxSourceStatus[] { return this.sources.map((source) => ({ ...this.state.get(source.id)! })) }

  /** Runs every due source concurrently. Each source's failure only reschedules that source. */
  async tick(signal: AbortSignal) {
    const now = this.clock()
    const due = this.sources.filter((source) => Date.parse(this.state.get(source.id)!.nextAttemptAt) <= now.getTime())
    await Promise.all(due.map(async (source) => {
      const status = this.state.get(source.id)!
      status.lastAttemptAt = this.clock().toISOString()
      try {
        const observedAt = await source.run(signal)
        const finished = this.clock()
        status.lastSuccessAt = finished.toISOString()
        if (observedAt && (!status.lastObservedAt || observedAt > status.lastObservedAt)) status.lastObservedAt = observedAt
        status.consecutiveFailures = 0
        status.lastFailure = null
        status.nextAttemptAt = new Date(source.next(finished, observedAt)).toISOString()
      } catch (error) {
        if (signal.aborted) return
        status.consecutiveFailures += 1
        status.lastFailure = code(error)
        status.nextAttemptAt = new Date(this.clock().getTime() + backoff(status.consecutiveFailures)).toISOString()
      }
    }))
    return due.map((source) => source.id)
  }

  /** Milliseconds until the earliest due source, bounded so shutdown and clock drift are observed. */
  wait() {
    const now = this.clock().getTime()
    const next = Math.min(...this.sources.map((source) => Date.parse(this.state.get(source.id)!.nextAttemptAt)))
    return Math.max(1000, Math.min(60_000, next - now))
  }
}

export const fxCadence = {
  krakenMs: 15 * minute,
  coingeckoMs: 20 * minute,
  backoff,
}
