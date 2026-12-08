import { Decimal } from 'decimal.js'
import { z } from 'zod'

const address = '[1-9A-HJ-NP-Za-km-z]{32,44}'
export const jupiterForecastId = new RegExp('^BISON-' + address + '$')
export const token2022Program = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const timestamp = z.number().int().positive().max(4_102_444_800)
const price = z.number().int().min(0).max(1_000_000)
export const jupiterEventCategory = z.enum(['all', 'crypto', 'sports', 'politics', 'esports', 'culture', 'economics',
  'tech', 'finance', 'climate & science', 'weather', 'mentions'])
export const jupiterEventFilter = z.enum(['live', 'new', 'trending', 'upcoming'])
export const jupiterSearchTerm = z.string().trim().min(1).max(100)
const marketTitle = z.object({ title: z.string().min(1).max(300), series: z.string().optional() })
const eventIdentity = z.object({ eventId: z.string().regex(jupiterForecastId),
  category: z.string().max(80).optional(), subcategory: z.string().max(80).optional(),
  tags: z.array(z.string().max(80)).max(25).optional(), metadata: marketTitle })
const leg = z.object({
  marketId: z.string(), marketPda: z.string(), provider: z.literal('bisonfi'), outcomeSide: z.enum(['up', 'down']),
  outcomeMint: z.string().regex(new RegExp('^' + address + '$')), outcomeTokenProgram: z.literal(token2022Program),
  openTime: timestamp, closeTime: timestamp, status: z.string(), tradable: z.boolean(),
  lifecycleStatus: z.enum(['open', 'resolving', 'settled']).nullish(),
  pricing: z.object({ buyYesPriceUsd: price.nullish(), sellYesPriceUsd: price.nullish() }).nullish(),
})
const forecast = eventIdentity.extend({ markets: z.array(leg).length(2) })

export function normalizeForecast(input: unknown, retrievedAt: Date) {
  const event = forecast.parse(input)
  const [first, second] = event.markets as [z.infer<typeof leg>, z.infer<typeof leg>]
  if (first.outcomeSide === second.outcomeSide || first.outcomeMint === second.outcomeMint
    || event.markets.some((market) => market.marketId !== event.eventId + '-' + market.outcomeSide.toUpperCase()
      || 'BISON-' + market.marketPda !== event.eventId || market.openTime !== first.openTime || market.closeTime !== first.closeTime)
    || first.openTime >= first.closeTime) throw new Error('jupiter_forecast_identity')
  const openTime = new Date(first.openTime * 1000)
  const closeTime = new Date(first.closeTime * 1000)
  const closed = closeTime <= retrievedAt || event.markets.some((market) => market.status === 'closed'
    || market.lifecycleStatus === 'resolving' || market.lifecycleStatus === 'settled')
  const isOpen = !closed && openTime <= retrievedAt
    && event.markets.every((market) => market.status === 'open' && market.tradable)
  return {
    eventId: event.eventId, title: event.metadata.title,
    underlying: event.subcategory === 'btc' && event.metadata.series === 'btc'
      && (event.tags?.includes('5m') || event.tags?.includes('15m')) && [300, 900].includes(first.closeTime - first.openTime)
      ? 'BTC' as const : null, retrievedAt, openTime, closeTime,
    lifecycle: isOpen ? 'open' as const : closed ? 'closed' as const : 'unknown' as const,
    outcomes: event.markets.map((market) => ({
      id: market.outcomeMint, nativeMarket: market.marketId, side: market.outcomeSide,
      price: isOpen && market.pricing?.buyYesPriceUsd != null && market.pricing.sellYesPriceUsd != null
        && market.pricing.buyYesPriceUsd >= market.pricing.sellYesPriceUsd
        ? new Decimal(market.pricing.buyYesPriceUsd).plus(market.pricing.sellYesPriceUsd).div(2_000_000).toFixed() : null,
    })),
  }
}

