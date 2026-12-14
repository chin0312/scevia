/* Backend analytics that aren't part of the workspace load: trade research (posted exit fills, grouped) and the
   consolidated reporting-currency performance. Both are read on request for the period the page shows. Decimal
   strings stay strings; a null is unavailable. */
import { backendRequest } from '../liveWorkspace'
import { ContractError, readPerformance, type Performance } from './contracts'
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
export const RESEARCH_GROUPS = ['venue', 'market', 'event', 'category', 'outcome', 'entryExecutionPriceBand', 'entryBasisBand', 'holdingDurationBand', 'exitQuantityBand', 'preExitPositionSizeBand', 'region', 'subcategory', 'contractType', 'account'] as const
/** `liquidityRole` (maker, taker or unknown, from each exit's reported fill role) is offered only when the period has role evidence. */
export type ResearchGroup = (typeof RESEARCH_GROUPS)[number] | 'liquidityRole'
export interface ExitFill { id: string; at: string; venue: string; asset: string | null; reportingNet: string | null; reportingAmounts?: { gross: string | null; execution: string | null; entry: string | null; basis: string | null; fee: string | null }; account: string | null; market: string | null; event: string | null; category: string | null; instrument: string | null; title: string | null; outcome: string | null
  /** Null when the backend returned no valid quantity or notional (never substituted with zero). */
  quantity: string | null; executionNotional: string | null; notionalBasis: string | null; fee: string | null; realized: string | null; costBasis: string | null; realizedReturn: string | null; posted: boolean
  /** Before fees: gross realized result, gross (execution) cost basis released and its per-contract average. */
  grossRealized: string | null; grossCostBasis: string | null; averageEntryExecutionPrice: string | null
  basisPerContract: string | null; entryBasisBand: string | null; exitQuantityBand: string | null; positionSizeBeforeExit: string | null; preExitPositionSizeBand: string | null
  /** Before-fee entry price band, and the quantity-weighted age of the inventory the exit released (ms) with its band. */
  entryExecutionPriceBand: string | null; meanAcquisitionAgeMs: string | null; holdingDurationBand: string | null
  /** The exit's fill role as the venue reported it; 'unknown' when not reported. */
  liquidityRole: 'maker' | 'taker' | 'unknown' }
export interface ResearchGroupRow { title?: string | null; venue?: string | null; id: string | null; secondaryId: string | null; sampleCount: number; eligibleCount: number; winningCount: number; excludedCount: number; winRate: string | null; knownNetRealized: string | null }
export interface TradeResearch { totalNetRealized?: string | null; from: string; asOf: string; sampleCount: number; postedCount: number; missingBasis: number; missingFee: number; availability: string; groups: ResearchGroupRow[]; items: ExitFill[]; total: number; offset: number; limit: number
  methodology: string | null; cohortBoundaries: string | null; evidenceRevision: string | null
  holdingDuration: { methodology: string | null; available: number; unavailable: number } | null
  distribution: { basis: string | null; winRate: string | null; gains: number; losses: number; breakeven: number; unavailable: number } | null
  largestGains: ExitFill[]; largestLosses: ExitFill[]
  dailyExitActivity: { day: string; exits: number }[]
  categoryCoverage: { labeled: number; unlabeled: number } | null
  /** Exits with a reported maker or taker role; null when the backend didn't report coverage. */
  liquidityRoleCoverage: { maker: number; taker: number; unknown: number } | null }

