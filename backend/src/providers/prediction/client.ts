import { Decimal } from 'decimal.js'
import { z } from 'zod'

export type AggregatedVenue = 'polymarket' | 'kalshi'
export type MarketSource = 'prediction' | 'predexon'
export type DiscoveryScope = { status?: 'active' | 'closed' | 'all' | undefined; q?: string | undefined; category?: string | undefined; cursor?: string | undefined }
export type MarketPoint = { at: string; price: string; methodology: 'historical_close' | 'historical_sample' }
export type TimedBook = { nativeInstrument?: string; side: 'yes' | 'no'; bid: string; ask: string; bidQuantity: string; askQuantity: string; observedAt: Date; retrievedAt: Date; askBasis?: 'direct_ask' | 'complement_of_opposite_bid' }
const cents = z.number().finite().min(0).max(100)
const dollars = z.string().regex(/^(?:0|1)(?:\.\d{1,18})?$/).refine((value) => +value <= 1)
const date = z.iso.datetime({ offset: true })
/** Listing timestamps omit the offset. They match the venues' UTC close times, so they are read as UTC. */
const listingDate = z.union([date, z.iso.datetime({ local: true }).transform((value) => value + 'Z')])
const side = z.enum(['yes', 'no'])
const requestId = {
  kalshi: z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,127}$/),
  polymarket: z.string().regex(/^0x[0-9a-f]{64}$/i).transform((value) => value.toLowerCase()),
}
const token = z.string().regex(/^[1-9][0-9]{0,77}$/)
const wallet = z.string().regex(/^0x[0-9a-f]{40}$/i).transform((value) => value.toLowerCase())
const level = z.object({ price: cents, size: z.number().finite().positive() })
const levels = z.object({ bids: z.array(level).max(200), asks: z.array(level).max(200) })
const centPrice = (value: number) => new Decimal(value).div(100).toFixed()

export class AcquisitionError extends Error {
  constructor(readonly code: 'disabled' | 'budget' | 'credentials' | 'upstream' | 'entitlement', readonly status?: number) {
    super('prediction_' + code)
  }
}

export class PredictionClient {
  readonly source = 'prediction' as const
  private nextRequestAt = 0
  private requests = 0
  private month = ''
  private cooldownUntil = 0

  constructor(private readonly key: string, private readonly permissions: ReadonlySet<AggregatedVenue>,
    private readonly fetcher: typeof fetch = fetch, private readonly now = Date.now, private readonly walletAuthorized = false,
    private readonly budget?: { reserve(provider: string, units?: number): Promise<void> }) {}

  enabled(venue: AggregatedVenue) { return this.permissions.has(venue) }

