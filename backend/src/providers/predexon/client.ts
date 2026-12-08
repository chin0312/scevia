import { setTimeout as wait } from 'node:timers/promises'
import { Decimal } from 'decimal.js'
import { z } from 'zod'

export type PredexonVenue = 'polymarket' | 'kalshi'
export type PredexonMarket = {
  venue: PredexonVenue
  nativeMarket: string
  nativeEvent: string | null
  title: string
  eventTitle: string | null
  lifecycle: 'open' | 'closed' | 'resolved' | 'unknown'
  settlementAsset: 'USD' | null
  tradingOpensAt: string | null
  tradingClosesAt: string | null
  expectedResolutionAt: string | null
  rules: string | null
  outcomes: Array<{ nativeInstrument: string; name: string; side: 'yes' | 'no' | 'unknown' }>
  category: string | null
  tags: string[]
  reportedVolume: string | null
  reportedLiquidity: string | null
  retrievedAt: string
}

export type PredexonObservation = {
  nativeInstrument: string
  price: string
  observedAt: string
  retrievedAt: string
  method: 'book_midpoint' | 'historical_close' | 'historical_sample'
  liquidity?: { bestBid: string; bestAsk: string; bidQuantity: string; askQuantity: string; absoluteSpread: string; relativeSpread: string | null }
}

export class PredexonError extends Error {
  constructor(readonly code: 'disabled' | 'unavailable' | 'not_found' | 'identity_conflict' | 'invalid_request' | 'rate_limited' | 'authentication' | 'entitlement') {
    super('predexon_' + code)
  }
}

const condition = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((value) => value.toLowerCase())
const hash = condition
const token = z.string().regex(/^[1-9][0-9]{0,77}$/)
const ticker = z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,127}$/)
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((value) => value.toLowerCase())
const nullableTime = z.iso.datetime({ offset: true }).nullish()
const timestamp = z.number().int().min(1).max(4_102_444_800_000)
const label = z.string().min(1).max(2000)
const optionalLabel = label.nullish()
const decimal = z.union([z.number(), z.string().regex(/^-?\d{1,24}(?:\.\d{1,18})?$/)]).transform((v) => new Decimal(v))
const ratio = decimal.refine((value) => value.gte(0) && value.lte(1))
const size = decimal.refine((value) => value.gte(0))
const cents = decimal.refine((value) => value.gte(0) && value.lte(100)).transform((value) => value.div(100))
const pageToken = z.string().min(1).max(2048)
const pagination = z.object({ pagination_key: pageToken.nullish(), has_more: z.boolean().optional() })
const scopeSchema = z.object({ search: z.string().trim().min(1).max(120).optional(), status: z.enum(['open', 'closed']).optional(), cursor: pageToken.optional(), event: label.optional(), tag: label.optional() })
const hint = z.object({ label, token_id: token.nullish() })
const polymarketMarket = z.object({ condition_id: condition, title: label, event_id: optionalLabel, event_title: optionalLabel,
  status: label, close_time: nullableTime, end_time: nullableTime, outcomes: z.array(hint).max(50),
  tags: z.array(label).max(30).default([]), total_volume_usd: size.nullish(), liquidity_usd: size.nullish() })
const kalshiMarket = z.object({ ticker, event_ticker: ticker, title: label, status: label,
  open_time: nullableTime, close_time: nullableTime, expected_expiration_time: nullableTime,
  rules_primary: optionalLabel, outcomes: z.array(z.object({ label })).max(10), event: z.object({ title: optionalLabel }).nullish(),
  dollar_volume: size.nullish() })
const marketPage = z.object({ markets: z.array(z.unknown()).max(50), pagination: pagination.optional() })
type MarketScope = z.input<typeof scopeSchema>
type TimeScope = { from: string; through: string; cursor?: string }

function side(name: string): 'yes' | 'no' | 'unknown' {
  const canonical = name.toLowerCase()
  return canonical === 'yes' || canonical === 'no' ? canonical : 'unknown' as const
}

