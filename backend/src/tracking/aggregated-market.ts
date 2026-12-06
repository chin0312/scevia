import { and, desc, eq } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../db/client.js'
import { events, instruments, marketInstrumentMappings, marketLifecycleEvidence, markets } from '../db/schema.js'
import { normalizedRecordSchema } from '../domain/model.js'
import type { MarketRouter, SourceChoice } from '../providers/market-router.js'
import type { AggregatedVenue } from '../providers/prediction/client.js'

export async function acquireAggregatedMarket(db: Database, router: MarketRouter, venue: AggregatedVenue,
  id: string, selection: SourceChoice, signal: AbortSignal) {
  return router.read(venue, selection, signal, async (source) => {
    const [previous] = await db.select({ market: markets, nativeEvent: events.externalId, eventName: events.name })
      .from(markets).innerJoin(events, eq(markets.eventId, events.id))
      .where(and(eq(markets.providerCode, venue), eq(markets.externalId, id))).limit(1)
    if (venue === 'polymarket' && !previous) return { status: 'native_identity_required' as const }
    const identity = venue === 'kalshi' ? await source.kalshiMarket(id, signal) : null
    const asset = identity ? 'USD' : previous?.market.settlementAssetCode
    if (!asset) return { status: 'native_identity_required' as const }
    const existing = previous ? await db.select({ leg: instruments, mapping: marketInstrumentMappings }).from(instruments)
      .leftJoin(marketInstrumentMappings, eq(instruments.id, marketInstrumentMappings.instrumentId))
      .where(eq(instruments.marketId, previous.market.id)) : []
    if (venue === 'polymarket' && (existing.length !== 2 || new Set(existing.map(({ leg }) => leg.outcomeType)).size !== 2
      || existing.some(({ leg, mapping }) => !mapping || mapping.provider !== 'polymarket' || mapping.asset !== asset
        || !['USDC', 'PUSD'].includes(asset) || !['yes', 'no'].includes(leg.outcomeType) || leg.settlementAssetCode !== asset))) {
      return { status: 'native_identity_required' as const }
    }
    const journal = previous ? (await db.select().from(marketLifecycleEvidence)
      .where(eq(marketLifecycleEvidence.marketId, previous.market.id)).orderBy(desc(marketLifecycleEvidence.retrievedAt)).limit(1))[0] : undefined
    const opensAt = identity?.opensAt ? new Date(identity.opensAt) : journal?.tradingOpensAt ?? null
    const closesAt = identity?.closesAt ? new Date(identity.closesAt) : journal?.tradingClosesAt ?? null
    const stored = journal?.lifecycle ?? previous?.market.lifecycle
    const now = Date.now()
    const closed = ['closed', 'resolved', 'settled', 'voided', 'disputed', 'invalidated'].includes(stored ?? '') || Boolean(closesAt && +closesAt <= now)
    const lifecycle = closed ? 'closed' : identity?.lifecycle ?? stored ?? 'unknown'
    const eligible = lifecycle === 'open' && (!opensAt || +opensAt <= now)
    const outcomes = existing.length ? existing.map(({ leg }) => ({ externalId: leg.externalId, name: leg.outcomeName,
      outcomeType: leg.outcomeType, settlementAssetCode: asset, payoutAmount: null }))
      : (['yes', 'no'] as const).map((side) => ({ externalId: id + ':' + side, name: side.toUpperCase(),
        outcomeType: side, settlementAssetCode: asset, payoutAmount: null }))
    const books = eligible ? await source.books(venue, id, signal) : []
    const quotes = books.flatMap((book) => {
      const matching = outcomes.find((item) => item.outcomeType === book.side)
      if (!matching) return []
      if (venue === 'polymarket' && book.nativeInstrument) {
        const association = existing.find(({ leg }) => leg.externalId === matching.externalId)?.mapping
        if (association?.subscriptionToken !== book.nativeInstrument) return []
      }
      const midpoint = new Decimal(book.ask).plus(book.bid).div(2)
      const spread = new Decimal(book.ask).minus(book.bid)
      return [{ id: matching.externalId, asset, price: midpoint.toFixed(), observedAt: book.observedAt, retrievedAt: book.retrievedAt,
        liquidity: { bestBid: book.bid, bestAsk: book.ask, absoluteSpread: spread.toFixed(),
          relativeSpread: midpoint.isZero() ? null : spread.div(midpoint).toFixed(12),
          bidQuantity: book.bidQuantity, askQuantity: book.askQuantity } }]
    })
    const market = normalizedRecordSchema.parse({ kind: 'market', externalMarketId: id,
      externalEventId: identity?.nativeEvent ?? previous?.nativeEvent, eventName: previous?.eventName ?? identity?.nativeEvent,
      marketTitle: identity?.title ?? previous?.market.title, marketLifecycle: lifecycle === 'resolved' ? 'resolved'
        : ['closed', 'open'].includes(lifecycle) ? lifecycle : 'unknown',
      eventIdentityKind: 'provider_native', eventDescription: null, eventLifecycle: 'unknown', settlementRules: null,
      settlementAssetCode: asset, eventSourceUpdatedAt: identity?.retrievedAt.toISOString() ?? null,
      sourceUpdatedAt: identity?.retrievedAt.toISOString() ?? null,
      eventResolvesAt: identity?.expectedResolutionAt ?? null, resolutionRules: null, outcomes, rawPayload: {} })
    if (market.kind !== 'market') throw new Error('invalid_market')
    return { status: 'identified' as const, market, tradingOpensAt: opensAt,
      tradingClosesAt: closesAt, quotes, preserveCatalog: Boolean(previous?.market && (!identity || closed)),
      metadata: { denomination: asset, lifecycle, retrievedAt: identity?.retrievedAt ?? new Date(), windows: { opensAt, closesAt }, settlementEvidence: 'unverified' } }
  }, { sufficient: 2, rank: (result) => result.status === 'identified'
    ? result.metadata.lifecycle === 'closed' ? 2 : result.quotes.length : 0 })
}
