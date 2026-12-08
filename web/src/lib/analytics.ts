/* Analytical read models for Analytics and Risk, shaped like the backend's Phase 4 contracts (backend/src/analytics/
   contracts.ts): quality-labelled metrics that carry an availability and a reason instead of a default, flow-adjusted
   index and drawdown history, calendar-period returns, trade cohorts, concentration (HHI, effective exposures, top-N
   shares), same-path settlement contributions and resolution buckets.

   In this build they are computed from the bundled read model (lib/finance.ts) and only from what it actually holds:
   weekly valuation snapshots, closed trades and open positions. At Phase 10 the backend's performance and exposure
   responses replace the adapters below (`performanceFromSeries`, `concentration`, `worstPathContributions`,
   `resolutionBuckets`); the presentation reads the same shapes. Nothing here is a second ledger: every input is an
   existing figure, and anything that needs evidence this build doesn't have (daily values, dated investor flows,
   orderbooks) is reported unavailable with its reason. */
import type { ClosedTrade } from '../data/types'
import { daysBetween, isResolved, tradeNet, type EventExposure, type Outcome, type SeriesPoint } from './finance'
import { SETTLEMENT_ASSETS, assetDisplay, knownVenues, orderVenues, venueName } from '../data/venues'

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0)

/* ───────────── Quality-labelled metrics ───────────── */
export type MetricQuality = 'reconstructed' | 'estimate' | 'unavailable'
export interface QualityMetric { value: number | null; availability: 'calculated' | 'unavailable'; reason: string | null; quality: MetricQuality }
const ok = (value: number, quality: MetricQuality = 'estimate'): QualityMetric => ({ value, availability: 'calculated', reason: null, quality })
const na = (reason: string): QualityMetric => ({ value: null, availability: 'unavailable', reason, quality: 'unavailable' })

export interface IndexPoint { date: string; index: number | null; drawdown: number | null }
/** A sampled calendar-month return: the compounded returns of the sampled intervals that END in the month.
 *  `crossesBoundary` is true when one of them started in the previous month, so the value isn't an exact
 *  calendar-month return (no month-boundary valuation exists in the sample, and none is invented). */
export interface PeriodReturn { period: string; value: number | null; partial: boolean; crossesBoundary: boolean; intervals: number }
/** Peak, trough and recovery of the maximum drawdown, all on the flow-adjusted index at the sampled dates. */
export interface DrawdownDetail { peakDate: string; troughDate: string; recoveredOn: string | null }
export interface PerformanceReadModel {
  sampling: 'daily' | 'weekly'
  twr: QualityMetric; annualizedMwr: QualityMetric; annualizedVolatility: QualityMetric; maximumDrawdown: QualityMetric
  /** Same basis as maximumDrawdown; null when it's unavailable or there was no drawdown. */
  drawdownDetail: DrawdownDetail | null
  /** Flow-adjusted index (start = 1) and drawdown from its prior peak at each sampled date. */
  index: IndexPoint[]
  monthly: PeriodReturn[]
}

const BROKEN = 'A valuation in the period is zero or negative, so the return chain breaks'
const SHORT = 'Needs at least two valuations in the period'

/** Flow-adjusted returns from sampled valuations. Each interval's return is (closing value − net external flow) ÷
 *  opening value − 1, so a deposit is never a gain. With weekly snapshots the flow is assumed at the interval end,
 *  which makes this an estimate; the backend uses values immediately before and after each flow. An interval with a
 *  nonpositive opening value breaks the chain: the period's return and maximum drawdown are unavailable (a prefix
 *  isn't presented as the whole period) and later index points are null, never patched or interpolated. Drawdown is
 *  measured at the sampled dates only, so it can understate a deeper intraperiod fall. */
