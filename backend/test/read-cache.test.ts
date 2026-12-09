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
    // A follower's own result is returned to it but not stored; the next caller computes again.
    expect(await memo.run('f', async () => 4)).toBe(4)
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
})
