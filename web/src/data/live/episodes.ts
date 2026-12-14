/* Backend position episodes, execution activity, closed-episode statistics and daily realized results
   (GET /analytics/position-episodes, /analytics/realized-calendar). Every figure is the backend's; a missing value
   stays null and is never shown as zero. Definitions: docs/PORTFOLIO_INTELLIGENCE.md. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' ? v : null)
const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : [])
const cnt = (v: unknown, field: string) => { if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v; throw new ContractError(`episodes.${field}`) }
const obj = (v: unknown) => (isObj(v) ? v : {})

export type AmountEvidence = 'provider_reported' | 'execution_derived' | 'user_declared' | 'hypothetical' | 'unavailable'
export interface ExecutionActivity {
  asset: string; executions: number; buys: number; sells: number; completeSetConversions: number; excludedUnposted: number
  distinctInstruments: number; activeDays: number; firstExecutionAt: string | null; lastExecutionAt: string | null
  volume: { total: string | null; buy: string | null; sell: string | null; sides?: Record<'buy' | 'sell', { unavailableExecutions: number }>; measuredExecutions: number; unavailableExecutions: number; completeness: string; qualification: string }
  amountEvidence: { evidence: AmountEvidence; executions: number; volume: string | null }[]
  fees: { knownExecutionFees: string | null; executionsWithUnknownFee: number; executionsWithCrossAssetFee: number; completeness: string }
  reporting: { total: string | null; buy: string | null; sell: string | null; missingReference: number; completeness: string } | null
}
export interface EpisodeStatistics {
  closed: number; eligible: number; excluded: { reason: string; count: number }[]
  profitable: number; losing: number; breakeven: number; winRate: string | null; netRealized: string | null
  sumOfGains: string; sumOfLosses: string; averageGain: string | null; averageLoss: string | null; largestGain: string | null; largestLoss: string | null
  averageWinLossRatio: string | null
  streaks: { longestWin: number | null; longestLoss: number | null; current: { outcome: 'win' | 'loss'; count: number } | null }
  profitFactor: string | null; profitFactorReason: string | null; expectancy: string | null
  returnOnCost: { episodes: number; value: string | null; averageEpisodeReturn: string | null }
  holding: { measured: number; unmeasured: number; meanMs: string | null; medianMs: string | null }
  gross: { episodes: number; realized: string | null }
  fees: { episodes: number; unknown: number; total: string | null }
  /** Gross, fees and net over one population: eligible episodes whose gross result and fees are both known. */
  aligned: { episodes: number; excluded: number; grossRealized: string | null; fees: string | null; netRealized: string | null }
}
export interface DayStatistics {
  activeTradingDays: number; calendarDays: number; tradingFrequency: string | null
  realizedDays: number; incompleteDays: number; executionOnlyDays: number
  profitableDays: number; losingDays: number; breakevenDays: number; dayWinRate: string | null
  averageProfitableDay: string | null; averageLosingDay: string | null
  bestDay: { day: string; value: string } | null; worstDay: { day: string; value: string } | null
}
export interface EpisodeEvent { reportingRealized?: string | null; eventId: string; type: string; at: string; quantityDelta: string; realized: string | null; price: string | null; evidence: AmountEvidence | null }
export interface Episode {
  id: string; venue: string; account: string; asset: string; instrument: string; status: 'open' | 'closed'
  opening: 'recorded_entry' | 'declared_opening' | 'complete_set_conversion'; openedAt: string; closedAt: string | null; lastActivityAt: string
  closing: 'exit' | 'settlement' | 'complete_set_conversion' | null; entries: number; exits: number
  acquiredQuantity: string; releasedQuantity: string; quantity: string
  grossAcquisitionCost: string | null; acquisitionFees: string | null; feeInclusiveAcquisitionCost: string | null
  exitFees: string | null; fees: string | null; exitProceeds: string | null; grossRealized: string | null; netRealized: string | null
  returnOnCost: string | null; grossReturnOnCost: string | null; durationMs: string | null
  settlement: { status: 'not_held_to_settlement' | 'pending_payout' | 'paid' | 'no_payout'; resolvedAt: string | null; entitled: string; paid: string; pending: string; paidAt: string | null }
  eligibility: string; openingBoundary?: string | null; history: 'declared_complete' | 'not_declared'; amountEvidence: AmountEvidence[]
  title: string | null; outcome: string | null; market: string | null; event: string | null; category: string | null
  reporting: { netRealized: string | null; feeInclusiveAcquisitionCost?: string | null; grossAcquisitionCost?: string | null; acquisitionFees?: string | null; exitFees?: string | null; exitProceeds?: string | null; grossRealized?: string | null; payoutDue?: string | null; payoutPaid?: string | null; payoutPending?: string | null } | null
  events: EpisodeEvent[]
}
export type CalendarUnit = 'day' | 'week' | 'month' | 'year'
export interface CalendarNet { period: string; from: string; through: string; amount: string | null }
const calendarUnits: CalendarUnit[] = ['day', 'week', 'month', 'year']
export interface TradingAttribution { exits: string | null; grossExits: string | null; exitFees: string | null; otherRealized: string | null }
export interface TradingRealized { attribution: TradingAttribution | null; valuationEvidenceMode: 'knowledge' | 'retrospective' | null; amount: string | null; net: string | null; unrealized: string | null; unrealizedChange: string | null; known: number; missing: number; points: { at: string; amount: string | null }[]; netPoints: { at: string; amount: string | null; carried?: number; lastObserved?: number }[]; months: { month: string; amount: string | null }[]; netCalendar: Partial<Record<CalendarUnit, CalendarNet[]>> }
export type DirectionalStatistics = Pick<EpisodeStatistics, 'eligible' | 'profitable' | 'losing' | 'breakeven' | 'winRate' | 'streaks'>
export interface EpisodesResponse {
  tradingRealized: TradingRealized | null
  direction: DirectionalStatistics | null
  from: string; asOf: string; reportingCurrency: string | null
  activity: { executions: ExecutionActivity[]; reportingVolume: { total: string | null; complete: boolean; sides?: Record<'buy' | 'sell', { amount: string | null; complete: boolean }> } | null; activeTradingDays: number | null; distinctMarkets: number; distinctEvents: number }
  days: { byAsset: (DayStatistics & { asset: string })[]; reporting: (DayStatistics & { currency: string }) | null } | null
  statistics: (EpisodeStatistics & { asset: string })[]
  reporting: { currency: string; missingReference: number; completeness: string; statistics: EpisodeStatistics | null } | null
  openEpisodes: number; historyCoverage: { declaredComplete: number; notDeclared: number }
  /** Null for `view=summary`, which returns the figures without a list. */
  total: number | null; offset: number; limit: number; items: Episode[]
}