export function performanceFromSeries(pts: SeriesPoint[], sampling: 'daily' | 'weekly' = 'weekly'): PerformanceReadModel {
  const index: IndexPoint[] = []
  const intervals: { start: string; end: string; r: number | null }[] = []
  let idx: number | null = pts.length ? 1 : null, peak = 1, broken = false
  pts.forEach((p, i) => {
    if (i > 0) {
      const prev = pts[i - 1], flow = p.deposits - prev.deposits
      const r = !broken && prev.value > 0 && Number.isFinite(p.value) ? (p.value - flow) / prev.value - 1 : null
      if (r == null) broken = true
      intervals.push({ start: prev.date, end: p.date, r })
      idx = r == null || idx == null ? null : idx * (1 + r)
    }
    if (idx != null) peak = Math.max(peak, idx)
    index.push({ date: p.date, index: idx, drawdown: idx == null ? null : idx / peak - 1 })
  })
  const last = index.at(-1)?.index ?? null
  const short = pts.length < 2
  // Maximum drawdown with its own peak, trough and recovery, all from the index above.
  let detail: DrawdownDetail | null = null
  if (!short && !broken) {
    let troughI = -1, worst = 0
    index.forEach((x, i) => { if ((x.drawdown as number) < worst) { worst = x.drawdown as number; troughI = i } })
    if (troughI >= 0) {
      let peakI = troughI
      while (peakI > 0 && (index[peakI].drawdown as number) < 0) peakI--
      const rec = index.slice(troughI + 1).find((x) => (x.drawdown as number) >= 0)
      detail = { peakDate: index[peakI].date, troughDate: index[troughI].date, recoveredOn: rec?.date ?? null }
    }
  }
  const monthsMap = new Map<string, { rs: (number | null)[]; crossing: boolean }>()
  for (const iv of intervals) {
    const m = iv.end.slice(0, 7), g = monthsMap.get(m) ?? { rs: [], crossing: false }
    g.rs.push(iv.r); g.crossing ||= iv.start.slice(0, 7) !== m; monthsMap.set(m, g)
  }
  const keys = [...monthsMap.keys()]
  const monthly: PeriodReturn[] = keys.map((m, i) => {
    const { rs, crossing } = monthsMap.get(m)!
    const value = rs.some((r) => r == null) ? null : rs.reduce<number>((a, r) => a * (1 + (r as number)), 1) - 1
    return { period: m, value, partial: i === 0 || i === keys.length - 1, crossesBoundary: crossing, intervals: rs.length }
  })
  return {
    sampling,
    twr: short ? na(SHORT) : broken ? na(BROKEN) : ok((last as number) - 1),
    annualizedMwr: na('Needs dated investor cash flows from the accounting service'),
    annualizedVolatility: sampling === 'daily' && !broken && intervals.length >= 2 ? ok(stdev(intervals.map((x) => x.r as number)) * Math.sqrt(365)) : na(sampling === 'daily' ? 'Needs two or more complete daily intervals' : 'Needs daily valuations'),
    maximumDrawdown: short ? na(SHORT) : broken ? na(BROKEN) : ok(Math.min(0, ...index.map((x) => x.drawdown as number))),
    drawdownDetail: detail, index, monthly,
  }
}
function stdev(xs: number[]) {
  const m = sum(xs, (x) => x) / xs.length
  return Math.sqrt(sum(xs, (x) => (x - m) ** 2) / (xs.length - 1))
}

/* ───────────── Trade cohorts ───────────── */
export const COHORT_DIMS = ['Entry price', 'Side', 'Category', 'Platform', 'Holding period', 'Position size', 'Exit type', 'Liquidity role'] as const
export type CohortDim = (typeof COHORT_DIMS)[number]
export interface Cohort {
  key: string; label: string; trades: ClosedTrade[]
  /** Closed trades in the cohort; resolved = settled at $1 or $0 (exits before resolution excluded). */
  n: number; resolved: number; wins: number; winRate: number | null
  net: number; fees: number; notional: number
  /** Net P&L ÷ entry notional (shares × entry price). */
  returnOnEntry: number | null
  avgGain: number | null; avgLoss: number | null
  /** Entry-price cohorts only: the average entry price of resolved trades (the market's price, not a forecast). */
  impliedWinRate: number | null
}
/** Entry-price bands (lower bound inclusive, upper exclusive): finer at the extremes, where longshots and favourites sit. */
export const ENTRY: [number, number, string][] = [[0, 0.1, 'Under 0.10'], [0.1, 0.2, '0.10 to under 0.20'], [0.2, 0.4, '0.20 to under 0.40'], [0.4, 0.6, '0.40 to under 0.60'], [0.6, 0.8, '0.60 to under 0.80'], [0.8, 0.9, '0.80 to under 0.90'], [0.9, Infinity, '0.90 and above']]
const HOLD: [number, number, string][] = [[0, 7, 'Under 7 days'], [7, 31, '7 to 30 days'], [31, 91, '31 to 90 days'], [91, Infinity, 'Over 90 days']]
/** Entry notional in each trade's own settlement asset (USD, USDC or pUSD), not converted. */
const SIZE: [number, number, string][] = [[0, 250, 'Under 250'], [250, 1000, '250 to under 1,000'], [1000, 5000, '1,000 to under 5,000'], [5000, Infinity, '5,000 and above']]
export const notionalOf = (t: ClosedTrade) => t.shares * t.entry
/** Days from open to close, or null when either date is missing or invalid (never a zero-day holding). */
export const holdingDays = (t: ClosedTrade): number | null => {
  const ok = (d: string | undefined) => !!d && !Number.isNaN(Date.parse(d))
  if (!ok(t.opened) || !ok(t.closed)) return null
  const d = daysBetween(t.opened, t.closed)
  return d >= 0 ? d : null
}

