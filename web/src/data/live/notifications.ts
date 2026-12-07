/* Typed client for the backend's operational inbox (PR #11):

     GET  /notifications?limit=&offset=        owner's items, newest first, with total and unread counts
     POST /notifications/:id/read              marks one item read (idempotent)

   The inbox is owner-wide. Scevia shows only the selected portfolio's items and marks them read one by one; it never
   calls the owner-wide read-all, which would also clear other portfolios' items. Kinds the frontend doesn't know are
   kept and labelled generically, never dropped. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown, f: string): Obj => { if (!isObj(v)) throw new ContractError(f); return v }
const str = (v: unknown, f: string) => { if (typeof v !== 'string' || !v) throw new ContractError(f); return v }
const optStr = (v: unknown, f: string) => (v == null ? null : str(v, f))
const nat = (v: unknown, f: string) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ContractError(f); return v }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const INBOX_KINDS = ['sync_failed', 'reconciliation_required', 'upcoming_resolution_schedule_hint'] as const
export type InboxKind = (typeof INBOX_KINDS)[number]
export interface InboxItem { id: string; portfolioId: string | null; kind: InboxKind | 'other'; rawKind: string; accountId: string | null; marketId: string | null; occurredAt: string; readAt: string | null }
export interface InboxPage { items: InboxItem[]; limit: number; offset: number; total: number }

export function readInbox(raw: unknown): InboxPage {
  const v = obj(raw, 'notifications')
  if (!Array.isArray(v.items)) throw new ContractError('notifications.items')
  return { limit: nat(v.limit, 'limit'), offset: nat(v.offset, 'offset'), total: nat(v.total, 'total'),
    items: v.items.map((x, i) => { const o = obj(x, `items[${i}]`), f = `items[${i}]`
      const id = str(o.id, f + '.id'); if (!UUID.test(id)) throw new ContractError(f + '.id')
      const occurredAt = str(o.occurredAt, f + '.occurredAt'); if (!Number.isFinite(Date.parse(occurredAt))) throw new ContractError(f + '.occurredAt')
      const rawKind = str(o.kind, f + '.kind')
      return { id, rawKind, kind: (INBOX_KINDS as readonly string[]).includes(rawKind) ? rawKind as InboxKind : 'other',
        portfolioId: optStr(o.portfolioId, f + '.portfolioId'), accountId: optStr(o.accountId, f + '.accountId'), marketId: optStr(o.marketId, f + '.marketId'),
        occurredAt, readAt: optStr(o.readAt, f + '.readAt') } }) }
}

export async function listInbox(page: { limit: number; offset: number } = { limit: 50, offset: 0 }, t: typeof fetch = fetch): Promise<InboxPage> {
  return readInbox(await backendRequest('notifications?' + new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) }), undefined, t))
}

/** Marks one item read. Only UUIDs reach the backend; anything else is refused before the request. */
export async function markInboxRead(id: string, t: typeof fetch = fetch): Promise<void> {
  if (!UUID.test(id)) throw new ContractError('notificationId')
  await backendRequest('notifications/' + id + '/read', {}, t)
}
