/* Financial records of a backend portfolio (PR #11 accounting routes). The backend's replay is the only actual ledger:
   this file reads its records and submits user-declared records; it never derives a record from P&L, a chart point or
   a market price, and never stores records of its own.

     GET  /portfolios/:id/accounting/records?offset&limit&…   records, newest first, with inclusion and decisions
     GET  /portfolios/:id/sources                             financial accounts (kind `file_import` = imported/manual)
     POST /portfolios/:id/accounting/accounts                 { venue, label } → a new manual account
     POST /portfolios/:id/accounting/manual-records           { accountId, clientId, instrumentId?, event } → one record
     POST …/manual-records/preview  (same body) → { revision, asOf, observation, before, after, discrepancies }
     POST …/manual-records/confirm  (same body + revision) → one record; 409 manual_preview_stale_or_conflicted

   A manual record carries a client-generated `clientId` that is kept across retries, so a repeated click or a retried
   request can never post the record twice (the backend answers a repeat with the same record). Manual records go to
   imported/manual accounts only: a connected account's records are corrected through reviewed adjustments. */
import { BackendError, backendRequest } from '../liveWorkspace'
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
  /** The amount and fee in the reporting currency, translated by the backend at the record's own time (when asked for). */
  reporting: { currency: string; amount: number | null; fee: number | null } | null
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
    providerAccountId: s(src.providerAccountId), batchId: s(src.batchId),
    reporting: isObj(raw.reporting) && s(raw.reporting.currency) ? { currency: s(raw.reporting.currency)!, amount: readDecimal(raw.reporting.amount), fee: readDecimal(raw.reporting.fee) } : null }
}
export interface RecordPage { total: number; offset: number; limit: number; items: BackendRecord[] }
export function readRecordPage(raw: unknown): RecordPage {
  if (!isObj(raw) || !Array.isArray(raw.items) || typeof raw.total !== 'number') throw new ContractError('records')
  return { total: raw.total, offset: typeof raw.offset === 'number' ? raw.offset : 0, limit: typeof raw.limit === 'number' ? raw.limit : raw.items.length, items: raw.items.map(readRecord) }
}
const base = (portfolioId: string) => 'portfolios/' + encodeURIComponent(portfolioId)
/** One bounded page of records, newest first. Market marks aren't transactions, so they're filtered out by the caller. */
export interface RecordQuery { offset?: number; limit?: number; search?: string; type?: string; source?: 'provider' | 'import' | 'manual'; inclusion?: 'included' | 'unresolved' | 'excluded'
  /** Exact account and canonical instrument (never a title match). */
  account?: string; instrument?: string; venue?: string
  /** Adds each record's amount and fee in this reporting currency. */
  currency?: string }
export async function listRecords(portfolioId: string, opts: RecordQuery = {}, transport: typeof fetch = fetch): Promise<RecordPage> {
  const q = new URLSearchParams({ offset: String(opts.offset ?? 0), limit: String(Math.min(100, opts.limit ?? 25)) })
  if (opts.search?.trim()) q.set('search', opts.search.trim().slice(0, 100))
  for (const k of ['type', 'source', 'inclusion', 'account', 'instrument', 'venue', 'currency'] as const) if (opts[k]) q.set(k, opts[k]!)
  return readRecordPage(await backendRequest(`${base(portfolioId)}/accounting/records?${q}`, undefined, transport))
}

export interface FinancialAccount { id: string; venue: string; label: string; kind: string; manual: boolean
  /** When tracking was paused; null while tracked. Only connected accounts and public wallets can be paused. */
  pausedAt?: string | null
  /** When the source was disconnected; a disconnected account must be reconnected before tracking resumes. */
  disconnectedAt?: string | null }
