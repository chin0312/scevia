import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { onTestFinished } from 'vitest'
import { compressResponse, readCache, type ReadCacheOptions } from '../src/http/read-cache.js'

type Handler = (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => Promise<unknown>

/** A Fastify server with the read cache on one reusable route, a controllable clock, and a socket client. */
export async function harness(handler: Handler, options: Partial<ReadCacheOptions> = {}) {
  let clock: string | null = 'S1'
  const cache = readCache({ routes: new Map([['/r/:id', 'always']]), clock: async () => clock, concurrency: 1, maxWaiting: 8, ...options })
  const app = Fastify()
  app.decorateRequest('principalId', null)
  // Like the CORS plugin, every response varies on Origin before the cache or compression adds to it.
  app.addHook('onRequest', async (request, reply) => { (request as { principalId: string | null }).principalId = String(request.headers['x-owner'] ?? 'a'); reply.header('vary', 'Origin') })
  app.addHook('onSend', cache.store)
  app.addHook('onSend', compressResponse)
  await app.register(async (api) => {
    cache.register(api)
    api.get<{ Params: { id: string } }>('/r/:id', handler)
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  onTestFinished(() => app.close())
  const port = (app.server.address() as AddressInfo).port
  return { cache, setClock: (next: string | null) => { clock = next }, get: (path: string, owner = 'a', encoding?: string) => get(port, path, owner, encoding) }
}

export type Response = { status: number; body: string; headers: IncomingHttpHeaders; raw: Buffer }
export function get(port: number, path: string, owner: string, encoding?: string): { req: ClientRequest; done: Promise<Response> } {
  const req = httpRequest({ host: '127.0.0.1', port, path, agent: false, headers: { 'x-owner': owner, ...(encoding ? { 'accept-encoding': encoding } : {}) } })
  const done = new Promise<Response>((resolve, reject) => {
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString(), headers: res.headers, raw: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('error', reject)
  })
  done.catch(() => undefined) // aborted on purpose in some tests
  req.end()
  return { req, done }
}
export const json = (r: Response) => JSON.parse(r.body) as Record<string, unknown>
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (condition()) return; await sleep(5) }
  throw new Error('timed out waiting for ' + what)
}
export function deferred() { let open!: () => void; const promise = new Promise<void>((resolve) => { open = resolve }); return { promise, open } }
/** All slots released, no queue, no pending shared computation. */
export function idle(cache: ReturnType<typeof readCache>) { return cache.gate.active === 0 && cache.gate.waiting === 0 && cache.flights.size === 0 }

