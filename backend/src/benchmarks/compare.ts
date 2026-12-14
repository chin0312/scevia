/*
 * Benchmark comparison: the portfolio's flow-adjusted (time-weighted) return index against external asset price
 * returns, over one common observation schedule. Pure: no I/O, no provider or owner state.
 *
 * Schedule: the portfolio's own reporting points (the period opening instant, each UTC day end and the cutoff). A
 * benchmark price for point t is the latest provider observation at or before t, no older than `tolerance` ms. A later
 * observation is never used, and nothing is interpolated: a point without an eligible observation is a gap.
 * Returns: price(t) / price(start) - 1 for a benchmark (a price return: no dividends, distributions or yield), and
 * index(t) / index(start) - 1 for the portfolio (its cumulative index rebased to the comparison start, never a
 * difference of cumulative percentages). Excess return is the portfolio's return minus the benchmark's, in percentage
 * points. Drawdown and volatility use the same schedule; each is reported only when its own inputs are complete, with
 * a reason otherwise. Every emitted number is finite: an unavailable value is null, a complete loss is exactly -1.
 */
import { Decimal } from 'decimal.js'

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN })
type Dec = InstanceType<typeof D>
const DAY = 86_400_000

export interface PortfolioPoint { asOf: string; eligible: boolean; index: string | null }
export interface BenchmarkInput { id: string; prices: ReadonlyArray<readonly [number, number]> }
/** Minimum consecutive daily intervals before annualized volatility is reported. */
export const VOLATILITY_MIN_INTERVALS = 30
/** Continuously traded assets (and the portfolio's daily index) annualize over calendar days. */
export const ANNUALIZATION_DAYS = 365

export type StatReason = 'observation_gaps' | 'insufficient_duration' | 'complete_loss' | null
export interface SeriesPoint { asOf: string; value: string | null }
export interface SeriesStats {
  return: string | null
  maximumDrawdown: string | null; maximumDrawdownReason: StatReason
  volatility: string | null; volatilityReason: StatReason
  /** Schedule points with an eligible value, of `scheduled`. Partial coverage is reported, never implied complete. */
  observed: number; scheduled: number
}
export type BenchmarkStatus =
  | 'compared' // opening and ending references exist; intermediate gaps may remain (observed < scheduled)
  | 'missing_opening' // no eligible price at the opening; `suggestedFrom` when a later start would resolve it
  | 'missing_ending' // no eligible price at the comparison end; `suggestedThrough` when an earlier end would resolve it
  | 'no_observations' // no provider observation within the comparison interval
  | 'not_compared' // the portfolio's own return is unavailable, so nothing is compared
