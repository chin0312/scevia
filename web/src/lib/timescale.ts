/* Pure helpers for time-aware charts. Positions come from actual observation dates (UTC), never array indexes, so
   irregular, missing and differently sampled series line up on one axis. Unavailable values break the line instead of
   being interpolated, a single point or a flat series never divides by zero, and observation timestamps are kept
   separate from the chart's own ticks. */

export interface TimePoint { t: string; v: number | null }
const DAY = 86_400_000
export const toMs = (iso: string) => Date.parse(iso.length <= 10 ? `${iso}T00:00:00Z` : iso)
export const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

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
  let d = '', open = false, lastY = 0
  for (const p of [...points].sort((a, b) => toMs(a.t) - toMs(b.t))) {
    if (p.v == null || !Number.isFinite(p.v)) { open = false; continue }
    const px = x(toMs(p.t)).toFixed(1), py = y(p.v).toFixed(1)
    d += !open ? `M${px},${py}` : step ? `H${px}V${py}` : `L${px},${py}`
    open = true; lastY = p.v
  }
  void lastY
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
/** Date ticks: about `count` evenly spaced instants snapped to day boundaries, inside the domain. */
export function timeTicks([lo, hi]: [number, number], count = 5): number[] {
  const n = Math.max(1, count - 1)
  return Array.from({ length: n + 1 }, (_, i) => Math.round((lo + ((hi - lo) * i) / n) / DAY) * DAY).filter((t, i, a) => a.indexOf(t) === i)
}
/** Shift a series by a fixed elapsed offset (e.g. a prior period placed on the current period's dates). The original
 *  observation dates are kept in `source`, so labels never present a shifted date as the observation date. */
export const alignByElapsed = (points: TimePoint[], fromStart: string, toStart: string) => {
  const off = toMs(toStart) - toMs(fromStart)
  return points.map((p) => ({ t: toIso(toMs(p.t) + off), v: p.v, source: p.t }))
}
