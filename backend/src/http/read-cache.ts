import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { brotliCompress, constants as zlibConstants, createBrotliCompress, createGzip, gzip } from 'node:zlib'
import { sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { mark, profiling } from '../observability/profile.js'

/**
 * Revision-aware reuse of deterministic reads.
 *
 * The clock is the database's MVCC snapshot (`pg_current_snapshot()`): two reads that observe the same snapshot see
 * exactly the same committed rows, and any committed write produces a different snapshot. Reads that only depend on
 * database state and on explicit request parameters (owner, portfolio, cutoff, scope, currency, grouping, sampling,
 * period…) are therefore reusable under a key that includes the snapshot, and can never be served after a write
 * commits. Wall-clock reads (request-time valuation of Actual and Paper portfolios) are never stored.
 */
export type Clock = string

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url')

/** The snapshot a statement on `read` observes, or null when it isn't a stable transaction-wide snapshot. */
export async function snapshotClock(read: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }, transactional: boolean): Promise<Clock | null> {
  const result = await read.execute(sql`select pg_current_snapshot()::text as clock, current_setting('transaction_isolation') as isolation,
    pg_current_xact_id_if_assigned() is null as clean`) as { rows?: { clock?: unknown; isolation?: unknown; clean?: unknown }[] }
  const row = result.rows?.[0]
  // A transaction that has written sees its own uncommitted rows, which no other reader of the snapshot sees.
  if (typeof row?.clock !== 'string' || row.clean !== true) return null
  // Inside a transaction the snapshot only stays fixed under repeatable read or serializable isolation.
  if (transactional && row.isolation !== 'repeatable read' && row.isolation !== 'serializable') return null
  return row.clock
}

/** Least-recently-used map bounded by entry count and by an approximate byte size. */
export class BoundedCache<V> {
  private readonly rows = new Map<string, { value: V; bytes: number; expires: number }>()
  private total = 0
  constructor(private readonly maxEntries: number, private readonly maxBytes: number, private readonly ttlMs: number) {}
  get(key: string): V | undefined {
    const row = this.rows.get(key)
    if (!row) return undefined
    if (row.expires <= Date.now()) { this.drop(key); return undefined }
    this.rows.delete(key)
    this.rows.set(key, row)
    return row.value
  }
  set(key: string, value: V, bytes: number) {
    if (bytes > this.maxBytes) return
    this.drop(key)
    this.rows.set(key, { value, bytes, expires: Date.now() + this.ttlMs })
    this.total += bytes
    while (this.rows.size > this.maxEntries || this.total > this.maxBytes) this.drop(this.rows.keys().next().value!)
  }
  private drop(key: string) {
    const row = this.rows.get(key)
    if (!row) return
    this.rows.delete(key)
    this.total -= row.bytes
  }
  get size() { return this.rows.size }
  get bytes() { return this.total }
  clear() { this.rows.clear(); this.total = 0 }
}

/** Bounds concurrently running expensive work; waiting callers hold no database connection. */
export class Gate {
  private running = 0
  private readonly queue: (() => void)[] = []
  constructor(private readonly limit: number) {}
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.queue.push(resolve))
    else this.running++
    try { return await work() } finally {
      const next = this.queue.shift()
      if (next) next()
      else this.running--
    }
  }
  get waiting() { return this.queue.length }
}

/**
 * Single-flight, bounded and revision-keyed memo for deterministic computations. A concurrent caller with the same key
 * shares the in-flight promise; a failure is never stored. Values are frozen in tests so a consumer that mutates shared
 * evidence fails loudly instead of corrupting another request.
 */
export class SingleFlight<V> {
  private readonly pending = new Map<string, Promise<V>>()
  private readonly done: BoundedCache<V>
  hits = 0
  misses = 0
  constructor(maxEntries: number, maxBytes: number, ttlMs: number, private readonly size: (value: V) => number = () => 1) {
    this.done = new BoundedCache(maxEntries, maxBytes, ttlMs)
  }
  run(key: string, work: () => Promise<V>): Promise<V> {
    const hit = this.done.get(key)
    if (hit !== undefined) { this.hits++; return Promise.resolve(hit) }
    const flight = this.pending.get(key)
    // A follower whose leader failed computes its own result instead of inheriting the failure.
    if (flight) { this.hits++; return flight.catch(() => work()) }
    this.misses++
    const promise = work().then((value) => {
      if (process.env.SCEVIA_FREEZE_SHARED === '1') deepFreeze(value)
      this.done.set(key, value, this.size(value))
      return value
    }).finally(() => { this.pending.delete(key) })
    this.pending.set(key, promise)
    return promise
  }
  clear() { this.done.clear() }
}