function keyOf(t: ClosedTrade, d: CohortDim): [string, string, number] {
  switch (d) {
    case 'Entry price': { const i = ENTRY.findIndex(([lo, hi]) => t.entry >= lo && t.entry < hi); return i < 0 ? ['unknown', 'Unknown entry price', 99] : [String(i), ENTRY[i][2], i] }
    case 'Side': return [t.side, t.side, t.side === 'YES' ? 0 : 1]
    case 'Category': return [t.category, t.category, 0]
    case 'Platform': return [t.platform, venueName(t.platform), orderVenues([t.platform, ...knownVenues().map((v) => v.id)]).indexOf(t.platform)]
    case 'Holding period': { const h = holdingDays(t); if (h == null) return ['unknown', 'Unknown dates', 99]; const i = HOLD.findIndex(([lo, hi]) => h >= lo && h < hi); return [String(i), HOLD[i][2], i] }
    case 'Position size': {
      // Bands are per settlement asset: USD, USDC and pUSD amounts are never put on one scale.
      const v = notionalOf(t), asset = t.denomination
      if (!Number.isFinite(v)) return ['unknown', 'Unknown size', 999]
      const i = SIZE.findIndex(([lo, hi]) => v >= lo && v < hi), ai = asset ? Object.keys(SETTLEMENT_ASSETS).indexOf(asset) : 9
      return [`${asset ?? '?'}:${i}`, `${SIZE[i][2]} ${asset ? assetDisplay(asset) : '(asset unknown)'}`, (ai < 0 ? 8 : ai) * 10 + i]
    }
    case 'Liquidity role': return t.liquidity ? [t.liquidity, t.liquidity === 'maker' ? 'Maker (added liquidity)' : 'Taker (took liquidity)', t.liquidity === 'maker' ? 0 : 1] : ['unknown', 'Role not reported', 9]
    case 'Exit type': return [t.outcome, t.outcome === 'Closed early' ? 'Sold before resolution' : t.outcome === 'Won' ? 'Resolved in your favour' : 'Resolved against you', ['Won', 'Lost', 'Closed early'].indexOf(t.outcome)]
  }
}
export function cohorts(trades: ClosedTrade[], d: CohortDim): Cohort[] {
  const groups = new Map<string, { label: string; order: number; trades: ClosedTrade[] }>()
  for (const t of trades) { const [k, label, order] = keyOf(t, d); const g = groups.get(k) ?? { label, order, trades: [] }; g.trades.push(t); groups.set(k, g) }
  const out = [...groups.entries()].map(([key, g]): Cohort => {
    const ts = g.trades, rs = ts.filter(isResolved), wins = rs.filter((t) => t.outcome === 'Won').length
    const nets = ts.map(tradeNet), gains = nets.filter((x) => x > 0), losses = nets.filter((x) => x < 0)
    const notional = sum(ts, notionalOf), net = sum(nets, (x) => x)
    return {
      key, label: g.label, trades: ts, n: ts.length, resolved: rs.length, wins, winRate: rs.length ? wins / rs.length : null,
      net, fees: sum(ts, (t) => t.fees), notional, returnOnEntry: notional > 0 ? net / notional : null,
      avgGain: gains.length ? sum(gains, (x) => x) / gains.length : null, avgLoss: losses.length ? sum(losses, (x) => x) / losses.length : null,
      impliedWinRate: d === 'Entry price' && rs.length ? sum(rs, (t) => t.entry) / rs.length : null,
    }
  })
  const order = new Map([...groups.entries()].map(([k, g]) => [k, g.order]))
  return d === 'Category' ? out.sort((a, b) => b.net - a.net) : out.sort((a, b) => order.get(a.key)! - order.get(b.key)!)
}