function readDays(r: Obj, field: string): DayStatistics {
  const day = (v: unknown) => (isObj(v) && s(v.day) && s(v.value) ? { day: s(v.day)!, value: s(v.value)! } : null)
  return { activeTradingDays: cnt(r.activeTradingDays, field + '.active'), calendarDays: cnt(r.calendarDays, field + '.calendar'), tradingFrequency: s(r.tradingFrequency),
    realizedDays: cnt(r.realizedDays, field + '.realized'), incompleteDays: cnt(r.incompleteDays ?? 0, field + '.incomplete'), executionOnlyDays: cnt(r.executionOnlyDays ?? 0, field + '.executionOnly'),
    profitableDays: cnt(r.profitableDays, field + '.profitable'), losingDays: cnt(r.losingDays, field + '.losing'), breakevenDays: cnt(r.breakevenDays, field + '.breakeven'),
    dayWinRate: s(r.dayWinRate), averageProfitableDay: s(r.averageProfitableDay), averageLosingDay: s(r.averageLosingDay), bestDay: day(r.bestDay), worstDay: day(r.worstDay) }
}

function readStreaks(r: Obj, field: string): EpisodeStatistics['streaks'] {
  const streak = obj(r.streaks), current = obj(streak.current)
  return {
      longestWin: streak.longestWin == null ? null : cnt(streak.longestWin, field + '.winningStreak'),
      longestLoss: streak.longestLoss == null ? null : cnt(streak.longestLoss, field + '.losingStreak'),
      current: current.outcome === 'win' || current.outcome === 'loss' ? { outcome: current.outcome, count: cnt(current.count, field + '.currentStreak') } : null }
}

