import { setTimeout as delay } from 'node:timers/promises'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { jupiterEventCategory, jupiterEventFilter, jupiterForecastId } from './market-data.js'

/**
 * General Jupiter Prediction Market Data Service.
 *
 * Jupiter lists its own Forecast rounds (`bisonfi`) and markets that it intermediates on upstream venues
 * (`polymarket`, legacy `kalshi`). A Jupiter position is an onchain position account held through the
 * Jupiter Prediction program and settled from Jupiter's vault, so it is a distinct Solana instrument.
 * The upstream venue identity is retained as a relationship and is never used to create a duplicate
 * native Polymarket or Kalshi market.
 */
export const jupiterPredictionProgram = '3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp'
export const solanaJupUsdMint = 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD'
export const jupiterUpstreamProvider = z.enum(['polymarket', 'kalshi', 'bisonfi'])
export type JupiterUpstreamProvider = z.infer<typeof jupiterUpstreamProvider>
/** Exact Jupiter market identifier for intermediated markets. Forecast rounds keep their `BISON-` event identity. */
export const jupiterMarketId = z.string().regex(/^(?!BISON-)[A-Z0-9][A-Za-z0-9_.-]{0,127}$/)
const solanaKey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
const optionalKey = z.preprocess((value) => value === '' ? null : value, z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/).nullish())
const unix = z.number().int().positive().max(4_102_444_800)
const microUsd = z.union([z.number().int().min(0).max(1_000_000), z.string().regex(/^\d{1,7}$/).transform(Number)])
  .refine((value) => value <= 1_000_000)
const microAmount = z.union([z.string().regex(/^-?\d{1,24}$/), z.number().int().safe().transform(String)])
const decimalText = z.union([z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/), z.number().finite().nonnegative().transform((value) => new Decimal(value).toFixed())])

const pricing = z.object({ buyYesPriceUsd: microUsd.nullish(), sellYesPriceUsd: microUsd.nullish(),
  buyNoPriceUsd: microUsd.nullish(), sellNoPriceUsd: microUsd.nullish(), volume: z.number().nonnegative().nullish() })
const rawMarket = z.object({
  marketId: z.string().min(1).max(128), eventId: z.string().min(1).max(128).optional(),
  provider: jupiterUpstreamProvider, title: z.string().min(1).max(500), status: z.string().max(40),
  result: z.string().max(40).nullish(), marketResultPubkey: z.string().max(64).nullish(),
  openTime: unix.nullish(), closeTime: unix.nullish(), resolveAt: z.union([unix, z.string().max(40)]).nullish(),
  rulesPrimary: z.string().max(8000).nullish(), outcomes: z.array(z.string().max(120)).max(10).nullish(),
  clobTokenIds: z.array(z.string().regex(/^[1-9][0-9]{0,77}$/)).max(10).nullish(),
  conditionId: z.string().regex(/^0x[0-9a-fA-F]{64}$/).nullish(), pricing: pricing.nullish(),
})
const rawEvent = z.object({
  eventId: z.string().min(1).max(128), isActive: z.boolean().optional(), category: z.string().max(80).nullish(),
  subcategory: z.string().max(80).nullish(), tags: z.array(z.string().max(80)).max(40).nullish(),
  metadata: z.object({ title: z.string().min(1).max(500), series: z.string().max(120).nullish(), slug: z.string().max(300).nullish() }),
  markets: z.array(z.unknown()).max(200).nullish(),
})

export type JupiterQuote = { side: 'yes' | 'no'; bid: string | null; ask: string | null }
export type JupiterMarket = ReturnType<typeof normalizeJupiterMarket>

const usd = (value: number | null | undefined) => value == null ? null : new Decimal(value).div(1_000_000).toFixed()

