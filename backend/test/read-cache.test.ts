import { describe, expect, it } from 'vitest'
import { BoundedCache, Gate, SingleFlight } from '../src/http/read-cache.js'

describe('bounded revision-keyed reuse', () => {
  it('shares one in-flight computation per key, never stores failures, and lets followers recover', async () => {
    const memo = new SingleFlight<number>(4, 100, 60_000)
    let runs = 0
    let release!: (value: number) => void
    const first = memo.run('k', () => { runs++; return new Promise<number>((resolve) => { release = resolve }) })
    const second = memo.run('k', async () => { runs++; return -1 })
    release(7)
    expect(await Promise.all([first, second])).toEqual([7, 7])
    expect(runs).toBe(1)
    expect(await memo.run('k', async () => 0)).toBe(7)
    const failing = memo.run('f', async () => { throw new Error('boom') })
    const follower = memo.run('f', async () => 3)
    await expect(failing).rejects.toThrow('boom')
    expect(await follower).toBe(3)
    // The follower's retry is a shared computation like any other: its result is kept.
    expect(await memo.run('f', async () => 4)).toBe(3)
  })

  it('after a failed computation its followers share one retry instead of each computing', async () => {
    const memo = new SingleFlight<number>(4, 100, 60_000)
    let runs = 0
    let fail!: () => void
    const leader = memo.run('k', () => { runs++; return new Promise<number>((_, reject) => { fail = () => reject(new Error('boom')) }) })
    const followers = Array.from({ length: 8 }, (_, i) => memo.run('k', async () => { runs++; await new Promise((r) => setTimeout(r, 5)); return 10 + i }))
    fail()
    await expect(leader).rejects.toThrow('boom')
    const values = await Promise.all(followers)
    expect(runs).toBe(2)
    expect(new Set(values).size).toBe(1)
    // When the retry fails too, the followers receive its failure; nothing runs a third time.
    runs = 0
    let failAgain!: () => void
    const second = memo.run('j', () => { runs++; return new Promise<number>((_, reject) => { failAgain = () => reject(new Error('first')) }) })
    const waiting = Array.from({ length: 5 }, () => memo.run('j', async () => { runs++; throw new Error('retry') }))
    failAgain()
    await expect(second).rejects.toThrow('first')
    for (const w of waiting) await expect(w).rejects.toThrow('retry')
    expect(runs).toBe(2)
    expect(memo.inFlight).toBe(0)
  })

  it('evicts by entry count, byte size and age', () => {
    const cache = new BoundedCache<string>(2, 10, 1000)
    cache.set('a', 'a', 4); cache.set('b', 'b', 4); cache.set('c', 'c', 4)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.size).toBe(2)
    cache.set('d', 'd', 8)
    expect(cache.bytes).toBeLessThanOrEqual(10)
    cache.set('huge', 'x', 11)
    expect(cache.get('huge')).toBeUndefined()
    const aged = new BoundedCache<string>(2, 10, -1)
    aged.set('old', 'v', 1)
    expect(aged.get('old')).toBeUndefined()
  })

  it('bounds concurrent work and admits queued callers in order', async () => {
    const gate = new Gate(2)
    let running = 0, peak = 0
    const order: number[] = []
    await Promise.all(Array.from({ length: 6 }, (_, i) => gate.run(async () => {
      running++; peak = Math.max(peak, running); order.push(i)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
    })))
    expect(peak).toBe(2)
    expect(order).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('bounds its queue, lets queued callers leave, and releases each slot exactly once', async () => {
    const gate = new Gate(1, 2)
    const a = gate.acquire()!, b = gate.acquire()!, c = gate.acquire()!
    expect([gate.active, gate.waiting]).toEqual([1, 2])
    expect(gate.acquire()).toBeNull() // full
    await a.admitted
    expect(b.cancel()).toBe(true) // leaves the queue
    expect(b.cancel()).toBe(false)
    expect(gate.waiting).toBe(1)
    expect(a.cancel()).toBe(false) // a running slot isn't cancelled, only released
    a.release(); a.release(); b.release() // repeated and cancelled releases change nothing
    await c.admitted
    expect([gate.active, gate.waiting]).toEqual([1, 0])
    const d = gate.acquire()!
    expect(gate.waiting).toBe(1)
    c.release()
    await d.admitted
    d.release(); d.release()
    expect([gate.active, gate.waiting]).toEqual([0, 0])
    // Recovered: work runs again, and a full queue refuses through run() too.
    const full = new Gate(1, 0)
    const hold = full.acquire()!
    await expect(full.run(async () => 1)).rejects.toThrow('gate_full')
    hold.release()
    expect(await full.run(async () => 2)).toBe(2)
  })
})