/* ───────────── Calibration (resolved trades only) ───────────── */
export interface CalibrationBin { key: string; label: string; lo: number; hi: number; side: 'YES' | 'NO' | 'All'
  /** Resolved trades in the bin; exits before resolution are a separate population and never enter. */
  n: number; wins: number
  /** Average entry price of those trades: the market's price when you entered, not a probability Scevia estimates. */
  avgEntry: number | null
  /** Observed share settled in your favour. Null without resolved trades. */
  observed: number | null
  /** observed − avgEntry, in probability points. Null when either is unavailable. */
  gap: number | null
  limited: boolean }
/** Under this many resolved trades a bin is flagged as a limited sample. */
export const CALIBRATION_MIN = 30
/** Reliability table of your own resolved trades: in each entry-price band, the average price paid against how often
 *  the outcome you bought settled in your favour. With `bySide`, YES and NO purchases are kept in matched bins. */
export function calibration(trades: ClosedTrade[], bySide = false): CalibrationBin[] {
  const rs = trades.filter((t) => isResolved(t) && Number.isFinite(t.entry))
  const sides: ('YES' | 'NO' | 'All')[] = bySide ? ['YES', 'NO'] : ['All']
  return sides.flatMap((side) => ENTRY.map(([lo, hi, label], i) => {
    const ts = rs.filter((t) => (side === 'All' || t.side === side) && t.entry >= lo && t.entry < hi)
    const wins = ts.filter((t) => t.outcome === 'Won').length
    const avgEntry = ts.length ? sum(ts, (t) => t.entry) / ts.length : null, observed = ts.length ? wins / ts.length : null
    return { key: `${side}:${i}`, label, lo, hi, side, n: ts.length, wins, avgEntry, observed, gap: avgEntry == null || observed == null ? null : observed - avgEntry, limited: ts.length < CALIBRATION_MIN }
  }))
}

/* ───────────── Composition and overlap ───────────── */
export interface CompositionInput { key: string; label: string; amount: number | null; ids: string[] }
export interface CompositionRow extends CompositionInput { weight: number | null }
export interface Composition { rows: CompositionRow[]; denominator: number | null; missing: number; complete: boolean; concentration: Concentration | null }
/** Groups items into rows of known amounts and weights over the known total. An item without an amount is counted,
 *  never summed; a row with no known amount has no weight (unavailable), unlike a confirmed zero. Largest first. */
export function composition(items: CompositionInput[]): Composition {
  const groups = new Map<string, { label: string; values: (number | null)[]; ids: string[] }>()
  for (const it of items) { const g = groups.get(it.key) ?? { label: it.label, values: [], ids: [] }; g.values.push(it.amount); g.ids.push(...it.ids); groups.set(it.key, g) }
  const rows = [...groups.entries()].map(([key, g]) => { const k = knownSubtotal(g.values); return { key, label: g.label, ids: g.ids, amount: k.missing === g.values.length ? null : k.value, missing: k.missing } })
  const conc = concentration(rows.map((r) => ({ value: r.amount })))
  const missing = sum(rows, (r) => r.missing)
  const denominator = conc?.denominator ?? null
  return { rows: rows.map(({ missing: _m, ...r }) => ({ ...r, weight: r.amount != null && denominator ? r.amount / denominator : null })).sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1)),
    denominator, missing, complete: missing === 0, concentration: conc }
}
/** Weight overlap of two compositions on the same dimension and basis: O(A, B) = Σ min(wA, wB) over every key, from 0
 *  (nothing in common) to 1 (identical weights). Unavailable when either side lacks a complete positive denominator.
 *  Keys that aren't `comparable` (Unclassified, "Multiple …", "None") never count as shared: an unknown on both sides
 *  isn't evidence of the same exposure. */
export function weightOverlap(a: Composition, b: Composition, comparable: (key: string) => boolean = () => true): { value: number; shared: { key: string; label: string; a: number; b: number; overlap: number }[] } | null {
  if (!a.complete || !b.complete || !a.denominator || !b.denominator) return null
  const wb = new Map(b.rows.map((r) => [r.key, r.weight ?? 0]))
  const shared = a.rows.flatMap((r) => { const x = r.weight ?? 0, y = wb.get(r.key) ?? 0; return comparable(r.key) && x > 0 && y > 0 ? [{ key: r.key, label: r.label, a: x, b: y, overlap: Math.min(x, y) }] : [] })
  return { value: sum(shared, (r) => r.overlap), shared: shared.sort((p, q) => q.overlap - p.overlap) }
}

