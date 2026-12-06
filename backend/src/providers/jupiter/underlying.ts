import { readUnderlyingHistory, readUnderlyingReferences, type CoinGeckoAccess } from '../../fx/coingecko.js'

export function eligibleBtcHistory<T extends { observedAt: string; rate: string }>(series: T[], cutoff: Date) {
  const points = new Map<number, T | null>()
  for (const point of series) {
    const at = Date.parse(point.observedAt)
    const price = Number(point.rate)
    if (!Number.isFinite(at) || at > cutoff.getTime() || !Number.isFinite(price) || price <= 0) continue
    const prior = points.get(at)
    if (prior === undefined) points.set(at, point)
    else if (prior !== null && Number(prior.rate) !== price) points.set(at, null)
  }
  return [...points.entries()].sort(([a], [b]) => a - b).flatMap(([, point]) => point ? [point] : [])
}

export function btcDailyVolatility(series: Array<{ observedAt: string; rate: string }>) {
  const day = 86_400_000
  const daily = eligibleBtcHistory(series, new Date(8_640_000_000_000_000)).filter(({ observedAt }) => Date.parse(observedAt) % day === 0)
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
  const returns = daily.slice(1).flatMap((point, index) => {
    const prior = daily[index]!
    return Date.parse(point.observedAt) - Date.parse(prior.observedAt) === day
      ? [Math.log(Number(point.rate) / Number(prior.rate))] : []
  })
  if (returns.length < 7 || returns.some((value) => !Number.isFinite(value))) return null
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
  const volatility = Math.sqrt(365 * returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1))
  return { annualized: volatility, dailyReturns: returns.length, method: 'sample_daily_log_returns_365' }
}

export async function underlyingSpotContext(access: CoinGeckoAccess, asset: 'bitcoin' | 'hyperliquid', signal: AbortSignal, historicalAsOf?: string) {
  const [prices, raw] = await Promise.all([
    historicalAsOf ? Promise.resolve([]) : readUnderlyingReferences(access, signal), readUnderlyingHistory(access, asset, 30, signal),
  ])
  const now = new Date()
  const cutoff = historicalAsOf ? new Date(historicalAsOf) : now
  const history = eligibleBtcHistory(raw, cutoff)
  const current = prices.find((item) => item.asset === asset)
  const latest = history.at(-1)
  return {
    mode: historicalAsOf ? 'historical_retrospective' : 'current',
    asOf: cutoff.toISOString(), coverage: { observations: history.length,
      first: history[0]?.observedAt ?? null, last: latest?.observedAt ?? null },
    underlying: asset === 'bitcoin' ? 'BTC' : 'HYPE', currency: 'USD', source: 'coingecko', methodology: 'indicative_market_reference',
    quote: historicalAsOf
      ? latest && cutoff.getTime() - Date.parse(latest.observedAt) <= 86_400_000 ? latest : null
      : current && now.getTime() - Date.parse(current.observedAt) <= 3_600_000 ? current : null, history, volatility: btcDailyVolatility(history),
  }
}

export async function forecastBtcContext(access: CoinGeckoAccess, openTime: Date, closeTime: Date, signal: AbortSignal, historicalAsOf?: string) {
  return { ...await underlyingSpotContext(access, 'bitcoin', signal, historicalAsOf),
    contract: { openTime, closeTime, oracle: 'chainlink_btc_usd_data_stream',
      up: 'close_gte_open', down: 'close_lt_open', authoritativeOpenReference: null, distanceToThreshold: null,
      conditionalPayout: { unit: 'USDC', upWins: { up: '1', down: '0' }, downWins: { up: '0', down: '1' } } },
  }
}
