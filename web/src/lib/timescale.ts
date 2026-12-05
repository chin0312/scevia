/* Pure helpers for time-aware charts. Positions come from actual observation dates (UTC), never array indexes, so
   irregular, missing and differently sampled series line up on one axis. Unavailable values break the line instead of
   being interpolated, a single point or a flat series never divides by zero, and observation timestamps are kept
   separate from the chart's own ticks. */

export interface TimePoint { t: string; v: number | null }
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000
/** Milliseconds for a date (`YYYY-MM-DD`, read as UTC midnight) or a full ISO timestamp (with its offset or `Z`). */
export const toMs = (iso: string) => Date.parse(iso.length <= 10 ? `${iso}T00:00:00Z` : iso)
/** Full UTC ISO timestamp. Time of day is always kept. */
export const toIso = (ms: number) => new Date(ms).toISOString()
/** An instant written in the same precision as `like`: a date stays a date when the instant is UTC midnight, otherwise
 *  the full timestamp is kept (never truncated to a day). */
export const isoLike = (ms: number, like: string) => (like.length <= 10 && ms % DAY === 0 ? toIso(ms).slice(0, 10) : toIso(ms))
/** True when the string carries a time of day (not just a date). */
export const hasTime = (iso: string) => iso.length > 10

/** Time domain covering every point (and an explicit domain if given). One instant is widened by a day each side. */
export function timeDomain(series: TimePoint[][], explicit?: [string, string]): [number, number] {
  const ts = series.flat().map((p) => toMs(p.t)).filter(Number.isFinite)
  let lo = explicit ? toMs(explicit[0]) : Math.min(...ts), hi = explicit ? toMs(explicit[1]) : Math.max(...ts)
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { const now = Date.now(); lo = now - DAY; hi = now + DAY }
  if (hi <= lo) { lo -= DAY; hi += DAY }
  return [lo, hi]
}
/** Linear map from a time domain to pixels. */
export const scaleTime = ([lo, hi]: [number, number], [x0, x1]: [number, number]) => (t: number) => x0 + ((t - lo) / (hi - lo)) * (x1 - x0)

/** A value domain with headroom. Zero is included when asked; a flat or single value gets a symmetric pad. */
export function valueDomain(values: (number | null)[], includeZero = true): [number, number] {
  const vs = values.filter((v): v is number => v != null && Number.isFinite(v))
  let lo = Math.min(...vs, ...(includeZero ? [0] : [])), hi = Math.max(...vs, ...(includeZero ? [0] : []))
  if (!vs.length && !includeZero) return [0, 1]
  if (hi === lo) { const pad = Math.abs(hi) * 0.1 || 1; lo -= pad; hi += pad }
  return [lo, hi]
}
/** About `count` round ticks covering [lo, hi]; the domain is extended to the outer ticks. */
export function niceTicks(lo: number, hi: number, count = 5): { ticks: number[]; lo: number; hi: number } {
  const raw = (hi - lo) / Math.max(1, count), mag = 10 ** Math.floor(Math.log10(raw || 1)), norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = a; v <= b + step / 2; v += step) ticks.push(Number(v.toFixed(10)))
  return { ticks, lo: a, hi: b === a ? a + step : b }
}
/** SVG path through the available points in time order; an unavailable value ends the current segment (no line is
 *  drawn across the gap). `step` draws a step line. Returns '' when nothing is available. */
export function pathWithGaps(points: TimePoint[], x: (t: number) => number, y: (v: number) => number, step = false): string {
  let d = '', open = false
  for (const p of [...points].sort((a, b) => toMs(a.t) - toMs(b.t))) {
    if (p.v == null || !Number.isFinite(p.v)) { open = false; continue }
    const px = x(toMs(p.t)).toFixed(1), py = y(p.v).toFixed(1)
    d += !open ? `M${px},${py}` : step ? `H${px}V${py}` : `L${px},${py}`
    open = true
  }
  return d
}
/** The observation in a series nearest to a time, or null when the series has none. */
export function nearest(points: TimePoint[], t: number): TimePoint | null {
  let best: TimePoint | null = null, bd = Infinity
  for (const p of points) { const d = Math.abs(toMs(p.t) - t); if (d < bd) { bd = d; best = p } }
  return best
}
/** All distinct observation dates across series, sorted: the snap targets for inspection and selection. */
export const observationDates = (series: TimePoint[][]) => [...new Set(series.flat().map((p) => p.t))].sort((a, b) => toMs(a) - toMs(b))
/* Tick intervals from minutes to years. Calendar steps (months, years) follow the UTC calendar instead of fixed lengths. */
type Step = { ms: number; unit: 'minute' | 'hour' | 'day' | 'month' | 'year'; n: number }
const STEPS: Step[] = [
  ...[1, 5, 15, 30].map((n) => ({ ms: n * MIN, unit: 'minute' as const, n })),
  ...[1, 3, 6, 12].map((n) => ({ ms: n * HOUR, unit: 'hour' as const, n })),
  ...[1, 2, 7, 14].map((n) => ({ ms: n * DAY, unit: 'day' as const, n })),
  ...[1, 3, 6].map((n) => ({ ms: n * 30.44 * DAY, unit: 'month' as const, n })),
  ...[1, 2, 5, 10].map((n) => ({ ms: n * 365.25 * DAY, unit: 'year' as const, n })),
]
/** The smallest round interval giving at most `count` + 1 ticks over the domain. */
export function tickStep([lo, hi]: [number, number], count = 5): Step {
  const target = (hi - lo) / Math.max(1, count + 1)
  return STEPS.find((s) => s.ms >= target) ?? STEPS[STEPS.length - 1]
}
/** Round ticks inside the domain at a duration-aware interval (minutes, hours, days, weeks, months or years), aligned
 *  to UTC boundaries (weeks start on Monday). Never more than about `count` + 1 ticks. */
