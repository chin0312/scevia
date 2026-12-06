import { Decimal } from 'decimal.js'
import { z } from 'zod'

export const manifoldMarketId = z.string().regex(/^[A-Za-z0-9]{8,64}$/)
const clock = z.number().int().positive().max(4_102_444_800_000)
const price = z.number().min(0).max(1)
const market = z.object({ id: manifoldMarketId, question: z.string().min(1).max(500),
  token: z.literal('MANA'), mechanism: z.literal('cpmm-1'), outcomeType: z.literal('BINARY'),
  probability: price, createdTime: clock, closeTime: clock, isResolved: z.boolean(),
  lastBetTime: clock.nullish() })

export function manifoldPrice(probability: number, side: 'yes' | 'no') {
  const yes = new Decimal(probability).toDecimalPlaces(12)
  return (side === 'yes' ? yes : new Decimal(1).minus(yes)).toFixed()
}

export class ManifoldMarketData {
  constructor(private readonly fetcher = fetch) {}

  private async get(path: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.fetcher('https://api.manifold.markets/v0/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]), redirect: 'error',
    })
    if (!response.ok || !response.body) throw new Error('manifold_market_data_unavailable')
    const reader = response.body.getReader()
    let size = 0
    const chunks: Uint8Array[] = []
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 512_000) throw new Error('manifold_market_data_limit')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  async discover(term: string, signal: AbortSignal) {
    const params = new URLSearchParams({ term, filter: 'open', contractType: 'BINARY', limit: '8' })
    const data = z.array(z.unknown()).max(8).parse(await this.get('search-markets?' + params, signal))
    return data.flatMap((item) => {
      const row = market.safeParse(item).data
      return row && !row.isResolved && row.closeTime > Date.now() ? [{ id: row.id, title: row.question, asset: row.token }] : []
    })
  }

  async lookup(id: string, signal: AbortSignal) {
    manifoldMarketId.parse(id)
    const row = market.parse(await this.get('market/' + id, signal))
    const retrievedAt = new Date()
    if (row.id !== id || row.closeTime <= row.createdTime || row.createdTime > retrievedAt.getTime()) {
      throw new Error('manifold_market_identity')
    }
    return { ...row, retrievedAt }
  }

  async history(id: string, from: number, through: number, cursor: string | null, signal: AbortSignal) {
    manifoldMarketId.parse(id)
    if (cursor !== null) manifoldMarketId.parse(cursor)
    const query = new URLSearchParams({ contractId: id, limit: '40', afterTime: String(from), beforeTime: String(through + 1),
      ...(cursor ? { before: cursor } : {}) })
    const fill = z.object({ id: manifoldMarketId, contractId: z.literal(id), probAfter: price,
      createdTime: clock, amount: z.number(), fills: z.array(z.object({ timestamp: clock })).optional() })
    const raw = z.array(z.unknown()).max(40).parse(await this.get('bets?' + query, signal))
    const points = raw.flatMap((value) => {
      const row = fill.safeParse(value).data
      // Resting orders or fills executed after submission do not establish the
      // post-trade price at the order creation time.
      if (!row || !row.amount || row.fills?.length !== 1 || row.fills[0]!.timestamp !== row.createdTime
        || row.createdTime < from || row.createdTime > through) return []
      return [{ at: new Date(row.createdTime).toISOString(), probability: row.probAfter }]
    })
    return { points, nextCursor: raw.length === 40
      ? z.object({ id: manifoldMarketId }).parse(raw.at(-1)).id : null }
  }
}
