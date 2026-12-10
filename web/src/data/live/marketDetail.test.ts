import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMarketDetailCache, readLiveEvent } from './marketDetail'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const event = (eventId: string) => ({ event: { id: eventId, providerCode: 'hyperliquid', name: 'Event ' + eventId.slice(-2) }, identity: { kind: 'canonical', nativeId: 'n' },
  navigation: { kind: 'venue', url: 'https://app.hyperliquid.xyz/' }, markets: [], relationships: [] })
const path = (input: RequestInfo | URL) => decodeURIComponent(String(input).replace(/^.*\/v1\//, ''))

describe('event and market details read together', () => {
  beforeEach(() => clearMarketDetailCache())

  it('reads details requested together in one batch, and a single detail from its own route', async () => {
    const transport = vi.fn<typeof fetch>(async (input) => {
      const p = path(input)
      if (p.startsWith('market-events/details?ids=')) {
        const ids = p.slice('market-events/details?ids='.length).split(',')
        return Response.json({ items: ids.map((x) => (x === id(3) ? { id: x, status: 'not_found' } : { id: x, status: 'available', detail: event(x) })) })
      }
      return Response.json(event(p.slice('market-events/'.length)))
    })
    const reads = [id(1), id(2), id(3), id(1)].map((x) => readLiveEvent(x, transport))
    const [a, b, c, again] = await Promise.allSettled(reads)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(path(transport.mock.calls[0]![0])).toBe(`market-events/details?ids=${id(1)},${id(2)},${id(3)}`)
    expect(a.status === 'fulfilled' && a.value.id).toBe(id(1))
    expect(b.status === 'fulfilled' && b.value.id).toBe(id(2))
    expect(again.status === 'fulfilled' && again.value.id).toBe(id(1))
    // Not found fails like the route's own 404, so callers show it the same way.
    expect(c).toMatchObject({ status: 'rejected', reason: { kind: 'not_found', status: 404 } })
    await expect(readLiveEvent(id(4), transport)).resolves.toMatchObject({ id: id(4) })
    expect(path(transport.mock.calls[1]![0])).toBe(`market-events/${id(4)}`)
  })

  it('a failed batch fails each of its details, and they are read again next time', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 'service_busy' } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: id(1), status: 'available', detail: event(id(1)) }, { id: id(2), status: 'available', detail: event(id(2)) }] }))
    const first = await Promise.allSettled([readLiveEvent(id(1), transport), readLiveEvent(id(2), transport)])
    expect(first.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    const second = await Promise.all([readLiveEvent(id(1), transport), readLiveEvent(id(2), transport)])
    expect(second.map((e) => e.id)).toEqual([id(1), id(2)])
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('splits more than fifty ids into batches of fifty', async () => {
    const transport = vi.fn<typeof fetch>(async (input) => {
      const ids = path(input).split('ids=')[1]!.split(',')
      return Response.json({ items: ids.map((x) => ({ id: x, status: 'available', detail: event(x) })) })
    })
    const all = await Promise.all(Array.from({ length: 100 }, (_, i) => readLiveEvent(id(i + 10), transport)))
    expect(all).toHaveLength(100)
    expect(transport.mock.calls.map((c) => path(c[0]).split('ids=')[1]!.split(',').length)).toEqual([50, 50])
  }, 10_000)
})