export function timeTicks([lo, hi]: [number, number], count = 5): number[] {
  const s = tickStep([lo, hi], count), out: number[] = []
  if (s.unit === 'month' || s.unit === 'year') {
    const d = new Date(lo), months = s.unit === 'year' ? s.n * 12 : s.n
    let y = d.getUTCFullYear(), m = d.getUTCMonth()
    m = Math.ceil((y * 12 + m + (d.getUTCDate() > 1 || lo % DAY ? 1 : 0)) / months) * months; y = Math.floor(m / 12); m -= y * 12
    for (let t = Date.UTC(y, m, 1); t <= hi; m += months, t = Date.UTC(y, m, 1)) if (t >= lo) out.push(t)
    return out
  }
  // Weekly steps start on a Monday (1970-01-05 was one); others align to the epoch, which is a UTC boundary.
  const origin = s.unit === 'day' && s.n >= 7 ? 4 * DAY : 0
  for (let t = Math.ceil((lo - origin) / s.ms) * s.ms + origin; t <= hi; t += s.ms) out.push(t)
  return out
}
const UTC = { timeZone: 'UTC' } as const
const fmtUtc = (ms: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...UTC, ...o }).format(ms)
/** Tick labels for a domain: times of day for sub-day spans (with the date where the day changes), days for weeks and
 *  months, months or years for longer spans. The year is shown on the first tick and wherever it changes, so labels
 *  are never ambiguous across a year boundary. Times are UTC. */
export function tickFormat(ticks: number[], dom: [number, number], count = 5): string[] {
  const s = tickStep(dom, count)
  return ticks.map((t, i) => {
    const prev = i ? ticks[i - 1] : null
    const newYear = prev == null || new Date(prev).getUTCFullYear() !== new Date(t).getUTCFullYear()
    const newDay = prev == null || Math.floor(prev / DAY) !== Math.floor(t / DAY)
    if (s.unit === 'minute' || s.unit === 'hour') {
      const hm = fmtUtc(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      return newDay ? `${fmtUtc(t, { month: 'short', day: 'numeric', ...(newYear ? { year: 'numeric' } : {}) })} ${hm}` : hm
    }
    if (s.unit === 'day') return fmtUtc(t, { month: 'short', day: 'numeric', ...(newYear ? { year: 'numeric' } : {}) })
    if (s.unit === 'month') return newYear ? fmtUtc(t, { month: 'short', year: 'numeric' }) : fmtUtc(t, { month: 'short' })
    return fmtUtc(t, { year: 'numeric' })
  })
}
/** An instant for a readout or caption: a date as "Mar 4, 2026"; a timestamp adds the UTC time ("Mar 4, 2026, 14:05 UTC"). */
export function fmtInstant(iso: string): string {
  const ms = toMs(iso)
  if (!Number.isFinite(ms)) return '—'
  const date = fmtUtc(ms, { month: 'short', day: 'numeric', year: 'numeric' })
  return hasTime(iso) ? `${date}, ${fmtUtc(ms, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UTC` : date
}
/** Shift a series by a fixed elapsed offset (e.g. a prior period placed on the current period's dates). The original
 *  observation dates are kept in `source`, so labels never present a shifted date as the observation date. */
export const alignByElapsed = (points: TimePoint[], fromStart: string, toStart: string) => {
  const off = toMs(toStart) - toMs(fromStart)
  return points.map((p) => ({ t: isoLike(toMs(p.t) + off, p.t), v: p.v, source: p.t }))
}