export class JupiterForecastService {
  constructor(private readonly key: string, private readonly transport = fetch) {}

  private async get(path: string, signal: AbortSignal): Promise<unknown> {
    try {
      const response = await this.transport('https://api.jup.ag/prediction/v1' + path, {
        headers: { 'x-api-key': this.key }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      })
      if (response.status === 429) throw new Error('jupiter_rate_limited')
      if (!response.ok || !response.body) throw new Error('jupiter_response_unavailable')
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > 128_000) throw new Error('jupiter_response_size')
          chunks.push(value)
        }
      } finally { void reader.cancel().catch(() => undefined) }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch (error) {
      if (error instanceof Error && ['jupiter_rate_limited', 'jupiter_response_unavailable', 'jupiter_response_size'].includes(error.message)) throw error
      throw new Error('jupiter_response_unavailable')
    }
  }

  async tradingStatus(signal: AbortSignal) {
    const response = z.object({ trading_active: z.boolean() }).parse(await this.get('/trading-status', signal))
    return { acceptingOrders: response.trading_active, retrievedAt: new Date().toISOString() }
  }

  async lookup(id: string, signal: AbortSignal) {
    if (!jupiterForecastId.test(id)) throw new Error('jupiter_forecast_identity')
    const row = normalizeForecast(await this.get('/events/' + id, signal), new Date())
    if (row.eventId !== id) throw new Error('jupiter_forecast_identity')
    return row
  }

  async assessArchive(id: string, side: 'up' | 'down', signal: AbortSignal) {
    if (!jupiterForecastId.test(id)) throw new Error('jupiter_forecast_identity')
    const marketId = id + '-' + side.toUpperCase()
    const data = z.object({ marketId: z.literal(marketId), eventId: z.literal(id), provider: z.literal('bisonfi'),
      lifecycleStatus: z.string().nullish(), result: z.unknown(), marketResultPubkey: z.string().nullish() })
      .parse(await this.get('/markets/' + marketId, signal))
    return { lifecycle: data.lifecycleStatus ?? null,
      payoutEvidence: data.result == null || !data.marketResultPubkey ? 'unavailable' : 'requires_independent_verification' }
  }

  async inspectForecastSeries(id: string, signal: AbortSignal) {
    if (!jupiterForecastId.test(id)) throw new Error('jupiter_forecast_identity')
    const result = z.object({ forecast_history: z.array(z.unknown()).max(500) })
      .parse(await this.get('/forecast?marketId=' + id + '-UP', signal))
    return { forecastSamples: result.forecast_history.length, eligibleHistoricalPriceObservations: 0 }
  }

  async search(term: string, signal: AbortSignal) {
    const query = new URLSearchParams({ provider: 'bisonfi', query: jupiterSearchTerm.parse(term), limit: '5' })
    const page = z.object({ data: z.array(z.unknown()).max(5),
      pagination: z.object({ hasNext: z.boolean() }) }).parse(await this.get('/events/search?' + query, signal))
    const candidates = page.data.flatMap((entry) => {
      const event = eventIdentity.safeParse(entry).data
      return event ? [{ eventId: event.eventId, title: event.metadata.title, category: event.category ?? null,
        tags: event.tags ?? [], marketEvidence: 'requires_exact_lookup' as const }] : []
    })
    return { candidates, diagnostics: { received: page.data.length, excluded: page.data.length - candidates.length },
      hasNext: page.pagination.hasNext }
  }

  async ownerHistory(owner: string, start: number, signal: AbortSignal) {
    if (!new RegExp('^' + address + '$').test(owner) || /^1+$/.test(owner)) throw new Error('jupiter_wallet_invalid')
    if (!Number.isSafeInteger(start) || start < 0 || start > 10_000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ ownerPubkey: owner, start: String(start), end: String(start + 19) })
    const page = z.object({ data: z.array(z.unknown()).max(20), pagination: z.object({ hasNext: z.boolean() }) })
      .parse(await this.get('/history?' + query, signal))
    const microAmount = z.string().regex(/^\d{1,20}$/)
    const row = z.object({ id: z.number().int().safe().positive(), ownerPubkey: z.literal(owner),
      marketId: z.string().max(85), eventId: z.string().regex(jupiterForecastId),
      eventType: z.enum(['order_created', 'order_filled', 'order_failed', 'order_closed', 'payout_claimed', 'position_updated', 'position_lost']),
      signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/), slot: microAmount, timestamp,
      filledContractsMicro: microAmount.nullish(), avgFillPriceUsd: microAmount.nullish(), feeUsd: microAmount.nullish(),
      isBuy: z.boolean().optional(),
    })
    const retrievedAt = new Date()
    const events = page.data.flatMap((value) => {
      const entry = row.safeParse(value).data
      if (!entry || entry.timestamp * 1000 > retrievedAt.getTime()
        || !['UP', 'DOWN'].some((side) => entry.marketId === entry.eventId + '-' + side)) return []
      const { ownerPubkey: _owner, timestamp: at, ...data } = entry
      return [{ ...data, observedAt: new Date(at * 1000) }]
    })
    return { events, retrievedAt, hasNext: page.pagination.hasNext, received: page.data.length }
  }

  async orderbook(id: string, side: 'up' | 'down', signal: AbortSignal) {
    const event = await this.lookup(id, signal)
    const market = event.outcomes.find((row) => row.side === side)!
    const unavailable = { eventId: id, marketId: market.nativeMarket, mint: market.id,
      retrievedAt: event.retrievedAt, observedAt: null, closeTime: event.closeTime, book: null, lifecycle: event.lifecycle }
    if (event.lifecycle !== 'open') return unavailable
    const pair = z.tuple([z.string().regex(/^(?:0|1)(?:\.\d{1,12})?$/).refine((v) => Number(v) <= 1),
      z.number().finite().positive()])
    const depth = z.object({ yes_dollars: z.array(pair).max(100), no_dollars: z.array(pair).max(100) }).nullable()
    const book = depth.parse(await this.get('/orderbook/' + market.nativeMarket, signal))
    const retrievedAt = new Date()
    return retrievedAt >= event.closeTime ? { ...unavailable, lifecycle: 'closed' as const, retrievedAt }
      : { ...unavailable, retrievedAt, book }
  }

  async list(start: number, signal: AbortSignal, filters: { category?: z.infer<typeof jupiterEventCategory> | undefined;
    tag?: string | undefined; filter?: z.infer<typeof jupiterEventFilter> | undefined } = {}) {
    if (!Number.isInteger(start) || start < 0 || start > 1000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ provider: 'bisonfi', category: filters.category ?? 'crypto', includeMarkets: 'true',
      start: String(start), end: String(start + 4) })
    if (filters.tag) query.set('tags', filters.tag)
    if (filters.filter) query.set('filter', filters.filter)
    query.set('sortBy', 'beginAt')
    query.set('sortDirection', 'desc')
    const page = z.object({ data: z.array(z.unknown()).max(5), pagination: z.object({ hasNext: z.boolean() }) })
      .parse(await this.get('/events?' + query, signal))
    const diagnostics = { received: page.data.length, malformed: 0, identityRejected: 0, closed: 0, openWithoutQuote: 0 }
    const retrievedAt = new Date()
    const markets = page.data.flatMap((input) => {
      try {
        const row = normalizeForecast(input, retrievedAt)
        if (row.lifecycle === 'closed') diagnostics.closed++
        if (row.lifecycle === 'open' && row.outcomes.every((outcome) => outcome.price === null)) diagnostics.openWithoutQuote++
        return [row]
      } catch (error) {
        if (error instanceof z.ZodError) diagnostics.malformed++
        else diagnostics.identityRejected++
        return []
      }
    })
    return { markets, diagnostics, hasNext: page.pagination.hasNext }
  }
}