function lifecycle(status: string, closesAt: string | null | undefined, clock: string) {
  const state = status.toLowerCase()
  if (state === 'resolved' || state === 'settled' || state === 'finalized') return 'resolved'
  if (state === 'closed' || state === 'determined' || (closesAt && Date.parse(closesAt) <= Date.parse(clock))) return 'closed'
  if (state === 'open' || state === 'active') return 'open'
  return 'unknown'
}

function marketRow(venue: PredexonVenue, value: unknown, retrievedAt: string): PredexonMarket | null {
  if (venue === 'polymarket') {
    const row = polymarketMarket.safeParse(value).data
    if (!row) return null
    // Aggregator token IDs are CLOB identities. Collateral and current-generation position IDs need independent venue evidence.
    const outcomes = row.outcomes.flatMap((leg) => !leg.token_id ? [] : [{ nativeInstrument: leg.token_id, name: leg.label, side: side(leg.label) }])
    if (outcomes.length < 2 || outcomes.length !== row.outcomes.length || new Set(outcomes.map((leg) => leg.nativeInstrument)).size !== outcomes.length) return null
    return { venue, nativeMarket: row.condition_id, nativeEvent: row.event_id ?? null, title: row.title,
      eventTitle: row.event_title ?? null, lifecycle: lifecycle(row.status, row.close_time, retrievedAt), settlementAsset: null,
      tradingOpensAt: null, tradingClosesAt: row.close_time ?? null, expectedResolutionAt: row.end_time ?? null,
      rules: null, outcomes, tags: row.tags, category: null, retrievedAt, reportedVolume: row.total_volume_usd?.toFixed() ?? null,
      reportedLiquidity: row.liquidity_usd?.toFixed() ?? null }
  }
  const row = kalshiMarket.safeParse(value).data
  if (!row) return null
  const outcomes = row.outcomes.flatMap((leg) => {
    const outcome = side(leg.label)
    return outcome === 'unknown' ? [] : [{ nativeInstrument: row.ticker + ':' + outcome, name: leg.label, side: outcome }]
  })
  if (outcomes.length !== 2 || new Set(outcomes.map((leg) => leg.side)).size !== 2) return null
  return { venue, nativeMarket: row.ticker, nativeEvent: row.event_ticker, title: row.title,
    eventTitle: row.event?.title ?? null, lifecycle: lifecycle(row.status, row.close_time, retrievedAt), settlementAsset: 'USD',
    tradingOpensAt: row.open_time ?? null, tradingClosesAt: row.close_time ?? null, expectedResolutionAt: row.expected_expiration_time ?? null,
    rules: row.rules_primary ?? null, outcomes, tags: [], category: null, retrievedAt, reportedVolume: row.dollar_volume?.toFixed() ?? null, reportedLiquidity: null }
}

function next(value?: z.output<typeof pagination>) {
  return value?.has_more === false ? null : value?.pagination_key ?? null
}

function clockWindow(scope: TimeScope, maxDays = 31) {
  const from = Date.parse(z.iso.datetime({ offset: true }).parse(scope.from))
  const through = Date.parse(z.iso.datetime({ offset: true }).parse(scope.through))
  if (from >= through || through > Date.now() || through - from > maxDays * 86_400_000) throw new PredexonError('invalid_request')
  return { from, through, cursor: scope.cursor && pageToken.parse(scope.cursor) }
}

const pmLevel = z.object({ price: ratio, size })
const kalshiLevel = z.object({ price: cents, size })
const pmBooks = z.object({ snapshots: z.array(z.object({ market: condition, assetId: token, timestamp,
  bids: z.array(pmLevel).max(300), asks: z.array(pmLevel).max(300) })).max(12), pagination: pagination.optional() })
const kalshiBooks = z.object({ snapshots: z.array(z.object({ ticker, timestamp, yes_bids: z.array(kalshiLevel).max(300),
  yes_asks: z.array(kalshiLevel).max(300) })).max(12), pagination: pagination.optional() })
const pmCandles = z.object({ token_id: token, condition_id: condition.nullish(), interval_seconds: z.literal(3600),
  candlesticks: z.array(z.object({ end_period_ts: timestamp, trades_count: z.number().int().nonnegative(),
    price: z.object({ close_dollars: ratio }) })).max(800) })