function readStats(r: Obj, field: string): EpisodeStatistics {
  const roc = obj(r.returnOnCost), hold = obj(r.holding), gross = obj(r.gross), fees = obj(r.fees), al = obj(r.aligned)
  return { averageWinLossRatio: s(r.averageWinLossRatio), streaks: readStreaks(r, field),
    closed: cnt(r.closed, field + '.closed'), eligible: cnt(r.eligible, field + '.eligible'),
    excluded: arr(r.excluded).map((x) => ({ reason: s(x.reason) ?? 'unknown', count: cnt(x.count, field + '.excluded') })),
    profitable: cnt(r.profitable, field + '.profitable'), losing: cnt(r.losing, field + '.losing'), breakeven: cnt(r.breakeven, field + '.breakeven'),
    winRate: s(r.winRate), netRealized: s(r.netRealized), sumOfGains: s(r.sumOfGains) ?? '0', sumOfLosses: s(r.sumOfLosses) ?? '0',
    averageGain: s(r.averageGain), averageLoss: s(r.averageLoss), largestGain: s(r.largestGain), largestLoss: s(r.largestLoss),
    profitFactor: s(r.profitFactor), profitFactorReason: s(r.profitFactorReason), expectancy: s(r.expectancy),
    returnOnCost: { episodes: cnt(roc.episodes ?? 0, field + '.roc'), value: s(roc.value), averageEpisodeReturn: s(roc.averageEpisodeReturn) },
    holding: { measured: cnt(hold.measured ?? 0, field + '.holding'), unmeasured: cnt(hold.unmeasured ?? 0, field + '.holding'), meanMs: s(hold.meanMs), medianMs: s(hold.medianMs) },
    gross: { episodes: cnt(gross.episodes ?? 0, field + '.gross'), realized: s(gross.realized) },
    fees: { episodes: cnt(fees.episodes ?? 0, field + '.fees'), unknown: cnt(fees.unknown ?? 0, field + '.fees'), total: s(fees.total) },
    aligned: { episodes: cnt(al.episodes ?? 0, field + '.aligned'), excluded: cnt(al.excluded ?? 0, field + '.aligned'), grossRealized: s(al.grossRealized), fees: s(al.fees), netRealized: s(al.netRealized) } }
}

export function readEpisode(r: Obj): Episode {
  const id = s(r.id), instrument = s(r.instrument), openedAt = s(r.openedAt)
  if (!id || !instrument || !openedAt) throw new ContractError('episodes.item')
  const st = obj(r.settlement)
  return { id, venue: s(r.venue) ?? '', account: s(r.account) ?? '', asset: s(r.asset) ?? '', instrument, status: r.status === 'open' ? 'open' : 'closed',
    opening: (s(r.opening) ?? 'recorded_entry') as Episode['opening'], openedAt, closedAt: s(r.closedAt), lastActivityAt: s(r.lastActivityAt) ?? openedAt,
    closing: s(r.closing) as Episode['closing'], entries: cnt(r.entries, 'entries'), exits: cnt(r.exits, 'exits'),
    acquiredQuantity: s(r.acquiredQuantity) ?? '0', releasedQuantity: s(r.releasedQuantity) ?? '0', quantity: s(r.quantity) ?? '0',
    grossAcquisitionCost: s(r.grossAcquisitionCost), acquisitionFees: s(r.acquisitionFees), feeInclusiveAcquisitionCost: s(r.feeInclusiveAcquisitionCost),
    exitFees: s(r.exitFees), fees: s(r.fees), exitProceeds: s(r.exitProceeds), grossRealized: s(r.grossRealized), netRealized: s(r.netRealized),
    returnOnCost: s(r.returnOnCost), grossReturnOnCost: s(r.grossReturnOnCost), durationMs: s(r.durationMs),
    settlement: { status: (s(st.status) ?? 'not_held_to_settlement') as Episode['settlement']['status'], resolvedAt: s(st.resolvedAt), entitled: s(st.entitled) ?? '0',
      paid: s(st.paid) ?? '0', pending: s(st.pending) ?? '0', paidAt: s(st.paidAt) },
    eligibility: s(r.eligibility) ?? 'result_unavailable', openingBoundary: s(r.openingBoundary), history: r.history === 'declared_complete' ? 'declared_complete' : 'not_declared',
    amountEvidence: (Array.isArray(r.amountEvidence) ? r.amountEvidence.filter((x): x is AmountEvidence => typeof x === 'string') : []),
    title: s(r.title), outcome: s(r.outcome), market: s(r.market), event: s(r.event), category: s(r.category),
    reporting: isObj(r.reporting) ? { netRealized: s(r.reporting.netRealized), feeInclusiveAcquisitionCost: s(r.reporting.feeInclusiveAcquisitionCost), grossAcquisitionCost: s(r.reporting.grossAcquisitionCost),
      acquisitionFees: s(r.reporting.acquisitionFees), exitFees: s(r.reporting.exitFees), exitProceeds: s(r.reporting.exitProceeds),
      grossRealized: s(r.reporting.grossRealized), payoutDue: s(r.reporting.payoutDue), payoutPaid: s(r.reporting.payoutPaid), payoutPending: s(r.reporting.payoutPending) } : null,
    events: arr(r.events).map((e) => ({ eventId: s(e.eventId) ?? '', type: s(e.type) ?? '', at: s(e.at) ?? '', quantityDelta: s(e.quantityDelta) ?? '0',
      realized: s(e.realized), reportingRealized: s(e.reportingRealized), price: s(e.price), evidence: s(e.evidence) as AmountEvidence | null })) }
}

