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
  volume: { total: string; buy: string; sell: string; measuredExecutions: number; unavailableExecutions: number; completeness: string; qualification: string }
  amountEvidence: { evidence: AmountEvidence; executions: number; volume: string | null }[]
  fees: { knownExecutionFees: string; executionsWithUnknownFee: number; completeness: string }
  reporting: { total: string; buy: string; sell: string; missingReference: number; completeness: string } | null
}
export interface EpisodeStatistics {
  closed: number; eligible: number; excluded: { reason: string; count: number }[]
  profitable: number; losing: number; breakeven: number; winRate: string | null; netRealized: string | null
  sumOfGains: string; sumOfLosses: string; averageGain: string | null; averageLoss: string | null; largestGain: string | null; largestLoss: string | null
  profitFactor: string | null; profitFactorReason: string | null; expectancy: string | null
  returnOnCost: { episodes: number; value: string | null; averageEpisodeReturn: string | null }
  holding: { measured: number; unmeasured: number; meanMs: string | null; medianMs: string | null }
  gross: { episodes: number; realized: string | null }
  fees: { episodes: number; unknown: number; total: string | null }
}
export interface EpisodeEvent { eventId: string; type: string; at: string; quantityDelta: string; realized: string | null; price: string | null; evidence: AmountEvidence | null }
export interface Episode {
  id: string; venue: string; account: string; asset: string; instrument: string; status: 'open' | 'closed'
  opening: 'recorded_entry' | 'declared_opening' | 'complete_set_conversion'; openedAt: string; closedAt: string | null; lastActivityAt: string
  closing: 'exit' | 'settlement' | 'complete_set_conversion' | null; entries: number; exits: number
  acquiredQuantity: string; releasedQuantity: string; quantity: string
  grossAcquisitionCost: string | null; acquisitionFees: string | null; feeInclusiveAcquisitionCost: string | null
  exitFees: string | null; fees: string | null; exitProceeds: string | null; grossRealized: string | null; netRealized: string | null
  returnOnCost: string | null; grossReturnOnCost: string | null; durationMs: string | null
  settlement: { status: 'not_held_to_settlement' | 'pending_payout' | 'paid' | 'no_payout'; resolvedAt: string | null; entitled: string; paid: string; pending: string; paidAt: string | null }
  eligibility: string; history: 'declared_complete' | 'not_declared'; amountEvidence: AmountEvidence[]
  title: string | null; outcome: string | null; market: string | null; event: string | null; category: string | null
  reporting: { netRealized: string | null } | null
  events: EpisodeEvent[]
}
export interface EpisodesResponse {
  from: string; asOf: string; reportingCurrency: string | null
  activity: { executions: ExecutionActivity[]; distinctMarkets: number; distinctEvents: number }
  statistics: (EpisodeStatistics & { asset: string })[]
  reporting: { currency: string; missingReference: number; completeness: string; statistics: EpisodeStatistics | null } | null
  openEpisodes: number; historyCoverage: { declaredComplete: number; notDeclared: number }
  total: number; offset: number; limit: number; items: Episode[]
}

function readStats(r: Obj, field: string): EpisodeStatistics {
  const roc = obj(r.returnOnCost), hold = obj(r.holding), gross = obj(r.gross), fees = obj(r.fees)
  return { closed: cnt(r.closed, field + '.closed'), eligible: cnt(r.eligible, field + '.eligible'),
    excluded: arr(r.excluded).map((x) => ({ reason: s(x.reason) ?? 'unknown', count: cnt(x.count, field + '.excluded') })),
    profitable: cnt(r.profitable, field + '.profitable'), losing: cnt(r.losing, field + '.losing'), breakeven: cnt(r.breakeven, field + '.breakeven'),
    winRate: s(r.winRate), netRealized: s(r.netRealized), sumOfGains: s(r.sumOfGains) ?? '0', sumOfLosses: s(r.sumOfLosses) ?? '0',
    averageGain: s(r.averageGain), averageLoss: s(r.averageLoss), largestGain: s(r.largestGain), largestLoss: s(r.largestLoss),
    profitFactor: s(r.profitFactor), profitFactorReason: s(r.profitFactorReason), expectancy: s(r.expectancy),
    returnOnCost: { episodes: cnt(roc.episodes ?? 0, field + '.roc'), value: s(roc.value), averageEpisodeReturn: s(roc.averageEpisodeReturn) },
    holding: { measured: cnt(hold.measured ?? 0, field + '.holding'), unmeasured: cnt(hold.unmeasured ?? 0, field + '.holding'), meanMs: s(hold.meanMs), medianMs: s(hold.medianMs) },
    gross: { episodes: cnt(gross.episodes ?? 0, field + '.gross'), realized: s(gross.realized) },
    fees: { episodes: cnt(fees.episodes ?? 0, field + '.fees'), unknown: cnt(fees.unknown ?? 0, field + '.fees'), total: s(fees.total) } }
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
    eligibility: s(r.eligibility) ?? 'result_unavailable', history: r.history === 'declared_complete' ? 'declared_complete' : 'not_declared',
    amountEvidence: (Array.isArray(r.amountEvidence) ? r.amountEvidence.filter((x): x is AmountEvidence => typeof x === 'string') : []),
    title: s(r.title), outcome: s(r.outcome), market: s(r.market), event: s(r.event), category: s(r.category),
    reporting: isObj(r.reporting) ? { netRealized: s(r.reporting.netRealized) } : null,
    events: arr(r.events).map((e) => ({ eventId: s(e.eventId) ?? '', type: s(e.type) ?? '', at: s(e.at) ?? '', quantityDelta: s(e.quantityDelta) ?? '0',
      realized: s(e.realized), price: s(e.price), evidence: s(e.evidence) as AmountEvidence | null })) }
}

