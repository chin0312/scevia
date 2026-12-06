import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { polygonPusd } from '../providers/polymarket/collateral.js'
import { storeReferences } from './reference.js'

const chain = 'polygon-pos'
const source = 'coingecko_polygon_pusd_usd'
const tokenPricePath = '/simple/token_price/' + chain
  + '?contract_addresses=' + polygonPusd + '&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true'
const quote = z.object({ usd: z.number().positive(), usd_24h_vol: z.number().positive(),
  last_updated_at: z.number().int().positive() })

export type CoinGeckoAccess = string | { proKey: string }

async function readJson(path: string, access: CoinGeckoAccess, signal: AbortSignal, transport: typeof fetch, limit: number): Promise<unknown> {
  const pro = typeof access !== 'string'
  const origin = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3'
  const response = await transport(origin + path, { headers: pro
    ? { 'x-cg-pro-api-key': access.proKey } : { 'x-cg-demo-api-key': access }, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) })
  if (!response.ok || !response.body) throw new Error('coingecko_pusd_reference_unavailable')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new Error('coingecko_reference_size')
      chunks.push(value)
    }
  } finally { void reader.cancel().catch(() => undefined) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const identity = { chain, contract: polygonPusd, quoteBasis: 'vendor_aggregated_fiat_usd' }
const formatRate = (rate: number) => new Decimal(rate).toDecimalPlaces(18).toFixed()

export async function refreshPusd(db: Pick<Database, 'insert'>, key: CoinGeckoAccess, signal: AbortSignal, transport = fetch) {
  const envelope = z.record(z.string(), z.unknown()).parse(await readJson(tokenPricePath, key, signal, transport, 16_000))
  const row = quote.parse(envelope[polygonPusd])
  const retrievedAt = new Date().toISOString()
  const observedAt = new Date(row.last_updated_at * 1000).toISOString()
  await storeReferences(db, [{ base: 'PUSD', quote: 'USD', rate: formatRate(row.usd), source,
    methodology: 'stablecoin_market_reference', observedAt, retrievedAt,
    tokenIdentity: identity }])
}

const series = z.array(z.tuple([z.number().int().positive(), z.number().nonnegative()])).max(600)
export async function archivePusd(db: Pick<Database, 'insert'>, key: CoinGeckoAccess, signal: AbortSignal, transport = fetch, days = 365) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('coingecko_archive_range')
  const endpoint = '/coins/' + chain + '/contract/' + polygonPusd
    + '/market_chart?vs_currency=usd&days=' + days + '&interval=daily'
  const data = z.object({ prices: series, total_volumes: series }).parse(await readJson(endpoint, key, signal, transport, 128_000))
  const retrievedAt = new Date().toISOString()
  const volumes = new Map(data.total_volumes)
  const rows = data.prices.filter(([time, price]) => price > 0 && (volumes.get(time) ?? 0) > 0 && time <= Date.parse(retrievedAt))
    .map(([time, price]) => ({ base: 'PUSD', quote: 'USD', rate: formatRate(price), source: 'coingecko_polygon_pusd_usd_daily',
      methodology: 'stablecoin_market_reference', observedAt: new Date(time).toISOString(), retrievedAt, tokenIdentity: identity }))
  await storeReferences(db, rows)
}

const underlying = z.enum(['solana', 'bitcoin', 'ethereum', 'hyperliquid'])
const underlyingQuote = z.object({ usd: z.number().positive(), last_updated_at: z.number().int().positive().max(4_102_444_800) })

export async function readUnderlyingReferences(access: CoinGeckoAccess, signal: AbortSignal, transport = fetch) {
  const data = z.record(z.string(), z.unknown()).parse(await readJson(
    '/simple/price?ids=solana,bitcoin,ethereum,hyperliquid&vs_currencies=usd&include_last_updated_at=true', access, signal, transport, 8192))
  const retrievedAt = new Date()
  return underlying.options.flatMap((asset) => {
    const quote = underlyingQuote.safeParse(data[asset]).data
    if (!quote || quote.last_updated_at * 1000 > retrievedAt.getTime()) return []
    return [{ asset, quote: 'USD', rate: formatRate(quote.usd), observedAt: new Date(quote.last_updated_at * 1000).toISOString(),
      retrievedAt: retrievedAt.toISOString(), source: 'coingecko', methodology: 'indicative_market_reference' }]
  })
}

export async function readUnderlyingHistory(access: CoinGeckoAccess, asset: z.infer<typeof underlying>,
  days: number, signal: AbortSignal, transport = fetch) {
  if (!underlying.safeParse(asset).success || !Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('coingecko_archive_range')
  }
  const data = z.object({ prices: series }).parse(await readJson(
    '/coins/' + asset + '/market_chart?vs_currency=usd&days=' + days + '&interval=daily', access, signal, transport, 128_000))
  const retrievedAt = new Date()
  return data.prices.flatMap(([time, price]) => price > 0 && time <= retrievedAt.getTime() ? [{
    asset, quote: 'USD', rate: formatRate(price), observedAt: new Date(time).toISOString(), retrievedAt: retrievedAt.toISOString(),
    source: 'coingecko', methodology: 'indicative_market_reference',
  }] : [])
}