export function readEpisodesResponse(raw: unknown): EpisodesResponse {
  // `view=items` returns the paged list only (no figures); every other view must carry the activity block.
  if (!isObj(raw) || !Array.isArray(raw.items) || (!isObj(raw.activity) && !isObj(raw.pagination))) throw new ContractError('episodes')
  const a = obj(raw.activity), listOnly = !isObj(raw.activity), pg = isObj(raw.pagination) ? raw.pagination : null, dy = isObj(raw.days) ? raw.days : null, rep = isObj(raw.reporting) ? raw.reporting : null, hc = obj(raw.historyCoverage)
  return { from: s(raw.from) ?? '', asOf: s(raw.asOf) ?? '', reportingCurrency: s(raw.reportingCurrency),
    days: dy ? { byAsset: arr(dy.byAsset).map((x) => ({ asset: s(x.asset) ?? '', ...readDays(x, 'days') })),
      reporting: isObj(dy.reporting) ? { currency: s(dy.reporting.currency) ?? '', ...readDays(dy.reporting, 'days.reporting') } : null } : null,
    activity: { activeTradingDays: a.activeTradingDays == null ? null : cnt(a.activeTradingDays, 'activeTradingDays'), distinctMarkets: listOnly ? 0 : cnt(a.distinctMarkets, 'distinctMarkets'), distinctEvents: listOnly ? 0 : cnt(a.distinctEvents, 'distinctEvents'),
      reportingVolume: isObj(a.reportingVolume) ? { total: s(a.reportingVolume.total), complete: a.reportingVolume.complete === true,
        sides: isObj(a.reportingVolume.sides) ? {
          buy: { amount: s(obj(a.reportingVolume.sides.buy).amount), complete: obj(a.reportingVolume.sides.buy).complete === true },
          sell: { amount: s(obj(a.reportingVolume.sides.sell).amount), complete: obj(a.reportingVolume.sides.sell).complete === true },
        } : undefined } : null,
      executions: arr(a.executions).map((x) => {
        const v = obj(x.volume), f = obj(x.fees), asset = s(x.asset)
        if (!asset) throw new ContractError('episodes.activity')
        return { asset, executions: cnt(x.executions, 'executions'), buys: cnt(x.buys, 'buys'), sells: cnt(x.sells, 'sells'),
          completeSetConversions: cnt(x.completeSetConversions, 'conversions'), excludedUnposted: cnt(x.excludedUnposted, 'excluded'),
          distinctInstruments: cnt(x.distinctInstruments, 'instruments'), activeDays: cnt(x.activeDays, 'activeDays'),
          firstExecutionAt: s(x.firstExecutionAt), lastExecutionAt: s(x.lastExecutionAt),
          volume: { total: s(v.total), buy: s(v.buy), sell: s(v.sell),
            sides: isObj(v.sides) ? { buy: { unavailableExecutions: cnt(obj(v.sides.buy).unavailableExecutions ?? 0, 'buy unavailable') }, sell: { unavailableExecutions: cnt(obj(v.sides.sell).unavailableExecutions ?? 0, 'sell unavailable') } } : undefined,
            measuredExecutions: cnt(v.measuredExecutions, 'measured'),
            unavailableExecutions: cnt(v.unavailableExecutions, 'unavailable'), completeness: s(v.completeness) ?? 'known_subtotal', qualification: s(v.qualification) ?? 'recorded' },
          amountEvidence: arr(x.amountEvidence).map((e) => ({ evidence: s(e.evidence) as AmountEvidence, executions: cnt(e.executions, 'evidence'), volume: s(e.volume) })),
          fees: { knownExecutionFees: s(f.knownExecutionFees), executionsWithUnknownFee: cnt(f.executionsWithUnknownFee ?? 0, 'fees'), executionsWithCrossAssetFee: cnt(f.executionsWithCrossAssetFee ?? 0, 'fees.crossAsset'), completeness: s(f.completeness) ?? 'known_subtotal' },
          reporting: isObj(x.reporting) ? { total: s(x.reporting.total), buy: s(x.reporting.buy), sell: s(x.reporting.sell),
            missingReference: cnt(x.reporting.missingReference ?? 0, 'missingReference'), completeness: s(x.reporting.completeness) ?? 'known_subtotal' } : null }
      }) },
    tradingRealized: isObj(raw.tradingRealized) ? {
      attribution: isObj(raw.tradingRealized.attribution) ? {
        exits: s(raw.tradingRealized.attribution.exits), grossExits: s(raw.tradingRealized.attribution.grossExits),
        exitFees: s(raw.tradingRealized.attribution.exitFees), otherRealized: s(raw.tradingRealized.attribution.otherRealized),
      } : null,
      valuationEvidenceMode: raw.tradingRealized.valuationEvidenceMode === 'knowledge' || raw.tradingRealized.valuationEvidenceMode === 'retrospective' ? raw.tradingRealized.valuationEvidenceMode : null,
      amount: s(raw.tradingRealized.amount), net: s(raw.tradingRealized.net), unrealized: s(raw.tradingRealized.unrealized), unrealizedChange: s(raw.tradingRealized.unrealizedChange),
      known: cnt(raw.tradingRealized.known, 'tradingRealized.known'),
      missing: cnt(raw.tradingRealized.missing, 'tradingRealized.missing'),
      months: arr(raw.tradingRealized.months).flatMap((point) => typeof point.month === 'string' ? [{ month: point.month, amount: s(point.amount) }] : []),
      netCalendar: Object.fromEntries(calendarUnits.map((unit) => {
        const calendar = isObj(raw.tradingRealized) && isObj(raw.tradingRealized.netCalendar) ? raw.tradingRealized.netCalendar : {}
        return [unit, arr(calendar[unit]).flatMap((p) => typeof p.period === 'string' && typeof p.from === 'string' && typeof p.through === 'string'
          ? [{ period: p.period, from: p.from, through: p.through, amount: s(p.amount) }] : [])]
      })),
      netPoints: arr(raw.tradingRealized.netPoints).flatMap((point) => typeof point.at === 'string' ? [{ at: point.at, amount: s(point.amount),
        ...(typeof point.carried === 'number' && typeof point.lastObserved === 'number' ? { carried: point.carried, lastObserved: point.lastObserved } : {}) }] : []),
      points: arr(raw.tradingRealized.points).flatMap((point) => typeof point.at === 'string' ? [{ at: point.at, amount: s(point.amount) }] : []),
    } : null,
    direction: isObj(raw.direction) ? {
      eligible: cnt(raw.direction.eligible, 'direction.eligible'),
      profitable: cnt(raw.direction.profitable, 'direction.profitable'),
      losing: cnt(raw.direction.losing, 'direction.losing'),
      breakeven: cnt(raw.direction.breakeven, 'direction.breakeven'),
      winRate: s(raw.direction.winRate),
      streaks: readStreaks(raw.direction, 'direction'),
    } : null,
    statistics: arr(raw.statistics).map((x) => ({ asset: s(x.asset) ?? '', ...readStats(x, 'statistics') })),
    reporting: rep ? { currency: s(rep.currency) ?? '', missingReference: cnt(rep.missingReference ?? 0, 'reporting'), completeness: s(rep.completeness) ?? 'known_subtotal', statistics: isObj(rep.statistics) ? readStats(rep.statistics, 'reporting') : null } : null,
    openEpisodes: cnt(raw.openEpisodes ?? 0, 'openEpisodes'),
    historyCoverage: { declaredComplete: cnt(hc.declaredComplete ?? 0, 'coverage'), notDeclared: cnt(hc.notDeclared ?? 0, 'coverage') },
    total: pg ? cnt(pg.total, 'total') : null, offset: pg ? cnt(pg.offset ?? 0, 'offset') : 0, limit: pg ? cnt(pg.limit ?? 25, 'limit') : 0,
    items: raw.items.filter(isObj).map(readEpisode) }
}

