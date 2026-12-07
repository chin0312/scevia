/* Backend analytics that aren't part of the workspace load: trade research (posted exit fills, grouped) and the
   consolidated reporting-currency performance. Both are read on request for the period the page shows. Decimal
   strings stay strings; a null is unavailable. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' ? v : null)
const n = (v: unknown) => (typeof v === 'number' ? v : 0)
const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : [])

/** Backend grouping dimensions. `exitQuantityBand` is the exit fill's size; `preExitPositionSizeBand` the position held just
    before the exit (null when the ledger can't establish it). `positionSizeBand` is the older alias of the exit size. */
export const RESEARCH_GROUPS = ['venue', 'market', 'outcome', 'entryBasisBand', 'exitQuantityBand', 'preExitPositionSizeBand', 'account'] as const
export type ResearchGroup = (typeof RESEARCH_GROUPS)[number]
export interface ExitFill { id: string; at: string; venue: string; account: string | null; market: string | null; instrument: string | null; title: string | null; outcome: string | null; quantity: string; executionNotional: string; notionalBasis: string; fee: string | null; realized: string | null; costBasis: string | null; realizedReturn: string | null; posted: boolean
  /** Before fees: gross realized result, gross (execution) cost basis released and its per-contract average. */
  grossRealized: string | null; grossCostBasis: string | null; averageEntryExecutionPrice: string | null
  basisPerContract: string | null; entryBasisBand: string | null; exitQuantityBand: string | null; positionSizeBeforeExit: string | null; preExitPositionSizeBand: string | null }
export interface ResearchGroupRow { id: string | null; secondaryId: string | null; sampleCount: number; eligibleCount: number; winningCount: number; excludedCount: number; winRate: string | null; knownNetRealized: string | null }
export interface TradeResearch { from: string; asOf: string; sampleCount: number; postedCount: number; missingBasis: number; missingFee: number; availability: string; groups: ResearchGroupRow[]; items: ExitFill[]; total: number; offset: number; limit: number }

export async function readTradeResearch(portfolioId: string, q: { asset: string; asOf: string; from: string; groupBy: ResearchGroup; secondaryGroupBy?: ResearchGroup; offset: number; limit: number }, transport: typeof fetch = fetch): Promise<TradeResearch> {
  const p = new URLSearchParams({ asset: q.asset, asOf: q.asOf, from: q.from, groupBy: q.groupBy, offset: String(q.offset), limit: String(q.limit), ...(q.secondaryGroupBy ? { secondaryGroupBy: q.secondaryGroupBy } : {}) })
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/trade-research?${p}`, undefined, transport)
  if (!isObj(r) || !Array.isArray(r.groups) || !Array.isArray(r.items)) throw new ContractError('trade_research')
  const pg = isObj(r.pagination) ? r.pagination : {}
  return {
    from: s(r.from) ?? q.from, asOf: s(r.asOf) ?? q.asOf, sampleCount: n(r.sampleCount), postedCount: n(r.postedCount), missingBasis: n(r.missingBasis), missingFee: n(r.missingFee), availability: s(r.availability) ?? 'unknown',
    groups: arr(r.groups).map((g) => ({ id: s(g.id), secondaryId: s(g.secondaryId), sampleCount: n(g.sampleCount), eligibleCount: n(g.eligibleCount), winningCount: n(g.winningCount), excludedCount: n(g.excludedCount), winRate: s(g.winRate), knownNetRealized: s(g.knownNetRealized) })),
    items: arr(r.items).map((i) => ({ id: s(i.id) ?? '', at: s(i.at) ?? '', venue: s(i.venue) ?? '', account: s(i.account), market: s(i.market), instrument: s(i.instrument), title: s(i.title), outcome: s(i.outcome), quantity: s(i.quantity) ?? '0', executionNotional: s(i.executionNotional) ?? '0',
      notionalBasis: s(i.notionalBasis) ?? 'unknown', fee: s(i.fee), realized: s(i.realized), costBasis: s(i.costBasis), realizedReturn: s(i.realizedReturn), posted: i.posted === true,
      grossRealized: s(i.grossRealized), grossCostBasis: s(i.grossCostBasis), averageEntryExecutionPrice: s(i.averageEntryExecutionPrice), basisPerContract: s(i.basisPerContract),
      entryBasisBand: s(i.entryBasisBand), exitQuantityBand: s(i.exitQuantityBand) ?? s(i.positionSizeBand), positionSizeBeforeExit: s(i.positionSizeBeforeExit), preExitPositionSizeBand: s(i.preExitPositionSizeBand) })),
    total: n(pg.total), offset: n(pg.offset), limit: n(pg.limit) || q.limit,
  }
}

export interface ReportingPerformance { currency: string; twr: string | null; twrUnavailableReason: string | null; openingValue: string | null; endingValue: string | null; native: { asset: string }[] }
export async function readReportingPerformance(portfolioId: string, q: { from: string; asOf: string; currency: string }, transport: typeof fetch = fetch): Promise<ReportingPerformance> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/reporting-performance?${new URLSearchParams(q)}`, undefined, transport)
  if (!isObj(r) || !s(r.currency)) throw new ContractError('reporting_performance')
  const o = isObj(r.opening) ? r.opening : {}, e = isObj(r.ending) ? r.ending : {}
  return { currency: s(r.currency)!, twr: s(r.twr), twrUnavailableReason: s(r.twrUnavailableReason), openingValue: s(o.completeValue), endingValue: s(e.completeValue), native: arr(r.native).map((x) => ({ asset: s(x.asset) ?? '' })) }
}