const fill = (i: Obj): ExitFill | null => {
  const id = s(i.id), at = s(i.at), venue = s(i.venue)
  if (!id || !at || !venue) return null // a fill without identity, time or venue is dropped, not shown with placeholders
  const rep = isObj(i.reporting) ? i.reporting : null
  return { id, at, venue, asset: s(i.asset), reportingNet: rep ? s(rep.netRealized) : null, reportingAmounts: rep ? { gross: s(rep.grossRealized), execution: s(rep.executionNotional), entry: s(rep.entryPrice), basis: s(rep.costBasis), fee: s(rep.fee) } : undefined, account: s(i.account), market: s(i.market), event: s(i.event), category: s(i.category), instrument: s(i.instrument), title: s(i.title), outcome: s(i.outcome),
    quantity: s(i.quantity), executionNotional: s(i.executionNotional), notionalBasis: s(i.notionalBasis), fee: s(i.fee), realized: s(i.realized), costBasis: s(i.costBasis), realizedReturn: s(i.realizedReturn), posted: i.posted === true,
    grossRealized: s(i.grossRealized), grossCostBasis: s(i.grossCostBasis), averageEntryExecutionPrice: s(i.averageEntryExecutionPrice), basisPerContract: s(i.basisPerContract),
    entryBasisBand: s(i.entryBasisBand), exitQuantityBand: s(i.exitQuantityBand) ?? s(i.positionSizeBand), positionSizeBeforeExit: s(i.positionSizeBeforeExit), preExitPositionSizeBand: s(i.preExitPositionSizeBand),
    entryExecutionPriceBand: s(i.entryExecutionPriceBand), meanAcquisitionAgeMs: s(i.meanAcquisitionAgeMs), holdingDurationBand: s(i.holdingDurationBand),
    liquidityRole: i.liquidityRole === 'maker' || i.liquidityRole === 'taker' ? i.liquidityRole : 'unknown' }
}
const fills = (v: unknown) => arr(v).map(fill).filter((x): x is ExitFill => !!x)