export interface EpisodeQuery {
  translation?: 'cutoff'; fxAsOf?: string; valuationEvidenceMode?: 'retrospective'; rateEvidenceMode?: 'retrospective'; netSeries?: 'daily'
  from: string; asOf: string; asset?: string | null; currency?: string | null; venue?: string | null; accounts?: string | null
  status?: 'closed' | 'open' | 'all'; settlement?: 'exit' | 'settlement' | 'pending_payout' | null; result?: 'profitable' | 'losing' | 'breakeven' | 'excluded' | null
  /** `summary`: figures only; `items`: the paged list only (pagination never reloads the statistics). */
  view?: 'all' | 'summary' | 'items'
  search?: string | null; sort?: 'closedAt' | 'openedAt' | 'netRealized' | 'returnOnCost' | 'duration'; direction?: 'asc' | 'desc'; offset?: number; limit?: number
}
export function episodeParams(q: EpisodeQuery) {
  const p = new URLSearchParams({ from: q.from, asOf: q.asOf })
  for (const k of ['translation', 'fxAsOf', 'valuationEvidenceMode', 'rateEvidenceMode', 'netSeries', 'asset', 'currency', 'venue', 'accounts', 'status', 'settlement', 'result', 'search', 'sort', 'direction', 'view'] as const) {
    const v = q[k]
    if (v) p.set(k, String(v))
  }
  if (q.offset) p.set('offset', String(q.offset))
  if (q.limit) p.set('limit', String(q.limit))
  return p
}
export function readPositionEpisodes(portfolioId: string, q: EpisodeQuery, t: typeof fetch = fetch) {
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/position-episodes?${episodeParams(q)}`, undefined, t).then(readEpisodesResponse)
}

interface RealizedAmount { netRealized: string | null; knownSubtotal: string | null; postings: number; completeness: string }
const readRealizedAmount = (raw: Obj): RealizedAmount => ({
  netRealized: s(raw.netRealized), knownSubtotal: s(raw.knownSubtotal),
  postings: cnt(raw.postings ?? 0, 'calendar.postings'), completeness: s(raw.completeness) ?? 'no_realization',
})
export interface CalendarDate { day: string; assets: CalendarAsset[]; reporting: RealizedAmount | null; partial: boolean }
export interface CalendarAsset {
  asset: string; status: 'complete' | 'incomplete' | 'executions_without_realization'; netRealized: string | null; knownSubtotal: string | null
  trading: string; settlement: string; other: string; postings: number; unknownPostings: number; executions: number
  reporting: (RealizedAmount & { missingReference: number }) | null
}
export interface RealizedCalendar {
  month: string; from: string; through: string; days: CalendarDate[]
  totals: (RealizedAmount & { asset: string; realizedDays: number; incompleteDays: number; unknownPostings: number })[]
  reporting: (RealizedAmount & { currency: string; missingReference: number }) | null
  /** The Analytics period bounding the calendar (UTC). */
  period: { from: string | null; asOf: string }
  historyCoverage: { declaredComplete: number; total: number }; firstActivityAt: string | null
}
export function readCalendarResponse(raw: unknown): RealizedCalendar {
  if (!isObj(raw) || !Array.isArray(raw.days) || !Array.isArray(raw.totals)) throw new ContractError('calendar')
  const rep = isObj(raw.reporting) ? raw.reporting : null, hc = obj(raw.historyCoverage)
  return { month: s(raw.month) ?? '', from: s(raw.from) ?? '', through: s(raw.through) ?? '',
    days: arr(raw.days).map((d) => ({ day: s(d.day) ?? '', partial: d.partial === true, reporting: isObj(d.reporting) ? readRealizedAmount(d.reporting) : null, assets: arr(d.assets).map((a) => ({ asset: s(a.asset) ?? '', status: (s(a.status) ?? 'incomplete') as CalendarAsset['status'],
      netRealized: s(a.netRealized), knownSubtotal: s(a.knownSubtotal), trading: s(a.trading) ?? '0', settlement: s(a.settlement) ?? '0', other: s(a.other) ?? '0',
      postings: cnt(a.postings, 'calendar.postings'), unknownPostings: cnt(a.unknownPostings, 'calendar.unknown'), executions: cnt(a.executions, 'calendar.executions'),
      reporting: isObj(a.reporting) ? { ...readRealizedAmount(a.reporting), missingReference: cnt(a.reporting.missingReference ?? 0, 'calendar.reporting') } : null })) })),
    totals: arr(raw.totals).map((t) => ({ asset: s(t.asset) ?? '', ...readRealizedAmount(t),
      realizedDays: cnt(t.realizedDays, 'calendar.days'), incompleteDays: cnt(t.incompleteDays ?? 0, 'calendar.incomplete'), unknownPostings: cnt(t.unknownPostings, 'calendar.unknown') })),
    reporting: rep ? { currency: s(rep.currency) ?? '', missingReference: cnt(rep.missingReference ?? 0, 'calendar.missing'), ...readRealizedAmount(rep) } : null,
    historyCoverage: { declaredComplete: cnt(hc.declaredComplete ?? 0, 'calendar.coverage'), total: cnt(hc.total ?? 0, 'calendar.coverage') },
    period: { from: s(obj(raw.period).from), asOf: s(obj(raw.period).asOf) ?? s(raw.through) ?? '' },
    firstActivityAt: s(raw.firstActivityAt) }
}
interface DayScope { translation?: 'cutoff'; fxAsOf?: string; rateEvidenceMode?: 'retrospective'; asOf: string; through?: string; from?: string | null; asset?: string | null; currency?: string | null; venue?: string | null; accounts?: string | null }
const scopeParams = (p: URLSearchParams, q: DayScope) => {
  for (const k of ['translation', 'fxAsOf', 'rateEvidenceMode', 'from', 'through', 'asset', 'currency', 'venue', 'accounts'] as const) if (q[k]) p.set(k, q[k]!)
  return p
}
export function readRealizedCalendar(portfolioId: string, q: DayScope & { month: string }, t: typeof fetch = fetch) {
  const p = scopeParams(new URLSearchParams({ month: q.month, asOf: q.asOf }), q)
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/realized-calendar?${p}`, undefined, t).then(readCalendarResponse)
}

