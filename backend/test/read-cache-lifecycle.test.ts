import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { markReusable } from '../src/http/read-cache.js'
import { deferred, harness, idle, json, sleep, until } from './read-cache-harness.js'

/* The response cache's lifecycle over real sockets: snapshot validation, single flight, the bounded gate, and client
   disconnects at every stage (queued, waiting for a shared result, while the handler runs, while the body is sent). */

describe('response reuse is keyed by the snapshot the response was computed under', () => {
  it('stores a result only when no commit happened between its key and the end of its computation', async () => {
    let runs = 0
    const h = await harness(async () => { runs++; if (runs === 1) h.setClock('S2'); return { v: runs } })
    expect(json(await h.get('/r/1').done)).toEqual({ v: 1 })
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ invalidated: 1, stored: 0 })
    expect(json(await h.get('/r/1').done)).toEqual({ v: 2 }) // recomputed under the new snapshot, and stored
    expect(json(await h.get('/r/1').done)).toEqual({ v: 2 })
    expect(runs).toBe(2)
    await h.cache.settled()
    expect(h.cache.stats).toMatchObject({ stored: 1, hits: 1 })
    h.setClock('S3') // a later commit: never served the earlier result
    expect(json(await h.get('/r/1').done)).toEqual({ v: 3 })
  })

  it('requests waiting for an invalidated result look again under the new snapshot and share one computation', async () => {
    let runs = 0
    const first = deferred()
    const h = await harness(async () => { const n = ++runs; if (n === 1) { await first.promise; h.setClock('S2') } return { v: n } })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const followers = [h.get('/r/1'), h.get('/r/1'), h.get('/r/1')]
    await sleep(30)
    first.open()
    expect(json(await leader.done)).toEqual({ v: 1 })
    expect((await Promise.all(followers.map((f) => f.done))).map(json)).toEqual([{ v: 2 }, { v: 2 }, { v: 2 }])
    expect(runs).toBe(2)
    expect(idle(h.cache)).toBe(true)
  })

  it('never reuses a result across owners or parameters', async () => {
    let runs = 0
    const h = await harness(async (request) => ({ id: request.params.id, owner: request.principalId, run: ++runs }))
    expect(json(await h.get('/r/1', 'a').done)).toEqual({ id: '1', owner: 'a', run: 1 })
    expect(json(await h.get('/r/1', 'b').done)).toEqual({ id: '1', owner: 'b', run: 2 })
    expect(json(await h.get('/r/2', 'a').done)).toEqual({ id: '2', owner: 'a', run: 3 })
    expect(json(await h.get('/r/1', 'a').done)).toEqual({ id: '1', owner: 'a', run: 1 })
    expect(json(await h.get('/r/1', 'b').done)).toEqual({ id: '1', owner: 'b', run: 2 })
  })

  it('never holds a response for its validation (a handler may send while holding the only connection)', async () => {
    // A one-connection pool: the handler sends from inside its "transaction", which ends only once the reply is sent
    // (as `return reply.send()` inside a database transaction does); the snapshot clock needs the same connection.
    let busy: Promise<void> = Promise.resolve()
    const connection = async <T>(work: () => Promise<T>) => {
      const before = busy
      let done!: () => void
      busy = new Promise((resolve) => { done = resolve })
      await before
      try { return await work() } finally { done() }
    }
    let clock = 'S1', runs = 0
    const h = await harness(async (_request, reply) => connection(async () => { runs++; await reply.send({ v: runs }) }),
      { clock: () => connection(async () => clock) })
    const first = await Promise.race([h.get('/r/1').done, sleep(2000).then(() => null)])
    expect(first && json(first)).toEqual({ v: 1 })
    await h.cache.settled()
    expect(json(await h.get('/r/1').done)).toEqual({ v: 1 })
    expect(h.cache.stats).toMatchObject({ stored: 1, hits: 1 })
    clock = 'S2'
    expect(json(await h.get('/r/1').done)).toEqual({ v: 2 })
  })

  it('cached and uncached responses carry the same representation headers and the same decoded body', async () => {
    let runs = 0
    const big = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, label: 'row ' + i })) }
    const h = await harness(async () => { runs++; return big })
    const decode = (r: { raw: Buffer; headers: Record<string, unknown> }) => r.headers['content-encoding'] === 'br' ? brotliDecompressSync(r.raw).toString()
      : r.headers['content-encoding'] === 'gzip' ? gunzipSync(r.raw).toString() : r.raw.toString()
    const bodies = new Set<string>()
    for (const encoding of ['br', 'gzip', 'identity']) {
      for (const pass of ['uncached', 'cached']) {
        const r = await h.get('/r/' + encoding, 'a', encoding).done
        await h.cache.settled()
        expect(r.status, pass).toBe(200)
        expect(r.headers['content-encoding'] ?? 'identity', `${encoding} ${pass}`).toBe(encoding)
        expect(String(r.headers.vary).split(',').map((v) => v.trim().toLowerCase()).sort(), `${encoding} ${pass}`).toEqual(['accept-encoding', 'origin'])
        expect(r.headers['content-type']).toMatch(/^application\/json/)
        bodies.add(decode(r))
      }
    }
    expect(bodies.size).toBe(1)
    expect(runs).toBe(3) // one computation per URL; each second pass was reused
  })

  it('without a snapshot nothing is reused', async () => {
    let runs = 0
    const h = await harness(async () => ({ run: ++runs }))
    h.setClock(null)
    await h.get('/r/1').done
    await h.get('/r/1').done
    expect(runs).toBe(2)
    expect(h.cache.stats.stored).toBe(0)
  })
})

