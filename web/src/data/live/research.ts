/* Backend analytics that aren't part of the workspace load: trade research (posted exit fills, grouped) and the
   consolidated reporting-currency performance. Both are read on request for the period the page shows. Decimal
   strings stay strings; a null is unavailable. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' ? v : null)
/** A required count: a malformed or missing count is a contract error, never a zero. */
const cnt = (v: unknown, field: string) => { if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v; throw new ContractError(`trade_research.${field}`) }
const optCnt = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)
const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : [])

/** Backend grouping dimensions. `exitQuantityBand` is the exit fill's size; `preExitPositionSizeBand` the position held just
    before the exit (null when the ledger can't establish it). `positionSizeBand` is the older alias of the exit size. */
export const RESEARCH_GROUPS = ['venue', 'market', 'event', 'category', 'outcome', 'entryExecutionPriceBand', 'entryBasisBand', 'holdingDurationBand', 'exitQuantityBand', 'preExitPositionSizeBand', 'account'] as const
export type ResearchGroup = (typeof RESEARCH_GROUPS)[number]
export interface ExitFill { id: string; at: string; venue: string; account: string | null; market: string | null; event: string | null; category: string | null; instrument: string | null; title: string | null; outcome: string | null
  /** Null when the backend returned no valid quantity or notional (never substituted with zero). */
  quantity: string | null; executionNotional: string | null; notionalBasis: string | null; fee: string | null; realized: string | null; costBasis: string | null; realizedReturn: string | null; posted: boolean
  /** Before fees: gross realized result, gross (execution) cost basis released and its per-contract average. */
  grossRealized: string | null; grossCostBasis: string | null; averageEntryExecutionPrice: string | null
  basisPerContract: string | null; entryBasisBand: string | null; exitQuantityBand: string | null; positionSizeBeforeExit: string | null; preExitPositionSizeBand: string | null
  /** Before-fee entry price band, and the quantity-weighted age of the inventory the exit released (ms) with its band. */
  entryExecutionPriceBand: string | null; meanAcquisitionAgeMs: string | null; holdingDurationBand: string | null }
export interface ResearchGroupRow { id: string | null; secondaryId: string | null; sampleCount: number; eligibleCount: number; winningCount: number; excludedCount: number; winRate: string | null; knownNetRealized: string | null }
export interface TradeResearch { from: string; asOf: string; sampleCount: number; postedCount: number; missingBasis: number; missingFee: number; availability: string; groups: ResearchGroupRow[]; items: ExitFill[]; total: number; offset: number; limit: number
  methodology: string | null; cohortBoundaries: string | null; evidenceRevision: string | null
  holdingDuration: { methodology: string | null; available: number; unavailable: number } | null
  distribution: { basis: string | null; gains: number; losses: number; breakeven: number; unavailable: number } | null
  largestGains: ExitFill[]; largestLosses: ExitFill[]
  dailyExitActivity: { day: string; exits: number }[]
  categoryCoverage: { labeled: number; unlabeled: number } | null }

const fill = (i: Obj): ExitFill | null => {
  const id = s(i.id), at = s(i.at), venue = s(i.venue)
  if (!id || !at || !venue) return null // a fill without identity, time or venue is dropped, not shown with placeholders
  return { id, at, venue, account: s(i.account), market: s(i.market), event: s(i.event), category: s(i.category), instrument: s(i.instrument), title: s(i.title), outcome: s(i.outcome),
    quantity: s(i.quantity), executionNotional: s(i.executionNotional), notionalBasis: s(i.notionalBasis), fee: s(i.fee), realized: s(i.realized), costBasis: s(i.costBasis), realizedReturn: s(i.realizedReturn), posted: i.posted === true,
    grossRealized: s(i.grossRealized), grossCostBasis: s(i.grossCostBasis), averageEntryExecutionPrice: s(i.averageEntryExecutionPrice), basisPerContract: s(i.basisPerContract),
    entryBasisBand: s(i.entryBasisBand), exitQuantityBand: s(i.exitQuantityBand) ?? s(i.positionSizeBand), positionSizeBeforeExit: s(i.positionSizeBeforeExit), preExitPositionSizeBand: s(i.preExitPositionSizeBand),
    entryExecutionPriceBand: s(i.entryExecutionPriceBand), meanAcquisitionAgeMs: s(i.meanAcquisitionAgeMs), holdingDurationBand: s(i.holdingDurationBand) }
}
const fills = (v: unknown) => arr(v).map(fill).filter((x): x is ExitFill => !!x)