export interface RealizedPeriod {
  period: string
  totals: (RealizedAmount & { asset: string })[]
  reporting: RealizedAmount | null
}
export function readRealizedPeriods(portfolioId: string, q: DayScope & { group: 'week' | 'month' | 'year' }, t: typeof fetch = fetch) {
  const p = scopeParams(new URLSearchParams({ group: q.group, asOf: q.asOf }), q)
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/realized-periods?${p}`, undefined, t).then((raw): RealizedPeriod[] => {
    if (!isObj(raw) || !Array.isArray(raw.items)) throw new ContractError('realized_periods')
    return arr(raw.items).map((row) => ({ period: s(row.period) ?? '',
      totals: arr(row.totals).map((value) => ({ asset: s(value.asset) ?? '', ...readRealizedAmount(value) })),
      reporting: isObj(row.reporting) ? readRealizedAmount(row.reporting) : null }))
  })
}

/** One posting of a UTC day: an execution (no result) or a realized leg (trading, settlement, other). */
export interface DayPosting {
  eventId: string; kind: 'execution' | 'trading' | 'settlement' | 'other'; type: string; at: string; venue: string; account: string; asset: string
  instrument: string | null; quantityDelta: string; price: string | null; fee: string | null; feeAsset: string | null
  realized: string | null; resultKnown: boolean | null; reporting: { realized: string | null } | null; episodes: string[]
  market: string | null; title: string | null; outcome: string | null
}
export interface RealizedDay { day: string; summary: CalendarDate; total: number; offset: number; limit: number; items: DayPosting[] }
const KINDS = ['execution', 'trading', 'settlement', 'other'] as const
export function readRealizedDayResponse(raw: unknown): RealizedDay {
  if (!isObj(raw) || !isObj(raw.summary) || !Array.isArray(raw.items)) throw new ContractError('realizedDay')
  const pg = obj(raw.pagination), sum = readCalendarResponse({ days: [raw.summary], totals: [] }).days[0]
  return { day: s(raw.day) ?? '', summary: sum, total: cnt(pg.total, 'day.total'), offset: cnt(pg.offset ?? 0, 'day.offset'), limit: cnt(pg.limit ?? 25, 'day.limit'),
    items: raw.items.filter(isObj).map((r) => {
      const kind = KINDS.find((k) => k === r.kind), eventId = s(r.eventId)
      if (!kind || !eventId) throw new ContractError('realizedDay.item')
      return { eventId, kind, type: s(r.type) ?? '', at: s(r.at) ?? '', venue: s(r.venue) ?? '', account: s(r.account) ?? '', asset: s(r.asset) ?? '',
        instrument: s(r.instrument), quantityDelta: s(r.quantityDelta) ?? '0', price: s(r.price), fee: s(r.fee), feeAsset: s(r.feeAsset),
        realized: s(r.realized), resultKnown: typeof r.resultKnown === 'boolean' ? r.resultKnown : null,
        reporting: isObj(r.reporting) ? { realized: s(r.reporting.realized) } : null,
        episodes: Array.isArray(r.episodes) ? r.episodes.filter((x): x is string => typeof x === 'string') : [],
        market: s(r.market), title: s(r.title), outcome: s(r.outcome) }
    }) }
}
export function readRealizedDay(portfolioId: string, q: DayScope & { day: string; offset?: number; limit?: number }, t: typeof fetch = fetch) {
  const p = scopeParams(new URLSearchParams({ day: q.day, asOf: q.asOf }), q)
  if (q.offset) p.set('offset', String(q.offset))
  if (q.limit) p.set('limit', String(q.limit))
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/realized-day?${p}`, undefined, t).then(readRealizedDayResponse)
}