/** The upstream identity is exact only when Jupiter supplies an unambiguous binary mapping. */
function upstreamIdentity(row: z.infer<typeof rawMarket>) {
  if (row.provider === 'kalshi') {
    return { venue: 'kalshi' as const, nativeMarket: row.marketId, nativeOutcomes: { yes: row.marketId + ':yes', no: row.marketId + ':no' },
      identity: /^[A-Z0-9][A-Z0-9_.-]{0,127}$/.test(row.marketId) ? 'exact_ticker' as const : 'unverified' as const }
  }
  if (row.provider === 'polymarket') {
    const binary = row.outcomes?.length === 2 && row.outcomes[0]?.toLowerCase() === 'yes' && row.outcomes[1]?.toLowerCase() === 'no'
    const exact = binary && row.clobTokenIds?.length === 2 && Boolean(row.conditionId) && /^POLY-\d{1,12}$/.test(row.marketId)
    return { venue: 'polymarket' as const, nativeMarket: row.conditionId?.toLowerCase() ?? null,
      gammaMarket: /^POLY-\d{1,12}$/.test(row.marketId) ? row.marketId.slice(5) : null,
      nativeOutcomes: exact ? { yes: row.clobTokenIds![0]!, no: row.clobTokenIds![1]! } : null,
      identity: exact ? 'exact_condition_and_clob_tokens' as const : row.conditionId ? 'condition_only' as const : 'unverified' as const }
  }
  return { venue: 'bisonfi' as const, nativeMarket: row.marketId, nativeOutcomes: null, identity: 'jupiter_native' as const }
}

/** The official Jupiter Prediction event page (`jup.ag/prediction/<eventId>`). */
export const jupiterEventUrl = (eventId: string) => 'https://jup.ag/prediction/' + encodeURIComponent(eventId)

export function normalizeJupiterMarket(input: unknown, retrievedAt: Date, event?: { eventId: string; title: string; category: string | null; tags: string[] }) {
  const row = rawMarket.parse(input)
  const eventId = event?.eventId ?? row.eventId
  if (!eventId) throw new Error('jupiter_market_event_missing')
  if (row.provider === 'bisonfi' || jupiterForecastId.test(eventId)) throw new Error('jupiter_forecast_family')
  jupiterMarketId.parse(row.marketId)
  const openTime = row.openTime ? new Date(row.openTime * 1000) : null
  const closeTime = row.closeTime ? new Date(row.closeTime * 1000) : null
  // `resolveAt` is seconds or an ISO instant; anything else is no schedule.
  const resolveAt = typeof row.resolveAt === 'number' ? new Date(row.resolveAt * 1000)
    : typeof row.resolveAt === 'string' && Number.isFinite(Date.parse(row.resolveAt)) ? new Date(row.resolveAt) : null
  const settled = row.result != null && row.result !== '' || Boolean(row.marketResultPubkey)
  const closed = settled || row.status !== 'open' || Boolean(closeTime && closeTime <= retrievedAt)
  const lifecycle = settled ? 'resolved' as const : closed ? 'closed' as const
    : openTime && openTime > retrievedAt ? 'unknown' as const : 'open' as const
  const quote = (bid: number | null | undefined, ask: number | null | undefined) => {
    const b = usd(bid)
    const a = usd(ask)
    return b !== null && a !== null && new Decimal(b).gt(a) ? { bid: null, ask: null } : { bid: b, ask: a }
  }
  const quotes: JupiterQuote[] = lifecycle !== 'open' ? [] : [
    { side: 'yes', ...quote(row.pricing?.sellYesPriceUsd, row.pricing?.buyYesPriceUsd) },
    { side: 'no', ...quote(row.pricing?.sellNoPriceUsd, row.pricing?.buyNoPriceUsd) },
  ]
  const winner = settled && row.result && ['yes', 'no'].includes(row.result.toLowerCase()) ? row.result.toLowerCase() as 'yes' | 'no' : null
  return {
    marketId: row.marketId, eventId, eventTitle: event?.title ?? null, category: event?.category ?? null, tags: event?.tags ?? [],
    title: row.title, upstreamProvider: row.provider, status: row.status, lifecycle, openTime, closeTime, resolveAt, retrievedAt,
    rules: row.rulesPrimary ?? null, result: winner, resultAccount: row.marketResultPubkey ?? null,
    upstream: upstreamIdentity(row), quotes, volume: row.pricing?.volume ?? null,
    outcomes: (['yes', 'no'] as const).map((side) => ({ id: row.marketId + ':' + side, side, name: side === 'yes' ? 'YES' : 'NO' })),
    // Jupiter quotes in micro USD, funds orders with JupUSD or USDC and settles intermediated markets through
    // its JupUSD vault. Settlement is verified per fill from finalized transactions.
    settlementAsset: 'JUPUSD' as const, settlementMint: solanaJupUsdMint, quoteUnit: 'micro_usd' as const,
  }
}