export async function readTradeResearch(portfolioId: string, q: { asset: string | null; currency?: string | null; venue?: string | null; region?: string; asOf: string; from: string; groupBy: ResearchGroup; secondaryGroupBy?: ResearchGroup; category?: string; translation?: 'cutoff'; fxAsOf?: string; rateEvidenceMode?: 'retrospective'; groupId?: string; groupMissing?: boolean; order?: 'net_ascending'; offset: number; limit: number }, transport: typeof fetch = fetch): Promise<TradeResearch> {
  const p = new URLSearchParams({ ...(q.asset ? { asset: q.asset } : {}), ...(q.currency ? { currency: q.currency } : {}), asOf: q.asOf, from: q.from, groupBy: q.groupBy, offset: String(q.offset), limit: String(q.limit), ...(q.secondaryGroupBy ? { secondaryGroupBy: q.secondaryGroupBy } : {}), ...(q.category ? { category: q.category } : {}), ...(q.venue ? { venue: q.venue } : {}), ...(q.region ? { region: q.region } : {}), ...(q.groupId !== undefined ? { groupId: q.groupId } : {}), ...(q.translation ? { translation: q.translation } : {}), ...(q.fxAsOf ? { fxAsOf: q.fxAsOf } : {}), ...(q.rateEvidenceMode ? { rateEvidenceMode: q.rateEvidenceMode } : {}), ...(q.groupMissing ? { groupMissing: 'true' } : {}), ...(q.order ? { order: q.order } : {}) })
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/trade-research?${p}`, undefined, transport)
  if (!isObj(r) || !Array.isArray(r.groups) || !Array.isArray(r.items)) throw new ContractError('trade_research')
  const pg = isObj(r.pagination) ? r.pagination : {}
  const hd = isObj(r.holdingDuration) ? r.holdingDuration : null, dist = isObj(r.distribution) ? r.distribution : null, cov = isObj(r.categoryCoverage) ? r.categoryCoverage : null
  return {
    totalNetRealized: s(r.totalNetRealized), from: s(r.from) ?? q.from, asOf: s(r.asOf) ?? q.asOf, sampleCount: cnt(r.sampleCount, 'sampleCount'), postedCount: cnt(r.postedCount, 'postedCount'), missingBasis: cnt(r.missingBasis, 'missingBasis'), missingFee: cnt(r.missingFee, 'missingFee'), availability: s(r.availability) ?? 'unknown',
    groups: arr(r.groups).map((g) => ({ title: s(g.title), venue: s(g.venue), id: s(g.id), secondaryId: s(g.secondaryId), sampleCount: cnt(g.sampleCount, 'groups.sampleCount'), eligibleCount: cnt(g.eligibleCount, 'groups.eligibleCount'), winningCount: cnt(g.winningCount, 'groups.winningCount'), excludedCount: cnt(g.excludedCount, 'groups.excludedCount'), winRate: s(g.winRate), knownNetRealized: s(g.knownNetRealized) })),
    items: fills(r.items),
    total: cnt(pg.total, 'pagination.total'), offset: cnt(pg.offset ?? q.offset, 'pagination.offset'), limit: optCnt(pg.limit) ?? q.limit,
    methodology: s(r.methodology), cohortBoundaries: s(r.cohortBoundaries), evidenceRevision: s(r.evidenceRevision),
    holdingDuration: hd && optCnt(hd.available) != null && optCnt(hd.unavailable) != null ? { methodology: s(hd.methodology), available: optCnt(hd.available)!, unavailable: optCnt(hd.unavailable)! } : null,
    distribution: dist && [dist.gains, dist.losses, dist.breakeven, dist.unavailable].every((x) => optCnt(x) != null) ? { basis: s(dist.basis), winRate: s(dist.winRate), gains: dist.gains as number, losses: dist.losses as number, breakeven: dist.breakeven as number, unavailable: dist.unavailable as number } : null,
    largestGains: fills(r.largestGains), largestLosses: fills(r.largestLosses),
    dailyExitActivity: arr(r.dailyExitActivity).flatMap((d) => { const day = s(d.day), exits = optCnt(d.exits); return day && exits != null ? [{ day, exits }] : [] }),
    liquidityRoleCoverage: (() => { const c = isObj(r.liquidityRoleCoverage) ? r.liquidityRoleCoverage : null; const m = optCnt(c?.maker), t = optCnt(c?.taker), u = optCnt(c?.unknown); return m != null && t != null && u != null ? { maker: m, taker: t, unknown: u } : null })(),
    categoryCoverage: cov && optCnt(cov.labeled) != null && optCnt(cov.unlabeled) != null ? { labeled: cov.labeled as number, unlabeled: cov.unlabeled as number } : null,
  }
}

/** One consolidated point in the reporting currency: the backend's complete value (null when some asset has no
 *  conversion or valuation) and its known subtotal, with the point's own eligibility. */
export interface ReportingPoint { marketQuality?: { carried: number; staleCarried: number }; asOf: string; completeValue: string | null; knownSubtotal: string | null; eligible: boolean; reason: string | null; twr: string | null; drawdown: string | null
  /** Tracked holdings at the point, in the reporting currency (known subtotals; positions not included are counted). */
  realized: TrackedTotal; unrealized: TrackedTotal; marked: TrackedTotal; grossRealized: TrackedTotal
  /** The backend's trailing windows ending at this point (7 … 365 days); a window without an exact boundary keeps its coverage. */
  rolling: { windowDays: number; from: string | null; value: string | null; coverage: string | null }[] }
/** Tracked holdings in the reporting currency: known subtotals, with the count of positions that couldn't be included. */
export interface TrackedTotal { knownSubtotal: string | null; unavailablePositions: number | null }
export interface ReportingPerformance {
  currency: string; twr: string | null; twrUnavailableReason: string | null; openingValue: string | null; endingValue: string | null
  endingKnownSubtotal: string | null; endingEligible: boolean; endingReason: string | null; maximumDrawdown: string | null
  native: { asset: string; value: string | null; quality: string | null; netRealized: TrackedTotal; netUnrealized: TrackedTotal }[]
  history: ReportingPoint[]
  /** External flows the period crossed (deposits, withdrawals); 0 means the capital didn't change. */
  flowCount: number
  /** The backend's drawdown episodes (peak, trough, recovery, depth), when it returns them. */
  episodes: { peak: string | null; trough: string | null; recovered: string | null; depth: string | null }[]
  trailing: { windowDays: number; value: string | null; coverage: string | null }[]
  tracked: { markedValue: TrackedTotal; netRealized: TrackedTotal; netUnrealized: TrackedTotal; grossRealized: TrackedTotal; grossUnrealized: TrackedTotal } | null
}
const total = (v: unknown): TrackedTotal => (isObj(v) ? { knownSubtotal: s(v.knownSubtotal), unavailablePositions: optCnt(v.unavailablePositions) } : { knownSubtotal: null, unavailablePositions: null })
const point = (o: Obj): ReportingPoint | null => { const asOf = s(o.asOf); return asOf ? { asOf, completeValue: s(o.completeValue), knownSubtotal: s(o.knownSubtotal), eligible: o.eligible === true, reason: s(o.ineligibleReason),
  ...(isObj(o.marketReferenceQuality) ? { marketQuality: { carried: optCnt(o.marketReferenceQuality.carriedReferenceCount) ?? 0,
    staleCarried: optCnt(o.marketReferenceQuality.staleCarriedReferenceCount) ?? 0 } } : {}),
  twr: s(o.twr), drawdown: isObj(o.drawdown) ? s(o.drawdown.value) : s(o.drawdown),
  ...(() => { const th = isObj(o.trackedHoldings) ? o.trackedHoldings : {}; return { realized: total(th.netRealized), unrealized: total(th.netUnrealized), marked: total(th.markedValue), grossRealized: total(th.grossRealized) } })(),
  rolling: arr(o.rollingReturns).flatMap((t) => (typeof t.windowDays === 'number' ? [{ windowDays: t.windowDays, from: s(t.from), value: s(t.value), coverage: s(t.coverage) }] : [])) } : null }
export function readReportingResponse(r: unknown): ReportingPerformance {
  if (!isObj(r) || !s(r.currency)) throw new ContractError('reporting_performance')
  const o = isObj(r.opening) ? r.opening : {}, e = isObj(r.ending) ? r.ending : {}
  const t = isObj(e.trackedHoldings) ? e.trackedHoldings : null
  const dd = isObj(r.maximumDrawdown) ? s(r.maximumDrawdown.value) : s(r.maximumDrawdown)
  return { currency: s(r.currency)!, twr: s(r.twr), twrUnavailableReason: s(r.twrUnavailableReason), openingValue: s(o.completeValue), endingValue: s(e.completeValue),
    endingKnownSubtotal: s(e.knownSubtotal), endingEligible: e.eligible === true, endingReason: s(e.ineligibleReason), maximumDrawdown: dd,
    native: arr(r.native).flatMap((x) => { const a = s(x.asset), end = isObj(x.ending) ? x.ending : {}, th = isObj(end.trackedHoldings) ? end.trackedHoldings : {}
      return a ? [{ asset: a, value: s(end.value), quality: s(end.valuationQuality), netRealized: total(th.netRealized), netUnrealized: total(th.netUnrealized) }] : [] }),
    history: arr(r.history).flatMap((p) => point(p) ?? []),
    flowCount: Array.isArray(r.cashFlowBoundaries) ? r.cashFlowBoundaries.length : 0,
    episodes: arr(r.drawdownEpisodes).map((e) => ({ peak: s(e.peakAt) ?? s(e.peak), trough: s(e.troughAt) ?? s(e.trough), recovered: s(e.recoveredAt) ?? s(e.recovery), depth: isObj(e.depth) ? s(e.depth.value) : s(e.depth) ?? s(e.maximumDrawdown) })),
    trailing: arr(r.trailingReturns).flatMap((t) => (typeof t.windowDays === 'number' ? [{ windowDays: t.windowDays, value: s(t.value), coverage: s(t.coverage) }] : [])),
    tracked: t ? { markedValue: total(t.markedValue), netRealized: total(t.netRealized), netUnrealized: total(t.netUnrealized), grossRealized: total(t.grossRealized), grossUnrealized: total(t.grossUnrealized) } : null }
}
const reportingCache = new Map<string, Promise<ReportingPerformance>>()
/** Cached per portfolio, cutoff, range and currency (the page and Analytics read the same period). */
export function readReportingPerformance(portfolioId: string, q: { from: string; asOf: string; currency: string; venue?: string; accounts?: string; asset?: string }, transport: typeof fetch = fetch, revision?: string): Promise<ReportingPerformance> {
  const key = JSON.stringify([portfolioId, new URLSearchParams(q).toString(), revision])
  let p = reportingCache.get(key)
  if (!p) {
    p = backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/reporting-performance?${new URLSearchParams(q)}`, undefined, transport).then(readReportingResponse)
    p.catch(() => reportingCache.delete(key))
    if (reportingCache.size > 24) reportingCache.delete(reportingCache.keys().next().value!)
    reportingCache.set(key, p)
  }
  return p
}