  private async get(venue: AggregatedVenue, path: string, params: Record<string, string>, signal: AbortSignal) {
    if (!this.enabled(venue) && !(this.walletAuthorized && (path === 'polymarket/activity' || path.startsWith('wallet/')))) throw new AcquisitionError('disabled')
    signal.throwIfAborted()
    const now = this.now()
    const month = new Date(now).toISOString().slice(0, 7)
    if (month !== this.month) { this.month = month; this.requests = 0 }
    if (now < this.cooldownUntil || this.nextRequestAt - now > 3000 || this.requests >= 900) throw new AcquisitionError('budget', 429)
    // Durable monthly and per-minute accounting survives restarts. The in-memory counter is a local backstop.
    if (this.budget) {
      try { await this.budget.reserve('prediction') } catch { throw new AcquisitionError('budget', 429) }
    }
    const turn = Math.max(this.now(), this.nextRequestAt)
    this.nextRequestAt = turn + 1000
    this.requests++
    if (turn > this.now()) {
      const { setTimeout } = await import('node:timers/promises')
      await setTimeout(Math.max(0, turn - this.now()), undefined, { signal })
    }
    const url = new URL('https://prediction.com/api/v2/' + path)
    url.search = new URLSearchParams(params).toString()
    const response = await this.fetcher(url, { headers: { 'X-API-Key': this.key }, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(7500)]) })
    if (!response.ok || !response.body) {
      if (response.status === 429) {
        const retry = Number(response.headers.get('retry-after'))
        this.cooldownUntil = this.now() + (Number.isFinite(retry) && retry > 0 ? Math.min(retry, 3600) : 30) * 1000
        throw new AcquisitionError('budget', 429)
      }
      throw new AcquisitionError(response.status === 401 ? 'credentials' : response.status === 403 ? 'entitlement' : 'upstream', response.status)
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 512_000) throw new AcquisitionError('upstream')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  }

  async discover(venue: AggregatedVenue, scope: DiscoveryScope, signal: AbortSignal) {
    const options = z.object({ status: z.enum(['active', 'closed', 'all']).default('active'), q: z.string().max(100).optional(),
      category: z.string().max(100).optional(), cursor: z.string().max(1024).optional() }).parse(scope)
    const price = z.object({ yes_bid: cents.nullish(), yes_ask: cents.nullish(), no_bid: cents.nullish(), no_ask: cents.nullish(),
      last_price: cents.nullish() }).partial().nullish()
    const result = z.object({ as_of: date.optional(), markets: z.array(z.object({ market_id: z.string().min(1).max(128), platform: z.literal(venue),
      title: z.string(), event_title: z.string().nullish(), category: z.string().nullish(), status: z.enum(['active', 'closed']),
      expiration_date: listingDate.nullish(), price,
    })).max(25), next_cursor: z.string().max(1024).nullish() }).parse(await this.get(venue, 'markets', {
      platform: venue, status: options.status, limit: '25', ...(options.q ? { q: options.q } : {}),
      ...(options.category ? { category: options.category } : {}), ...(options.cursor ? { cursor: options.cursor } : {}),
    }, signal))
    return { markets: result.markets.map((row) => {
      // Prediction.com lists Polymarket rows by Gamma market ID. The condition ID is resolved natively before registration.
      const condition = venue === 'polymarket' && requestId.polymarket.safeParse(row.market_id).success
      const nativeMarket = venue === 'kalshi' ? row.market_id : condition ? row.market_id.toLowerCase() : null
      return { nativeMarket, ...(venue === 'polymarket' && !condition ? { gammaMarketId: row.market_id, identity: 'requires_native_condition_lookup' } : {}),
        title: row.title, eventTitle: row.event_title ?? null, category: row.category ?? null, lifecycle: row.status === 'active' ? 'open' : 'closed',
        expectedExpirationAt: row.expiration_date ? new Date(row.expiration_date).toISOString() : null,
        listingQuote: row.price && row.price.yes_bid != null && row.price.yes_ask != null ? { yesBid: centPrice(row.price.yes_bid),
          yesAsk: centPrice(row.price.yes_ask), asOf: result.as_of ?? null, methodology: 'catalog_listing_indicative' } : null }
    }), nextCursor: result.next_cursor ?? null }
  }

  async kalshiMarket(id: string, signal: AbortSignal) {
    const ticker = requestId.kalshi.parse(id)
    const envelope = z.object({ market: z.object({ ticker: z.literal(ticker), event_ticker: requestId.kalshi,
      title: z.string().min(1).max(1000), status: z.string(), open_time: date.nullish(), close_time: date.nullish(),
      expected_expiration_time: date.nullish(), rules_primary: z.string().nullish(), last_price_dollars: dollars.nullish(),
    }), _meta: z.object({ cache: z.string().optional() }).optional() })
      .parse(await this.get('kalshi', 'kalshi/markets/' + ticker, {}, signal))
    const row = envelope.market
    return { nativeMarket: ticker, nativeEvent: row.event_ticker, title: row.title,
      lifecycle: ['active', 'open'].includes(row.status) && envelope._meta?.cache !== 'stale' ? 'open' as const
        : ['closed', 'settled', 'finalized'].includes(row.status) ? 'closed' as const : 'unknown' as const,
      opensAt: row.open_time ?? null, closesAt: row.close_time ?? null, expectedResolutionAt: row.expected_expiration_time ?? null,
      rules: row.rules_primary ?? null, retrievedAt: new Date(this.now()) }
  }

  async books(venue: AggregatedVenue, market: string, signal: AbortSignal): Promise<TimedBook[]> {
    const id = requestId[venue].parse(market)
    const envelope = z.object({ market_id: z.literal(id), platform: z.literal(venue), timestamp: date,
      yes: z.unknown().optional(), no: z.unknown().optional() }).parse(await this.get(venue, 'orderbook',
      { platform: venue, market_id: id }, signal))
    const retrievedAt = new Date(this.now())
    const observedAt = new Date(envelope.timestamp)
    if (observedAt > retrievedAt || retrievedAt.getTime() - observedAt.getTime() > 120_000) return []
    const parsed = { yes: levels.safeParse(envelope.yes ?? { bids: [], asks: [] }).data, no: levels.safeParse(envelope.no ?? { bids: [], asks: [] }).data }
    const topBid = (side: 'yes' | 'no') => [...(parsed[side]?.bids ?? [])].filter((row) => row.size > 0).sort((a, b) => b.price - a.price)[0]
    return (['yes', 'no'] as const).flatMap((leg) => {
      if (!parsed[leg]) return []
      const bid = topBid(leg)
      const direct = [...parsed[leg]!.asks].filter((row) => row.size > 0).sort((a, b) => a.price - b.price)[0]
      // Kalshi books are bid ladders on both sides. The ask for one side is the complement of the other side's best bid.
      const opposite = topBid(leg === 'yes' ? 'no' : 'yes')
      const ask = direct ?? (venue === 'kalshi' && opposite ? { price: new Decimal(100).minus(opposite.price).toNumber(), size: opposite.size } : undefined)
      return bid && ask && bid.price <= ask.price ? [{ side: leg, bid: centPrice(bid.price), ask: centPrice(ask.price),
        bidQuantity: String(bid.size), askQuantity: String(ask.size), observedAt, retrievedAt,
        askBasis: direct ? 'direct_ask' as const : 'complement_of_opposite_bid' as const }] : []
    })
  }

  async history(venue: AggregatedVenue, market: string, outcome: { side: 'yes' | 'no'; nativeInstrument: string },
    from: number, through: number, signal: AbortSignal): Promise<MarketPoint[]> {
    const id = requestId[venue].parse(market)
    if (through <= from || through > this.now() || through - from > 7 * 86_400_000) throw new RangeError('prediction_history_scope')
    const eligible = (at: number) => Number.isFinite(at) && at >= from && at <= through
    if (venue === 'polymarket') {
      const native = token.parse(outcome.nativeInstrument)
      const result = z.object({ token_id: z.literal(native), interval_seconds: z.literal(3600),
        candlesticks: z.array(z.object({ t: z.number().int().positive(), c: z.number().min(0).max(1) })).max(170) })
        .parse(await this.get(venue, 'polymarket/candlesticks/token/' + native, {
          interval: '60', start_ts: String(Math.floor(from / 1000) - 3600), end_ts: String(Math.floor(through / 1000)),
        }, signal))
      return result.candlesticks.flatMap((row) => {
        const close = (row.t + 3600) * 1000
        return eligible(close) ? [{ at: new Date(close).toISOString(), price: String(row.c), methodology: 'historical_sample' }] : []
      })
    }
    const selectedSide = side.parse(outcome.side)
    const result = z.object({ market_id: z.literal(id), platform: z.literal(venue), interval: z.literal('1h'),
      candles: z.array(z.object({ timestamp: date, close: cents.nullable() })).max(170) })
      .parse(await this.get(venue, 'prices/history', { platform: venue, market_id: id, interval: '1h',
        from: new Date(from - 3600_000).toISOString(), to: new Date(through).toISOString() }, signal))
    return result.candles.flatMap((row) => {
      const close = Date.parse(row.timestamp) + 3600_000
      return row.close !== null && eligible(close) ? [{ at: new Date(close).toISOString(),
        price: centPrice(selectedSide === 'yes' ? row.close : 100 - row.close), methodology: 'historical_close' }] : []
    })
  }

  async trades(venue: AggregatedVenue, market: string, from: string, through: string, cursor: string | undefined, signal: AbortSignal) {
    const id = requestId[venue].parse(market)
    const start = Date.parse(date.parse(from))
    const end = Date.parse(date.parse(through))
    if (end <= start || end > this.now() || end - start > 7 * 86_400_000) throw new RangeError('prediction_trade_scope')
    const page = z.object({ trades: z.array(z.object({ platform: z.literal(venue), market_id: z.literal(id),
      trade_id: z.string().min(1).max(128), token_id: token.nullish(), side: z.string().nullish(),
      price: z.number().min(0).max(1), shares: z.number().positive(), executed_at: date,
    })).max(100), pagination: z.object({ pagination_key: z.string().max(2048).nullable(), has_more: z.boolean() }) })
      .parse(await this.get(venue, 'trades', { platform: venue, market_id: id, start_time: String(Math.floor(start / 1000)),
        end_time: String(Math.floor(end / 1000)), limit: '100', ...(cursor ? { pagination_key: z.string().max(2048).parse(cursor) } : {}),
      }, signal))
    return { trades: page.trades.filter((row) => Date.parse(row.executed_at) >= start && Date.parse(row.executed_at) <= end)
      .map((row) => ({ nativeTrade: row.trade_id, nativeMarket: id, nativeInstrument: row.token_id ?? null,
        side: row.side ?? null, price: String(row.price), quantity: String(row.shares),
        observedAt: new Date(row.executed_at).toISOString() })),
      source: this.source, retrievedAt: new Date(this.now()).toISOString(),
      coverage: 'reported_trades_only' as const, nextCursor: page.pagination.has_more ? page.pagination.pagination_key : null }
  }

  async matches(query: string, signal: AbortSignal) {
    if (!this.enabled('polymarket') || !this.enabled('kalshi')) throw new AcquisitionError('disabled')
    const q = z.string().trim().min(2).max(100).parse(query)
    const response = z.object({ success: z.literal(true), events: z.array(z.unknown()).max(250) })
      .parse(await this.get('kalshi', 'matching-markets', { q }, signal))
    return { candidates: response.events, authority: 'algorithmic_unreviewed' as const }
  }

  async walletEvidence(address: string, kind: 'positions' | 'activity', offset: number, signal: AbortSignal) {
    if (!this.walletAuthorized) throw new AcquisitionError('disabled')
    const user = wallet.parse(address)
    const cursor = z.number().int().min(0).max(10_000).parse(offset)
    const params = { limit: '50', offset: String(cursor) }
    const response = z.object({ wallet: wallet.optional(), user: wallet.optional(), has_more: z.boolean(),
      positions: z.array(z.unknown()).max(50).optional(), activity: z.array(z.unknown()).max(50).optional() })
      .parse(await this.get('polymarket', kind === 'positions' ? 'wallet/' + user + '/positions' : 'polymarket/activity',
        kind === 'positions' ? params : { ...params, user }, signal))
    if ((response.wallet ?? response.user) !== user || !response[kind]) throw new AcquisitionError('upstream')
    return { wallet: user, records: response[kind], nextOffset: response.has_more ? cursor + 50 : null, reconciliation: 'unverified' as const }
  }
}
