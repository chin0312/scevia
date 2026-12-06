import { z } from 'zod'

const signature = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/)
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
export const solanaSignature = signature

type Budget = { reserve(provider: string, units?: number): Promise<void> }

export class HeliusError extends Error {
  constructor(readonly code: 'helius_unavailable' | 'helius_rate_limited' | 'helius_response_invalid' | 'helius_response_size') { super(code) }
}

/**
 * Finalized-commitment Solana reads through Helius. Every request is charged to the durable `helius` budget
 * before it is sent. Responses are size-bounded and parsed; nothing here is trusted until a decoder checks it.
 */
export class HeliusTransactions {
  constructor(private readonly key: string, private readonly budget?: Budget, private readonly transport: typeof fetch = fetch) {}

  private async call(method: string, params: unknown[], signal: AbortSignal, units = 1, limit = 4_000_000): Promise<unknown> {
    await this.budget?.reserve('helius', units)
    let response: Response
    try {
      response = await this.transport('https://mainnet.helius-rpc.com/?' + new URLSearchParams({ 'api-key': this.key }), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
    } catch { throw new HeliusError('helius_unavailable') }
    if (response.status === 429) throw new HeliusError('helius_rate_limited')
    if (!response.ok || !response.body) throw new HeliusError('helius_unavailable')
    const text = await response.text()
    if (text.length > limit) throw new HeliusError('helius_response_size')
    let body: unknown
    try { body = JSON.parse(text) } catch { throw new HeliusError('helius_response_invalid') }
    const parsed = z.object({ result: z.unknown().optional(), error: z.object({ code: z.number() }).passthrough().optional() }).safeParse(body)
    if (!parsed.success || parsed.data.error) {
      if (parsed.data?.error?.code === 429 || parsed.data?.error?.code === -32429) throw new HeliusError('helius_rate_limited')
      throw new HeliusError('helius_response_invalid')
    }
    return parsed.data.result
  }

  /** A finalized, jsonParsed transaction or null when the cluster does not have it at finalized commitment. */
  async transaction(sig: string, signal: AbortSignal): Promise<unknown | null> {
    signature.parse(sig)
    const params = [sig, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]
    for (let attempt = 0; ; attempt++) {
      try { return await this.call('getTransaction', params, signal) ?? null } catch (error) {
        if (!(error instanceof HeliusError) || error.code !== 'helius_rate_limited' || attempt >= 2) throw error
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt))
      }
    }
  }

  async finalizedSlot(signal: AbortSignal) {
    return z.number().int().positive().parse(await this.call('getSlot', [{ commitment: 'finalized' }], signal))
  }

  /**
   * Ascending finalized signatures touching `owner`, starting strictly after `afterSlot`. Helius'
   * getTransactionsForAddress pagination token resumes a page. Failed transactions are returned with `err`.
   */
  async signaturesForAddress(owner: string, scope: { fromSlot?: number | null; afterSlot?: number | null; paginationToken?: string | null; limit?: number }, signal: AbortSignal) {
    address.parse(owner)
    const result = z.object({ data: z.array(z.object({ signature, slot: z.number().int().positive(),
      err: z.unknown().nullable().optional(), blockTime: z.number().int().nullable().optional() }).passthrough()).max(1000),
    paginationToken: z.string().max(400).nullable().optional() }).parse(await this.call('getTransactionsForAddress', [owner, {
      transactionDetails: 'signatures', sortOrder: 'asc', limit: Math.min(scope.limit ?? 100, 1000), commitment: 'finalized',
      ...(scope.paginationToken ? { paginationToken: scope.paginationToken } : {}),
      ...(scope.fromSlot ? { filters: { slot: { gte: scope.fromSlot } } }
        : scope.afterSlot ? { filters: { slot: { gt: scope.afterSlot } } } : {}),
    }], signal, 10))
    return { rows: result.data, paginationToken: result.paginationToken ?? null }
  }
}
