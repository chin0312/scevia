import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { polygonPusd } from '../providers/polymarket/collateral.js'
import { solanaJupUsdMint } from '../providers/jupiter/prediction.js'
import { storeReferences } from './reference.js'

const chain = 'polygon-pos'
const source = 'coingecko_polygon_pusd_usd'
const tokenPricePath = '/simple/token_price/' + chain
  + '?contract_addresses=' + polygonPusd + '&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true'
/** Exact-contract stablecoin references. Each asset is bound to one chain and token address. */
export const stablecoinContracts = {
  PUSD: { platform: 'polygon-pos', chain: 'polygon-pos', contract: polygonPusd, source: 'coingecko_polygon_pusd_usd' },
  JUPUSD: { platform: 'solana', chain: 'solana-mainnet', contract: solanaJupUsdMint, source: 'coingecko_solana_jupusd_usd' },
} as const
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
  return observedAt
}

/** Current exact-token USD reference for an approved stablecoin. Volume must be reported. */
export async function refreshStablecoin(db: Pick<Database, 'insert'>, asset: keyof typeof stablecoinContracts, key: CoinGeckoAccess,
  signal: AbortSignal, transport = fetch) {
  const token = stablecoinContracts[asset]
  const envelope = z.record(z.string(), z.unknown()).parse(await readJson('/simple/token_price/' + token.platform + '?contract_addresses='
    + token.contract + '&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true', key, signal, transport, 16_000))
  const row = quote.parse(envelope[token.contract] ?? envelope[token.contract.toLowerCase()])
  const retrievedAt = new Date().toISOString()
  const reference = { base: asset, quote: 'USD', rate: formatRate(row.usd), source: token.source, methodology: 'stablecoin_market_reference',
    observedAt: new Date(row.last_updated_at * 1000).toISOString(), retrievedAt,
    tokenIdentity: { chain: token.chain, contract: token.contract, quoteBasis: 'vendor_aggregated_fiat_usd' } }
  await storeReferences(db, [reference])
  return reference
}

/** Daily exact-token history where the source reports volume on the same day. */
export async function archiveStablecoin(db: Pick<Database, 'insert'>, asset: keyof typeof stablecoinContracts, key: CoinGeckoAccess,
  signal: AbortSignal, transport = fetch, days = 90) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('coingecko_archive_range')
  const token = stablecoinContracts[asset]
  const data = z.object({ prices: series, total_volumes: series }).parse(await readJson('/coins/' + token.platform + '/contract/'
    + token.contract + '/market_chart?vs_currency=usd&days=' + days + '&interval=daily', key, signal, transport, 128_000))
  const retrievedAt = new Date().toISOString()
  const volumes = new Map(data.total_volumes)
  const rows = data.prices.filter(([time, price]) => price > 0 && (volumes.get(time) ?? 0) > 0 && time <= Date.parse(retrievedAt))
    .map(([time, price]) => ({ base: asset, quote: 'USD', rate: formatRate(price), source: token.source + '_daily',
      methodology: 'stablecoin_market_reference', observedAt: new Date(time).toISOString(), retrievedAt,
      tokenIdentity: { chain: token.chain, contract: token.contract, quoteBasis: 'vendor_aggregated_fiat_usd' } }))
  await storeReferences(db, rows)
  return rows.length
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

/**
 * The underlying USD price at `at`: the latest CoinGecko point at or before it within ten minutes, from the
 * five-minute range series. Unavailable otherwise; a later or distant point is never substituted.
 */
export async function readUnderlyingAt(access: CoinGeckoAccess, asset: z.infer<typeof underlying>, at: Date, signal: AbortSignal, transport = fetch) {
  if (!underlying.safeParse(asset).success || at.getTime() > Date.now()) throw new Error('coingecko_archive_range')
  const from = Math.floor(at.getTime() / 1000) - 3600
  const data = z.object({ prices: series }).parse(await readJson('/coins/' + asset + '/market_chart/range?vs_currency=usd&from=' + from
    + '&to=' + (from + 7200), access, signal, transport, 64_000))
  const point = data.prices.filter(([time, price]) => price > 0 && time <= at.getTime() && at.getTime() - time <= 600_000).at(-1)
  return point ? { asset, rate: formatRate(point[1]), observedAt: new Date(point[0]).toISOString(), source: 'coingecko' } : null
}