function deepFreeze(value: unknown, seen = new Set<unknown>()) {
  if (!value || typeof value !== 'object' || seen.has(value) || Object.isFrozen(value)) return
  seen.add(value)
  if (value instanceof Map) { for (const [k, v] of value) { deepFreeze(k, seen); deepFreeze(v, seen) } ;return }
  if (value instanceof Set) { for (const v of value) deepFreeze(v, seen); return }
  if (ArrayBuffer.isView(value) || value instanceof Date) return
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key], seen)
}

export const keyOf = (parts: unknown[]) => digest(parts)

type Stored = { body: string; type: string; headers: Record<string, string>; encoded: Map<string, Promise<Buffer>> }
type CacheState = { key: string; leader?: { resolve: (row: Stored | null) => void }; cacheable?: boolean; hit?: boolean }
const STATE = Symbol('readCache')
type WithState = FastifyRequest & { [STATE]?: CacheState }

/** Marks this response as reusable under its snapshot key (it depends only on database state and request parameters). */
export function markReusable(request: FastifyRequest) {
  const state = (request as WithState)[STATE]
  if (state) state.cacheable = true
}

export interface ReadCacheOptions {
  /** Route URLs whose responses may be reused, with whether they are always reusable or opt in per response. */
  routes: Map<string, 'always' | 'opt_in'>
  clock: () => Promise<Clock | null>
  maxEntries?: number
  maxBytes?: number
  ttlMs?: number
  /** Concurrent computations of reusable routes; additional callers wait without holding a connection. */
  concurrency?: number
}

/**
 * Registers the lookup (after authorization, inside the private API) and returns the root-level store hook.
 * `storeHook` must be added at the root before compression so it receives the serialized JSON.
 */
export function readCache(options: ReadCacheOptions) {
  const responses = new BoundedCache<Stored>(options.maxEntries ?? 400, options.maxBytes ?? 96 * 1024 * 1024, options.ttlMs ?? 15 * 60_000)
  const flights = new Map<string, Promise<Stored | null>>()
  const gate = new Gate(options.concurrency ?? 4)
  const stats = { hits: 0, shared: 0, misses: 0, stored: 0 }

  async function send(request: FastifyRequest, reply: FastifyReply, row: Stored) {
    for (const [name, value] of Object.entries(row.headers)) reply.header(name, value)
    if (row.headers.etag && request.headers['if-none-match'] === row.headers.etag) return reply.code(304).send()
    ;(request as WithState)[STATE]!.hit = true
    const encoding = preferredEncoding(request)
    if (encoding && row.body.length >= COMPRESS_MIN) {
      let encoded = row.encoded.get(encoding)
      if (!encoded) { encoded = encode(row.body, encoding); row.encoded.set(encoding, encoded) }
      const bytes = await encoded
      reply.header('content-encoding', encoding).header('vary', 'accept-encoding')
      return reply.type(row.type).send(bytes)
    }
    return reply.type(row.type).send(row.body)
  }

  function register(api: FastifyInstance) {
    api.addHook('preHandler', async (request, reply) => {
      if (request.method !== 'GET' || reply.sent) return
      const url = request.routeOptions.url ?? ''
      if (!options.routes.has(url) || !request.principalId) return
      const started = performance.now()
      const clock = await options.clock().catch(() => null)
      if (profiling) mark('cache_clock', performance.now() - started)
      if (!clock) return
      const key = keyOf([url, request.principalId, request.params, normalizedQuery(request.query), clock])
      const state: CacheState = { key }
      ;(request as WithState)[STATE] = state
      const stored = responses.get(key)
      if (stored) { stats.hits++; if (profiling) mark('cache_hit', 0); return send(request, reply, stored) }
      const flight = flights.get(key)
      if (flight) {
        const shared = await flight
        if (shared) { stats.shared++; if (profiling) mark('cache_shared', 0); return send(request, reply, shared) }
      } else {
        let resolve!: (row: Stored | null) => void
        const promise = new Promise<Stored | null>((r) => { resolve = r })
        flights.set(key, promise)
        let settled = false
        state.leader = { resolve: (row) => {
          if (settled) return
          settled = true
          if (flights.get(key) === promise) flights.delete(key)
          resolve(row)
        } }
      }
      stats.misses++
      if (options.routes.get(url) === 'always') state.cacheable = true
      // Bound the expensive work that can run at once; the handler starts when a slot frees.
      await new Promise<void>((admitted) => {
        void gate.run(() => new Promise<void>((finished) => {
          admitted()
          reply.raw.once('close', finished)
          ;(request as WithState & { releaseGate?: () => void }).releaseGate = finished
        }))
      })
    })
    api.addHook('onResponse', async (request) => {
      const state = (request as WithState)[STATE]
      ;(request as WithState & { releaseGate?: () => void }).releaseGate?.()
      state?.leader?.resolve(null)
    })
  }

  /** Root onSend hook: stores reusable 200 JSON bodies and wakes requests that waited for them. */
  async function store(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
    const state = (request as WithState)[STATE]
    if (!state || state.hit) return payload
    ;(request as WithState & { releaseGate?: () => void }).releaseGate?.()
    if (!state.cacheable || reply.statusCode !== 200 || typeof payload !== 'string') { state.leader?.resolve(null); return payload }
    const headers: Record<string, string> = {}
    for (const name of ['etag', 'cache-control']) {
      const value = reply.getHeader(name)
      if (typeof value === 'string') headers[name] = value
    }
    const row: Stored = { body: payload, type: String(reply.getHeader('content-type') ?? 'application/json; charset=utf-8'), headers, encoded: new Map() }
    responses.set(state.key, row, payload.length * 2 + 512)
    stats.stored++
    state.leader?.resolve(row)
    return payload
  }

  return { register, store, stats, responses, gate, clear: () => responses.clear() }
}