const kalshiTrades = z.object({ trades: z.array(z.object({ ticker, trade_id: label, created_time: timestamp,
  yes_price: ratio, no_price: ratio, count: z.number().int().positive() })).max(100), pagination: pagination.optional() })

function midpoint(bid: { price: Decimal; size: Decimal } | undefined, ask: { price: Decimal; size: Decimal } | undefined) {
  if (!bid?.size.gt(0) || !ask?.size.gt(0) || bid.price.gt(ask.price)) return null
  const price = bid.price.plus(ask.price).div(2)
  const spread = ask.price.minus(bid.price)
  return { price: price.toFixed(), liquidity: { bestBid: bid.price.toFixed(), bestAsk: ask.price.toFixed(), bidQuantity: bid.size.toFixed(),
    askQuantity: ask.size.toFixed(), absoluteSpread: spread.toFixed(), relativeSpread: price.isZero() ? null : spread.div(price).toFixed(12) } }
}

/** Read-only acquisition. Credentials grant no venue permissions by themselves. */
export class PredexonClient {
  private nextStart = 0
  private pauseUntil = 0
  private readonly cache = new Map<string, { value: unknown; retrievedAt: string; expires: number }>()
  private readonly pending = new Map<string, Promise<{ value: unknown; retrievedAt: string }>>()

  constructor(private readonly options: { apiKey: string; permitted: ReadonlySet<PredexonVenue>; walletPermitted?: boolean; fetcher?: typeof fetch; intervalMs?: number;
    budget?: { reserve(provider: string, units?: number): Promise<void> } }) {}

  enabled(venue: PredexonVenue) { return this.options.permitted.has(venue) && Boolean(this.options.apiKey) }

