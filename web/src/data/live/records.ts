/* Financial records of a backend portfolio (PR #11 accounting routes). The backend's replay is the only actual ledger:
   this file reads its records and submits user-declared records; it never derives a record from P&L, a chart point or
   a market price, and never stores records of its own.

     GET  /portfolios/:id/accounting/records?offset&limit&…   records, newest first, with inclusion and decisions
     GET  /portfolios/:id/sources                             financial accounts (kind `file_import` = imported/manual)
     POST /portfolios/:id/accounting/accounts                 { venue, label } → a new manual account
     POST /portfolios/:id/accounting/manual-records           { accountId, clientId, instrumentId?, event } → one record

   A manual record carries a client-generated `clientId` that is kept across retries, so a repeated click or a retried
   request can never post the record twice (the backend answers a repeat with the same record). Manual records go to
   imported/manual accounts only: a connected account's records are corrected through reviewed adjustments. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export type RecordKind = 'opening_cash' | 'opening_inventory' | 'history_complete' | 'opening_position' | 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'fee' | 'rebate' | 'reward' | 'settlement' | 'redemption' | 'mark' | 'split' | 'merge' | 'unresolved_activity'
export const KIND_LABEL: Record<string, string> = {
  opening_cash: 'Opening cash', opening_inventory: 'Opening inventory', history_complete: 'History declared complete', opening_position: 'Opening position',
  buy: 'Buy', sell: 'Sell', deposit: 'Deposit', withdrawal: 'Withdrawal', fee: 'Fee', rebate: 'Rebate', reward: 'Reward', settlement: 'Settlement',
  redemption: 'Redemption', mark: 'Mark', split: 'Split', merge: 'Merge', unresolved_activity: 'Unresolved activity',
}
/** A record's values: decimal strings are read as numbers for display, a missing value stays null (never 0). */
export interface RecordValues { type: string; timestamp: string; venue: string; account: string; instrument: string | null; asset: string; quantity: number | null; price: number | null; amount: number | null; fee: number | null; feeAsset: string | null }
export interface BackendRecord {
  key: string
  /** How the record arrived: provider sync, import, a user-declared manual record, or the Demo's hypothetical seed. */
  acquisition: 'provider' | 'import' | 'manual' | 'demo' | string
  /** Effective values (after a reviewed correction) and the original observation, kept apart. */
  values: RecordValues; original: RecordValues
  inclusion: 'included' | 'unresolved' | 'excluded'
  /** Why a record isn't counted yet (e.g. awaiting reconciliation), when it isn't. */
  reason: string | null
  corrected: boolean
  revisionChanged: boolean
  duplicate: string | null
  providerAccountId: string | null
  batchId: string | null
}
function values(v: unknown, f: string): RecordValues {
  if (!isObj(v)) throw new ContractError(f)
  const type = s(v.type), timestamp = s(v.timestamp), venue = s(v.venue), account = s(v.account), asset = s(v.asset)
  if (!type || !timestamp || !venue || !account || !asset) throw new ContractError(f)
  return { type, timestamp, venue, account, instrument: s(v.canonicalInstrumentId) ?? s(v.instrument), asset,
    quantity: readDecimal(v.quantity), price: readDecimal(v.price), amount: readDecimal(v.amount), fee: readDecimal(v.fee), feeAsset: s(v.feeAsset) }
}
export function readRecord(raw: unknown, i = 0): BackendRecord {
  const f = `items[${i}]`
  if (!isObj(raw) || !s(raw.key)) throw new ContractError(f + '.key')
  const inclusion = raw.inclusion === 'included' || raw.inclusion === 'excluded' ? raw.inclusion : 'unresolved'
  const src = isObj(raw.source) ? raw.source : {}
  const dims = isObj(raw.dimensions) ? raw.dimensions : {}
  return { key: s(raw.key)!, acquisition: s(raw.acquisition) ?? (src.kind === 'import' ? 'import' : 'provider'),
    values: values(raw.adjusted, f + '.adjusted'), original: values(raw.original ?? raw.adjusted, f + '.original'), inclusion,
    reason: s(raw.originalReason), corrected: isObj(dims.financial), revisionChanged: raw.revisionChanged === true, duplicate: s(raw.duplicateLinkStatus),
    providerAccountId: s(src.providerAccountId), batchId: s(src.batchId) }
}
export interface RecordPage { total: number; offset: number; limit: number; items: BackendRecord[] }
export function readRecordPage(raw: unknown): RecordPage {
  if (!isObj(raw) || !Array.isArray(raw.items) || typeof raw.total !== 'number') throw new ContractError('records')
  return { total: raw.total, offset: typeof raw.offset === 'number' ? raw.offset : 0, limit: typeof raw.limit === 'number' ? raw.limit : raw.items.length, items: raw.items.map(readRecord) }
}
const base = (portfolioId: string) => 'portfolios/' + encodeURIComponent(portfolioId)
/** One bounded page of records, newest first. Market marks aren't transactions, so they're filtered out by the caller. */
export interface RecordQuery { offset?: number; limit?: number; search?: string; type?: string; source?: 'provider' | 'import' | 'manual'; inclusion?: 'included' | 'unresolved' | 'excluded' }
export async function listRecords(portfolioId: string, opts: RecordQuery = {}, transport: typeof fetch = fetch): Promise<RecordPage> {
  const q = new URLSearchParams({ offset: String(opts.offset ?? 0), limit: String(Math.min(100, opts.limit ?? 25)) })
  if (opts.search?.trim()) q.set('search', opts.search.trim().slice(0, 100))
  for (const k of ['type', 'source', 'inclusion'] as const) if (opts[k]) q.set(k, opts[k]!)
  return readRecordPage(await backendRequest(`${base(portfolioId)}/accounting/records?${q}`, undefined, transport))
}