export function readEpisodesResponse(raw: unknown): EpisodesResponse {
  if (!isObj(raw) || !isObj(raw.activity) || !Array.isArray(raw.items)) throw new ContractError('episodes')
  const a = raw.activity, pg = obj(raw.pagination), rep = isObj(raw.reporting) ? raw.reporting : null, hc = obj(raw.historyCoverage)
  return { from: s(raw.from) ?? '', asOf: s(raw.asOf) ?? '', reportingCurrency: s(raw.reportingCurrency),
    activity: { distinctMarkets: cnt(a.distinctMarkets, 'distinctMarkets'), distinctEvents: cnt(a.distinctEvents, 'distinctEvents'),
      executions: arr(a.executions).map((x) => {
        const v = obj(x.volume), f = obj(x.fees), asset = s(x.asset)
        if (!asset || s(v.total) == null) throw new ContractError('episodes.activity')
        return { asset, executions: cnt(x.executions, 'executions'), buys: cnt(x.buys, 'buys'), sells: cnt(x.sells, 'sells'),
          completeSetConversions: cnt(x.completeSetConversions, 'conversions'), excludedUnposted: cnt(x.excludedUnposted, 'excluded'),
          distinctInstruments: cnt(x.distinctInstruments, 'instruments'), activeDays: cnt(x.activeDays, 'activeDays'),
          firstExecutionAt: s(x.firstExecutionAt), lastExecutionAt: s(x.lastExecutionAt),
          volume: { total: s(v.total)!, buy: s(v.buy) ?? '0', sell: s(v.sell) ?? '0', measuredExecutions: cnt(v.measuredExecutions, 'measured'),
            unavailableExecutions: cnt(v.unavailableExecutions, 'unavailable'), completeness: s(v.completeness) ?? 'known_subtotal', qualification: s(v.qualification) ?? 'recorded' },
          amountEvidence: arr(x.amountEvidence).map((e) => ({ evidence: s(e.evidence) as AmountEvidence, executions: cnt(e.executions, 'evidence'), volume: s(e.volume) })),
          fees: { knownExecutionFees: s(f.knownExecutionFees) ?? '0', executionsWithUnknownFee: cnt(f.executionsWithUnknownFee ?? 0, 'fees'), completeness: s(f.completeness) ?? 'known_subtotal' },
          reporting: isObj(x.reporting) ? { total: s(x.reporting.total) ?? '0', buy: s(x.reporting.buy) ?? '0', sell: s(x.reporting.sell) ?? '0',
            missingReference: cnt(x.reporting.missingReference ?? 0, 'missingReference'), completeness: s(x.reporting.completeness) ?? 'known_subtotal' } : null }
      }) },
    statistics: arr(raw.statistics).map((x) => ({ asset: s(x.asset) ?? '', ...readStats(x, 'statistics') })),
    reporting: rep ? { currency: s(rep.currency) ?? '', missingReference: cnt(rep.missingReference ?? 0, 'reporting'), completeness: s(rep.completeness) ?? 'known_subtotal', statistics: isObj(rep.statistics) ? readStats(rep.statistics, 'reporting') : null } : null,
    openEpisodes: cnt(raw.openEpisodes ?? 0, 'openEpisodes'),
    historyCoverage: { declaredComplete: cnt(hc.declaredComplete ?? 0, 'coverage'), notDeclared: cnt(hc.notDeclared ?? 0, 'coverage') },
    total: cnt(pg.total, 'total'), offset: cnt(pg.offset ?? 0, 'offset'), limit: cnt(pg.limit ?? 25, 'limit'),
    items: raw.items.filter(isObj).map(readEpisode) }
}

