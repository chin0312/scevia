/* Typed client for the backend's historical native allocation (PR #11):

     GET /portfolios/:id/analytics/allocation-history?asset=&asOf=&from=&dimension=&basis=&sampling=&offset=&limit=

   Each item is the allocation at one cutoff, from the positions held then (never today's positions applied backwards),
   grouped by the classification known at the request's cutoff (`retrospective_current_catalog`): a category, region
   or underlying is a label of the event, so history uses today's reviewed labels rather than showing dates before a
   review as unclassified.
   An item's availability is the backend's: `known_marked_scope` (complete), `known_subset` (some positions unmarked,
   unmapped or unconverted, counted) or `unavailable`. With `from` equal to `asOf` it is a single current snapshot, which
   Composition uses for groupings the exposure response doesn't carry (outcome, underlying, settlement asset, cost basis).
   Rows are the backend's groups and weights; the frontend never sums them. */
import { backendRequest } from '../liveWorkspace'
import { ContractError, ratio, type Dec, type Ratio } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown, f: string): Obj => { if (!isObj(v)) throw new ContractError(f); return v }
const str = (v: unknown, f: string) => { if (typeof v !== 'string' || !v) throw new ContractError(f); return v }
const nat = (v: unknown, f: string) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ContractError(f); return v }
const optNat = (v: unknown, f: string) => (v == null ? null : nat(v, f))
const dec = (v: unknown, f: string): Dec => { if (typeof v !== 'string' || readDecimal(v) == null) throw new ContractError(f); return v }
const optDec = (v: unknown, f: string): Dec | null => (v == null ? null : dec(v, f))

export const HISTORY_DIMENSIONS = ['byCategory', 'byVenue', 'byAccount', 'byOutcome', 'bySettlementAsset', 'byUnderlying', 'byUnderlyingSubject', 'byRegion', 'byResolutionHorizon', 'bySubcategory', 'byContractType', 'byEvent', 'byMarket', 'byInstrument', 'byPosition'] as const
export type HistoryDimension = (typeof HISTORY_DIMENSIONS)[number]
export type HistoryBasis = 'marked_value' | 'fee_inclusive_basis' | 'gross_acquisition_notional' | 'position_count' | 'cash_inclusive'
export type Sampling = 'daily' | 'weekly' | 'monthly'
export interface AllocationItem {
  asOf: string; availability: 'known_marked_scope' | 'known_subset' | 'unavailable'; reason: string | null
  denominator: Dec | null; rows: { id: string; knownValue: Dec; weight: number | null; positionKeys?: string[] }[]
  unmarkedPositions: number | null; unavailablePositions: number | null; unmappedPositions: number | null; missingConversions: number | null
  carriedReferenceCount?: number | null; staleCarriedReferenceCount?: number | null
  /** The backend's concentration of this item's rows (HHI, effective count, top shares), when it returns one. */
  concentration: Concentration | null
}
export interface Concentration { hhi: Ratio; effectiveExposures: Dec; topShares: { count: number; weight: Ratio }[] }
function readConcentration(v: unknown, f: string): Concentration | null {
  if (!isObj(v)) return null
  const hhi = ratio(v.hhi)
  if (!hhi || !Array.isArray(v.topShares)) throw new ContractError(f)
  return { hhi, effectiveExposures: dec(v.effectiveExposures, f + '.effectiveExposures'),
    topShares: v.topShares.map((t, i) => { const x = obj(t, `${f}.topShares[${i}]`), w = ratio(x.weight); if (!w) throw new ContractError(`${f}.topShares[${i}].weight`); return { count: nat(x.count, `${f}.topShares[${i}].count`), weight: w } }) }
}
export interface AllocationHistory { from: string; asOf: string; dimension: string; basis: string; sampling: string; total: number; offset: number; items: AllocationItem[] }