/** Only connected accounts and public wallets are tracked, so only they can be paused. */
export const pausable = (a: FinancialAccount) => a.kind === 'public_wallet' || a.kind === 'authenticated_account'
export async function listAccounts(portfolioId: string, transport: typeof fetch = fetch): Promise<FinancialAccount[]> {
  const raw = await backendRequest(`${base(portfolioId)}/sources?limit=100&offset=0`, undefined, transport)
  if (!isObj(raw) || !Array.isArray(raw.items)) throw new ContractError('sources')
  return raw.items.filter(isObj).flatMap((a) => (s(a.id) && s(a.providerCode) ? [{ id: s(a.id)!, venue: s(a.providerCode)!, label: s(a.label) ?? s(a.providerCode)!, kind: s(a.kind) ?? 'unknown', manual: a.kind === 'file_import', pausedAt: s(a.disabledAt), disconnectedAt: s(a.disconnectedAt) }] : []))
}
export async function createManualAccount(portfolioId: string, venue: string, label: string, transport: typeof fetch = fetch): Promise<FinancialAccount> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/accounts`, { venue, label }, transport)
  if (!isObj(r) || !s(r.id)) throw new ContractError('account')
  return { id: s(r.id)!, venue: s(r.venue) ?? venue, label: s(r.label) ?? label, kind: 'file_import', manual: true }
}

/** A user-declared record, in the backend's normalized event fields (decimal strings; venue and account come from the
 *  chosen account). `fee` is omitted when unknown, which the backend keeps as unknown. */
export interface ManualEvent {
  /** `opening_position`: a holding declared at a time (quantity, and total basis as `amount` when known). */
  type: 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'fee' | 'opening_position'; timestamp: string; asset: string
  quantity?: string; price?: string; amount?: string; fee?: string; feeAsset?: string
  /** The actual execution amount of a buy or sell (> 0, at most the quantity), kept instead of quantity × price. */
  declaredNotional?: string
  /** Opening position only: the gross execution amount paid and the acquisition fees, each optional and independent.
   *  With both, the backend sets the fee-inclusive basis to their sum (and rejects a different `amount`). Neither is
   *  ever derived from a total basis here. */
  openingAcquisitionNotional?: string; openingAcquisitionFees?: string
}
export interface ManualRecordRequest { accountId: string; clientId: string; instrumentId?: string; event: ManualEvent }
export async function addManualRecord(portfolioId: string, req: ManualRecordRequest, transport: typeof fetch = fetch): Promise<{ key: string; batchId: string }> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/manual-records`, req, transport)
  if (!isObj(r) || !s(r.key) || !s(r.batchId)) throw new ContractError('manual_record')
  return { key: s(r.key)!, batchId: s(r.batchId)! }
}
/** The backend's preview of one manual record: the normalized record and the account's canonical cash and holdings
 *  before and after it, bound to `revision`. Confirm sends the same payload with that revision; 409 means the account's
 *  evidence changed since the preview (preview again). */
export interface PreviewHolding { venue: string; account: string; asset: string; instrument: string; quantity: string; basis: string | null; mark: string | null; marketValue: string | null
  grossBasis: string | null; acquisitionFees: string | null; grossUnrealized: string | null; netUnrealized: string | null; grossReturn: string | null; netReturn: string | null }
export interface ManualPreview { revision: string; asOf: string; observation: Record<string, unknown>
  before: { cash: { venue: string; account: string; asset: string; balance: string | null }[]; holdings: PreviewHolding[] }
  after: { cash: { venue: string; account: string; asset: string; balance: string | null }[]; holdings: PreviewHolding[] }
  discrepancies: { reason: string }[] }
const side = (v: unknown) => { const o = isObj(v) ? v : {}
  return { cash: (Array.isArray(o.cash) ? o.cash : []).filter(isObj).map((c) => ({ venue: s(c.venue) ?? '', account: s(c.account) ?? '', asset: s(c.asset) ?? '', balance: s(c.balance) })),
    holdings: (Array.isArray(o.holdings) ? o.holdings : []).filter(isObj).map((h): PreviewHolding => { const t = isObj(h.trackedPerformance) ? h.trackedPerformance : {}
      return { venue: s(h.venue) ?? '', account: s(h.account) ?? '', asset: s(h.asset) ?? '', instrument: s(h.instrument) ?? '', quantity: s(h.quantity) ?? '0', basis: s(h.basis), mark: s(h.mark), marketValue: s(h.marketValue),
        grossBasis: s(t.acquisitionNotional), acquisitionFees: s(t.acquisitionFees), grossUnrealized: s(t.grossUnrealized), netUnrealized: s(t.netUnrealized), grossReturn: s(t.grossReturn), netReturn: s(t.netReturn) } }) } }