/* ───────────── Trailing and rolling returns (sampled index) ───────────── */
/** Trailing windows: fixed day counts, year to date (from the last 31 Dec on or before) and the whole history. */
export const TRAILING = [['7D', 7], ['30D', 30], ['90D', 90], ['6M', 182], ['YTD', 'ytd'], ['1Y', 365], ['All', 'all']] as const
export interface TrailingReturn { window: string; days: number | null; from: string | null; value: number | null; reason: string | null }
/** Return over each trailing window on the flow-adjusted index: the sampled point on or before the window start to the
 *  last point. Unavailable when the history doesn't reach the window start or either point is broken; never annualized. */
export function trailingReturns(index: IndexPoint[]): TrailingReturn[] {
  const last = index.at(-1)
  return TRAILING.map(([window, span]) => {
    const days = typeof span === 'number' ? span : null
    if (!last || last.index == null) return { window, days, from: null, value: null, reason: 'No valuation at the end of the period' }
    const start = span === 'all' ? index[0].date : span === 'ytd' ? `${Number(last.date.slice(0, 4)) - 1}-12-31` : new Date(Date.parse(`${last.date}T00:00:00Z`) - span * 86400000).toISOString().slice(0, 10)
    const base = span === 'all' ? index[0] : [...index].reverse().find((p) => p.date <= start)
    if (!base || base === last) return { window, days, from: null, value: null, reason: 'History doesn’t reach the window start' }
    // The sampled start may precede the window start, but not by so much that the window means something else.
    if (days != null && (Date.parse(`${start}T00:00:00Z`) - Date.parse(`${base.date}T00:00:00Z`)) / 86400000 > Math.max(7, days * 0.25)) return { window, days, from: null, value: null, reason: 'No sampled valuation near the window start' }
    if (base.index == null) return { window, days, from: base.date, value: null, reason: 'The return chain is broken in this window' }
    return { window, days, from: base.date, value: last.index / base.index - 1, reason: null }
  })
}
/** Rolling return over `steps` sampled intervals at each point that has a full window behind it. */
export function rollingReturns(index: IndexPoint[], steps: number): { date: string; value: number | null }[] {
  return index.slice(steps).map((p, i) => { const b = index[i]; return { date: p.date, value: p.index == null || b.index == null ? null : p.index / b.index - 1 } })
}
/** Summary of rolling windows: latest, average, highest and lowest over windows with a value; broken windows are counted. */
export function rollingStats(rs: { date: string; value: number | null }[]) {
  const v = rs.flatMap((r) => (r.value == null ? [] : [r.value]))
  return { count: v.length, unavailable: rs.length - v.length, latest: rs.at(-1)?.value ?? null, average: v.length ? sum(v, (x) => x) / v.length : null,
    high: v.length ? Math.max(...v) : null, low: v.length ? Math.min(...v) : null }
}

/* ───────────── Trade analysis ───────────── */
export const RETURN_BINS: [number, number, string][] = [[-Infinity, -0.5, 'Below −50%'], [-0.5, -0.1, '−50% to −10%'], [-0.1, 0.1, '−10% to +10%'], [0.1, 0.5, '+10% to +50%'], [0.5, 1, '+50% to +100%'], [1, Infinity, 'Above +100%']]
export function returnDistribution(trades: ClosedTrade[]) {
  const rets = trades.flatMap((t) => (notionalOf(t) > 0 ? [{ t, r: tradeNet(t) / notionalOf(t) }] : []))
  return { excluded: trades.length - rets.length, bins: RETURN_BINS.map(([lo, hi, label]) => { const ts = rets.filter((x) => x.r >= lo && x.r < hi).map((x) => x.t); return { label, n: ts.length, net: sum(ts, tradeNet), trades: ts } }) }
}
export function activityByMonth(trades: ClosedTrade[]) {
  const m = new Map<string, ClosedTrade[]>()
  for (const t of trades) { const k = t.closed.slice(0, 7); m.set(k, [...(m.get(k) ?? []), t]) }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, ts]) => ({ month, n: ts.length, notional: sum(ts, notionalOf), fees: sum(ts, (t) => t.fees), net: sum(ts, tradeNet), trades: ts }))
}
/** Stable market identity: the canonical id when the source gives one, otherwise platform + title, so markets with
 *  the same title on different platforms (or different ids) stay distinct. */