describe('failed and refused computations', () => {
  it('a failed leader hands over to one follower; the rest share its result', async () => {
    let runs = 0
    const first = deferred()
    const h = await harness(async () => { const n = ++runs; if (n === 1) { await first.promise; throw new Error('boom') } return { v: n } })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const followers = Array.from({ length: 4 }, () => h.get('/r/1'))
    await sleep(30)
    first.open()
    expect((await leader.done).status).toBe(500)
    expect((await Promise.all(followers.map((f) => f.done))).map(json)).toEqual(Array(4).fill({ v: 2 }))
    expect(runs).toBe(2)
    expect(idle(h.cache)).toBe(true)
  })

  it('a computation that keeps failing runs at most three times however many requests wait for it', async () => {
    let runs = 0
    const h = await harness(async () => { runs++; await sleep(15); throw new Error('boom') }, { concurrency: 4, maxWaiting: 64 })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const followers = Array.from({ length: 12 }, () => h.get('/r/1'))
    const results = await Promise.all([leader, ...followers].map((f) => f.done))
    expect(runs).toBeLessThanOrEqual(3)
    expect(results.every((r) => r.status === 500 || r.status === 503)).toBe(true)
    const busy = results.filter((r) => r.status === 503)
    expect(busy.length).toBeGreaterThan(0)
    for (const r of busy) { expect(json(r)).toMatchObject({ error: { code: 'service_busy' } }); expect(r.headers['retry-after']).toBe('2') }
    expect(idle(h.cache)).toBe(true)
  })

  it('concurrent reads of an opt-in route that is not reusable each compute their own result, never refused', async () => {
    // Request-time valuation: the route opts in per response and this response doesn't. Waiting for one another must
    // not be mistaken for failures (which would end in busy refusals for simultaneous visitors).
    let runs = 0
    const first = deferred()
    const h = await harness(async () => { const n = ++runs; if (n === 1) await first.promise; await sleep(5); return { run: n } },
      { routes: new Map([['/r/:id', 'opt_in']]), concurrency: 4 })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const followers = Array.from({ length: 7 }, () => h.get('/r/1'))
    await sleep(30)
    first.open()
    const results = await Promise.all([leader, ...followers].map((r) => r.done))
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200))
    expect(new Set(results.map((r) => json(r).run)).size).toBe(8)
    expect(h.cache.stats).toMatchObject({ busy: 0, stored: 0 })
    expect(idle(h.cache)).toBe(true)
  })

  it('an opt-in response that opts in is shared and kept', async () => {
    let runs = 0
    const first = deferred()
    const h = await harness(async (request) => { runs++; await first.promise; markReusable(request); return { run: runs } },
      { routes: new Map([['/r/:id', 'opt_in']]) })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const followers = Array.from({ length: 5 }, () => h.get('/r/1'))
    await sleep(30)
    first.open()
    expect((await Promise.all([leader, ...followers].map((r) => r.done))).map(json)).toEqual(Array(6).fill({ run: 1 }))
    expect(runs).toBe(1)
  })

  it('a validated client error is shared with waiting requests under their own request id, and never stored', async () => {
    let runs = 0
    const first = deferred()
    const h = await harness(async (request, reply) => { runs++; await first.promise; return reply.code(422).send({ error: { code: 'invalid_scope', requestId: request.id } }) })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const follower = h.get('/r/1')
    await sleep(30)
    first.open()
    const [a, b] = await Promise.all([leader.done, follower.done])
    expect([a.status, b.status]).toEqual([422, 422])
    expect(json(b)).toMatchObject({ error: { code: 'invalid_scope' } })
    expect((json(b).error as { requestId: string }).requestId).not.toBe((json(a).error as { requestId: string }).requestId)
    expect(runs).toBe(1)
    await h.get('/r/1').done
    expect(runs).toBe(2)
  })

  it('refuses work beyond the queue as busy and recovers once the queue drains', async () => {
    const hold = deferred()
    const ran: string[] = []
    const h = await harness(async (request) => { ran.push(request.params.id); await hold.promise; return { id: request.params.id } }, { concurrency: 1, maxWaiting: 2 })
    const running = h.get('/r/1')
    await until(() => h.cache.gate.active === 1, 'first admitted')
    const queued = [h.get('/r/2'), h.get('/r/3')]
    await until(() => h.cache.gate.waiting === 2, 'two queued')
    const refused = await Promise.all([h.get('/r/4').done, h.get('/r/5').done])
    for (const r of refused) { expect(r.status).toBe(503); expect(json(r)).toMatchObject({ error: { code: 'service_busy' } }); expect(r.headers['retry-after']).toBe('2') }
    hold.open()
    expect((await Promise.all([running, ...queued].map((r) => r.done))).map((r) => r.status)).toEqual([200, 200, 200])
    expect(ran).toEqual(['1', '2', '3'])
    expect(idle(h.cache)).toBe(true)
    expect(json(await h.get('/r/4').done)).toEqual({ id: '4' })
  })
})