/* ── Resolved positions (GET /portfolios/:id/analytics/resolved-positions) ──
   Posted settlement records with verified binary outcomes, a separate population from exit fills. The backend counts
   eligible records and wins; the frontend never re-derives a rate or bands entries. Rate limited (8 per minute). */
export interface CalibrationBand { lower: number; upper: number; upperInclusive: boolean; n: number; meanReference: number | null; frequency: number | null; gap: number | null }
export interface CalibrationSet { bins: CalibrationBand[]; n: number; brier: number | null }
/** The backend's banded calibration over held-to-settlement records. The reference is the weighted gross acquisition
 *  price (never the fee-inclusive basis); bands are fixed by the backend and empty bands stay empty. */
export interface ResolvedCalibration {
  referenceMethod: string; weighting: string; all: CalibrationSet; excluded: number
  yes: CalibrationSet | null; no: CalibrationSet | null
  matched: { yes: CalibrationSet; no: CalibrationSet } | null
  distinct: (CalibrationSet & { repeatedPostings: number }) | null
}
export interface ResolvedSummary { sampleCount: number; eligibleCount: number; excludedCount: number; wins: number; winRate: number | null; calibration?: ResolvedCalibration | null }
const unit = (v: unknown, f: string): number | null => {
  if (v == null) return null
  const x = typeof v === 'string' ? readDecimal(v) : null
  if (x == null || x < -1 || x > 1) throw new ContractError(f)
  return x
}
function readCalibrationSet(v: unknown, f: string): CalibrationSet | null {
  if (!isObj(v) || !Array.isArray(v.bins)) return null
  const bins = v.bins.filter(isObj).map((b, i): CalibrationBand => {
    const lower = unit(b.lower, `${f}.bins[${i}].lower`), upper = unit(b.upper, `${f}.bins[${i}].upper`)
    if (lower == null || upper == null || upper <= lower) throw new ContractError(`${f}.bins[${i}]`)
    const n = b.sampleCount
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new ContractError(`${f}.bins[${i}].sampleCount`)
    return { lower, upper, upperInclusive: b.upperInclusive === true, n, meanReference: unit(b.meanReference, `${f}.meanReference`), frequency: unit(b.resolutionFrequency, `${f}.resolutionFrequency`), gap: unit(b.gap, `${f}.gap`) }
  })
  const n = typeof v.sampleCount === 'number' && Number.isInteger(v.sampleCount) && v.sampleCount >= 0 ? v.sampleCount : bins.reduce((a, b) => a + b.n, 0)
  if (bins.reduce((a, b) => a + b.n, 0) !== n) throw new ContractError(`${f}.sampleCount`)
  return { bins, n, brier: unit(v.brierScore, `${f}.brierScore`) }
}
export function readResolvedCalibration(v: unknown): ResolvedCalibration | null {
  if (!isObj(v)) return null
  const all = readCalibrationSet(v, 'calibration')
  if (!all) return null
  const mm = isObj(v.matchedMarkets) ? v.matchedMarkets : null
  const my = mm && readCalibrationSet(mm.yes, 'matchedMarkets.yes'), mn = mm && readCalibrationSet(mm.no, 'matchedMarkets.no')
  const df = isObj(v.distinctForecasts) ? v.distinctForecasts : null
  const d = df && readCalibrationSet(df, 'distinctForecasts')
  return {
    referenceMethod: s(v.referenceMethod) ?? 'unknown', weighting: s(v.weighting) ?? 'unknown', all,
    excluded: typeof v.excludedCount === 'number' && v.excludedCount >= 0 ? v.excludedCount : 0,
    yes: readCalibrationSet(v.yes, 'calibration.yes'), no: readCalibrationSet(v.no, 'calibration.no'),
    matched: my && mn ? { yes: my, no: mn } : null,
    distinct: d ? { ...d, repeatedPostings: typeof df!.repeatedPostingCount === 'number' ? df!.repeatedPostingCount : 0 } : null,
  }
}
export function readResolvedSummary(raw: unknown): ResolvedSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ContractError('resolvedPositions')
  const v = raw as Record<string, unknown>
  const n = (x: unknown, f: string) => { if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) throw new ContractError(f); return x }
  const rate = v.resolutionWinRate == null ? null : typeof v.resolutionWinRate === 'string' ? readDecimal(v.resolutionWinRate) : null
  if (v.resolutionWinRate != null && (rate == null || rate < 0 || rate > 1)) throw new ContractError('resolutionWinRate')
  const out = { sampleCount: n(v.sampleCount, 'sampleCount'), eligibleCount: n(v.eligibleCount, 'eligibleCount'), excludedCount: n(v.excludedCount, 'excludedCount'), wins: n(v.wins, 'wins'), winRate: rate, ...('calibration' in v ? { calibration: readResolvedCalibration(v.calibration) } : {}) }
  if (out.wins > out.eligibleCount || out.eligibleCount > out.sampleCount) throw new ContractError('resolvedPositions.counts')
  return out
}
const resolvedCache = new Map<string, Promise<ResolvedSummary>>()
/** `asset: null` reads every settlement asset of the portfolio (the whole-portfolio scope). */
export function readResolved(portfolioId: string, q: { asset: string | null; venue?: string | null; asOf: string; from: string; side?: 'yes' | 'no' }, t: typeof fetch = fetch): Promise<ResolvedSummary> {
  const params = new URLSearchParams({ ...(q.asset ? { asset: q.asset } : {}), asOf: q.asOf, from: q.from, limit: '1', ...(q.side ? { side: q.side } : {}), ...(q.venue ? { venue: q.venue } : {}) })
  const key = portfolioId + '?' + params
  let p = resolvedCache.get(key)
  if (!p) {
    p = backendRequest('portfolios/' + encodeURIComponent(portfolioId) + '/analytics/resolved-positions?' + params, undefined, t).then(readResolvedSummary)
    p.catch(() => resolvedCache.delete(key))
    resolvedCache.set(key, p)
  }
  return p
}

const assetPerfCache = new Map<string, Promise<Performance>>()
/** One settlement asset's canonical performance for a period (per-holding tracked changes included), cached per query. */
export function readAssetPerformance(portfolioId: string, q: { asset: string; asOf: string; from: string; accounts: string[] }, transport: typeof fetch = fetch): Promise<Performance> {
  const params = new URLSearchParams({ asset: q.asset, asOf: q.asOf, from: q.from, ...(q.accounts.length ? { accounts: q.accounts.join(',') } : {}) })
  const key = portfolioId + '?' + params
  let p = assetPerfCache.get(key)
  if (!p) {
    p = backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/performance?${params}`, undefined, transport).then(readPerformance)
    p.catch(() => assetPerfCache.delete(key))
    assetPerfCache.set(key, p)
  }
  return p
}
