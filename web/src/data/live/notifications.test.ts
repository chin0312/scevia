import { describe, expect, it } from 'vitest'
import { ContractError } from './contracts'
import { listInbox, markInboxRead, readInbox } from './notifications'

const A = '11111111-1111-4111-8111-111111111111', P = '22222222-2222-4222-8222-222222222222'
const item = (o: object = {}) => ({ id: A, portfolioId: P, kind: 'sync_failed', accountId: null, marketId: null, occurredAt: '2026-12-01T00:00:00Z', readAt: null, ...o })

describe('backend inbox', () => {
  it('reads items, keeps unknown kinds labelled as other, and rejects malformed ones', () => {
    const p = readInbox({ items: [item(), item({ kind: 'new_kind' })], limit: 50, offset: 0, total: 2, unread: 2 })
    expect(p.items.map((i) => i.kind)).toEqual(['sync_failed', 'other'])
    expect(p.items[1].rawKind).toBe('new_kind')
    expect(() => readInbox({ items: [item({ id: 'x' })], limit: 50, offset: 0, total: 1 })).toThrow(ContractError)
    expect(() => readInbox({ items: [item({ occurredAt: 'soon' })], limit: 50, offset: 0, total: 1 })).toThrow(ContractError)
    expect(() => readInbox({ limit: 50, offset: 0, total: 0 })).toThrow(ContractError) // missing items is invalid, not empty
  })
  it('pages on the server and marks one item read by id; never the owner-wide read-all', async () => {
    const calls: string[] = []
    const t = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
      return new Response(JSON.stringify(String(input).includes('/read') ? { readAt: 'now' } : { items: [], limit: 20, offset: 40, total: 0, unread: 0 }), { status: 200 }) }) as typeof fetch
    await listInbox({ limit: 20, offset: 40 }, t)
    await markInboxRead(A, t)
    await expect(markInboxRead('../read-all', t)).rejects.toThrow(ContractError)
    expect(calls).toEqual([`GET /scevia-local/v1/notifications?limit=20&offset=40`, `POST /scevia-local/v1/notifications/${A}/read`])
  })
})
