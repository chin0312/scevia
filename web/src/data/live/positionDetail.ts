/* Backend position detail (PR #11): GET /portfolios/:id/accounting/position-detail?instrumentId=&account=&limit=&offset=
   The owner's ledger transactions for one account + instrument (Sample aliases survive capture refreshes), with the
   evidence each was recorded from. Nothing is recalculated here; a missing value stays null. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export interface PositionTransaction {
  key: string; inclusion: string; type: string | null; timestamp: string | null
  quantity: string | null; price: string | null; amount: string | null; fee: string | null; asset: string | null
  /** True for the Sample's explicitly hypothetical executions. */
  hypothetical: boolean
}
export interface PositionTransactions { asOf: string; mode: string | null; total: number; items: PositionTransaction[]; catalog: { marketId: string | null; eventId: string | null } }

export function readPositionTransactions(raw: unknown): PositionTransactions {
  if (!isObj(raw) || !isObj(raw.transactions) || !Array.isArray(raw.transactions.items)) throw new ContractError('position_detail')
  const t = raw.transactions as Obj, cat = isObj(raw.catalog) ? raw.catalog : {}
  return { asOf: s(raw.asOf) ?? '', mode: s(raw.mode), total: typeof t.total === 'number' ? t.total : 0,
    catalog: { marketId: s(cat.marketId), eventId: s(cat.eventId) },
    items: (t.items as unknown[]).filter(isObj).flatMap((r) => { const o = isObj(r.observation) ? r.observation : {}, key = s(r.key)
      return key ? [{ key, inclusion: s(r.inclusion) ?? 'unknown', type: s(o.type), timestamp: s(o.timestamp), quantity: s(o.quantity), price: s(o.price),
        amount: s(o.amount), fee: s(o.fee), asset: s(o.asset), hypothetical: (s(o.id) ?? '').startsWith('simulation:') }] : [] }) }
}

export function readLivePositionTransactions(portfolioId: string, instrumentId: string, account: string, t: typeof fetch = fetch) {
  const q = new URLSearchParams({ instrumentId, account, limit: '50' })
  return backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/accounting/position-detail?${q}`, undefined, t).then(readPositionTransactions)
}