export const marketKey = (t: ClosedTrade) => (t.marketId ? `${t.platform}:${t.marketId}` : `${t.platform}|${t.market}`)
export function byMarket(trades: ClosedTrade[]) {
  const m = new Map<string, ClosedTrade[]>()
  for (const t of trades) { const k = marketKey(t); m.set(k, [...(m.get(k) ?? []), t]) }
  return [...m.entries()].map(([key, ts]) => ({ key, market: ts[0].market, platform: ts[0].platform, n: ts.length, net: sum(ts, tradeNet), fees: sum(ts, (t) => t.fees), trades: ts })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
}
/** Fees ÷ entry notional. Unavailable when any fee is an estimate the source didn't report, or there's no notional. */
export function feeBurden(trades: ClosedTrade[]): QualityMetric {
  const notional = sum(trades, notionalOf)
  if (!trades.length || notional <= 0) return na('No closed trades in this period')
  const v = sum(trades, (t) => t.fees) / notional
  return trades.some((t) => !t.feeKnown) ? { ...ok(v), quality: 'estimate', reason: 'Includes estimated fees' } : ok(v, 'reconstructed')
}

/* ───────────── Concentration ───────────── */
export interface Concentration {
  /** Sum of known values. When `missing` > 0 it's a known subtotal, not the whole exposure. */
  denominator: number; hhi: number; effective: number; top: { count: number; weight: number }[]
  /** Rows with a confirmed value (zero included) and rows whose value is missing or not a finite number. */
  known: number; missing: number; complete: boolean
}
/** HHI over known values (a confirmed zero is known and weighs nothing; a missing or nonfinite value is counted as
 *  missing, never as zero), the effective number of exposures (1 ÷ HHI) and top-N shares, all from the same known
 *  inputs. Effective exposures aren't independent risks: it's only a size spread. Null without a positive total. */
export function concentration(rows: { value: number | null }[], tops = [1, 3, 5]): Concentration | null {
  const known = rows.map((r) => r.value).filter((v): v is number => v != null && Number.isFinite(v) && v >= 0)
  const denominator = sum(known, (v) => v)
  if (!known.length || denominator <= 0) return null
  const w = known.map((v) => v / denominator).sort((a, b) => b - a)
  const hhi = sum(w, (x) => x * x), missing = rows.length - known.length
  return { denominator, hhi, effective: 1 / hhi, top: tops.map((n) => ({ count: n, weight: sum(w.slice(0, n), (x) => x) })), known: known.length, missing, complete: missing === 0 }
}
/** Sum of a group's values on one basis: the known subtotal, how many values are missing, and whether it's complete.
 *  Missing or nonfinite values never contaminate the subtotal. */
export function knownSubtotal(values: (number | null | undefined)[]) {
  const ok = values.filter((v): v is number => v != null && Number.isFinite(v))
  return { value: sum(ok, (v) => v), missing: values.length - ok.length, complete: ok.length === values.length }
}

/* ───────────── Settlement ───────────── */
/** Each event's settlement P&L under one joint outcome (the portfolio's worst or best feasible path). The
 *  contributions add up to that path's total; they're never each event's own worst case. */
export function pathContributions(exps: EventExposure[], path: Record<string, Outcome>) {
  return exps.filter((e) => path[e.event.id]).map((e) => ({ e, outcome: path[e.event.id], pnl: e.pnl[path[e.event.id]] })).sort((a, b) => a.pnl - b.pnl)
}

/* ───────────── Resolution timing ───────────── */
export const TIMING_BUCKETS = ['Overdue', 'Within 30 days', '31 to 90 days', '91 to 365 days', 'Later', 'No date'] as const
/** Capital committed by scheduled resolution date. Overdue: the scheduled date has passed and the market isn't
 *  settled in the data. A schedule says nothing about when cash becomes available. */
export function resolutionBuckets(exps: EventExposure[], today: string) {
  const bucket = (e: EventExposure) => {
    if (!e.resolves) return 'No date'
    const d = daysBetween(today, e.resolves)
    return d < 0 ? 'Overdue' : d <= 30 ? 'Within 30 days' : d <= 90 ? '31 to 90 days' : d <= 365 ? '91 to 365 days' : 'Later'
  }
  return TIMING_BUCKETS.map((label) => { const es = exps.filter((e) => bucket(e) === label); return { label, n: es.length, cost: sum(es, (e) => e.cost), exps: es } })
}

/** Gross payout, settlement P&L against cost and change from current value for the whole portfolio under one joint
 *  outcome. Holdings whose event isn't in the path have no supported settlement here and are counted, not valued. */
export function pathSummary(hs: { eventId: string; side: string; shares: number; cost: number; mark: number | null }[], path: Record<string, Outcome>) {
  const held = hs.filter((h) => h.shares > 0), inPath = held.filter((h) => path[h.eventId])
  const payout = sum(inPath, (h) => (h.side === path[h.eventId] ? h.shares : 0))
  const cost = sum(inPath, (h) => h.cost)
  const value = inPath.some((h) => h.mark == null) ? null : sum(inPath, (h) => h.shares * (h.mark as number))
  const unsupported = held.length - inPath.length
  return { payout, pnl: payout - cost, value, change: value == null ? null : payout - value, unsupported, complete: unsupported === 0 }
}

/* ───────────── Drawdown episodes ───────────── */
export interface DrawdownEpisode { peakDate: string; troughDate: string; recoveredOn: string | null; depth: number; days: number }
/** Every fall of the flow-adjusted index below a prior peak, from that peak to its trough and recovery (or still
 *  open at the end), deepest first. Same basis and sampling as `maximumDrawdown`; nothing when the chain is broken
 *  (any null point), so a partial history never yields episodes for the whole period. */
export function drawdownEpisodes(index: IndexPoint[]): DrawdownEpisode[] {
  if (index.length < 2 || index.some((p) => p.index == null || p.drawdown == null)) return []
  const out: DrawdownEpisode[] = []
  let peak = 0, cur: { peak: number; trough: number } | null = null
  index.forEach((p, i) => {
    const dd = p.drawdown as number
    if (dd >= 0) {
      if (cur) { out.push(ep(cur.peak, cur.trough, i)); cur = null }
      peak = i
    } else {
      if (!cur) cur = { peak, trough: i }
      else if (dd < (index[cur.trough].drawdown as number)) cur.trough = i
    }
  })
  if (cur) out.push(ep((cur as { peak: number }).peak, (cur as { trough: number }).trough, null))
  return out.sort((a, b) => a.depth - b.depth)
  function ep(pk: number, tr: number, rec: number | null): DrawdownEpisode {
    const end = rec == null ? index[index.length - 1].date : index[rec].date
    return { peakDate: index[pk].date, troughDate: index[tr].date, recoveredOn: rec == null ? null : index[rec].date, depth: index[tr].drawdown as number, days: daysBetween(index[pk].date, end) }
  }
}

/* ───────────── Attribution bridge ───────────── */
export interface BridgeStep { key: 'realizedGross' | 'closedFees' | 'unrealized' | 'net'; label: string; value: number; total?: boolean }
/** Net P&L for a period as additive steps: realized before fees, fees on closed trades, change in unrealized (which
 *  already includes purchase fees on positions still open, so they aren't subtracted again), and the net total. The
 *  steps reconcile exactly to net P&L; deposits and withdrawals never appear. */
export function attributionBridge(s: { realized: number; unrealizedChange: number; netPnl: number; trades: ClosedTrade[] }): BridgeStep[] {
  const closedFees = sum(s.trades, (t) => t.fees)
  return [
    { key: 'realizedGross', label: 'Realized before fees', value: s.realized + closedFees },
    { key: 'closedFees', label: 'Fees on closed trades', value: -closedFees },
    { key: 'unrealized', label: 'Change in unrealized', value: s.unrealizedChange },
    { key: 'net', label: 'Net P&L', value: s.netPnl, total: true },
  ]
}

/** Pearson correlation of two equal-length samples. Null when either has no variance or fewer than two points. */
export function pearson(xs: number[], ys: number[]): number | null {
  const n = xs.length
  if (n < 2 || ys.length !== n) return null
  const mx = xs.reduce((a, x) => a + x, 0) / n, my = ys.reduce((a, y) => a + y, 0) / n
  let sxy = 0, sxx = 0, syy = 0
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null
}