const bookLevel = z.tuple([z.string().regex(/^(?:0|1)(?:\.\d{1,12})?$/).refine((value) => Number(value) <= 1), z.number().finite().nonnegative()])
export const jupiterBook = z.object({ yes_dollars: z.array(bookLevel).max(2000), no_dollars: z.array(bookLevel).max(2000) }).nullable()

/**
 * Jupiter books publish YES and NO bid ladders. The ask for one side is the complement of the best bid
 * on the other side, with that bid's quantity. A side without both values has no midpoint.
 */
export function complementaryBook(book: z.infer<typeof jupiterBook>) {
  if (!book) return []
  const best = (levels: Array<[string, number]>) => levels.filter(([, size]) => size > 0)
    .reduce<[string, number] | null>((top, level) => !top || new Decimal(level[0]).gt(top[0]) ? level : top, null)
  const yes = best(book.yes_dollars as Array<[string, number]>)
  const no = best(book.no_dollars as Array<[string, number]>)
  return (['yes', 'no'] as const).flatMap((side) => {
    const own = side === 'yes' ? yes : no
    const other = side === 'yes' ? no : yes
    if (!own || !other) return []
    const bid = new Decimal(own[0])
    const ask = new Decimal(1).minus(other[0])
    if (bid.gt(ask) || bid.isZero()) return []
    const midpoint = bid.plus(ask).div(2)
    const spread = ask.minus(bid)
    return [{ side, price: midpoint.toFixed(), liquidity: { bestBid: bid.toFixed(), bestAsk: ask.toFixed(),
      bidQuantity: new Decimal(own[1]).toFixed(), askQuantity: new Decimal(other[1]).toFixed(), absoluteSpread: spread.toFixed(),
      relativeSpread: midpoint.isZero() ? null : spread.div(midpoint).toFixed(12) }, askBasis: 'complement_of_opposite_bid' as const }]
  })
}

const tradeRow = z.object({ id: z.string().regex(/^order-\d{1,20}$/), ownerPubkey: solanaKey, marketId: z.string().min(1).max(128),
  timestamp: unix, action: z.enum(['buy', 'sell']), side: z.enum(['yes', 'no']), amountUsd: microAmount, priceUsd: microAmount,
  eventId: z.string().min(1).max(128) })

const historyMarketMetadata = z.object({ marketId: z.string().max(128).optional(), provider: z.string().max(32).nullish(), title: z.string().max(500).nullish(),
  status: z.string().max(32).nullish(), result: z.string().max(32).nullish(), closeTime: unix.nullish() })
const historyEventMetadata = z.object({ eventId: z.string().max(128).optional(), title: z.string().max(500).nullish(), category: z.string().max(64).nullish(),
  closeTime: unix.nullish() })

