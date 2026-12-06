import type { MarketAcquisitionSource } from '../market-router.js'
import type { DiscoveryScope, MarketPoint, TimedBook } from '../prediction/client.js'
import { PredexonClient, PredexonError, type PredexonVenue } from './client.js'

export class PredexonMarketSource implements MarketAcquisitionSource {
  readonly source = 'predexon' as const

  constructor(readonly client: PredexonClient) {}

  enabled(venue: PredexonVenue) { return this.client.enabled(venue) }

  async discover(venue: PredexonVenue, scope: DiscoveryScope, signal: AbortSignal) {
    const status = scope.status === 'closed' ? 'closed' : scope.status === 'all' ? undefined : 'open'
    // Predexon exposes search on both venues. Its Kalshi market endpoint exposes no category filter.
    if (scope.category && venue === 'kalshi') throw new PredexonError('invalid_request')
    const result = await this.client.discover(venue, {
      ...(status ? { status } : {}), ...(scope.q?.trim() ? { search: scope.q } : {}), ...(scope.cursor ? { cursor: scope.cursor } : {}),
      ...(scope.category ? { tag: scope.category } : {}),
    }, signal)
    return { markets: result.items.map((item) => ({ nativeMarket: item.nativeMarket, title: item.title, eventTitle: item.eventTitle,
      category: item.category, lifecycle: item.lifecycle, expectedExpirationAt: item.expectedResolutionAt,
      nativeEvent: item.nativeEvent, outcomes: item.outcomes })), excluded: result.excluded, nextCursor: result.nextCursor }
  }

  async kalshiMarket(id: string, signal: AbortSignal) {
    const item = await this.client.lookup('kalshi', id, signal)
    if (!item.nativeEvent) throw new PredexonError('identity_conflict')
    const lifecycle = item.lifecycle === 'resolved' ? 'closed' : item.lifecycle
    return { nativeMarket: item.nativeMarket, nativeEvent: item.nativeEvent, title: item.title,
      lifecycle, opensAt: item.tradingOpensAt, closesAt: item.tradingClosesAt, expectedResolutionAt: item.expectedResolutionAt,
      rules: item.rules, retrievedAt: new Date(item.retrievedAt) }
  }

  async books(venue: PredexonVenue, market: string, signal: AbortSignal): Promise<TimedBook[]> {
    const identity = await this.client.lookup(venue, market, signal)
    return (await this.client.current(identity, signal)).flatMap((point) => {
      const side = identity.outcomes.find((leg) => leg.nativeInstrument === point.nativeInstrument)?.side
      if (!point.liquidity || side !== 'yes' && side !== 'no') return []
      return [{ side, nativeInstrument: point.nativeInstrument, bid: point.liquidity.bestBid, ask: point.liquidity.bestAsk, bidQuantity: point.liquidity.bidQuantity,
        askQuantity: point.liquidity.askQuantity, observedAt: new Date(point.observedAt), retrievedAt: new Date(point.retrievedAt) }]
    })
  }

  async history(venue: PredexonVenue, market: string, outcome: { side: 'yes' | 'no'; nativeInstrument: string },
    from: number, through: number, signal: AbortSignal): Promise<MarketPoint[]> {
    return (await this.historyPage(venue, market, outcome, from, through, null, signal)).points
  }

  async historyPage(venue: PredexonVenue, market: string, outcome: { side: 'yes' | 'no'; nativeInstrument: string },
    from: number, through: number, cursor: string | null, signal: AbortSignal) {
    const identity = await this.client.lookup(venue, market, signal)
    if (!identity.outcomes.some((leg) => leg.nativeInstrument === outcome.nativeInstrument && leg.side === outcome.side)) {
      throw new PredexonError('identity_conflict')
    }
    const scope = { from: new Date(from).toISOString(), through: new Date(through).toISOString(), ...(cursor ? { cursor } : {}) }
    const result = await this.client.history(identity, outcome.nativeInstrument, scope, signal)
    // Kalshi's trade tape is not an OHLC candle, and a truncated page never certifies complete time coverage.
    return { points: result.points.map((point) => ({ at: point.observedAt, price: point.price, methodology: point.method })), nextCursor: result.nextCursor }
  }
}