/** The whole filtered closed-position scope as CSV (the backend bounds it and labels Sample rows). */
export interface EpisodeExport { filename: string; rows: number; hypothetical: boolean; csv: string }
export async function exportEpisodes(portfolioId: string, q: EpisodeQuery, t: typeof fetch = fetch): Promise<EpisodeExport> {
  const p = episodeParams({ ...q, offset: undefined, limit: undefined, view: undefined })
  const raw: unknown = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/position-episodes/export?${p}`, undefined, t)
  if (!isObj(raw) || typeof raw.csv !== 'string' || typeof raw.filename !== 'string') throw new ContractError('episodes.export')
  return { filename: raw.filename, rows: cnt(raw.rows, 'export.rows'), hypothetical: raw.hypothetical === true, csv: raw.csv }
}

/** Stored reference observations of one episode's (or one held position's) catalog instrument. Read-only: the backend
 *  never acquires or writes for this read, so it serves the public read-only demo. Nothing is filled between points. */
export interface StoredHistory {
  /** `sample_capture_catalog`: a Sample alias read through its own capture's catalog instrument. */
  identity: 'catalog_verified' | 'sample_capture_catalog' | 'unverified'; instrumentId: string | null; window: { from: string; through: string }
  observations: { at: string; price: number; method: string; retrievedAt: string | null; availableAtCutoff: boolean }[]; truncated: boolean
}
export async function readStoredReferenceHistory(portfolioId: string, q: { asOf: string; episode?: string; instrument?: string; account?: string; asset?: string; venue?: string }, t: typeof fetch = fetch, maxPages = 4): Promise<StoredHistory> {
  const out: StoredHistory['observations'] = []
  let cursor: string | null = null, first: Obj | null = null, pages = 0
  do {
    const p = new URLSearchParams({ asOf: q.asOf })
    for (const k of ['episode', 'instrument', 'account', 'asset', 'venue'] as const) if (q[k]) p.set(k, q[k]!)
    if (cursor) p.set('cursor', cursor)
    const raw: unknown = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/episode-reference-history?${p}`, undefined, t)
    if (!isObj(raw) || !isObj(raw.window) || !Array.isArray(raw.observations)) throw new ContractError('referenceHistory')
    first ??= raw
    for (const o of raw.observations.filter(isObj)) {
      const at = s(o.effectiveAt), amount = s(o.price)
      if (at && amount !== null && Number.isFinite(Number(amount))) out.push({ at, price: Number(amount), method: s(o.method) ?? '',
        retrievedAt: s(o.retrievedAt), availableAtCutoff: o.availableAtCutoff === true })
    }
    cursor = s(raw.nextCursor); pages++
  } while (cursor && pages < maxPages)
  const w = obj(first!.window)
  return { identity: first!.identity === 'catalog_verified' || first!.identity === 'sample_capture_catalog' ? first!.identity : 'unverified', instrumentId: s(first!.instrumentId),
    window: { from: s(w.from) ?? '', through: s(w.through) ?? '' }, observations: [...new Map(out.map((point) => [point.at, point])).values()], truncated: cursor !== null }
}