export interface EpisodeQuery {
  from: string; asOf: string; asset?: string | null; currency?: string | null; venue?: string | null; accounts?: string | null
  status?: 'closed' | 'open' | 'all'; settlement?: 'exit' | 'settlement' | 'pending_payout' | null; result?: 'profitable' | 'losing' | 'breakeven' | 'excluded' | null
  search?: string | null; sort?: 'closedAt' | 'openedAt' | 'netRealized' | 'returnOnCost' | 'duration'; direction?: 'asc' | 'desc'; offset?: number; limit?: number
}
export function episodeParams(q: EpisodeQuery) {
  const p = new URLSearchParams({ from: q.from, asOf: q.asOf })
  for (const k of ['asset', 'currency', 'venue', 'accounts', 'status', 'settlement', 'result', 'search', 'sort', 'direction'] as const) {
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

export interface CalendarAsset {
  asset: string; status: 'complete' | 'incomplete' | 'executions_without_realization'; netRealized: string | null
  trading: string; settlement: string; other: string; postings: number; unknownPostings: number; executions: number
  reporting: { netRealized: string | null; missingReference: number } | null
}
export interface RealizedCalendar {
  month: string; from: string; through: string; days: { day: string; assets: CalendarAsset[] }[]
  totals: { asset: string; netRealized: string | null; completeness: string; realizedDays: number; unknownPostings: number }[]
  reporting: { currency: string; missingReference: number; netRealized: string | null; knownSubtotal: string } | null
  historyCoverage: { declaredComplete: number; total: number }; firstActivityAt: string | null
}
export function readCalendarResponse(raw: unknown): RealizedCalendar {
  if (!isObj(raw) || !Array.isArray(raw.days) || !Array.isArray(raw.totals)) throw new ContractError('calendar')
  const rep = isObj(raw.reporting) ? raw.reporting : null, hc = obj(raw.historyCoverage)
  return { month: s(raw.month) ?? '', from: s(raw.from) ?? '', through: s(raw.through) ?? '',
    days: arr(raw.days).map((d) => ({ day: s(d.day) ?? '', assets: arr(d.assets).map((a) => ({ asset: s(a.asset) ?? '', status: (s(a.status) ?? 'incomplete') as CalendarAsset['status'],
      netRealized: s(a.netRealized), trading: s(a.trading) ?? '0', settlement: s(a.settlement) ?? '0', other: s(a.other) ?? '0',
      postings: cnt(a.postings, 'calendar.postings'), unknownPostings: cnt(a.unknownPostings, 'calendar.unknown'), executions: cnt(a.executions, 'calendar.executions'),
      reporting: isObj(a.reporting) ? { netRealized: s(a.reporting.netRealized), missingReference: cnt(a.reporting.missingReference ?? 0, 'calendar.reporting') } : null })) })),
    totals: arr(raw.totals).map((t) => ({ asset: s(t.asset) ?? '', netRealized: s(t.netRealized), completeness: s(t.completeness) ?? 'known_subtotal',
      realizedDays: cnt(t.realizedDays, 'calendar.days'), unknownPostings: cnt(t.unknownPostings, 'calendar.unknown') })),
    reporting: rep ? { currency: s(rep.currency) ?? '', missingReference: cnt(rep.missingReference ?? 0, 'calendar.missing'), netRealized: s(rep.netRealized), knownSubtotal: s(rep.knownSubtotal) ?? '0' } : null,
    historyCoverage: { declaredComplete: cnt(hc.declaredComplete ?? 0, 'calendar.coverage'), total: cnt(hc.total ?? 0, 'calendar.coverage') },
    firstActivityAt: s(raw.firstActivityAt) }
}
export function readRealizedCalendar(portfolioId: string, q: { month: string; asOf: string; asset?: string | null; currency?: string | null; venue?: string | null }, t: typeof fetch = fetch) {
  const p = new URLSearchParams({ month: q.month, asOf: q.asOf })
  if (q.asset) p.set('asset', q.asset)
  if (q.currency) p.set('currency', q.currency)
  if (q.venue) p.set('venue', q.venue)
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/realized-calendar?${p}`, undefined, t).then(readCalendarResponse)
}
