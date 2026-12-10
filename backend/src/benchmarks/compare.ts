/*
 * Benchmark comparison: the portfolio's flow-adjusted (time-weighted) return index against external asset price
 * returns, over one common observation schedule. Pure: no I/O, no provider or owner state.
 *
 * Schedule: the portfolio's own reporting points (the period opening instant, each UTC day end and the cutoff). A
 * benchmark price for point t is the latest provider observation at or before t, no older than `tolerance` ms. A later
 * observation is never used, and nothing is interpolated: a point without an eligible observation is a gap.
 * Returns: price(t) / price(start) - 1 for a benchmark, index(t) / index(start) - 1 for the portfolio (its cumulative
 * index rebased to the comparison start, never a difference of cumulative percentages). Excess return is the
 * portfolio's return minus the benchmark's, in percentage points. Drawdown and volatility use the same schedule and
 * are reported only for a series observed at every point of it.
 */
import { Decimal } from 'decimal.js'

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN })
type Dec = InstanceType<typeof D>

export interface PortfolioPoint { asOf: string; eligible: boolean; index: string | null }
export interface BenchmarkInput { id: string; prices: ReadonlyArray<readonly [number, number]> }
/** Minimum consecutive daily intervals before annualized volatility is reported. */
export const VOLATILITY_MIN_INTERVALS = 30
export const ANNUALIZATION_DAYS = 365

export interface SeriesPoint { asOf: string; value: string | null }
export interface SeriesStats { return: string | null; maximumDrawdown: string | null; volatility: string | null; observed: number }
export interface BenchmarkResult extends SeriesStats {
  id: string
  status: 'compared' | 'insufficient_history' | 'no_observations'
  /** Earliest provider observation within the requested window (for an adjusted comparison range). */
  firstObservation: string | null
  excessReturn: string | null
  points: Array<SeriesPoint & { price: string | null; observedAt: string | null }>
}
export interface Comparison {
  status: 'compared' | 'portfolio_return_unavailable'
  start: string | null; end: string | null
  schedule: string[]
  portfolio: SeriesStats & { points: SeriesPoint[] }
  benchmarks: BenchmarkResult[]
  volatilityConvention: { intervals: 'consecutive_utc_day_ends'; estimator: 'sample_standard_deviation_of_simple_returns'; annualizationDays: number; minimumIntervals: number }
}

/** Sort by time, drop non-finite and non-positive prices, and keep one observation per timestamp (the last one reported). */
export function cleanPrices(prices: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const byTime = new Map<number, number>()
  for (const [t, p] of prices) if (Number.isFinite(t) && Number.isFinite(p) && p > 0) byTime.set(t, p)
  return [...byTime].sort((a, b) => a[0] - b[0])
}

/** Latest observation at or before `at` no older than `tolerance`, by binary search over sorted prices. */
export function observationAt(prices: ReadonlyArray<readonly [number, number]>, at: number, tolerance: number) {
  let lo = 0, hi = prices.length - 1, found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (prices[mid]![0] <= at) { found = mid; lo = mid + 1 } else hi = mid - 1
  }
  if (found < 0 || at - prices[found]![0] > tolerance) return null
  return prices[found]!
}

const fmt = (d: Dec | null) => (d === null ? null : d.toFixed())
const isDayEnd = (t: string) => t.endsWith('T23:59:59.999Z')

/** Statistics of a level series on the schedule: return between its first and last points, and, when every point is
 *  observed, maximum drawdown from the prior peak and annualized volatility of consecutive daily intervals. */