const positionRow = z.object({ pubkey: solanaKey, ownerPubkey: solanaKey.optional(), owner: solanaKey.optional(), marketId: z.string().min(1).max(128),
  isYes: z.boolean(), contractsMicro: microAmount.nullish(), contractsDecimal: decimalText.nullish(), totalCostUsd: microAmount.nullish(),
  avgPriceUsd: microAmount.nullish(), markPriceUsd: microAmount.nullish(), valueUsd: microAmount.nullish(), feesPaidUsd: microAmount.nullish(),
  realizedPnlUsd: microAmount.nullish(), pnlUsd: microAmount.nullish(), claimed: z.boolean().nullish(), claimedUsd: microAmount.nullish(),
  claimable: z.boolean().nullish(), openedAt: unix.nullish(), updatedAt: unix.nullish(), eventId: z.string().max(128).nullish(),
  settlementDate: unix.nullish(), marketMetadata: historyMarketMetadata.nullish(), eventMetadata: historyEventMetadata.nullish() })

export const jupiterHistoryEvent = z.object({ id: z.number().int().safe().positive(), eventType: z.enum(['order_created', 'order_filled',
  'order_failed', 'order_closed', 'payout_claimed', 'position_updated', 'position_lost']),
signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/), slot: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().safe().transform(String)]),
timestamp: unix, ownerPubkey: solanaKey, marketId: z.string().min(1).max(128), eventId: z.string().max(128).nullish(),
orderPubkey: optionalKey, positionPubkey: optionalKey, orderId: z.string().max(130).nullish(),
isBuy: z.boolean().nullish(), isYes: z.boolean().nullish(), filledContractsMicro: microAmount.nullish(),
contractsSettledMicro: microAmount.nullish(), avgFillPriceUsd: microAmount.nullish(), totalCostUsd: microAmount.nullish(),
feeUsd: microAmount.nullish(), grossProceedsUsd: microAmount.nullish(), netProceedsUsd: microAmount.nullish(),
transferAmountToken: microAmount.nullish(), realizedPnl: microAmount.nullish(), payoutAmountUsd: microAmount.nullish(),
marketMetadata: historyMarketMetadata.nullish(), eventMetadata: historyEventMetadata.nullish() })
export type JupiterHistoryEvent = z.infer<typeof jupiterHistoryEvent>

export const micro = (value: string | null | undefined) => value == null ? null : new Decimal(value).div(1_000_000).toFixed()

export class JupiterPredictionService {
  constructor(private readonly key: string, private readonly transport: typeof fetch = fetch,
    private readonly budget?: { reserve(provider: string, units?: number): Promise<void> }, private readonly minIntervalMs = 1050) {}

  private nextRequestAt = 0

  /** Serializes requests at the paced interval, so paginated account reads stay under the key's rate limit. */
  private async pace(signal: AbortSignal) {
    signal.throwIfAborted()
    const now = Date.now()
    const slot = Math.max(now, this.nextRequestAt)
    const next = slot + this.minIntervalMs
    this.nextRequestAt = next
    try {
      if (slot > now) await delay(slot - now, undefined, { signal })
      signal.throwIfAborted()
    } catch (error) {
      // Release a cancelled tail reservation without moving slots already assigned to other callers.
      if (this.nextRequestAt === next) this.nextRequestAt = slot
      throw error
    }
  }

