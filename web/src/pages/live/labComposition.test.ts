import { describe, expect, it } from 'vitest'
import { compositionGroups } from './labCompare'
import type { Evaluation } from '../../data/live/scenarios'
import type { Info } from './labViews'

const pos = (instrument: string, quantity: string | null, value: string | null) => ({ bucket: 'b', instrument, initialQuantity: null, quantity, mark: null, value, basis: null, unrealized: null })
const ev = (positions: ReturnType<typeof pos>[]) => ({ positions } as unknown as Evaluation)
const info: Record<string, Info> = {
  a: { title: 'BTC above 100k', outcome: 'YES', venue: 'kalshi', eventId: 'e1', eventName: 'Bitcoin', resolvesAt: null, category: 'Crypto' },
  b: { title: 'Fed cut', outcome: 'NO', venue: 'polymarket', eventId: 'e2', eventName: 'Fed', resolvesAt: null, category: null },
  c: { title: 'BTC above 90k', outcome: 'YES', venue: 'polymarket', eventId: 'e1', eventName: 'Bitcoin', resolvesAt: null, category: 'Crypto' },
}
const of = (id: string) => info[id]

describe('scenario composition', () => {
  it('groups backend position values by category, keeping a missing category as its own group', () => {
    const r = compositionGroups(ev([pos('a', '10', '6'), pos('b', '5', '2'), pos('c', '1', '0.5')]), 'Category', of)
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect([...r.groups.values()]).toEqual([{ label: 'Crypto', value: 6.5 }, { label: 'No category', value: 2 }])
  })
  it('keeps platform and event available when a category is missing', () => {
    const p = compositionGroups(ev([pos('a', '10', '6'), pos('b', '5', '2')]), 'Platform', of)
    const e = compositionGroups(ev([pos('a', '10', '6'), pos('b', '5', '2'), pos('c', '1', '1')]), 'Event', of)
    expect(p.status === 'ok' && [...p.groups.values()].map((g) => g.label)).toEqual(['Kalshi', 'Polymarket'])
    expect(e.status === 'ok' && [...e.groups.values()]).toEqual([{ label: 'Bitcoin', value: 7 }, { label: 'Fed', value: 2 }])
  })
  it('reports a cash-only scenario and never divides by zero', () => {
    expect(compositionGroups(ev([pos('a', '0', '0')]), 'Category', of)).toEqual({ status: 'cash_only' })
  })
  it('never shows a partial composition when an open position has no reference price', () => {
    expect(compositionGroups(ev([pos('a', '10', '6'), pos('b', '5', null)]), 'Category', of)).toEqual({ status: 'unpriced', missing: 1 })
  })
})