export function seriesStats(schedule: string[], levels: Array<Dec | null>): SeriesStats & { points: SeriesPoint[] } {
  const base = levels[0] ?? null
  const points = schedule.map((asOf, i) => ({ asOf, value: base && levels[i] ? fmt(levels[i]!.div(base).minus(1)) : null }))
  const last = levels.at(-1) ?? null
  const complete = levels.every((l) => l !== null)
  let maximumDrawdown: Dec | null = null
  if (complete && levels.length) {
    let peak = levels[0]!
    maximumDrawdown = new D(0)
    for (const l of levels as Dec[]) {
      if (l.gt(peak)) peak = l
      const dd = l.div(peak).minus(1)
      if (dd.lt(maximumDrawdown)) maximumDrawdown = dd
    }
  }
  let volatility: Dec | null = null
  if (complete) {
    const daily: Dec[] = []
    for (let i = 1; i < schedule.length; i++) {
      const a = schedule[i - 1]!, b = schedule[i]!
      if (isDayEnd(a) && isDayEnd(b) && Date.parse(b) - Date.parse(a) === 86_400_000) daily.push(levels[i]!.div(levels[i - 1]!).minus(1))
    }
    if (daily.length >= VOLATILITY_MIN_INTERVALS) {
      const mean = daily.reduce((s, r) => s.plus(r), new D(0)).div(daily.length)
      const variance = daily.reduce((s, r) => s.plus(r.minus(mean).pow(2)), new D(0)).div(daily.length - 1)
      volatility = variance.sqrt().times(new D(ANNUALIZATION_DAYS).sqrt())
    }
  }
  return { points, return: base && last ? fmt(last.div(base).minus(1)) : null, maximumDrawdown: fmt(maximumDrawdown), volatility: fmt(volatility),
    observed: levels.filter((l) => l !== null).length }
}

/**
 * Compare the portfolio with each benchmark over one effective interval: from the period opening to the latest point
 * where the portfolio's return is eligible. A benchmark without an eligible observation at the opening is reported as
 * `insufficient_history` with its first observation, so the caller can offer a later common start; it is not compared.
 */
export function compareBenchmarks(portfolio: PortfolioPoint[], benchmarks: BenchmarkInput[], tolerance: number): Comparison {
  const sorted = [...portfolio].sort((a, b) => a.asOf.localeCompare(b.asOf))
  const convention = { intervals: 'consecutive_utc_day_ends', estimator: 'sample_standard_deviation_of_simple_returns',
    annualizationDays: ANNUALIZATION_DAYS, minimumIntervals: VOLATILITY_MIN_INTERVALS } as const
  const opening = sorted[0]
  let endIndex = -1
  for (let i = sorted.length - 1; i > 0; i--) if (sorted[i]!.eligible && sorted[i]!.index !== null) { endIndex = i; break }
  const empty = { return: null, maximumDrawdown: null, volatility: null, observed: 0, points: [] }
  if (!opening || !opening.eligible || opening.index === null || endIndex < 1) {
    return { status: 'portfolio_return_unavailable', start: opening?.asOf ?? null, end: null, schedule: [], portfolio: empty,
      benchmarks: benchmarks.map((b) => ({ ...empty, id: b.id, status: 'no_observations', firstObservation: null, excessReturn: null, points: [] })), volatilityConvention: convention }
  }
  const window = sorted.slice(0, endIndex + 1)
  const schedule = window.map((p) => p.asOf)
  const portfolioStats = seriesStats(schedule, window.map((p) => (p.eligible && p.index !== null ? new D(p.index) : null)))
  const results = benchmarks.map((b): BenchmarkResult => {
    const prices = cleanPrices(b.prices)
    const inWindow = prices.filter(([t]) => t <= Date.parse(schedule.at(-1)!))
    const firstObservation = inWindow.length ? new Date(inWindow[0]![0]).toISOString() : null
    const obs = schedule.map((t) => observationAt(prices, Date.parse(t), tolerance))
    const points = schedule.map((asOf, i) => ({ asOf, value: null as string | null, price: obs[i] ? String(obs[i]![1]) : null,
      observedAt: obs[i] ? new Date(obs[i]![0]).toISOString() : null }))
    if (!obs[0] || !obs.at(-1)) {
      return { id: b.id, status: inWindow.length ? 'insufficient_history' : 'no_observations', firstObservation, excessReturn: null, points,
        return: null, maximumDrawdown: null, volatility: null, observed: obs.filter(Boolean).length }
    }
    const stats = seriesStats(schedule, obs.map((o) => (o ? new D(o[1]) : null)))
    points.forEach((p, i) => { p.value = stats.points[i]!.value })
    const excess = portfolioStats.return !== null && stats.return !== null ? new D(portfolioStats.return).minus(stats.return) : null
    return { id: b.id, status: 'compared', firstObservation, excessReturn: fmt(excess), points,
      return: stats.return, maximumDrawdown: stats.maximumDrawdown, volatility: stats.volatility, observed: stats.observed }
  })
  return { status: 'compared', start: schedule[0]!, end: schedule.at(-1)!, schedule, portfolio: portfolioStats, benchmarks: results, volatilityConvention: convention }
}