  private async get(path: string, signal: AbortSignal, limit = 512_000): Promise<unknown> {
    let response: Response | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      await this.budget?.reserve('jupiter')
      await this.pace(signal)
      try {
        response = await this.transport('https://api.jup.ag/prediction/v1' + path, {
          headers: { 'x-api-key': this.key }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
      } catch { throw new Error('jupiter_response_unavailable') }
      if (response.status !== 429 || attempt === 1) break
      const retryAfter = Number(response.headers.get('retry-after'))
      void response.body?.cancel().catch(() => undefined)
      // One bounded retry; a longer provider back-off is reported rather than waited out.
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500
      if (delay > 5000) break
      this.nextRequestAt = Math.max(this.nextRequestAt, Date.now() + delay)
    }
    if (!response) throw new Error('jupiter_response_unavailable')
    if (response.status === 429) throw new Error('jupiter_rate_limited')
    if (response.status === 404) throw new Error('jupiter_not_found')
    if (!response.ok || !response.body) throw new Error('jupiter_response_unavailable')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > limit) throw new Error('jupiter_response_size')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('jupiter_response_unavailable') }
  }

  private normalizeEvents(data: unknown[], retrievedAt: Date) {
    const diagnostics = { received: data.length, malformed: 0, forecast: 0, markets: 0, open: 0, quoted: 0 }
    const events = data.flatMap((input) => {
      const parsed = rawEvent.safeParse(input)
      if (!parsed.success) { diagnostics.malformed++; return [] }
      const event = parsed.data
      if (jupiterForecastId.test(event.eventId)) { diagnostics.forecast++; return [] }
      const context = { eventId: event.eventId, title: event.metadata.title, category: event.category ?? null, tags: event.tags ?? [] }
      const marketRows = (event.markets ?? []).flatMap((market) => {
        try {
          const row = normalizeJupiterMarket(market, retrievedAt, context)
          diagnostics.markets++
          if (row.lifecycle === 'open') diagnostics.open++
          if (row.quotes.some((quote) => quote.bid !== null && quote.ask !== null)) diagnostics.quoted++
          return [row]
        } catch { diagnostics.malformed++; return [] }
      })
      return [{ ...context, subcategory: event.subcategory ?? null, active: event.isActive ?? null, markets: marketRows }]
    })
    return { events, diagnostics }
  }

  /** Paginated discovery across upstream providers and categories. Forecast rounds stay with `JupiterForecastService`. */
  async discover(scope: { provider?: 'polymarket' | 'kalshi' | undefined; category?: z.infer<typeof jupiterEventCategory> | undefined;
    filter?: z.infer<typeof jupiterEventFilter> | undefined; start?: number | undefined }, signal: AbortSignal) {
    const start = scope.start ?? 0
    if (!Number.isInteger(start) || start < 0 || start > 2000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ provider: scope.provider ?? 'polymarket', includeMarkets: 'true',
      start: String(start), end: String(start + 9), category: scope.category ?? 'all' })
    if (scope.filter) query.set('filter', scope.filter)
    const page = z.object({ data: z.array(z.unknown()).max(20), pagination: z.object({ hasNext: z.boolean() }).partial().optional() })
      .parse(await this.get('/events?' + query, signal, 2_000_000))
    const retrievedAt = new Date()
    return { ...this.normalizeEvents(page.data, retrievedAt), retrievedAt,
      nextStart: page.pagination?.hasNext && page.data.length && start + page.data.length <= 2000 ? start + page.data.length : null }
  }

  async search(term: string, signal: AbortSignal, provider: 'polymarket' | 'kalshi' = 'polymarket') {
    // Search omits each event's markets unless asked, which would leave every result without a tradable market.
    const query = new URLSearchParams({ query: z.string().trim().min(1).max(100).parse(term), limit: '10', provider, includeMarkets: 'true' })
    const page = z.object({ data: z.array(z.unknown()).max(20) }).parse(await this.get('/events/search?' + query, signal, 2_000_000))
    return this.normalizeEvents(page.data, new Date())
  }

  async market(marketId: string, signal: AbortSignal) {
    const id = jupiterMarketId.parse(marketId)
    const raw = rawMarket.parse(await this.get('/markets/' + encodeURIComponent(id), signal))
    if (raw.marketId !== id || !raw.eventId) throw new Error('jupiter_market_identity')
    const event = rawEvent.omit({ markets: true }).safeParse(await this.get('/events/' + encodeURIComponent(raw.eventId), signal, 256_000).catch(() => null))
    return normalizeJupiterMarket(raw, new Date(), event.success ? { eventId: event.data.eventId, title: event.data.metadata.title,
      category: event.data.category ?? null, tags: event.data.tags ?? [] } : undefined)
  }

  async book(marketId: string, signal: AbortSignal) {
    const id = jupiterMarketId.parse(marketId)
    const book = jupiterBook.parse(await this.get('/orderbook/' + encodeURIComponent(id), signal, 1_000_000))
    return { marketId: id, retrievedAt: new Date(), levels: complementaryBook(book) }
  }

  /** Recent exchange-wide fills. Each row is a Jupiter-reported execution with its own timestamp. */
  async trades(signal: AbortSignal) {
    const page = z.object({ data: z.array(z.unknown()).max(500) }).parse(await this.get('/trades', signal, 2_000_000))
    const retrievedAt = new Date()
    const rows = page.data.flatMap((input) => {
      const row = tradeRow.safeParse(input).data
      if (!row || row.timestamp * 1000 > retrievedAt.getTime()) return []
      const price = micro(row.priceUsd)!
      if (new Decimal(price).lte(0) || new Decimal(price).gte(1)) return []
      // The feed reports the price of the side traded; the exchange-wide owner key is not retained.
      return [{ tradeId: row.id, marketId: row.marketId, eventId: row.eventId, side: row.side, action: row.action,
        price, notional: micro(row.amountUsd)!, executedAt: new Date(row.timestamp * 1000) }]
    })
    return { trades: rows, retrievedAt, received: page.data.length }
  }

  async positions(owner: string, start: number, signal: AbortSignal) {
    solanaKey.parse(owner)
    if (!Number.isSafeInteger(start) || start < 0 || start > 5000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ ownerPubkey: owner, start: String(start), end: String(start + 49) })
    const page = z.object({ data: z.array(z.unknown()).max(60), pagination: z.object({ hasNext: z.boolean() }) })
      .parse(await this.get('/positions?' + query, signal, 2_000_000))
    const retrievedAt = new Date()
    const rows = page.data.flatMap((input) => {
      const row = positionRow.safeParse(input).data
      if (!row || (row.ownerPubkey ?? row.owner) !== owner) return []
      const contracts = row.contractsMicro != null ? micro(row.contractsMicro)! : row.contractsDecimal ?? null
      if (contracts === null) return []
      return [{ position: row.pubkey, marketId: row.marketId, side: row.isYes ? 'yes' as const : 'no' as const, contracts,
        costBasis: micro(row.totalCostUsd), averagePrice: micro(row.avgPriceUsd), markPrice: micro(row.markPriceUsd),
        value: micro(row.valueUsd), feesPaid: micro(row.feesPaidUsd), realizedPnl: micro(row.realizedPnlUsd),
        unrealizedPnl: micro(row.pnlUsd), claimed: row.claimed ?? null, claimedAmount: micro(row.claimedUsd), claimable: row.claimable ?? null,
        openedAt: row.openedAt ? new Date(row.openedAt * 1000) : null, updatedAt: row.updatedAt ? new Date(row.updatedAt * 1000) : null,
        eventId: row.eventId ?? null, marketMetadata: row.marketMetadata ?? null, eventMetadata: row.eventMetadata ?? null }]
    })
    return { owner, positions: rows, retrievedAt, nextStart: page.pagination.hasNext ? start + page.data.length : null, received: page.data.length }
  }

  async history(owner: string, start: number, signal: AbortSignal) {
    solanaKey.parse(owner)
    if (!Number.isSafeInteger(start) || start < 0 || start > 20_000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ ownerPubkey: owner, start: String(start), end: String(start + 49) })
    const page = z.object({ data: z.array(z.unknown()).max(60), pagination: z.object({ hasNext: z.boolean() }) })
      .parse(await this.get('/history?' + query, signal, 2_000_000))
    const retrievedAt = new Date()
    const events = page.data.flatMap((input) => {
      const row = jupiterHistoryEvent.safeParse(input).data
      return row && row.ownerPubkey === owner && row.timestamp * 1000 <= retrievedAt.getTime() ? [row] : []
    })
    return { owner, events, retrievedAt, nextStart: page.pagination.hasNext ? start + page.data.length : null, received: page.data.length }
  }
}
