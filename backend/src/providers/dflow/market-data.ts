import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { solanaAddress, solanaUsdcMint } from '../jupiter/solana.js'

export const dflowKalshiTicker = z.string().regex(/^[A-Z0-9][A-Z0-9_.-]{0,127}$/)
export const dflowMarketStatus = z.enum(['initialized', 'active', 'inactive', 'closed', 'determined', 'finalized'])
const timestamp = z.number().int().min(0).max(4_102_444_800)
const price = z.string().regex(/^(?:0|1)(?:\.\d{1,18})?$/).refine((value) => new Decimal(value).lte(1))
const marketSchema = z.object({
  ticker: dflowKalshiTicker, eventTicker: dflowKalshiTicker, title: z.string().min(1).max(500), status: dflowMarketStatus,
  openTime: timestamp.nullish(), closeTime: timestamp.nullish(), result: z.enum(['yes', 'no', '']).nullish(),
  yesBid: price.nullish(), yesAsk: price.nullish(), noBid: price.nullish(), noAsk: price.nullish(),
  accounts: z.record(solanaAddress, z.unknown()).optional(),
})
const collateralAccount = z.object({
  isInitialized: z.literal(true), marketLedger: solanaAddress, yesMint: solanaAddress, noMint: solanaAddress,
  redemptionStatus: z.string().max(80).optional(),
})
const pageSchema = (size: number) => z.object({ markets: z.array(z.unknown()).max(size), cursor: z.number().int().safe().nonnegative().nullish() })

export function normalizeDFlowMarket(raw: unknown, retrievedAt: Date) {
  const row = marketSchema.parse(raw)
  const openedAt = row.openTime ? new Date(row.openTime * 1000) : null
  const closedAt = row.closeTime ? new Date(row.closeTime * 1000) : null
  if (openedAt && closedAt && openedAt >= closedAt) throw new Error('dflow_market_window_conflict')
  const lifecycle = ['determined', 'finalized', 'closed'].includes(row.status) || closedAt && retrievedAt >= closedAt
    ? 'closed' as const : row.status === 'active' && (!openedAt || openedAt <= retrievedAt) ? 'open' as const : 'unknown' as const
  const account = collateralAccount.safeParse(row.accounts?.[solanaUsdcMint]).data
  const hasPair = account && new Set([solanaUsdcMint, account.yesMint, account.noMint, account.marketLedger]).size === 4
  function quote(bid: string | null | undefined, ask: string | null | undefined) {
    if (lifecycle !== 'open' || bid == null || ask == null || new Decimal(bid).gt(ask)) return null
    return { bid, ask, midpoint: new Decimal(bid).plus(ask).div(2).toFixed(),
      denomination: 'USD' as const, observedAt: null,
      methodology: 'upstream_kalshi_quote_indicative' as const }
  }
  return { venue: 'kalshi' as const, acquisition: 'dflow' as const, marketTicker: row.ticker, eventTicker: row.eventTicker,
    title: row.title, lifecycle, reportedStatus: row.status, openedAt, closedAt, retrievedAt,
    payoutEvidence: row.result ? 'provider_reported_requires_verification' as const : 'unavailable' as const,
    upstreamQuotes: { yes: quote(row.yesBid, row.yesAsk), no: quote(row.noBid, row.noAsk) },
    wrapper: hasPair ? { chain: 'solana-mainnet' as const, collateralMint: solanaUsdcMint, asset: 'USDC' as const,
      ledger: account.marketLedger, yesMint: account.yesMint, noMint: account.noMint,
      redemptionStatus: account.redemptionStatus ?? null } : null }
}

export class DFlowMarketData {
  constructor(private readonly transport = fetch) {}

  private async read(path: string, signal: AbortSignal, body?: object) {
    try {
      const response = await this.transport('https://dev-prediction-markets-api.dflow.net/api/v1' + path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]), redirect: 'error',
        ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      })
      if (response.status === 429) throw new Error('dflow_rate_limited')
      if (!response.ok || !response.body) throw new Error('dflow_metadata_unavailable')
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > 256_000) throw new Error('dflow_response_size')
          chunks.push(value)
        }
      } finally { void reader.cancel().catch(() => undefined) }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch (error) {
      if (error instanceof Error && ['dflow_rate_limited', 'dflow_response_size'].includes(error.message)) throw error
      throw new Error('dflow_metadata_unavailable')
    }
  }

  async list(input: { status: z.infer<typeof dflowMarketStatus>; cursor?: number | undefined }, signal: AbortSignal) {
    const size = 10
    const query = new URLSearchParams({ status: dflowMarketStatus.parse(input.status), limit: String(size) })
    if (input.cursor !== undefined) query.set('cursor', String(z.number().int().safe().nonnegative().parse(input.cursor)))
    const page = pageSchema(size).parse(await this.read('/markets?' + query, signal))
    const retrievedAt = new Date()
    const markets = page.markets.flatMap((row) => {
      try { return [normalizeDFlowMarket(row, retrievedAt)] } catch { return [] }
    })
    return { markets, retrievedAt, nextCursor: page.cursor ?? null,
      diagnostics: { received: page.markets.length, excluded: page.markets.length - markets.length } }
  }

  async lookup(ticker: string, signal: AbortSignal) {
    dflowKalshiTicker.parse(ticker)
    const page = pageSchema(1).parse(await this.read('/markets/batch', signal, { tickers: [ticker] }))
    if (page.markets.length !== 1) throw new Error('dflow_market_identity_unverified')
    const row = normalizeDFlowMarket(page.markets[0], new Date())
    if (row.marketTicker !== ticker) throw new Error('dflow_market_identity_unverified')
    return row
  }

  async findByMints(mints: readonly string[], signal: AbortSignal) {
    const unique = [...new Set(z.array(solanaAddress).min(1).max(10).parse(mints))]
    const page = pageSchema(unique.length).parse(await this.read('/markets/batch', signal, { mints: unique }))
    const retrievedAt = new Date()
    return page.markets.map((row) => normalizeDFlowMarket(row, retrievedAt)).filter((row) => row.wrapper
      && unique.some((mint) => [row.wrapper!.yesMint, row.wrapper!.noMint].includes(mint)))
  }

  async history(ticker: string, from: number, through: number, signal: AbortSignal) {
    dflowKalshiTicker.parse(ticker)
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from < 0 || from >= through
      || through - from > 31 * 86_400 || through > Math.floor(Date.now() / 1000)) throw new Error('dflow_history_scope_invalid')
    const query = new URLSearchParams({ startTs: String(from), endTs: String(through), periodInterval: '60' })
    const rows = z.object({ ticker: z.literal(ticker), candlesticks: z.array(z.object({
      end_period_ts: timestamp, price: z.object({ close: price.nullable() }),
    })).max(745) }).parse(await this.read('/market/' + ticker + '/candlesticks?' + query, signal))
    return { venue: 'kalshi' as const, acquisition: 'dflow' as const, marketTicker: ticker, outcome: 'yes' as const,
      denomination: 'USD' as const, coverage: 'observations_only' as const, retrievedAt: new Date(),
      observations: rows.candlesticks.flatMap((row) => row.end_period_ts < from || row.end_period_ts > through || row.price.close === null
        ? [] : [{ price: row.price.close, observedAt: new Date(row.end_period_ts * 1000) }]) }
  }
}
