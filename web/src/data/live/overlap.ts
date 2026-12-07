/* Typed client for the backend's two-source weighted overlap (PR #11):

     POST /portfolios/:id/analytics/overlap
       { asset, basis, asOf, dimension, left: { accounts?, venue? }, right: { accounts?, venue? } }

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

export const OVERLAP_DIMENSIONS = ['byCategory', 'byEvent', 'byMarket', 'byInstrument'] as const
export type LiveOverlapDimension = (typeof OVERLAP_DIMENSIONS)[number]
export type LiveOverlapBasis = 'marked_value' | 'fee_inclusive_basis'
export interface OverlapSelection { venue?: string; accounts?: string }
export interface OverlapSide { denominator: string; unmarked: number; unmapped: number; unmappedValue: string; unmatched: number | null }
export interface OverlapResult {
  ratio: number | null; coverage: 'selected_marked_scope' | 'comparable_known_subset' | 'unavailable'
  left: OverlapSide; right: OverlapSide; rows: { id: string; left: number; right: number; shared: number }[]
}

export function readOverlap(raw: unknown): OverlapResult {
  const v = obj(raw, 'overlap')
  const coverage = v.coverage
  if (coverage !== 'selected_marked_scope' && coverage !== 'comparable_known_subset' && coverage !== 'unavailable') throw new ContractError('coverage')
  const side = (x: unknown, f: string): OverlapSide => { const o = obj(x, f)
    return { denominator: str(o.markedDenominator, f + '.markedDenominator'), unmarked: nat(o.unmarkedHoldings ?? 0, f + '.unmarkedHoldings'),
      unmapped: nat(o.unmappedHoldings, f + '.unmappedHoldings'), unmappedValue: str(o.unmappedKnownValue, f + '.unmappedKnownValue'), unmatched: weight(o.unmatchedMappedWeight, f + '.unmatchedMappedWeight') } }
  if (!Array.isArray(v.rows)) throw new ContractError('rows')
  return { ratio: weight(v.ratio, 'ratio'), coverage, left: side(v.left, 'left'), right: side(v.right, 'right'),
    rows: v.rows.map((r, i) => { const o = obj(r, `rows[${i}]`)
      return { id: str(o.id, `rows[${i}].id`), left: weight(o.leftWeight, `rows[${i}].leftWeight`) ?? 0, right: weight(o.rightWeight, `rows[${i}].rightWeight`) ?? 0, shared: weight(o.sharedWeight, `rows[${i}].sharedWeight`) ?? 0 } }) }
}

export interface OverlapQuery { asset: string; asOf: string; dimension: LiveOverlapDimension; basis: LiveOverlapBasis; left: OverlapSelection; right: OverlapSelection }
const cache = new Map<string, Promise<OverlapResult>>()
export function readLiveOverlap(portfolioId: string, q: OverlapQuery, t: typeof fetch = fetch): Promise<OverlapResult> {
  const key = portfolioId + JSON.stringify(q)
  let p = cache.get(key)
  if (!p) {
    p = backendRequest('portfolios/' + encodeURIComponent(portfolioId) + '/analytics/overlap', q, t).then(readOverlap)
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}
