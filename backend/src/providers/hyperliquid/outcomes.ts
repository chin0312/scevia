import { Decimal } from 'decimal.js'
import { z } from 'zod'

export const hyperliquidOutcomeId = z.string().regex(/^[1-9][0-9]{0,8}$/)
const price = z.string().regex(/^(?:0|1)(?:\.\d{1,12})?$/).refine((value) => Number(value) <= 1)
const timestamp = z.number().int().positive().max(4_102_444_800_000)
const candidate = z.object({ outcome: z.number().int().positive(), name: z.literal('template:priceTouch'),
  quoteToken: z.literal('USDC'), venue: z.literal('out'), description: z.string().max(1000),
  sideSpecs: z.tuple([z.object({ name: z.literal('template:Yes') }), z.object({ name: z.literal('template:No') })]) })
const underlying = /^perp:BTC\|priceDescription:BTC-USDC perp mark\|seconds:3\|target:(\d+)\|time:(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/

export class HyperliquidOutcomes {
  private catalog?: { until: number; rows: Awaited<ReturnType<HyperliquidOutcomes['loadCatalog']>> }

  constructor(private readonly fetcher = fetch) {}

  private async info(payload: object, signal: AbortSignal): Promise<unknown> {
    const response = await this.fetcher('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]), redirect: 'error',
    })
    if (!response.ok || !response.body) throw new Error('hyperliquid_outcomes_unavailable')
    const reader = response.body.getReader()
    let size = 0
    const chunks: Uint8Array[] = []
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 512_000) throw new Error('hyperliquid_response_size')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  private async loadCatalog(signal: AbortSignal) {
    const rows = z.object({ outcomes: z.array(z.unknown()).max(1500) }).parse(await this.info({ type: 'outcomeMeta' }, signal))
    return rows.outcomes.flatMap((item) => {
      const row = candidate.safeParse(item).data
      if (!row || !hyperliquidOutcomeId.safeParse(String(row.outcome)).success) return []
      const match = underlying.exec(row.description)
      if (!match) return []
      const deadline = new Date(`${match[2]}-${match[3]}-${match[4]}T${match[5]}:${match[6]}:00Z`)
      if (!Number.isFinite(deadline.getTime()) || deadline.getTime() <= Date.now()) return []
      const id = String(row.outcome)
      return [{ id, deadline, threshold: match[1]!,
        title: 'BTC-USDC perpetual mark touches ' + match[1] + ' for 3 seconds by ' + deadline.toISOString(),
        outcomes: [{ id: '#' + id + '0', side: 'yes' as const }, { id: '#' + id + '1', side: 'no' as const }] }]
    })
  }

  async discover(signal: AbortSignal) {
    if (!this.catalog || this.catalog.until <= Date.now()) {
      this.catalog = { rows: await this.loadCatalog(signal), until: Date.now() + 30_000 }
    }
    return this.catalog.rows.filter((row) => row.deadline.getTime() > Date.now())
  }

  async lookup(id: string, signal: AbortSignal) {
    const matches = (await this.discover(signal)).filter((row) => row.id === id)
    if (matches.length !== 1) throw new Error('hyperliquid_outcome_unverified')
    const row = matches[0]!
    const quotes = []
    for (const leg of row.outcomes) {
      const level = z.object({ px: price, sz: z.string().refine((size) => Number.isFinite(Number(size)) && Number(size) > 0) })
      const book = z.object({ coin: z.literal(leg.id), time: timestamp,
        levels: z.tuple([z.array(level).max(20), z.array(level).max(20)]) })
        .parse(await this.info({ type: 'l2Book', coin: leg.id }, signal))
      const retrievedAt = new Date()
      const observedAt = new Date(book.time)
      const bid = book.levels[0][0]?.px
      const ask = book.levels[1][0]?.px
      if (!bid || !ask || Number(bid) > Number(ask) || observedAt > retrievedAt
        || retrievedAt.getTime() - book.time > 120_000 || retrievedAt >= row.deadline) continue
      quotes.push({ id: leg.id, asset: 'USDC', price: new Decimal(bid).plus(ask).div(2).toFixed(), observedAt, retrievedAt })
    }
    return { ...row, quotes, retrievedAt: new Date() }
  }

  async history(coin: string, from: number, through: number, signal: AbortSignal) {
    if (!/^#[1-9][0-9]{0,8}[01]$/.test(coin) || through <= from) throw new Error('hyperliquid_history_scope')
    const first = Math.max(from, through - 48 * 3_600_000)
    const data = z.array(z.object({ s: z.literal(coin), i: z.literal('1h'),
      t: timestamp, T: timestamp, c: price, n: z.number().int().nonnegative() })).max(50)
      .parse(await this.info({ type: 'candleSnapshot', req: { coin, interval: '1h', startTime: first, endTime: through } }, signal))
    return data.filter((row) => row.n > 0 && row.T === row.t + 3_599_999 && row.T >= first && row.T <= through)
      .map((row) => ({ at: new Date(row.T).toISOString(), price: row.c }))
  }
}
