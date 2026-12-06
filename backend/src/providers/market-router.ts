import type { AggregatedVenue, DiscoveryScope, MarketPoint, MarketSource, PredictionClient, TimedBook } from './prediction/client.js'

export type SourceChoice = MarketSource | 'auto'
export type CatalogMarket = Awaited<ReturnType<PredictionClient['kalshiMarket']>>
export interface MarketAcquisitionSource {
  readonly source: MarketSource
  enabled(venue: AggregatedVenue): boolean
  discover(venue: AggregatedVenue, scope: DiscoveryScope, signal: AbortSignal): Promise<unknown>
  kalshiMarket(id: string, signal: AbortSignal): Promise<CatalogMarket>
  books(venue: AggregatedVenue, market: string, signal: AbortSignal): Promise<TimedBook[]>
  history(venue: AggregatedVenue, market: string, outcome: { side: 'yes' | 'no'; nativeInstrument: string },
    from: number, through: number, signal: AbortSignal): Promise<MarketPoint[]>
  historyPage?(venue: AggregatedVenue, market: string, outcome: { side: 'yes' | 'no'; nativeInstrument: string },
    from: number, through: number, cursor: string | null, signal: AbortSignal): Promise<{ points: MarketPoint[]; nextCursor: string | null }>
}

export class MarketRouter {
  private readonly cache = new Map<string, { until: number; value: Promise<unknown> }>()

  constructor(private readonly sources: readonly MarketAcquisitionSource[]) {}

  enabled(venue: AggregatedVenue, selection: SourceChoice = 'auto') {
    return this.sources.some((source) => source.enabled(venue) && (selection === 'auto' || source.source === selection))
  }

  async read<T>(venue: AggregatedVenue, selection: SourceChoice, signal: AbortSignal,
    request: (source: MarketAcquisitionSource) => Promise<T>, quality?: { rank: (result: T) => number; sufficient: number }) {
    const candidates = this.sources.filter((source) => source.enabled(venue) && (selection === 'auto' || source.source === selection))
    if (!candidates.length) throw new Error('market_source_disabled')
    let failure: unknown
    let best: { data: T; source: MarketSource; fallback: boolean; rank: number } | undefined
    for (const candidate of candidates) {
      signal.throwIfAborted()
      try {
        const data = await request(candidate)
        const result = { data, source: candidate.source, fallback: candidate !== candidates[0] }
        if (!quality) return result
        const rank = quality.rank(data)
        if (rank >= quality.sufficient) return result
        if (!best || rank > best.rank) best = { ...result, rank }
      }
      catch (error) { failure = error }
    }
    if (best) return { data: best.data, source: best.source, fallback: best.fallback }
    throw failure
  }

  async discover(venue: AggregatedVenue, scope: DiscoveryScope, selection: SourceChoice, signal: AbortSignal) {
    // A provider-issued cursor cannot safely be sent to a different provider.
    if (scope.cursor && selection === 'auto') throw new Error('market_source_required_for_cursor')
    const key = JSON.stringify([venue, scope, selection])
    const prior = this.cache.get(key)
    if (prior && prior.until > Date.now()) return prior.value
    if (this.cache.size >= 40) this.cache.delete(this.cache.keys().next().value!)
    const value = this.read(venue, selection, signal, (source) => source.discover(venue, scope, signal))
      .catch((error) => { this.cache.delete(key); throw error })
    this.cache.set(key, { until: Date.now() + 30_000, value })
    return value
  }
}