export interface FinancialAccount { id: string; venue: string; label: string; kind: string; manual: boolean }
export async function listAccounts(portfolioId: string, transport: typeof fetch = fetch): Promise<FinancialAccount[]> {
  const raw = await backendRequest(`${base(portfolioId)}/sources?limit=100&offset=0`, undefined, transport)
  if (!isObj(raw) || !Array.isArray(raw.items)) throw new ContractError('sources')
  return raw.items.filter(isObj).flatMap((a) => (s(a.id) && s(a.providerCode) ? [{ id: s(a.id)!, venue: s(a.providerCode)!, label: s(a.label) ?? s(a.providerCode)!, kind: s(a.kind) ?? 'unknown', manual: a.kind === 'file_import' }] : []))
}
export async function createManualAccount(portfolioId: string, venue: string, label: string, transport: typeof fetch = fetch): Promise<FinancialAccount> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/accounts`, { venue, label }, transport)
  if (!isObj(r) || !s(r.id)) throw new ContractError('account')
  return { id: s(r.id)!, venue: s(r.venue) ?? venue, label: s(r.label) ?? label, kind: 'file_import', manual: true }
}

/** A user-declared record, in the backend's normalized event fields (decimal strings; venue and account come from the
 *  chosen account). `fee` is omitted when unknown, which the backend keeps as unknown. */
export interface ManualEvent { type: 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'fee'; timestamp: string; asset: string; quantity?: string; price?: string; amount?: string; fee?: string; feeAsset?: string }
export interface ManualRecordRequest { accountId: string; clientId: string; instrumentId?: string; event: ManualEvent }
export async function addManualRecord(portfolioId: string, req: ManualRecordRequest, transport: typeof fetch = fetch): Promise<{ key: string; batchId: string }> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/manual-records`, req, transport)
  if (!isObj(r) || !s(r.key) || !s(r.batchId)) throw new ContractError('manual_record')
  return { key: s(r.key)!, batchId: s(r.batchId)! }
}
/** A stable operation id for one record entry: created once per form and reused on every retry. */
export const operationId = () => (globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)))