export async function previewManualRecord(portfolioId: string, req: ManualRecordRequest, transport: typeof fetch = fetch): Promise<ManualPreview> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/manual-records/preview`, req, transport)
  if (!isObj(r) || !s(r.revision)) throw new ContractError('manual_preview')
  return { revision: s(r.revision)!, asOf: s(r.asOf) ?? '', observation: isObj(r.observation) ? r.observation : {}, before: side(r.before), after: side(r.after),
    discrepancies: (Array.isArray(r.discrepancies) ? r.discrepancies : []).filter(isObj).map((d) => ({ reason: s(d.reason) ?? s(d.code) ?? 'discrepancy' })) }
}
export async function confirmManualRecord(portfolioId: string, req: ManualRecordRequest & { revision: string }, transport: typeof fetch = fetch): Promise<{ key: string; batchId: string }> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/manual-records/confirm`, req, transport)
  if (!isObj(r) || !s(r.key) || !s(r.batchId)) throw new ContractError('manual_record')
  return { key: s(r.key)!, batchId: s(r.batchId)! }
}
/** A stable operation id for one record entry: created once per form and reused on every retry. */
export const operationId = () => (globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)))

/* ── Portfolio and account controls ── */
export async function renamePortfolio(portfolioId: string, name: string, transport: typeof fetch = fetch): Promise<string> {
  const r = await backendRequest(base(portfolioId), { name }, transport, 'PATCH')
  if (!isObj(r) || !s(r.name)) throw new ContractError('portfolio')
  return s(r.name)!
}
export async function renameAccount(portfolioId: string, accountId: string, label: string, transport: typeof fetch = fetch): Promise<string> {
  const r = await backendRequest(`${base(portfolioId)}/accounts/${encodeURIComponent(accountId)}`, { label }, transport, 'PATCH')
  if (!isObj(r) || !s(r.label)) throw new ContractError('account')
  return s(r.label)!
}
export type TrackingStatus = 'paused' | 'enabled' | 'disconnected'
const trackingStatus = (r: unknown): TrackingStatus => {
  if (!isObj(r) || (r.status !== 'paused' && r.status !== 'enabled' && r.status !== 'disconnected')) throw new ContractError('tracking')
  return r.status
}
export async function setAccountPaused(portfolioId: string, accountId: string, paused: boolean, transport: typeof fetch = fetch): Promise<TrackingStatus> {
  return trackingStatus(await backendRequest(`${base(portfolioId)}/tracking/accounts/${encodeURIComponent(accountId)}`, { paused }, transport, 'PATCH'))
}
/** Disconnect stops collection and marks the source disconnected (records already received stay); reconnect clears it.
 *  A disconnected account can't simply be resumed: the backend answers 409 account_disconnected. */
export async function setAccountConnection(portfolioId: string, accountId: string, action: 'disconnect' | 'reconnect', transport: typeof fetch = fetch): Promise<TrackingStatus> {
  return trackingStatus(await backendRequest(`${base(portfolioId)}/tracking/accounts/${encodeURIComponent(accountId)}`, { action }, transport, 'PATCH'))
}

/* ── CSV imports: preview (an expiring batch with a review revision), then confirm that exact revision ── */
export interface ImportBatch { batchId: string; createdAt: string | null; status: 'active' | 'superseded' | 'expired' | 'preview' | string; accountId: string | null; supersededBy: string | null }
export async function listImports(portfolioId: string, offset = 0, transport: typeof fetch = fetch): Promise<ImportBatch[]> {
  const r = await backendRequest(`${base(portfolioId)}/imports?offset=${offset}`, undefined, transport)
  if (!isObj(r) || !Array.isArray(r.items)) throw new ContractError('imports')
  return r.items.filter(isObj).flatMap((b) => (s(b.batchId) ? [{ batchId: s(b.batchId)!, createdAt: s(b.createdAt), status: s(b.status) ?? 'unknown', accountId: s(b.associatedAccountId), supersededBy: s(b.supersededBy) }] : []))
}
export interface ImportIssue { row: number | null; field: string | null; code: string }
export type ImportPreview =
  | { ok: true; batchId: string; reviewRevision: string; rows: number; unresolvedRows: number; matchedEvents: number | null; discrepancies: number | null; status: string | null; expiresAt: string | null; confirmedAt: string | null }
  | { ok: false; issues: ImportIssue[]; code: string | null }
