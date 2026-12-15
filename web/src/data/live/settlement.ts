/* Joint settlement of the whole portfolio (GET /portfolios/:id/analytics/settlement?currency=&asOf=&venue=): the
   worst and best feasible outcome of every reviewed group, every settlement asset together, in the reporting currency.
   Payouts, changes and cash are the backend's, converted by its FX references; nothing is converted here. */
import { backendRequest } from '../liveWorkspace'
import { ContractError, type Dec } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const dec = (v: unknown): Dec | null => (typeof v === 'string' && readDecimal(v) != null ? v : null)

export interface JointPart { market: string; instrument: string; asset: string; account: string; venue: string; payout: Dec; change: Dec | null }
export interface JointSettlement {
  currency: string; asOf: string; cash: Dec | null
  status: 'exact' | 'unavailable'; reason: string | null; feasibleCount: string | null
  worst: JointPart[]; best: JointPart[]; worstPayout: Dec | null; bestPayout: Dec | null
  fx: { asset: string; rate: Dec | null }[]
  eventPayoffs: { id: string; best: Dec; worst: Dec }[]
  positions: { asset: string; venue: string; account: string; instrument: string; supported: boolean }[]
}

const parts = (x: unknown): JointPart[] => (isObj(x) && Array.isArray(x.contributions) ? x.contributions : []).flatMap((c) =>
  isObj(c) && typeof c.instrument === 'string' && typeof c.market === 'string' && typeof c.asset === 'string' && dec(c.payout) != null
    ? [{ market: c.market, instrument: c.instrument, asset: c.asset, account: typeof c.account === 'string' ? c.account : '', venue: typeof c.venue === 'string' ? c.venue : '', payout: c.payout as Dec, change: dec(c.changeFromReference) }] : [])

export function readJointSettlementResponse(raw: unknown): JointSettlement {
  if (!isObj(raw) || typeof raw.currency !== 'string' || typeof raw.asOf !== 'string' || !isObj(raw.result)) throw new ContractError('joint_settlement')
  const r = raw.result
  const exact = r.status === 'exact' && isObj(r.worst) && isObj(r.best)
  return {
    currency: raw.currency, asOf: raw.asOf, cash: dec(raw.cash),
    status: exact ? 'exact' : 'unavailable', reason: typeof r.reason === 'string' ? r.reason : null,
    feasibleCount: typeof r.feasibleCountExact === 'string' ? r.feasibleCountExact : null,
    worst: exact ? parts(r.worst) : [], best: exact ? parts(r.best) : [],
    worstPayout: exact ? dec((r.worst as Obj).payout) : null, bestPayout: exact ? dec((r.best as Obj).payout) : null,
    fx: (Array.isArray(raw.fx) ? raw.fx : []).flatMap((f) => (isObj(f) && typeof f.asset === 'string' ? [{ asset: f.asset, rate: dec(f.rate) }] : [])),
    eventPayoffs: (Array.isArray(raw.eventPayoffs) ? raw.eventPayoffs : []).flatMap((row) =>
      isObj(row) && typeof row.id === 'string' && dec(row.best) != null && dec(row.worst) != null
        ? [{ id: row.id, best: row.best as Dec, worst: row.worst as Dec }] : []),
    positions: (Array.isArray(raw.positions) ? raw.positions : []).flatMap((p) => (isObj(p) && typeof p.instrument === 'string' && typeof p.asset === 'string'
      ? [{ asset: p.asset, venue: String(p.venue ?? ''), account: String(p.account ?? ''), instrument: p.instrument, supported: p.supported === true }] : [])),
  }
}

export function readJointSettlement(portfolioId: string, q: { currency: string; asOf: string; venue?: string | null }, t: typeof fetch = fetch): Promise<JointSettlement> {
  const params = new URLSearchParams({ currency: q.currency, asOf: q.asOf, ...(q.venue ? { venue: q.venue } : {}) })
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/settlement?${params}`, undefined, t).then(readJointSettlementResponse)
}