export interface BenchmarkResult extends SeriesStats {
  id: string
  status: BenchmarkStatus
  /** First and last provider observations inside the comparison interval [start - tolerance, end]. */
  firstObservation: string | null; lastObservation: string | null
  /** UTC date (YYYY-MM-DD) whose 00:00 opening would have an eligible price, strictly before the end date. */
  suggestedFrom: string | null
  /** Latest schedule point after the opening with an eligible price (a shorter common interval). */
  suggestedThrough: string | null
  excessReturn: string | null
  points: Array<SeriesPoint & { price: string | null; observedAt: string | null }>
}
export interface Comparison {
  status: 'compared' | 'portfolio_return_unavailable'
  portfolioReason: 'opening_not_eligible' | 'no_eligible_point_after_opening' | 'nonpositive_opening_index' | null
  start: string | null; end: string | null
  /** The requested cutoff; `end` precedes it when the portfolio's latest eligible return is earlier. */
  requestedEnd: string | null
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

/** A finite, non-negative decimal level, or null (unavailable). Zero is a valid level: a complete loss. */
export function level(value: string | number | null | undefined): Dec | null {
  if (value === null || value === undefined || value === '') return null
  try {
    const d = new D(value)
    return d.isFinite() && !d.isNegative() ? d : null
  } catch { return null }
}

const fmt = (d: Dec | null) => (d === null || !d.isFinite() ? null : d.toFixed())
const isDayEnd = (t: string) => t.endsWith('T23:59:59.999Z')

/** Statistics of a level series on the schedule. The first level is the base and must be positive. */
export function seriesStats(schedule: string[], levels: Array<Dec | null>): SeriesStats & { points: SeriesPoint[] } {
  const base = levels[0] && levels[0].gt(0) ? levels[0] : null
  const points = schedule.map((asOf, i) => ({ asOf, value: base && levels[i] ? fmt(levels[i]!.div(base).minus(1)) : null }))
  const last = levels.at(-1) ?? null
  const observed = levels.filter((l) => l !== null).length
  const complete = base !== null && observed === levels.length
  let maximumDrawdown: Dec | null = null
  if (complete) {
    let peak = base!
    maximumDrawdown = new D(0)
    for (const l of levels as Dec[]) {
      if (l.gt(peak)) peak = l
      const dd = l.div(peak).minus(1)
      if (dd.lt(maximumDrawdown)) maximumDrawdown = dd
    }
  }
  let volatility: Dec | null = null
  let volatilityReason: StatReason = complete ? null : 'observation_gaps'
  if (complete) {
    const daily: Dec[] = []
    for (let i = 1; i < schedule.length && volatilityReason === null; i++) {
      const a = schedule[i - 1]!, b = schedule[i]!
      if (!(isDayEnd(a) && isDayEnd(b) && Date.parse(b) - Date.parse(a) === DAY)) continue
      // A return after a complete loss is undefined: the level it would divide by is zero.
      if (levels[i - 1]!.isZero()) volatilityReason = 'complete_loss'
      else daily.push(levels[i]!.div(levels[i - 1]!).minus(1))
    }
    if (volatilityReason === null && daily.length < VOLATILITY_MIN_INTERVALS) volatilityReason = 'insufficient_duration'
    if (volatilityReason === null) {
      const mean = daily.reduce((s, r) => s.plus(r), new D(0)).div(daily.length)
      const variance = daily.reduce((s, r) => s.plus(r.minus(mean).pow(2)), new D(0)).div(daily.length - 1)
      volatility = variance.sqrt().times(new D(ANNUALIZATION_DAYS).sqrt())
    }
  }
  return { points, return: base && last ? fmt(last.div(base).minus(1)) : null,
    maximumDrawdown: fmt(maximumDrawdown), maximumDrawdownReason: complete ? null : 'observation_gaps',
    volatility: fmt(volatility), volatilityReason: volatility ? null : volatilityReason, observed, scheduled: levels.length }
}

const convention = { intervals: 'consecutive_utc_day_ends', estimator: 'sample_standard_deviation_of_simple_returns',
  annualizationDays: ANNUALIZATION_DAYS, minimumIntervals: VOLATILITY_MIN_INTERVALS } as const
const noStats = (scheduled: number) => ({ return: null, maximumDrawdown: null, maximumDrawdownReason: null, volatility: null, volatilityReason: null, observed: 0, scheduled })

/**
 * Compare the portfolio with each benchmark over one effective interval: from the period opening to the latest point
 * where the portfolio's return is eligible. Every series uses that interval; a benchmark without an eligible price at
 * its opening or end is not compared, and gets a recovery hint only when a different period would genuinely resolve it.
 */
export function compareBenchmarks(portfolio: PortfolioPoint[], benchmarks: BenchmarkInput[], tolerance: number, convert?: (price: number, at: string) => string | null): Comparison {
  const sorted = [...portfolio].sort((a, b) => a.asOf.localeCompare(b.asOf))
  const opening = sorted[0]
  const requestedEnd = sorted.at(-1)?.asOf ?? null
  const usable = (p: PortfolioPoint) => p.eligible && level(p.index) !== null
  let endIndex = -1
  for (let i = sorted.length - 1; i > 0; i--) if (usable(sorted[i]!)) { endIndex = i; break }
  const portfolioReason = !opening || !usable(opening) ? 'opening_not_eligible' as const
    : !level(opening.index)!.gt(0) ? 'nonpositive_opening_index' as const
    : endIndex < 1 ? 'no_eligible_point_after_opening' as const : null
  if (portfolioReason) {
    return { status: 'portfolio_return_unavailable', portfolioReason, start: opening?.asOf ?? null, end: null, requestedEnd, schedule: [],
      portfolio: { ...noStats(0), points: [] }, volatilityConvention: convention,
      benchmarks: benchmarks.map((b) => ({ ...noStats(0), id: b.id, status: 'not_compared', firstObservation: null, lastObservation: null,
        suggestedFrom: null, suggestedThrough: null, excessReturn: null, points: [] })) }
  }
  const window = sorted.slice(0, endIndex + 1)
  const schedule = window.map((p) => p.asOf)
  const start = Date.parse(schedule[0]!), end = Date.parse(schedule.at(-1)!)
  const portfolioStats = seriesStats(schedule, window.map((p) => (p.eligible ? level(p.index) : null)))
  const results = benchmarks.map((b): BenchmarkResult => {
    const prices = cleanPrices(b.prices)
    // Only observations that could stand for a point of this interval: cached provider windows reach further.
    const inPeriod = prices.filter(([t]) => t >= start - tolerance && t <= end)
    const firstObservation = inPeriod.length ? new Date(inPeriod[0]![0]).toISOString() : null
    const lastObservation = inPeriod.length ? new Date(inPeriod.at(-1)![0]).toISOString() : null
    const quoteAt = (at: string) => {
      const observation = observationAt(prices, Date.parse(at), tolerance)
      if (!observation) return null
      const price = convert ? convert(observation[1], at) : String(observation[1])
      return price === null ? null : { price, observedAt: new Date(observation[0]).toISOString() }
    }
    const obs = schedule.map(quoteAt)
    const points = schedule.map((asOf, i) => ({ asOf, value: null as string | null, price: obs[i]?.price ?? null,
      observedAt: obs[i]?.observedAt ?? null }))
    const observed = obs.filter(Boolean).length
    const base = { ...noStats(schedule.length), observed, id: b.id, firstObservation, lastObservation, suggestedFrom: null as string | null,
      suggestedThrough: null as string | null, excessReturn: null, points }
    if (!inPeriod.length) return { ...base, status: 'no_observations' }
    if (!obs[0]) {
      // A later UTC-day opening is covered when the first in-period observation is at or before its midnight.
      const day = Math.ceil(inPeriod[0]![0] / DAY) * DAY
      const endDay = Math.floor(end / DAY) * DAY
      const covered = quoteAt(new Date(day).toISOString()) !== null && quoteAt(new Date(end).toISOString()) !== null
      return { ...base, status: 'missing_opening', suggestedFrom: covered && day < endDay ? new Date(day).toISOString().slice(0, 10) : null }
    }
    if (!obs.at(-1)) {
      let last = -1
      for (let i = obs.length - 2; i > 0; i--) if (obs[i]) { last = i; break }
      return { ...base, status: 'missing_ending', suggestedThrough: last > 0 ? schedule[last]! : null }
    }
    const stats = seriesStats(schedule, obs.map((o) => level(o?.price)))
    points.forEach((p, i) => { p.value = stats.points[i]!.value })
    const excess = portfolioStats.return !== null && stats.return !== null ? new D(portfolioStats.return).minus(stats.return) : null
    const { points: _unused, ...rest } = stats
    return { ...base, ...rest, status: 'compared', excessReturn: fmt(excess) }
  })
  return { status: 'compared', portfolioReason: null, start: schedule[0]!, end: schedule.at(-1)!, requestedEnd, schedule,
    portfolio: portfolioStats, benchmarks: results, volatilityConvention: convention }
}