  private async get(venue: PredexonVenue, path: string, params: Record<string, string | number | undefined>, signal: AbortSignal, ttl = 0) {
    if (!this.enabled(venue)) throw new PredexonError('disabled')
    signal.throwIfAborted()
    const url = new URL('/v2/' + venue + '/' + path, 'https://api.predexon.com')
    for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, String(value))
    const key = url.href
    const known = ttl ? this.cache.get(key) : undefined
    if (known && known.expires > Date.now()) return known
    const pending = ttl ? this.pending.get(key) : undefined
    if (pending) return pending
    const task = this.request(url, signal)
    if (ttl) this.pending.set(key, task)
    try {
      const result = await task
      if (ttl) {
        if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!)
        this.cache.set(key, { ...result, expires: Date.now() + ttl })
      }
      return result
    } finally {
      if (ttl && this.pending.get(key) === task) this.pending.delete(key)
    }
  }

  private async request(url: URL, signal: AbortSignal) {
    if (Math.max(Date.now(), this.nextStart, this.pauseUntil) - Date.now() > 6000) throw new PredexonError('rate_limited')
    if (this.options.budget) {
      try { await this.options.budget.reserve('predexon') } catch { throw new PredexonError('rate_limited') }
    }
    const start = Math.max(Date.now(), this.nextStart, this.pauseUntil)
    this.nextStart = start + (this.options.intervalMs ?? 1050)
    await wait(Math.max(0, start - Date.now()), undefined, { signal })
    if (Date.now() < this.pauseUntil) throw new PredexonError('rate_limited')
    const response = await (this.options.fetcher ?? fetch)(url, { headers: { 'x-api-key': this.options.apiKey, accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]), redirect: 'error' })
    if (response.status === 429) {
      const retry = response.headers.get('retry-after')
      const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry && Number.isFinite(Date.parse(retry))
        ? Date.parse(retry) - Date.now() : 2000
      this.pauseUntil = Date.now() + Math.max(1000, Math.min(60_000, delay))
      throw new PredexonError('rate_limited')
    }
    if (response.status === 401) throw new PredexonError('authentication')
    if (response.status === 402 || response.status === 403) throw new PredexonError('entitlement')
    if (response.status === 404) throw new PredexonError('not_found')
    if (!response.ok || !response.body) throw new PredexonError('unavailable')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 2_000_000) throw new PredexonError('unavailable')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return { value, retrievedAt: new Date().toISOString() }
  }

  private marketPath(venue: PredexonVenue) {
    return venue === 'polymarket' ? 'markets/keyset' : 'markets'
  }

  async discover(venue: PredexonVenue, scope: MarketScope, signal: AbortSignal) {
    const query = scopeSchema.parse(scope)
    const result = await this.get(venue, this.marketPath(venue), { limit: 30, search: query.search, status: query.status, pagination_key: query.cursor,
      ...(query.event ? { [venue === 'kalshi' ? 'event_ticker' : 'event_slug']: venue === 'kalshi' ? ticker.parse(query.event) : query.event } : {}),
      ...(query.tag && venue === 'polymarket' ? { tags: query.tag } : {}) }, signal, 30_000)
    const page = marketPage.parse(result.value)
    const items = page.markets.flatMap((value) => {
      const row = marketRow(venue, value, result.retrievedAt)
      return row ? [row] : []
    })
    return { items, excluded: page.markets.length - items.length, nextCursor: next(page.pagination), retrievedAt: result.retrievedAt }
  }

  async events(scope: { status?: 'open' | 'closed'; search?: string; category?: string; cursor?: string }, signal: AbortSignal) {
    const query = z.object({ status: z.enum(['open', 'closed']).optional(), search: label.optional(), category: label.optional(),
      cursor: pageToken.optional() }).parse(scope)
    const result = await this.get('polymarket', 'events/keyset', { limit: 20, status: query.status, search: query.search, category: query.category,
      pagination_key: query.cursor, include_markets: 'false' }, signal, 30_000)
    const page = z.object({ events: z.array(z.object({ id: label, slug: label, title: label, status: label,
      category: optionalLabel, tags: z.array(label).max(30).default([]), end_date: nullableTime, closed_time: nullableTime })).max(20),
    pagination: pagination.optional() }).parse(result.value)
    return { retrievedAt: result.retrievedAt, nextCursor: next(page.pagination), items: page.events.map((event) => ({
      nativeEvent: event.id, slug: event.slug, title: event.title, category: event.category ?? null, tags: event.tags,
      lifecycle: lifecycle(event.status, event.closed_time, result.retrievedAt), expectedResolutionAt: event.end_date ?? null,
    })) }
  }

  async indicativeReference(market: PredexonMarket, nativeInstrument: string, signal: AbortSignal, at?: string) {
    if (market.venue !== 'polymarket' || !market.outcomes.some((leg) => leg.nativeInstrument === nativeInstrument)) {
      throw new PredexonError('identity_conflict')
    }
    if (!at && market.lifecycle !== 'open') return null
    const cutoff = at ? Date.parse(z.iso.datetime({ offset: true }).parse(at)) : Date.now()
    if (cutoff > Date.now()) throw new PredexonError('invalid_request')
    const result = await this.get('polymarket', 'market-price/' + token.parse(nativeInstrument),
      { at_time: at ? Math.floor(cutoff / 1000) : undefined }, signal, 10_000)
    const point = z.object({ price: ratio, at_time: timestamp }).parse(result.value)
    const effectiveAt = point.at_time * 1000
    if (effectiveAt > cutoff || effectiveAt > Date.parse(result.retrievedAt) || !at && cutoff - effectiveAt > 120_000) return null
    return { nativeInstrument, price: point.price.toFixed(), observedAt: new Date(effectiveAt).toISOString(),
      retrievedAt: result.retrievedAt, method: 'provider_weighted_trades_or_last' as const }
  }

  async lookup(venue: PredexonVenue, nativeId: string, signal: AbortSignal) {
    const id = venue === 'polymarket' ? condition.parse(nativeId) : ticker.parse(nativeId)
    const result = await this.get(venue, this.marketPath(venue),
      { limit: 3, [venue === 'polymarket' ? 'condition_id' : 'ticker']: id }, signal, 30_000)
    const page = marketPage.parse(result.value)
    const matches = page.markets.map((item) => marketRow(venue, item, result.retrievedAt)).filter((row) => row?.nativeMarket === id)
    if (page.markets.length !== matches.length || matches.length > 1 || next(page.pagination)) throw new PredexonError('identity_conflict')
    if (!matches.length) throw new PredexonError('not_found')
    return matches[0]!
  }

  async current(market: PredexonMarket, signal: AbortSignal): Promise<PredexonObservation[]> {
    if (market.lifecycle !== 'open' || (market.tradingClosesAt && Date.parse(market.tradingClosesAt) <= Date.now())) return []
    const cutoff = Math.floor(Date.now() / 5000) * 5000
    const range = { from: new Date(cutoff - 115_000).toISOString(), through: new Date(cutoff).toISOString() }
    if (market.venue === 'kalshi') {
      const page = await this.orderbooks(market, market.nativeMarket + ':yes', range, signal)
      const yes = page.points.at(-1)
      if (!yes?.liquidity) return []
      const { bestBid, bestAsk, bidQuantity, askQuantity } = yes.liquidity
      const opposite = midpoint({ price: new Decimal(1).minus(bestAsk), size: new Decimal(askQuantity) },
        { price: new Decimal(1).minus(bestBid), size: new Decimal(bidQuantity) })
      return opposite ? [yes, { ...yes, ...opposite, nativeInstrument: market.nativeMarket + ':no' }] : [yes]
    }
    const settled = await Promise.allSettled(market.outcomes.slice(0, 4).map(async (leg) =>
      (await this.orderbooks(market, leg.nativeInstrument, range, signal)).points.at(-1)))
    const usable = settled.flatMap((item) => item.status === 'fulfilled' && item.value ? [item.value] : [])
    const failure = settled.find((item) => item.status === 'rejected')
    if (!usable.length && failure?.status === 'rejected') throw failure.reason
    return usable
  }

  async orderbooks(market: PredexonMarket, nativeInstrument: string, scope: TimeScope, signal: AbortSignal) {
    if (!market.outcomes.some((leg) => leg.nativeInstrument === nativeInstrument)) throw new PredexonError('identity_conflict')
    const { from, through, cursor } = clockWindow(scope, 1)
    const common = { limit: 10, start_time: from, end_time: through, pagination_key: cursor }
    const kalshi = market.venue === 'kalshi'
    const result = await this.get(market.venue, kalshi ? 'orderbooks-subcent' : 'orderbooks',
      kalshi ? { ...common, ticker: ticker.parse(market.nativeMarket) } : { ...common, token_id: token.parse(nativeInstrument) }, signal, 10_000)
    const parsed = kalshi ? kalshiBooks.parse(result.value) : pmBooks.parse(result.value)
    const points = parsed.snapshots.flatMap((row) => {
      if ('ticker' in row ? row.ticker !== market.nativeMarket : row.assetId !== nativeInstrument || row.market !== market.nativeMarket) throw new PredexonError('identity_conflict')
      if (row.timestamp < from || row.timestamp > through || row.timestamp > Date.parse(result.retrievedAt)) return []
      const bid = 'ticker' in row ? row.yes_bids[0] : row.bids[0]
      const ask = 'ticker' in row ? row.yes_asks[0] : row.asks[0]
      const representative = kalshi && nativeInstrument.endsWith(':no') && bid && ask
        ? midpoint({ price: new Decimal(1).minus(ask.price), size: ask.size }, { price: new Decimal(1).minus(bid.price), size: bid.size }) : midpoint(bid, ask)
      return representative ? [{ ...representative, nativeInstrument, observedAt: new Date(row.timestamp).toISOString(),
        retrievedAt: result.retrievedAt, method: 'book_midpoint' as const }] : []
    }).sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    return { points, nextCursor: next(parsed.pagination) }
  }

  async history(market: PredexonMarket, nativeInstrument: string, scope: TimeScope, signal: AbortSignal) {
    if (!market.outcomes.some((leg) => leg.nativeInstrument === nativeInstrument)) throw new PredexonError('identity_conflict')
    const { from, through, cursor } = clockWindow(scope)
    const start_time = Math.floor(from / 1000)
    const end_time = Math.floor(through / 1000)
    if (market.venue === 'polymarket') {
      if (cursor) throw new PredexonError('invalid_request')
      const result = await this.get(market.venue, 'candlesticks/token/' + token.parse(nativeInstrument), { start_time, end_time, interval: 60 }, signal, 60_000)
      const page = pmCandles.parse(result.value)
      if (page.token_id !== nativeInstrument || (page.condition_id && page.condition_id !== market.nativeMarket)) throw new PredexonError('identity_conflict')
      const points = page.candlesticks.filter((row) => row.trades_count > 0 && row.end_period_ts * 1000 >= from && row.end_period_ts * 1000 <= through)
        .map((row) => ({ nativeInstrument, price: row.price.close_dollars.toFixed(), observedAt: new Date(row.end_period_ts * 1000).toISOString(),
          retrievedAt: result.retrievedAt, method: 'historical_close' as const }))
      return { points, nextCursor: null, coverage: 'completed_hourly_observations' as const }
    }
    const result = await this.get(market.venue, 'trades', { ticker: ticker.parse(market.nativeMarket), start_time, end_time, limit: 100,
      pagination_key: cursor, order: 'desc' }, signal, 60_000)
    const page = kalshiTrades.parse(result.value)
    const points = page.trades.flatMap((row) => {
      if (row.ticker !== market.nativeMarket) throw new PredexonError('identity_conflict')
      if (row.created_time * 1000 < from || row.created_time * 1000 > through) return []
      return [{ nativeInstrument, price: (nativeInstrument.endsWith(':yes') ? row.yes_price : row.no_price).toFixed(), tradeId: row.trade_id,
        observedAt: new Date(row.created_time * 1000).toISOString(), retrievedAt: result.retrievedAt, method: 'historical_sample' as const }]
    })
    return { points, nextCursor: next(page.pagination), coverage: 'reported_trades' as const }
  }
  async walletPositions(owner: string, query: { includeClosed?: boolean; cursor?: string }, signal: AbortSignal) {
    const wallet = this.requireWallet(owner)
    const result = await this.get('polymarket', 'wallet/positions/' + wallet,
      { limit: 50, include_closed: String(query.includeClosed ?? true), pagination_key: query.cursor && pageToken.parse(query.cursor) }, signal)
    const page = z.object({ wallet_address: address, positions: z.array(z.object({
      market: z.object({ condition_id: condition, token_id: token, status: label }),
      position: z.object({ shares: size, avg_entry_price: ratio.nullish(), total_cost_usd: size.nullish(), net_fees_usd: decimal.nullish() }),
      current: z.object({ price: ratio.nullish() }),
      pnl: z.object({ unrealized_usd: decimal.nullish(), realized_usd: decimal.nullish() }).nullish(),
    })).max(50), pagination: pagination.optional() }).parse(result.value)
    if (page.wallet_address !== wallet) throw new PredexonError('identity_conflict')
    return { wallet, retrievedAt: result.retrievedAt, nextCursor: next(page.pagination), authority: 'provider_reported' as const,
      positions: page.positions.map(({ market, position, current, pnl }) => ({ conditionId: market.condition_id,
        clobToken: market.token_id, status: market.status, quantity: position.shares.toFixed(),
        averageEntry: position.avg_entry_price?.toFixed() ?? null, mark: current.price?.toFixed() ?? null,
        reportedCostUsd: position.total_cost_usd?.toFixed() ?? null, reportedNetFeesUsd: position.net_fees_usd?.toFixed() ?? null,
        reportedUnrealizedUsd: pnl?.unrealized_usd?.toFixed() ?? null, reportedRealizedUsd: pnl?.realized_usd?.toFixed() ?? null })) }
  }

  async trades(market: PredexonMarket, scope: TimeScope, signal: AbortSignal) {
    if (market.venue === 'kalshi') return this.history(market, market.nativeMarket + ':yes', scope, signal)
    return this.polymarketTrades({ condition_id: condition.parse(market.nativeMarket) }, scope, signal)
  }

  async walletTrades(owner: string, scope: TimeScope, signal: AbortSignal) {
    return this.polymarketTrades({ wallet: this.requireWallet(owner) }, scope, signal)
  }

  private async polymarketTrades(identity: { wallet: string; condition_id?: never } | { wallet?: never; condition_id: string }, scope: TimeScope, signal: AbortSignal) {
    const { from, through, cursor } = clockWindow(scope)
    const result = await this.get('polymarket', 'trades', { ...identity, limit: 100, start_time: Math.floor(from / 1000),
      end_time: Math.floor(through / 1000), order: 'desc', pagination_key: cursor }, signal)
    const page = z.object({ trades: z.array(z.object({ token_id: token, condition_id: condition, side: z.enum(['BUY', 'SELL']),
      shares_normalized: size, price: ratio, timestamp, tx_hash: hash, order_hash: hash,
      user: address, taker: address, fee_usd: decimal.nullish(), exchange_version: z.number().int().positive().optional(),
    })).max(100), pagination: pagination.optional() }).parse(result.value)
    const trades = page.trades.flatMap((row) => {
      const role = identity.wallet === row.user ? 'maker' : identity.wallet === row.taker ? 'taker' : null
      if (identity.wallet && !role || identity.condition_id && identity.condition_id !== row.condition_id) throw new PredexonError('identity_conflict')
      if (row.timestamp * 1000 < from || row.timestamp * 1000 > through) return []
      return [{ conditionId: row.condition_id, clobToken: row.token_id, makerSide: row.side, role,
        maker: row.user, taker: row.taker, quantity: row.shares_normalized.toFixed(), price: row.price.toFixed(),
        transactionHash: row.tx_hash, orderHash: row.order_hash, at: new Date(row.timestamp * 1000).toISOString(),
        reportedFeeUsd: row.fee_usd?.toFixed() ?? null, exchangeVersion: row.exchange_version ?? null,
        reconciliation: 'requires_exact_execution_and_fee_evidence' as const }]
    })
    return { trades, nextCursor: next(page.pagination), retrievedAt: result.retrievedAt }
  }

  async walletActivity(owner: string, scope: TimeScope, signal: AbortSignal) {
    const wallet = this.requireWallet(owner)
    const { from, through, cursor } = clockWindow(scope)
    const result = await this.get('polymarket', 'activity', { wallet, limit: 100, start_time: Math.floor(from / 1000),
      end_time: Math.floor(through / 1000), pagination_key: cursor }, signal)
    const page = z.object({ activities: z.array(z.object({ user: address, side: z.enum(['MERGE', 'SPLIT', 'REDEEM', 'CONVERT']),
      condition_id: condition.or(z.literal('')).nullish(), market_id: label.nullish(), neg_risk_market_id: condition.nullish(), tx_hash: hash, timestamp, shares_normalized: size,
      amount_usd: size.nullish() })).max(100), pagination: pagination.optional() }).parse(result.value)
    const activities = page.activities.flatMap((row) => {
      if (row.user !== wallet) throw new PredexonError('identity_conflict')
      if (row.timestamp * 1000 < from || row.timestamp * 1000 > through) return []
      return [{ kind: row.side, conditionId: row.side === 'CONVERT' ? null : row.condition_id || null,
        negativeRiskParent: row.side === 'CONVERT' ? row.neg_risk_market_id ?? (row.condition_id || null) : null,
        at: new Date(row.timestamp * 1000).toISOString(), transactionHash: row.tx_hash,
        quantity: row.shares_normalized.toFixed(), reportedAmountUsd: row.amount_usd?.toFixed() ?? null,
        reconciliation: 'requires_independent_financial_evidence' as const }]
    })
    return { wallet, retrievedAt: result.retrievedAt, nextCursor: next(page.pagination), activities }
  }

  private requireWallet(owner: string) {
    if (!this.options.walletPermitted || !this.options.permitted.has('polymarket')) throw new PredexonError('disabled')
    return address.parse(owner)
  }

}
