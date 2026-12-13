/* Backend position detail (PR #11): GET /portfolios/:id/accounting/position-detail?instrumentId=&account=&limit=&offset=
   The owner's ledger transactions for one account + instrument (Sample aliases survive capture refreshes), with the
   evidence each was recorded from. Nothing is recalculated here; a missing value stays null. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'
import { readEpisode, type Episode } from './episodes'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export interface PositionTransaction {
  key: string; inclusion: string; type: string | null; timestamp: string | null
  quantity: string | null; price: string | null; amount: string | null; fee: string | null; feeAsset: string | null; asset: string | null
  /** True for the Sample's explicitly hypothetical executions. */
  hypothetical: boolean
  reporting?: { amount: string | null; fee: string | null; price: string | null }
  /** How the record maps to the ledger (episode scope): one of its posted events, an event left out of results
   *  (conflicting evidence), or no posted event. Membership comes from the ledger event's sources, never from time. */
  association: 'posted_event' | 'same_event_not_in_results' | 'no_posted_event' | null
  episodes: string[]
}
export interface PositionTransactions {
  reporting?: { currency: string; holding: Record<string, string | null> | null }
  asOf: string; mode: string | null; total: number; offset: number; items: PositionTransaction[]; catalog: { marketId: string | null; eventId: string | null }
  /** Every episode of this account + instrument (open and closed), from the same ledger. */
  episodes: Episode[]
  /** `ledger_event_sources` when records are scoped to an episode by ledger identity. */
  membership: 'ledger_event_sources' | 'position' | null
  /** Records of the position that belong to no posted event, with their inclusion states. */
  unassociated: { total: number; inclusion: string[] } | null }

export function readPositionTransactions(raw: unknown): PositionTransactions {
  if (!isObj(raw) || !isObj(raw.transactions) || !Array.isArray(raw.transactions.items)) throw new ContractError('position_detail')
  const t = raw.transactions as Obj, cat = isObj(raw.catalog) ? raw.catalog : {}
  const report = isObj(raw.reporting) ? raw.reporting : null
  return { reporting: report && typeof report.currency === 'string' ? { currency: report.currency,
    holding: isObj(report.holding) ? Object.fromEntries(Object.entries(report.holding).map(([key, value]) => [key, s(value)])) : null,
  } : undefined, asOf: s(raw.asOf) ?? '', mode: s(raw.mode), total: typeof t.total === 'number' ? t.total : 0, offset: typeof t.offset === 'number' ? t.offset : 0,
    episodes: Array.isArray(raw.episodes) ? raw.episodes.filter(isObj).map(readEpisode) : [],
    catalog: { marketId: s(cat.marketId), eventId: s(cat.eventId) },
    membership: t.membership === 'ledger_event_sources' || t.membership === 'position' ? t.membership : null,
    unassociated: isObj(t.unassociated) && typeof t.unassociated.total === 'number' ? { total: t.unassociated.total,
      inclusion: Array.isArray(t.unassociated.inclusion) ? t.unassociated.inclusion.filter((x): x is string => typeof x === 'string') : [] } : null,
    items: (t.items as unknown[]).filter(isObj).flatMap((r) => { const o = isObj(r.observation) ? r.observation : {}, key = s(r.key)
      return key ? [{ key, inclusion: s(r.inclusion) ?? 'unknown', type: s(o.type), timestamp: s(o.timestamp), quantity: s(o.quantity), price: s(o.price),
        reporting: isObj(r.reporting) ? { amount: s(r.reporting.amount), fee: s(r.reporting.fee), price: s(r.reporting.price) } : undefined,
        amount: s(o.amount), fee: s(o.fee), feeAsset: s(o.feeAsset), asset: s(o.asset), hypothetical: (o.type === 'buy' || o.type === 'sell') && (raw.mode === 'paper' || raw.mode === 'sample' || (s(o.id) ?? '').startsWith('simulation:')),
        association: r.association === 'posted_event' || r.association === 'same_event_not_in_results' || r.association === 'no_posted_event' ? r.association : null,
        episodes: Array.isArray(r.episodes) ? r.episodes.filter((x): x is string => typeof x === 'string') : [] }] : [] }) }
}

export function readLivePositionTransactions(portfolioId: string, instrumentId: string, account: string, t: typeof fetch = fetch, asOf?: string,
  page: { offset?: number; limit?: number; episode?: string | null; asset?: string; venue?: string; currency?: string } = {}) {
  const q = new URLSearchParams({ instrumentId, account, limit: String(page.limit ?? 50) })
  if (asOf) q.set('asOf', asOf)
  if (page.offset) q.set('offset', String(page.offset))
  if (page.episode) q.set('episode', page.episode)
  if (page.asset) q.set('asset', page.asset)
  if (page.currency) q.set('currency', page.currency)
  if (page.venue) q.set('venue', page.venue)
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/accounting/position-detail?${q}`, undefined, t).then(readPositionTransactions)
}

/** The backend's classification of a position's market at a cutoff (PR #13): reviewed facts and stated provenance.
 *  A missing fact is null (Region: `Unclassified`); nothing is inferred from the title. */
export interface PositionClassification {
  category: string | null; subcategory: string | null; region: string | null; underlying: string | null; underlyingSubject?: string | null
  contractType: string | null; resolutionHorizon: string | null
}
export function readClassification(raw: unknown): PositionClassification | null {
  if (!isObj(raw) || !isObj(raw.classification)) return null
  const c = raw.classification, region = isObj(c.region) ? s(c.region.value) : s(c.region)
  return { category: s(c.category), subcategory: s(c.subcategory), region, underlying: s(c.underlying), ...(Object.hasOwn(c, 'underlyingSubject') ? { underlyingSubject: s(c.underlyingSubject) } : {}), contractType: s(c.contractType),
    resolutionHorizon: s(c.resolutionHorizon) ?? (isObj(c.resolutionHorizon) ? s(c.resolutionHorizon.bucket) : null) }
}
const classCache = new Map<string, Promise<PositionClassification | null>>()
/** One position's classification at `asOf` (cached per position and cutoff). */
export function readPositionClassification(portfolioId: string, instrumentId: string, account: string, asOf: string, t: typeof fetch = fetch) {
  const q = new URLSearchParams({ instrumentId, account, asOf, limit: '1' })
  const key = portfolioId + '?' + q
  let p = classCache.get(key)
  if (!p) { p = backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/accounting/position-detail?${q}`, undefined, t).then(readClassification); classCache.set(key, p); p.catch(() => classCache.delete(key)) }
  return p
}