export function readAllocationHistory(raw: unknown): AllocationHistory {
  const v = obj(raw, 'allocationHistory')
  if (!Array.isArray(v.items)) throw new ContractError('items')
  return { from: str(v.from, 'from'), asOf: str(v.asOf, 'asOf'), dimension: str(v.dimension, 'dimension'), basis: str(v.basis, 'basis'), sampling: str(v.sampling, 'sampling'),
    total: nat(v.total, 'total'), offset: nat(v.offset, 'offset'),
    items: v.items.map((x, i) => { const o = obj(x, `items[${i}]`), f = `items[${i}]`
      const availability = o.availability
      if (availability !== 'known_marked_scope' && availability !== 'known_subset' && availability !== 'unavailable') throw new ContractError(f + '.availability')
      if (!Array.isArray(o.rows)) throw new ContractError(f + '.rows')
      return { asOf: str(o.asOf, f + '.asOf'), availability, reason: typeof o.reason === 'string' ? o.reason : null, denominator: optDec(o.denominator, f + '.denominator'),
        rows: o.rows.map((r, j) => { const ro = obj(r, `${f}.rows[${j}]`); return { id: str(ro.id, `${f}.rows[${j}].id`), knownValue: dec(ro.knownValue, `${f}.rows[${j}].knownValue`), weight: ratio(ro.weight)?.value ?? null, ...(Array.isArray(ro.positionKeys) ? { positionKeys: ro.positionKeys.map((key) => str(key, f + '.positionKeys')) } : {}) } }),
        unmarkedPositions: optNat(o.unmarkedPositions, f + '.unmarkedPositions'), unavailablePositions: optNat(o.unavailablePositions, f + '.unavailablePositions'),
        unmappedPositions: optNat(o.unmappedPositions, f + '.unmappedPositions'), missingConversions: optNat(o.missingConversions, f + '.missingConversions'),
        carriedReferenceCount: optNat(o.carriedReferenceCount, f + '.carriedReferenceCount'),
        staleCarriedReferenceCount: optNat(o.staleCarriedReferenceCount, f + '.staleCarriedReferenceCount'),
        concentration: readConcentration(o.concentration, f + '.concentration') } }) }
}

export interface AllocationQuery { asset: string; currency?: string; venue?: string; asOf: string; from: string; dimension: HistoryDimension; basis: HistoryBasis; sampling?: Sampling; limit?: number }
/** The sampling that keeps a range within one page (at most 31 cutoffs) without silently truncating it. */
export function samplingFor(from: string, asOf: string): Sampling {
  const days = (Date.parse(asOf) - Date.parse(from)) / 86_400_000
  return days <= 29 ? 'daily' : days <= 29 * 7 ? 'weekly' : 'monthly'
}
const cache = new Map<string, Promise<AllocationHistory>>()
/** Cached per portfolio and full query (asset, cutoff, range, dimension, basis, sampling): the route is rate limited. */
export function readAllocation(portfolioId: string, q: AllocationQuery, t: typeof fetch = fetch, revision?: string): Promise<AllocationHistory> {
  const params = new URLSearchParams({ ...(q.currency ? { currency: q.currency } : q.asset ? { asset: q.asset } : {}), asOf: q.asOf, from: q.from, dimension: q.dimension, basis: q.basis, sampling: q.sampling ?? samplingFor(q.from, q.asOf), limit: String(q.limit ?? 31), classification: 'retrospective_current_catalog', ...(q.venue ? { venue: q.venue } : {}) })
  const key = JSON.stringify([portfolioId, params.toString(), revision])
  let p = cache.get(key)
  if (!p) {
    p = backendRequest('portfolios/' + encodeURIComponent(portfolioId) + '/analytics/allocation-history?' + params, undefined, t).then(readAllocationHistory)
    p.catch(() => cache.delete(key))
    if (cache.size >= 32) cache.delete(cache.keys().next().value!)
    cache.set(key, p)
  }
  return p
}


/** Key used by the historical allocation position rows and their group membership. */
export const allocationPositionKey = (row: { venue: string; account: string; instrument: string }, asset: string) =>
  JSON.stringify([row.venue, row.account, asset, row.instrument])
