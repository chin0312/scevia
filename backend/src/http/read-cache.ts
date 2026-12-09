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

/** A place in a `Gate`: queued until `admitted` resolves, then running until released. */
export interface Slot {
  readonly admitted: Promise<void>
  /** Leaves the queue if still waiting (returns true); a running slot is only freed by `release`. */
  cancel(): boolean
  /** Frees the slot (or leaves the queue). Idempotent: a slot is released exactly once. */
  release(): void
}
export class GateFull extends Error { constructor() { super('gate_full') } }

/**
 * Bounds concurrently running expensive work and the number of callers waiting for it. Waiting callers hold no database
 * connection; a caller that goes away while queued leaves the queue; a full queue refuses instead of growing.
 */
export class Gate {
  private running = 0
  private readonly queue = new Set<() => void>()
  constructor(private readonly limit: number, private readonly maxWaiting = Number.POSITIVE_INFINITY) {}
  /** A slot, or null when `maxWaiting` callers are already queued. */
  acquire(): Slot | null {
    let phase: 'queued' | 'running' | 'released' = 'queued'
    let admit!: () => void
    const admitted = new Promise<void>((resolve) => { admit = resolve })
    const start = () => { phase = 'running'; admit() }
    if (this.running < this.limit) { this.running++; start() }
    else if (this.queue.size >= this.maxWaiting) return null
    else this.queue.add(start)
    const leave = () => { this.queue.delete(start); phase = 'released' }
    return {
      admitted,
      cancel: () => { if (phase !== 'queued') return false; leave(); return true },
      release: () => {
        if (phase === 'released') return
        if (phase === 'queued') { leave(); return }
        phase = 'released'
        const next = this.queue.values().next()
        if (next.done) this.running--
        else { this.queue.delete(next.value); next.value() }
      },
    }
  }
  async run<T>(work: () => Promise<T>): Promise<T> {
    const slot = this.acquire()
    if (!slot) throw new GateFull()
    await slot.admitted
    try { return await work() } finally { slot.release() }
  }
  get waiting() { return this.queue.size }
  get active() { return this.running }
}

/**
 * Single-flight, bounded and revision-keyed memo for deterministic computations. A concurrent caller with the same key
 * shares the in-flight promise; a failure is never stored. When a shared computation fails, its followers start one new
 * shared computation (the first follower leads it, with its own `work`) instead of each computing independently; if
 * that one fails too, they receive its failure. Values are frozen in tests so a consumer that mutates shared evidence
 * fails loudly instead of corrupting another request.
 */
export class SingleFlight<V> {
  private readonly pending = new Map<string, Promise<V>>()
  private readonly done: BoundedCache<V>
  hits = 0
  misses = 0
  constructor(maxEntries: number, maxBytes: number, ttlMs: number, private readonly size: (value: V) => number = () => 1) {
    this.done = new BoundedCache(maxEntries, maxBytes, ttlMs)
  }
  run(key: string, work: () => Promise<V>, retries = 1): Promise<V> {
    const hit = this.done.get(key)
    if (hit !== undefined) { this.hits++; return Promise.resolve(hit) }
    const flight = this.pending.get(key)
    if (flight) {
      this.hits++
      return retries > 0 ? flight.catch(() => this.run(key, work, retries - 1)) : flight
    }
    this.misses++
    const promise = work().then((value) => {
      if (process.env.SCEVIA_FREEZE_SHARED === '1') deepFreeze(value)
      this.done.set(key, value, this.size(value))
      return value
    }).finally(() => { if (this.pending.get(key) === promise) this.pending.delete(key) })
    this.pending.set(key, promise)
    return promise
  }
  get inFlight() { return this.pending.size }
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

type Stored = { status: number; body: string; type: string; headers: Record<string, string>; encoded: Map<string, Promise<Buffer>> }
/** What a computation gives the requests waiting for it: its validated result; `own` when its response is valid but not
 *  reusable (an opt-in route that didn't opt in, or a caller-specific refusal), so each computes its own; or null when it
 *  failed, was refused or wasn't valid for its snapshot, so they look again. */
type Outcome = Stored | 'own' | null
type Leader = { resolve: (row: Outcome) => void }
type CacheState = { key: string; clock: Clock; leader?: Leader; cacheable?: boolean; served?: boolean; slot?: Slot }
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
  /** The current database snapshot (an autocommit statement), or null when none can be established. */
  clock: () => Promise<Clock | null>
  maxEntries?: number
  maxBytes?: number
  ttlMs?: number
  /** Concurrent computations of reusable routes; additional callers wait without holding a connection. */
  concurrency?: number
  /** Callers that may wait for a computation slot; beyond it a request is refused as busy (503, retry later). */
  maxWaiting?: number
}

/** Computations a waiting request follows before it is refused as busy: at most this many run per key, however many
 *  requests wait for it. */