function normalizedQuery(query: unknown) {
  if (!query || typeof query !== 'object') return null
  return Object.entries(query as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
}

/* ── Response compression (no extra infrastructure). JSON and static text assets over 1 KB are compressed off the main
   thread; cached responses keep their encoded bytes, so a reuse is not recompressed. ── */
const COMPRESS_MIN = 1024
const COMPRESSIBLE = /^(application\/(json|javascript|xml)|text\/|image\/svg\+xml)/
const brotli = promisify(brotliCompress)
const gz = promisify(gzip)
const BROTLI_PARAMS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT } }

function preferredEncoding(request: FastifyRequest): 'br' | 'gzip' | null {
  const accepted = String(request.headers['accept-encoding'] ?? '').toLowerCase()
  const allows = (name: string) => accepted.split(',').some((part) => {
    const [token, ...params] = part.trim().split(';')
    return token === name && !params.some((param) => /^\s*q=0(\.0*)?\s*$/.test(param))
  })
  return allows('br') ? 'br' : allows('gzip') ? 'gzip' : null
}
function encode(body: string | Buffer, encoding: 'br' | 'gzip') {
  return encoding === 'br' ? brotli(body, BROTLI_PARAMS) : gz(body, { level: 6 })
}

export async function compressResponse(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (request.method === 'HEAD' || reply.statusCode === 204 || reply.statusCode === 304 || reply.getHeader('content-encoding')) return payload
  const type = String(reply.getHeader('content-type') ?? '')
  if (!COMPRESSIBLE.test(type)) return payload
  const encoding = preferredEncoding(request)
  if (!encoding) return payload
  if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
    if (payload.length < COMPRESS_MIN) return payload
    const started = performance.now()
    const bytes = await encode(payload, encoding)
    if (profiling) mark('compress', performance.now() - started)
    reply.header('content-encoding', encoding).header('vary', 'accept-encoding').removeHeader('content-length')
    return bytes
  }
  if (payload instanceof Readable) {
    const length = Number(reply.getHeader('content-length') ?? 0)
    if (length && length < COMPRESS_MIN) return payload
    reply.header('content-encoding', encoding).header('vary', 'accept-encoding').removeHeader('content-length')
    return payload.pipe(encoding === 'br' ? createBrotliCompress(BROTLI_PARAMS) : createGzip({ level: 6 }))
  }
  return payload
}
