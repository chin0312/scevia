import { readUnderlyingHistory, readUnderlyingReferences, type CoinGeckoAccess } from '../../fx/coingecko.js'

export function btcDailyVolatility(series: Array<{ observedAt: string; rate: string }>) {
  const day = 86_400_000
  const daily = series.filter(({ observedAt }) => Date.parse(observedAt) % day === 0)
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

export async function forecastBtcContext(access: CoinGeckoAccess, openTime: Date, closeTime: Date, signal: AbortSignal) {
  const [prices, history] = await Promise.all([
    readUnderlyingReferences(access, signal), readUnderlyingHistory(access, 'bitcoin', 30, signal),
  ])
  return {
    underlying: 'BTC', currency: 'USD', source: 'coingecko', methodology: 'indicative_market_reference',
    quote: prices.find((item) => item.asset === 'bitcoin') ?? null, history, volatility: btcDailyVolatility(history),
    contract: { openTime, closeTime, oracle: 'chainlink_btc_usd_data_stream',
      up: 'close_gte_open', down: 'close_lt_open', authoritativeOpenReference: null, distanceToThreshold: null,
      conditionalPayout: { unit: 'USDC', upWins: { up: '1', down: '0' }, downWins: { up: '0', down: '1' } } },
  }
}