const FOLLOW_ATTEMPTS = 3
/** Validated client errors that follow from the snapshot and the request (not 408/429, which depend on the caller). */
const shareable = (status: number) => status === 200 || (status >= 400 && status < 500 && status !== 408 && status !== 429)

/**
 * Registers the lookup (after authorization, inside the private API) and returns the root-level store hook.
 * `store` must be added at the root before compression so it receives the serialized JSON.
 *
 * A response is stored, and shared with waiting requests, only when the snapshot read after the handler finished equals
 * the snapshot of its key: no transaction committed (or was even assigned an id) in between, so every statement the
 * handler ran, in whatever transaction, observed exactly that snapshot. Otherwise the response is returned to its own
 * caller only, and the requests that waited for it look again under a fresh snapshot, where one of them leads.
 */
export function readCache(options: ReadCacheOptions) {
  const responses = new BoundedCache<Stored>(options.maxEntries ?? 400, options.maxBytes ?? 96 * 1024 * 1024, options.ttlMs ?? 15 * 60_000)
  const flights = new Map<string, Promise<Outcome>>()
  const gate = new Gate(options.concurrency ?? 4, options.maxWaiting ?? 64)
  const stats = { hits: 0, shared: 0, misses: 0, stored: 0, invalidated: 0, busy: 0, abandoned: 0 }

  async function send(request: FastifyRequest, reply: FastifyReply, row: Stored) {
    if (row.status !== 200) return reply.code(row.status).type(row.type).send(withRequestId(row.body, request.id))
    for (const [name, value] of Object.entries(row.headers)) reply.header(name, value)
    if (row.headers.etag && request.headers['if-none-match'] === row.headers.etag) return reply.code(304).send()
    const encoding = preferredEncoding(request)
    if (encoding && row.body.length >= COMPRESS_MIN) {
      let encoded = row.encoded.get(encoding)
      if (!encoded) { encoded = encode(row.body, encoding); row.encoded.set(encoding, encoded) }
      const bytes = await encoded
      varyOnEncoding(reply.header('content-encoding', encoding))
      return reply.type(row.type).send(bytes)
    }
    return reply.type(row.type).send(row.body)
  }

  /** Resolves `work`, or 'gone' as soon as the client has disconnected (checked first, so a missed event can't hang). */
  function unlessGone<T>(reply: FastifyReply, work: Promise<T>): Promise<T | 'gone'> {
    if (reply.raw.destroyed) return Promise.resolve('gone')
    let onClose!: () => void
    const gone = new Promise<'gone'>((resolve) => { onClose = () => resolve('gone'); reply.raw.once('close', onClose) })
    return Promise.race([work, gone]).finally(() => reply.raw.removeListener('close', onClose))
  }
  /** Ends a request whose client is gone without running its handler (the status only reaches the log). */
  function abandon(request: FastifyRequest, reply: FastifyReply) {
    stats.abandoned++
    const state = (request as WithState)[STATE]
    if (state) { state.served = true; finish(state, null) }
    return reply.code(499).send(errorBody(request.id, 'client_closed_request', 'The client closed the request.'))
  }

  /** Refuses a request the service can't take now; anyone waiting for its computation looks again. */
  function busy(request: FastifyRequest, reply: FastifyReply) {
    stats.busy++
    const state = (request as WithState)[STATE]
    if (state) { state.served = true; finish(state, null) }
    return reply.code(503).header('retry-after', '2').send(errorBody(request.id, 'service_busy', 'The service is busy. Try again shortly.'))
  }

  function register(api: FastifyInstance) {
    api.addHook('preHandler', async (request, reply) => {
      if (request.method !== 'GET' || reply.sent) return
      const url = request.routeOptions.url ?? ''
      if (!options.routes.has(url) || !request.principalId) return
      let state: CacheState | undefined
      for (let attempt = 0; ; attempt++) {
        if (attempt === FOLLOW_ATTEMPTS) return busy(request, reply)
        const started = performance.now()
        const clock = await options.clock().catch(() => null)
        if (profiling) mark('cache_clock', performance.now() - started)
        if (!clock) return
        const key = keyOf([url, request.principalId, request.params, normalizedQuery(request.query), clock])
        state = { key, clock }
        ;(request as WithState)[STATE] = state
        const stored = responses.get(key)
        if (stored) { stats.hits++; state.served = true; if (profiling) mark('cache_hit', 0); return send(request, reply, stored) }
        const flight = flights.get(key)
        if (!flight) {
          let resolve!: (row: Outcome) => void
          const promise = new Promise<Outcome>((r) => { resolve = r })
          flights.set(key, promise)
          let settled = false
          state.leader = { resolve: (row) => {
            if (settled) return
            settled = true
            if (flights.get(key) === promise) flights.delete(key)
            resolve(row)
          } }
          break
        }
        const shared = await unlessGone(reply, flight)
        if (shared === 'gone') return abandon(request, reply)
        if (shared === 'own') break // not reusable: computed like any uncached read (within the gate below)
        if (shared) { stats.shared++; state.served = true; if (profiling) mark('cache_shared', 0); return send(request, reply, shared) }
        // The computation it waited for failed, was refused, or wasn't valid for its snapshot: look again under a fresh
        // snapshot, where the first to look leads the next computation and the others wait for it.
      }
      stats.misses++
      if (options.routes.get(url) === 'always') state.cacheable = true
      // Bound the expensive work that can run at once; the handler starts when a slot frees.
      const slot = gate.acquire()
      if (!slot) return busy(request, reply)
      state.slot = slot
      const admitted = await unlessGone(reply, slot.admitted)
      if (admitted === 'gone' && slot.cancel()) return abandon(request, reply)
      // Admitted (also when the client left at the moment of admission): the slot is held until this request responds.
    })
    // Every response goes through `store`; this only frees a slot if a response somehow bypassed it.
    api.addHook('onResponse', async (request) => { const state = (request as WithState)[STATE]; if (state && !state.served) finish(state, null) })
  }

  function finish(state: CacheState | undefined, row: Outcome) {
    state?.slot?.release()
    state?.leader?.resolve(row)
  }

  /**
   * Root onSend hook: frees the computation slot and returns the payload at once. A reusable result is validated
   * against its snapshot afterwards, off the response path: a handler may send from inside its own transaction, so
   * waiting here for another connection could hold the response (and that connection) while the pool is exhausted.
   * The result is then stored if 200, and shared with the requests waiting for it.
   */
  async function store(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
    const state = (request as WithState)[STATE]
    if (!state || state.served) return payload
    state.served = true
    state.slot?.release()
    // A server error is a failure (waiting requests retry, bounded); any other response that isn't reusable lets each
    // waiting request compute its own.
    if (reply.statusCode >= 500) { finish(state, null); return payload }
    if (!state.cacheable || !shareable(reply.statusCode) || typeof payload !== 'string') { finish(state, 'own'); return payload }
    const headers: Record<string, string> = {}
    for (const name of ['etag', 'cache-control']) {
      const value = reply.getHeader(name)
      if (typeof value === 'string') headers[name] = value
    }
    const row: Stored = { status: reply.statusCode, body: payload, type: String(reply.getHeader('content-type') ?? 'application/json; charset=utf-8'), headers, encoded: new Map() }
    void options.clock().catch(() => null).then((after) => {
      if (after !== state.clock) { stats.invalidated++; finish(state, null); return }
      if (row.status === 200) { responses.set(state.key, row, row.body.length * 2 + 512); stats.stored++ }
      finish(state, row)
    })
    return payload
  }

  /** Resolves once no computation is waiting to be validated or shared (tests and diagnostics). */
  async function settled() {
    while (flights.size) await Promise.allSettled(flights.values())
  }

  return { register, store, stats, responses, gate, flights, settled, clear: () => responses.clear() }
}

