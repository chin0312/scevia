/* Aligned reference history and pairwise correlation (PR #11):

     POST /market-references/aligned
       { instruments (2–8 canonical outcome UUIDs), from, through (on the hourly or daily grid), frequency,
         method: historical_close | historical_sample | historical_archive (either), evidenceMode, comparisonBasis, currency?, transformation }

   The backend takes the last actual observation within each period (no carry-forward or interpolation; a missing sample
   is null) and correlates adjacent paired changes or returns. A sparse or constant series keeps the backend's
   unavailable result and reason. Sample capture aliases aren't accepted: pass each holding's canonical instrument. */
import { backendRequest } from '../liveWorkspace'
import { readDecimal } from '../workspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)
const n = (v: unknown, f: string) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ContractError(f); return v }

export type AlignedFrequency = 'hourly' | 'daily'
export type AlignedTransformation = 'price_change' | 'percentage_return'
export interface AlignedQuery {
  instruments: string[]; from: string; through: string; frequency: AlignedFrequency; method: 'historical_close' | 'historical_sample' | 'historical_archive'
  transformation: AlignedTransformation; comparisonBasis?: 'native' | 'normalized_binary'; evidenceMode?: 'retrospective' | 'knowledge'
}
export interface AlignedPair {
  left: string; right: string; coefficient: number | null; pairedChanges: number; reason: string | null
  coverage: 'complete_grid' | 'missing_changes'; firstPairedAt: string | null; lastPairedAt: string | null
  pairedSamples: number; maxSkewMs: number | null
}
export interface AlignedResult {
  from: string; through: string; frequency: AlignedFrequency; total: number; alignment: string
  /** Per sample time, which instruments had an observation (null = missing; never filled). */
  samples: { asOf: string; observed: Record<string, boolean> }[]
  pairs: AlignedPair[]
}

export function readAligned(raw: unknown): AlignedResult {
  if (!isObj(raw)) throw new ContractError('aligned')
  if (!Array.isArray(raw.pairs)) throw new ContractError('aligned.pairs')
  const pairs = raw.pairs.filter(isObj).map((p, i): AlignedPair => {
    const left = s(p.left), right = s(p.right)
    if (!left || !right) throw new ContractError(`pairs[${i}]`)
    const c = p.coefficient == null ? null : typeof p.coefficient === 'string' ? readDecimal(p.coefficient) : typeof p.coefficient === 'number' ? p.coefficient : null
    if (p.coefficient != null && (c == null || c < -1 - 1e-9 || c > 1 + 1e-9)) throw new ContractError(`pairs[${i}].coefficient`)
    const t = isObj(p.pairedObservationTimes) ? p.pairedObservationTimes : {}
    return { left, right, coefficient: c, pairedChanges: n(p.pairedChanges ?? 0, `pairs[${i}].pairedChanges`), reason: s(p.reason),
      coverage: p.coverage === 'complete_grid' ? 'complete_grid' : 'missing_changes', firstPairedAt: s(p.firstPairedAt), lastPairedAt: s(p.lastPairedAt),
      pairedSamples: typeof t.pairedSamples === 'number' ? t.pairedSamples : 0, maxSkewMs: typeof t.maximumSkewMs === 'number' ? t.maximumSkewMs : null }
  })
  const items = Array.isArray(raw.items) ? raw.items.filter(isObj) : []
  return {
    from: s(raw.from) ?? '', through: s(raw.through) ?? '', frequency: raw.frequency === 'hourly' ? 'hourly' : 'daily', total: typeof raw.total === 'number' ? raw.total : items.length,
    alignment: s(raw.alignment) ?? 'last_actual_observation_within_period',
    samples: items.map((it) => ({ asOf: s(it.asOf) ?? '', observed: Object.fromEntries((Array.isArray(it.references) ? it.references : []).filter(isObj).map((r) => [s(r.instrumentId) ?? '', r.observation != null])) })),
    pairs,
  }
}

/** The grid boundary at or before `t` for a frequency (the backend requires both ends on the grid). */
export function gridFloor(t: string | number, frequency: AlignedFrequency): string {
  const period = frequency === 'hourly' ? 3_600_000 : 86_400_000
  const ms = typeof t === 'number' ? t : Date.parse(t)
  return new Date(Math.floor(ms / period) * period).toISOString()
}

const cache = new Map<string, { at: number; p: Promise<AlignedResult> }>()
/** Rate limited (6 per minute): cached for five minutes per exact query, bounded. */
export function readLiveAligned(q: AlignedQuery, t: typeof fetch = fetch): Promise<AlignedResult> {
  if (q.instruments.length < 2 || q.instruments.length > 8) return Promise.reject(new ContractError('aligned_instrument_count'))
  const key = JSON.stringify(q)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.p
  const p = backendRequest('market-references/aligned', { ...q, limit: 60 }, t).then(readAligned)
  p.catch(() => cache.delete(key))
  cache.set(key, { at: Date.now(), p })
  while (cache.size > 16) cache.delete(cache.keys().next().value!)
  return p
}
