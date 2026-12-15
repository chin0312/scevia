import { createHash } from 'node:crypto'
import type { Evidence } from '../accounting/model.js'

/** Reuse of per-scope replay projections across assets, periods and requests (docs/PERFORMANCE.md "Replay reuse").
 *
 *  `analyzePerformance` values a venue/account scope at a cutoff by replaying the scope's ordered evidence prefix
 *  (every row at or before the cutoff) and reuses that projection for every cutoff in the same breakpoint interval.
 *  The projection is a pure function of: the ordered prefix rows (their full content), the replay options, the asset
 *  filter and the breakpoint interval. This memo keys on exactly those inputs, plus the portfolio, so a projection is
 *  only reused where it would be recomputed identically, and never across portfolios.
 *
 *  A new row (a newer mark, a trade, a correction, a backfilled observation) changes the content hash of every prefix
 *  that contains it, and of no earlier prefix: earlier history stays reusable while the newest intervals are replayed. */

const MAX_ENTRIES = 6_000

export type Projection = { cash: unknown[]; holdings: unknown[] }

const entries = new Map<string, Projection>()
const counters = { hits: 0, misses: 0, evictions: 0 }

/** Encodes `undefined` distinctly from an absent property, so two rows hash equal only when they are identical. */
const replacer = (_key: string, value: unknown) => value === undefined ? '\u0000undefined' : value

const coverageMask = '\u0000covered_through'

/** A declared-history row's `coveredThrough` is the request cutoff for a continuously tracked portfolio, so it differs
 *  on every request. The replay reads it in exactly three ways (accounting/ledger.ts): whether it is present, whether
 *  the cutoff is after it (`asOf > coveredThrough`, the declared-interval check) and as `historyThrough`, which the
 *  valuation of a projection never reads. Its millisecond after is a breakpoint, so the comparison is the same for every
 *  cutoff of one interval. The hash therefore masks a present value, and `coverageSignature` restores what the replay
 *  can observe: the comparison with the cutoff, the exact value once the cutoff is past it, and which rows share a value
 *  (equal rows of one economic id are not a conflict). */
const masked = (row: Evidence) => row.observation.type === 'history_complete' && row.observation.coveredThrough
  ? { ...row, observation: { ...row.observation, coveredThrough: coverageMask } } : row

/** Content hashes of every prefix of `rows` (index i = the first i rows), chained so each covers order and content. */
export function prefixHashes(rows: readonly Evidence[]) {
  const hashes: string[] = ['']
  let previous = ''
  for (const row of rows) {
    previous = createHash('sha256').update(previous).update('\u0001').update(JSON.stringify(masked(row), replacer)).digest('base64')
    hashes.push(previous)
  }
  return hashes
}

/** What a replay at `asOf` can observe of the masked declared-history values within the first `prefix` rows. */
export function coverageSignature(rows: readonly Evidence[], prefix: number, asOf: string) {
  const seen: string[] = []
  const signature: unknown[] = []
  for (let index = 0; index < prefix; index++) {
    const value = rows[index]!.observation
    if (value.type !== 'history_complete' || !value.coveredThrough) continue
    const through = value.coveredThrough
    if (!seen.includes(through)) seen.push(through)
    signature.push(asOf > through ? [index, 'after', through] : [index, 'covered', seen.indexOf(through)])
  }
  return signature
}

/** Per-row content hashes (declared-history coverage masked as above), for cutoff prefixes of unsorted evidence. */
export function rowHashes(rows: readonly Evidence[]) {
  return rows.map((row) => createHash('sha256').update(JSON.stringify(masked(row), replacer)).digest('base64'))
}

/** Key of everything a replay at exactly `at` reads: the rows at or before it, in evidence order (later rows are skipped
 *  by the replay and can't change which path a historical projection takes), and the declared-history signature. */
export function cutoffKey(scope: string, options: unknown, rows: readonly Evidence[], hashes: readonly string[], at: string) {
  const hash = createHash('sha256')
  const included: Evidence[] = []
  rows.forEach((row, index) => {
    if (row.observation.timestamp > at) return
    hash.update(hashes[index]!)
    included.push(row)
  })
  return JSON.stringify([scope, options, at, hash.digest('base64'), coverageSignature(included, included.length, at)])
}

export function projectionKey(scope: string, options: unknown, asset: string, prefixHash: string, interval: readonly [number, number], coverage: unknown[]) {
  return JSON.stringify([scope, options, asset, prefixHash, interval[0], interval[1], coverage])
}

export function readProjection(key: string) {
  const found = entries.get(key)
  if (!found) { counters.misses += 1; return undefined }
  entries.delete(key)
  entries.set(key, found)
  counters.hits += 1
  return found
}

export function storeProjection(key: string, projection: Projection) {
  entries.set(key, projection)
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value!)
    counters.evictions += 1
  }
}

export function replayMemoStats() {
  return { entries: entries.size, maxEntries: MAX_ENTRIES, ...counters, points: points.size }
}

/** Reduced daily states (the holding fields a series reads), bounded like the projections. */
const points = new Map<string, unknown>()
export function reusePoint<T>(key: string, compute: () => T): T {
  if (points.has(key)) {
    const found = points.get(key) as T
    points.delete(key)
    points.set(key, found)
    counters.hits += 1
    return found
  }
  counters.misses += 1
  const value = compute()
  points.set(key, value)
  while (points.size > MAX_ENTRIES) { points.delete(points.keys().next().value!); counters.evictions += 1 }
  return value
}

/** Test hook: start from an empty memo. */
export function clearReplayMemo() {
  entries.clear()
  points.clear()
  counters.hits = 0; counters.misses = 0; counters.evictions = 0
}