/** A shared error body names the request it is returned to. */
function withRequestId(body: string, requestId: string) {
  try {
    const parsed = JSON.parse(body) as { error?: { requestId?: unknown } }
    if (parsed?.error && typeof parsed.error === 'object' && 'requestId' in parsed.error) { parsed.error.requestId = requestId; return JSON.stringify(parsed) }
  } catch { /* not JSON: returned as is */ }
  return body
}

function errorBody(requestId: string, code: string, message: string) {
  return { error: { code, message, requestId } }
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

/** Adds Accept-Encoding to Vary, keeping what is already there (CORS varies on Origin). */
function varyOnEncoding(reply: FastifyReply) {
  const current = reply.getHeader('vary')
  const values = (Array.isArray(current) ? current.join(',') : String(current ?? '')).split(',').map((v) => v.trim()).filter(Boolean)
  if (values.includes('*') || values.some((v) => v.toLowerCase() === 'accept-encoding')) return reply
  return reply.header('vary', [...values, 'Accept-Encoding'].join(', '))
}

export async function compressResponse(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (request.method === 'HEAD' || reply.statusCode === 204 || reply.statusCode === 304 || reply.getHeader('content-encoding')) return payload
  const type = String(reply.getHeader('content-type') ?? '')
  if (!COMPRESSIBLE.test(type)) return payload
  // The representation depends on Accept-Encoding whether or not this one is compressed.
  varyOnEncoding(reply)
  const encoding = preferredEncoding(request)
  if (!encoding) return payload
  if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
    if (payload.length < COMPRESS_MIN) return payload
    const started = performance.now()
    const bytes = await encode(payload, encoding)
    if (profiling) mark('compress', performance.now() - started)
    reply.header('content-encoding', encoding).removeHeader('content-length')
    return bytes
  }
  if (payload instanceof Readable) {
    const length = Number(reply.getHeader('content-length') ?? 0)
    if (length && length < COMPRESS_MIN) return payload
    reply.header('content-encoding', encoding).removeHeader('content-length')
    return payload.pipe(encoding === 'br' ? createBrotliCompress(BROTLI_PARAMS) : createGzip({ level: 6 }))
  }
  return payload
}
