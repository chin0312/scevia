import { Decimal } from 'decimal.js'
import { z } from 'zod'

const address = '[1-9A-HJ-NP-Za-km-z]{32,44}'
export const jupiterForecastId = new RegExp('^BISON-' + address + '$')
export const token2022Program = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const timestamp = z.number().int().positive().max(4_102_444_800)
const price = z.number().int().min(0).max(1_000_000)
const leg = z.object({
  marketId: z.string(), marketPda: z.string(), provider: z.literal('bisonfi'), outcomeSide: z.enum(['up', 'down']),
  outcomeMint: z.string().regex(new RegExp('^' + address + '$')), outcomeTokenProgram: z.literal(token2022Program),
  openTime: timestamp, closeTime: timestamp, status: z.string(), tradable: z.boolean(),
  pricing: z.object({ buyYesPriceUsd: price, sellYesPriceUsd: price }).nullish(),
})
const forecast = z.object({ eventId: z.string().regex(jupiterForecastId),
  metadata: z.object({ title: z.string().min(1).max(300) }), markets: z.array(leg).length(2) })

export function normalizeForecast(input: unknown, retrievedAt: Date) {
  const event = forecast.parse(input)
  const [first, second] = event.markets as [z.infer<typeof leg>, z.infer<typeof leg>]
  if (first.outcomeSide === second.outcomeSide || first.outcomeMint === second.outcomeMint
    || event.markets.some((market) => market.marketId !== event.eventId + '-' + market.outcomeSide.toUpperCase()
      || 'BISON-' + market.marketPda !== event.eventId || market.openTime !== first.openTime || market.closeTime !== first.closeTime)
    || first.openTime >= first.closeTime) throw new Error('jupiter_forecast_identity')
  const openTime = new Date(first.openTime * 1000)
  const closeTime = new Date(first.closeTime * 1000)
  const isOpen = openTime <= retrievedAt && retrievedAt < closeTime
    && event.markets.every((market) => market.status === 'open' && market.tradable)
  return {
    eventId: event.eventId, title: event.metadata.title, retrievedAt, openTime, closeTime,
    lifecycle: isOpen ? 'open' as const : closeTime <= retrievedAt ? 'closed' as const : 'unknown' as const,
    outcomes: event.markets.map((market) => ({
      id: market.outcomeMint, nativeMarket: market.marketId, side: market.outcomeSide,
      price: isOpen && market.pricing && market.pricing.buyYesPriceUsd >= market.pricing.sellYesPriceUsd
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

  async lookup(id: string, signal: AbortSignal) {
    if (!jupiterForecastId.test(id)) throw new Error('jupiter_forecast_identity')
    const row = normalizeForecast(await this.get('/events/' + id, signal), new Date())
    if (row.eventId !== id) throw new Error('jupiter_forecast_identity')
    return row
  }

  async list(start: number, signal: AbortSignal) {
    if (!Number.isInteger(start) || start < 0 || start > 1000) throw new Error('jupiter_page_invalid')
    const query = new URLSearchParams({ provider: 'bisonfi', category: 'crypto', includeMarkets: 'true',
      start: String(start), end: String(start + 4) })
    const page = z.object({ data: z.array(z.unknown()).max(5), pagination: z.object({ hasNext: z.boolean() }) })
      .parse(await this.get('/events?' + query, signal))
    return { markets: page.data.flatMap((input) => {
      try { return [normalizeForecast(input, new Date())] } catch { return [] }
    }), hasNext: page.pagination.hasNext }
  }
}