export async function readTradeResearch(portfolioId: string, q: { asset: string; asOf: string; from: string; groupBy: ResearchGroup; secondaryGroupBy?: ResearchGroup; category?: string; offset: number; limit: number }, transport: typeof fetch = fetch): Promise<TradeResearch> {
  const p = new URLSearchParams({ asset: q.asset, asOf: q.asOf, from: q.from, groupBy: q.groupBy, offset: String(q.offset), limit: String(q.limit), ...(q.secondaryGroupBy ? { secondaryGroupBy: q.secondaryGroupBy } : {}), ...(q.category ? { category: q.category } : {}) })
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/trade-research?${p}`, undefined, transport)
  if (!isObj(r) || !Array.isArray(r.groups) || !Array.isArray(r.items)) throw new ContractError('trade_research')
  const pg = isObj(r.pagination) ? r.pagination : {}
  const hd = isObj(r.holdingDuration) ? r.holdingDuration : null, dist = isObj(r.distribution) ? r.distribution : null, cov = isObj(r.categoryCoverage) ? r.categoryCoverage : null
  return {
    from: s(r.from) ?? q.from, asOf: s(r.asOf) ?? q.asOf, sampleCount: cnt(r.sampleCount, 'sampleCount'), postedCount: cnt(r.postedCount, 'postedCount'), missingBasis: cnt(r.missingBasis, 'missingBasis'), missingFee: cnt(r.missingFee, 'missingFee'), availability: s(r.availability) ?? 'unknown',
    groups: arr(r.groups).map((g) => ({ id: s(g.id), secondaryId: s(g.secondaryId), sampleCount: cnt(g.sampleCount, 'groups.sampleCount'), eligibleCount: cnt(g.eligibleCount, 'groups.eligibleCount'), winningCount: cnt(g.winningCount, 'groups.winningCount'), excludedCount: cnt(g.excludedCount, 'groups.excludedCount'), winRate: s(g.winRate), knownNetRealized: s(g.knownNetRealized) })),
    items: fills(r.items),
    total: cnt(pg.total, 'pagination.total'), offset: cnt(pg.offset ?? q.offset, 'pagination.offset'), limit: optCnt(pg.limit) ?? q.limit,
    methodology: s(r.methodology), cohortBoundaries: s(r.cohortBoundaries), evidenceRevision: s(r.evidenceRevision),
    holdingDuration: hd && optCnt(hd.available) != null && optCnt(hd.unavailable) != null ? { methodology: s(hd.methodology), available: optCnt(hd.available)!, unavailable: optCnt(hd.unavailable)! } : null,
    distribution: dist && [dist.gains, dist.losses, dist.breakeven, dist.unavailable].every((x) => optCnt(x) != null) ? { basis: s(dist.basis), gains: dist.gains as number, losses: dist.losses as number, breakeven: dist.breakeven as number, unavailable: dist.unavailable as number } : null,
    largestGains: fills(r.largestGains), largestLosses: fills(r.largestLosses),
    dailyExitActivity: arr(r.dailyExitActivity).flatMap((d) => { const day = s(d.day), exits = optCnt(d.exits); return day && exits != null ? [{ day, exits }] : [] }),
    categoryCoverage: cov && optCnt(cov.labeled) != null && optCnt(cov.unlabeled) != null ? { labeled: cov.labeled as number, unlabeled: cov.unlabeled as number } : null,
  }
}

export interface ReportingPerformance { currency: string; twr: string | null; twrUnavailableReason: string | null; openingValue: string | null; endingValue: string | null; native: { asset: string }[] }
export async function readReportingPerformance(portfolioId: string, q: { from: string; asOf: string; currency: string }, transport: typeof fetch = fetch): Promise<ReportingPerformance> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/reporting-performance?${new URLSearchParams(q)}`, undefined, transport)
  if (!isObj(r) || !s(r.currency)) throw new ContractError('reporting_performance')
  const o = isObj(r.opening) ? r.opening : {}, e = isObj(r.ending) ? r.ending : {}
  return { currency: s(r.currency)!, twr: s(r.twr), twrUnavailableReason: s(r.twrUnavailableReason), openingValue: s(o.completeValue), endingValue: s(e.completeValue), native: arr(r.native).flatMap((x) => { const a = s(x.asset); return a ? [{ asset: a }] : [] }) }
}

/* ── Resolved positions (GET /portfolios/:id/analytics/resolved-positions) ──
   Posted settlement records with verified binary outcomes, a separate population from exit fills. The backend counts
   eligible records and wins; the frontend never re-derives a rate or bands entries. Rate limited (8 per minute). */
export interface ResolvedSummary { sampleCount: number; eligibleCount: number; excludedCount: number; wins: number; winRate: number | null }
export function readResolvedSummary(raw: unknown): ResolvedSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ContractError('resolvedPositions')
  const v = raw as Record<string, unknown>
  const n = (x: unknown, f: string) => { if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) throw new ContractError(f); return x }
  const rate = v.resolutionWinRate == null ? null : typeof v.resolutionWinRate === 'string' ? readDecimal(v.resolutionWinRate) : null
  if (v.resolutionWinRate != null && (rate == null || rate < 0 || rate > 1)) throw new ContractError('resolutionWinRate')
  const out = { sampleCount: n(v.sampleCount, 'sampleCount'), eligibleCount: n(v.eligibleCount, 'eligibleCount'), excludedCount: n(v.excludedCount, 'excludedCount'), wins: n(v.wins, 'wins'), winRate: rate }
  if (out.wins > out.eligibleCount || out.eligibleCount > out.sampleCount) throw new ContractError('resolvedPositions.counts')
  return out
}
const resolvedCache = new Map<string, Promise<ResolvedSummary>>()
export function readResolved(portfolioId: string, q: { asset: string; asOf: string; from: string; side?: 'yes' | 'no' }, t: typeof fetch = fetch): Promise<ResolvedSummary> {
  const params = new URLSearchParams({ asset: q.asset, asOf: q.asOf, from: q.from, limit: '1', ...(q.side ? { side: q.side } : {}) })
  const key = portfolioId + '?' + params
  let p = resolvedCache.get(key)
  if (!p) {
    p = backendRequest('portfolios/' + encodeURIComponent(portfolioId) + '/analytics/resolved-positions?' + params, undefined, t).then(readResolvedSummary)
    p.catch(() => resolvedCache.delete(key))
    resolvedCache.set(key, p)
  }
  return p
}