export async function previewImport(portfolioId: string, input: { csv: string; accountId?: string; replaces?: string }, transport: typeof fetch = fetch): Promise<ImportPreview> {
  const body: Record<string, unknown> = { csv: input.csv }
  if (input.accountId) body.providerAccountId = input.accountId
  if (input.replaces) body.replaces = input.replaces
  let r: unknown
  try { r = await backendRequest(`${base(portfolioId)}/imports/preview`, body, transport) } catch (e) {
    // An invalid row rejects the whole file; the reason is a code, never a guessed fix.
    if (e instanceof BackendError && e.status === 422) {
      const b = isObj(e.body) ? e.body : {}
      const issues = (Array.isArray(b.issues) ? b.issues : []).filter(isObj).map((i) => ({ row: typeof i.row === 'number' ? i.row : null, field: s(i.field), code: s(i.code) ?? 'invalid_row' }))
      return { ok: false, issues, code: issues.length ? null : e.code }
    }
    throw e
  }
  if (!isObj(r)) throw new ContractError('import')
  if (!s(r.batchId) || !s(r.reviewRevision)) throw new ContractError('import')
  const sum = isObj(r.previewSummary) ? r.previewSummary : null
  return { ok: true, batchId: s(r.batchId)!, reviewRevision: s(r.reviewRevision)!, rows: Array.isArray(r.rows) ? r.rows.length : 0,
    unresolvedRows: typeof r.unresolvedRows === 'number' ? r.unresolvedRows : 0, matchedEvents: typeof sum?.matchedEvents === 'number' ? sum.matchedEvents : null,
    discrepancies: Array.isArray(sum?.discrepancies) ? sum.discrepancies.length : null, status: s(sum?.status), expiresAt: s(r.expiresAt), confirmedAt: s(r.confirmedAt) }
}
/** Confirm exactly the reviewed preview. 409: the preview is out of date (or the replaced import changed) — preview again. */
export async function confirmImport(portfolioId: string, batchId: string, reviewRevision: string, replaces?: string, transport: typeof fetch = fetch): Promise<{ confirmedAt: string | null }> {
  const q = new URLSearchParams({ reviewRevision })
  if (replaces) q.set('replaces', replaces)
  const r = await backendRequest(`${base(portfolioId)}/imports/${encodeURIComponent(batchId)}/confirm?${q}`, {}, transport)
  return { confirmedAt: isObj(r) ? s(r.confirmedAt) : null }
}

/* ── Record adjustments: preview (frozen revision, before/after), then confirm the same request with that revision ── */
export type AdjustAction = 'include' | 'exclude' | 'restore' | 'reset_correction' | 'reset_all'
export interface AdjustRequest { changes: { key: string; action: AdjustAction }[] }
export interface AdjustPreview { revision: string; affected: number; beforeDiscrepancies: number | null; afterDiscrepancies: number | null; beforeHoldings: number | null; afterHoldings: number | null }
export async function previewAdjustment(portfolioId: string, req: AdjustRequest, transport: typeof fetch = fetch): Promise<AdjustPreview> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/adjustments/preview`, req, transport)
  if (!isObj(r) || !s(r.revision)) throw new ContractError('adjustment')
  const n = (v: unknown) => (typeof v === 'number' ? v : null)
  return { revision: s(r.revision)!, affected: n(r.affected) ?? 0, beforeDiscrepancies: n(r.beforeDiscrepancyCount), afterDiscrepancies: n(r.afterDiscrepancyCount),
    beforeHoldings: Array.isArray(r.beforeHoldings) ? r.beforeHoldings.length : null, afterHoldings: Array.isArray(r.afterHoldings) ? r.afterHoldings.length : null }
}
export async function confirmAdjustment(portfolioId: string, req: AdjustRequest, revision: string, transport: typeof fetch = fetch): Promise<number> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/adjustments/confirm`, { ...req, revision }, transport)
  return isObj(r) && typeof r.applied === 'number' ? r.applied : 0
}

/** POST /portfolios/:id/accounting/paper-settlements → { posted }: settlement records for paper positions whose markets
 *  have a verified resolution. Paper portfolios only (409 paper_posting_scope_unavailable otherwise). */
export async function postPaperSettlements(portfolioId: string, transport: typeof fetch = fetch): Promise<number> {
  const r = await backendRequest(`${base(portfolioId)}/accounting/paper-settlements`, {}, transport)
  if (!isObj(r) || typeof r.posted !== 'number' || !Number.isInteger(r.posted) || r.posted < 0) throw new ContractError('paper_settlements')
  return r.posted
}
