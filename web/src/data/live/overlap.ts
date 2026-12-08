/* Typed client for the backend's two-source weighted overlap (PR #11):

     POST /portfolios/:id/analytics/overlap
       { asset | currency, basis, asOf, dimension, left: { portfolioId?, accounts?, venue? }, right: { … } }

   O(L, R) = Σ min(wL, wR) over the backend's mapped groups, on one native asset, basis and cutoff. Unmapped amounts stay
   in each side's denominator but never in a shared row, so an unknown on both sides is never counted as overlap. The
   frontend only reads the ratio and rows; it never recomputes them. Rate limited (8 per minute), so results are cached. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown, f: string): Obj => { if (!isObj(v)) throw new ContractError(f); return v }
const str = (v: unknown, f: string) => { if (typeof v !== 'string' || !v) throw new ContractError(f); return v }
const nat = (v: unknown, f: string) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ContractError(f); return v }
/** A weight in [0, 1] as a number; malformed is a contract error, null stays null. */
const weight = (v: unknown, f: string): number | null => {
  if (v == null) return null
  const n = typeof v === 'string' ? readDecimal(v) : null
  if (n == null || n < 0 || n > 1 + 1e-12) throw new ContractError(f)
  return n
}

export const OVERLAP_DIMENSIONS = ['byCategory', 'byEvent', 'byMarket', 'byInstrument', 'byVenue', 'byUnderlying', 'byUnderlyingSubject', 'byReviewedEvent', 'byEquivalentContract'] as const
export type LiveOverlapDimension = (typeof OVERLAP_DIMENSIONS)[number]
/** Common basis: marked value, gross acquisition notional, or fee-inclusive basis. */
export type LiveOverlapBasis = 'marked_value' | 'gross_acquisition_notional' | 'fee_inclusive_basis'
/** One side: an owned portfolio (Actual, Paper or Sample), optionally narrowed to a venue or accounts. Scenarios are not
 *  a source type this endpoint accepts. */
export interface OverlapSelection { portfolioId?: string; venue?: string; accounts?: string }
export interface OverlapSide { denominator: string; unmarked: number; unmapped: number; unmappedValue: string; unmatched: number | null; unpriced: number | null; missingFx: number | null; fx: { asset: string; rate: string | null }[] }
export interface OverlapResult {
  ratio: number | null; coverage: 'selected_marked_scope' | 'comparable_known_subset' | 'unavailable'
  asset: string | null; currency: string | null
  /** A group a side doesn't hold among its known, mapped amounts has weight 0 (established by the backend). A weight
   *  the backend didn't send stays null; nothing is turned into zero here. */
  left: OverlapSide; right: OverlapSide; rows: { id: string; left: number | null; right: number | null; shared: number | null }[]
}

export function readOverlap(raw: unknown): OverlapResult {
  const v = obj(raw, 'overlap')
  const coverage = v.coverage
  if (coverage !== 'selected_marked_scope' && coverage !== 'comparable_known_subset' && coverage !== 'unavailable') throw new ContractError('coverage')
  const optNat = (x: unknown, f: string) => (x == null ? null : nat(x, f))
  const side = (x: unknown, f: string): OverlapSide => { const o = obj(x, f)
    return { denominator: str(o.markedDenominator, f + '.markedDenominator'), unmarked: nat(o.unmarkedHoldings ?? 0, f + '.unmarkedHoldings'),
      unmapped: nat(o.unmappedHoldings, f + '.unmappedHoldings'), unmappedValue: str(o.unmappedKnownValue, f + '.unmappedKnownValue'), unmatched: weight(o.unmatchedMappedWeight, f + '.unmatchedMappedWeight'),
      unpriced: optNat(o.unpricedPositions, f + '.unpricedPositions'), missingFx: optNat(o.unavailableConversions, f + '.unavailableConversions'),
      fx: (Array.isArray(o.fxReferences) ? o.fxReferences : []).filter(isObj).flatMap((r) => (typeof r.asset === 'string' ? [{ asset: r.asset, rate: isObj(r.reference) && typeof r.reference.rate === 'string' ? r.reference.rate : null }] : [])) } }
  if (!Array.isArray(v.rows)) throw new ContractError('rows')
  return { ratio: weight(v.ratio, 'ratio'), coverage, asset: typeof v.asset === 'string' ? v.asset : null, currency: typeof v.currency === 'string' ? v.currency : null,
    left: side(v.left, 'left'), right: side(v.right, 'right'),
    rows: v.rows.map((r, i) => { const o = obj(r, `rows[${i}]`)
      return { id: str(o.id, `rows[${i}].id`), left: weight(o.leftWeight, `rows[${i}].leftWeight`), right: weight(o.rightWeight, `rows[${i}].rightWeight`), shared: weight(o.sharedWeight, `rows[${i}].sharedWeight`) } }) }
}

/** One native asset (`asset`), or a reporting currency (`currency`) to compare across denominations with backend FX. */
export interface OverlapQuery { asset?: string; currency?: string; asOf: string; dimension: LiveOverlapDimension; basis: LiveOverlapBasis; left: OverlapSelection; right: OverlapSelection }
/** Results are cached for a short time, per owner workspace and financial revision, and the cache is bounded: a new
 *  revision (or another workspace) never reads an older comparison. The route is rate limited (8 per minute). */
const TTL = 5 * 60_000, MAX = 24
const cache = new Map<string, { at: number; p: Promise<OverlapResult> }>()
export function readLiveOverlap(portfolioId: string, q: OverlapQuery, t: typeof fetch = fetch, revision = ''): Promise<OverlapResult> {
  const key = JSON.stringify([portfolioId, revision, q])
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.p
  const p = backendRequest('portfolios/' + encodeURIComponent(portfolioId) + '/analytics/overlap', q, t).then(readOverlap)
  p.catch(() => cache.delete(key))
  cache.set(key, { at: Date.now(), p })
  while (cache.size > MAX) cache.delete(cache.keys().next().value!)
  return p
}
export const clearOverlapCache = () => cache.clear()