describe('client disconnects', () => {
  it('a request that disconnects while queued leaves the queue without running, and its followers carry on', async () => {
    const hold = deferred()
    const ran: string[] = []
    const h = await harness(async (request) => { ran.push(request.params.id); await hold.promise; return { id: request.params.id } })
    const running = h.get('/r/1')
    await until(() => h.cache.gate.active === 1, 'first admitted')
    const queued = h.get('/r/2')
    await until(() => h.cache.gate.waiting === 1, 'second queued')
    const follower = h.get('/r/2')
    await sleep(30)
    queued.req.destroy()
    // The follower takes over: it leads a new computation and waits in the queue in the leaver's place.
    await until(() => h.cache.stats.abandoned === 1 && h.cache.gate.waiting === 1, 'queue handed over')
    hold.open()
    expect(json(await running.done)).toEqual({ id: '1' })
    expect(json(await follower.done)).toEqual({ id: '2' })
    expect(ran).toEqual(['1', '2'])
    await until(() => idle(h.cache), 'idle')
  })

  it('a request that disconnects while waiting for a shared result stops waiting and costs nothing', async () => {
    let runs = 0
    const hold = deferred()
    const h = await harness(async () => { runs++; await hold.promise; return { v: runs } })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'leader running')
    const follower = h.get('/r/1')
    await sleep(30)
    follower.req.destroy()
    await until(() => h.cache.stats.abandoned === 1, 'follower abandoned')
    hold.open()
    expect(json(await leader.done)).toEqual({ v: 1 })
    expect(runs).toBe(1)
    await until(() => idle(h.cache), 'idle')
  })

  it('a request that disconnects while its handler runs keeps its slot until the work ends, and the result is kept', async () => {
    let runs = 0
    const hold = deferred()
    const h = await harness(async (request) => { runs++; if (request.params.id === '1') await hold.promise; return { id: request.params.id, run: runs } })
    const leader = h.get('/r/1')
    await until(() => runs === 1, 'handler running')
    leader.req.destroy()
    await sleep(30)
    // The work is still running: its slot is not handed to another computation.
    expect(h.cache.gate.active).toBe(1)
    const next = h.get('/r/2')
    await until(() => h.cache.gate.waiting === 1, 'next queued')
    hold.open()
    expect(json(await next.done)).toEqual({ id: '2', run: 2 })
    await until(() => idle(h.cache), 'idle')
    // The disconnected request's result was validated and kept for the next reader.
    expect(json(await h.get('/r/1').done)).toEqual({ id: '1', run: 1 })
    expect(runs).toBe(2)
  })

  it('a request that disconnects while its body is sent releases everything exactly once', async () => {
    const big = { rows: Array.from({ length: 40_000 }, (_, i) => ({ i, label: `row ${i} `.repeat(4) })) }
    const h = await harness(async () => big)
    for (const encoding of [undefined, 'br', 'gzip']) {
      const aborted = h.get('/r/' + (encoding ?? 'plain'), 'a', encoding)
      aborted.req.on('response', () => aborted.req.destroy())
      await until(() => idle(h.cache), 'idle after ' + (encoding ?? 'identity'))
    }
    expect(h.cache.gate.active).toBe(0)
    const ok = await h.get('/r/plain').done
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body).rows).toHaveLength(40_000)
  })
})
