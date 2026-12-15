import { AsyncLocalStorage } from 'node:async_hooks'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import type { Pool, PoolClient } from 'pg'
import { replayMemoStats } from '../analytics/replay-memo.js'

/**
 * Opt-in request profiling (`SCEVIA_PROFILE=1`). Each request accumulates named stage durations, database query time
 * and connection-pool wait in an async-local store; the totals are returned in a `Server-Timing` header so a browser
 * workload can attribute cost per request under real concurrency. Disabled, every helper is a direct call.
 */
export const profiling = process.env.SCEVIA_PROFILE === '1'
type Stage = { ms: number; n: number }
type Store = Map<string, Stage>
const store = new AsyncLocalStorage<Store>()

export function profileRequest<T>(run: () => T): T {
  return profiling ? store.run(new Map(), run) : run()
}
/** Enter a store for the rest of the current async context (Fastify `onRequest`). */
export function enterProfile() { if (profiling) store.enterWith(new Map()) }

function add(name: string, ms: number) {
  const current = store.getStore()
  if (!current) return
  const stage = current.get(name)
  if (stage) { stage.ms += ms; stage.n += 1 } else current.set(name, { ms, n: 1 })
}
export function mark(name: string, ms: number) { if (profiling) add(name, ms) }

/** Time a stage. Works for synchronous and asynchronous functions. */
export function stage<T>(name: string, run: () => T): T {
  if (!profiling || !store.getStore()) return run()
  const started = performance.now()
  const result = run()
  if (result instanceof Promise) return result.finally(() => add(name, performance.now() - started)) as T
  add(name, performance.now() - started)
  return result
}
export function profiled<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => R {
  return profiling ? (...args: A) => stage(name, () => fn(...args)) : fn
}

export function serverTiming() {
  const current = store.getStore()
  if (!current?.size) return null
  return [...current].map(([name, { ms, n }]) => `${name};dur=${ms.toFixed(1)};desc="${n}"`).join(', ')
}

const queryPatched = new WeakSet<PoolClient>()
/** Measures connection acquisition wait and per-query time for every pooled client. */
export function instrumentPool(pool: Pool) {
  if (!profiling) return
  const connect = pool.connect.bind(pool) as (callback?: (error: Error | undefined, client?: PoolClient, release?: unknown) => void) => Promise<PoolClient> | void
  const patch = (client: PoolClient) => {
    if (queryPatched.has(client)) return
    queryPatched.add(client)
    const query = client.query.bind(client) as (...args: unknown[]) => unknown
    ;(client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
      const begun = performance.now()
      const result = query(...args)
      return result instanceof Promise ? result.finally(() => add('db_query', performance.now() - begun)) : result
    }
  }
  // pg calls connect(callback) internally (pool.query) and connect() from callers; keep both forms.
  ;(pool as unknown as { connect: typeof connect }).connect = (callback) => {
    const started = performance.now()
    if (callback) return connect((error, client, release) => {
      add('db_pool_wait', performance.now() - started)
      if (client) patch(client)
      callback(error, client, release)
    })
    return (connect() as Promise<PoolClient>).then((client) => { add('db_pool_wait', performance.now() - started); patch(client); return client })
  }
  const loop = monitorEventLoopDelay({ resolution: 10 })
  loop.enable()
  setInterval(() => {
    const ms = (value: number) => Math.round(value / 1e5) / 10
    process.stdout.write(JSON.stringify({ profile: 'runtime', eventLoopP50: ms(loop.percentile(50)), eventLoopP99: ms(loop.percentile(99)),
      eventLoopMax: ms(loop.max), poolTotal: pool.totalCount, poolIdle: pool.idleCount, poolWaiting: pool.waitingCount,
      heapMb: Math.round(process.memoryUsage().heapUsed / 1048576), replayMemo: replayMemoStats() }) + '\n')
    loop.reset()
  }, 5000).unref()
}
