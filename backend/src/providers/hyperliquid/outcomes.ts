import { Decimal } from 'decimal.js'
import { z } from 'zod'

export const hyperliquidAccountAddress = z.string().regex(/^0x[0-9a-f]{40}$/i).transform((value) => value.toLowerCase())
export const hyperliquidOutcomeId = z.string().regex(/^[1-9][0-9]{0,8}$/)
const price = z.string().regex(/^(?:0|1)(?:\.\d{1,12})?$/).refine((value) => Number(value) <= 1)
export interface OutcomeBookEvidence {
  bestBid: string
  bestAsk: string
  bidQuantity: string
  askQuantity: string
  absoluteSpread: string
  relativeSpread: string | null
}
const timestamp = z.number().int().positive().max(4_102_444_800_000)
const candidate = z.object({ outcome: z.number().int().positive(), name: z.literal('template:priceTouch'),
  quoteToken: z.literal('USDC'), venue: z.literal('out'), description: z.string().max(1000),
  sideSpecs: z.tuple([z.object({ name: z.literal('template:Yes') }), z.object({ name: z.literal('template:No') })]) })
const touchRule = /^perp:(BTC|HYPE)\|priceDescription:\1-USDC perp mark\|seconds:3\|target:([1-9][0-9]{0,8})\|time:(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/

export class OutcomeNotListed extends Error {}
export class OutcomeDefinitionConflict extends Error {}

export class HyperliquidOutcomes {
  private catalogRefresh?: ReturnType<HyperliquidOutcomes['loadCatalog']> | undefined
  private catalog?: { until: number; rows: Awaited<ReturnType<HyperliquidOutcomes['loadCatalog']>> }

  constructor(private readonly fetcher = fetch) {}

  private async info(payload: object, signal: AbortSignal, limit = 512_000): Promise<unknown> {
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
        if (size > limit) throw new Error('hyperliquid_response_size')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  private async loadCatalog(signal: AbortSignal) {
    const rows = z.object({ outcomes: z.array(z.unknown()).max(1500) }).parse(await this.info({ type: 'outcomeMeta' }, signal))
    const supported = rows.outcomes.flatMap((item) => {
      const row = candidate.safeParse(item).data
      if (!row || !hyperliquidOutcomeId.safeParse(String(row.outcome)).success) return []
      const match = touchRule.exec(row.description)
      if (!match) return []
      const deadlineText = `${match[3]}-${match[4]}-${match[5]}T${match[6]}:${match[7]}:00.000Z`
      const deadline = new Date(deadlineText)
      if (!Number.isFinite(deadline.getTime()) || deadline.toISOString() !== deadlineText) return []
      const underlying = match[1] as 'BTC' | 'HYPE'
      const id = String(row.outcome)
      return [{ id, deadline, underlying, threshold: match[2]!,
        title: underlying + '-USDC perpetual mark touches ' + match[2] + ' for 3 seconds by ' + deadline.toISOString(),
        outcomes: [{ id: '#' + id + '0', side: 'yes' as const }, { id: '#' + id + '1', side: 'no' as const }] }]
    })
    const excludedByFamily: Record<string, number> = Object.create(null)
    const accepted = new Set(supported.map((row) => row.id))
    for (const value of rows.outcomes) {
      const raw = z.object({ outcome: z.number(), name: z.string().max(100) }).safeParse(value).data
      if (raw && accepted.has(String(raw.outcome))) continue
      const family = raw?.name.startsWith('template:') ? raw.name : 'other_or_malformed'
      excludedByFamily[family] = (excludedByFamily[family] ?? 0) + 1
    }
    const rawIds = new Set(rows.outcomes.flatMap((row) => {
      const id = z.object({ outcome: z.number().int() }).safeParse(row).data?.outcome
      return id === undefined ? [] : [String(id)]
    }))
    return { supported, rawIds, rawCount: rows.outcomes.length, excludedByFamily }
  }

  async coverage(signal: AbortSignal) {
    if (!this.catalog || this.catalog.until <= Date.now()) {
      this.catalogRefresh ??= this.loadCatalog(AbortSignal.timeout(6500)).finally(() => { this.catalogRefresh = undefined })
      const rows = await this.catalogRefresh
      signal.throwIfAborted()
      this.catalog = { rows, until: Date.now() + 30_000 }
    }
    signal.throwIfAborted()
    const { supported, rawCount, excludedByFamily } = this.catalog.rows
    return { rawCount, excludedByFamily, markets: supported.filter((row) => row.deadline.getTime() > Date.now()), supportedCount: supported.length }
  }

  async discover(signal: AbortSignal) {
    return (await this.coverage(signal)).markets
  }

  async lookup(id: string, signal: AbortSignal) {
    await this.coverage(signal)
    const matches = this.catalog!.rows.supported.filter((row) => row.id === id)
    if (!matches.length && !this.catalog!.rows.rawIds.has(id)) throw new OutcomeNotListed()
    if (!matches.length) throw new OutcomeDefinitionConflict()
    if (matches.length !== 1) throw new OutcomeDefinitionConflict()
    const row = matches[0]!
    const quotes = []
    const diagnostics: Record<string, string> = {}
    for (const leg of row.outcomes) {
      if (Date.now() >= row.deadline.getTime()) break
      const level = z.object({ px: price, sz: z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/).refine((size) => Number(size) > 0) })
      const schema = z.object({ coin: z.literal(leg.id), time: timestamp,
        levels: z.tuple([z.array(level).max(20), z.array(level).max(20)]) })
      let book: z.infer<typeof schema>
      try {
        book = schema.parse(await this.info({ type: 'l2Book', coin: leg.id }, signal))
      } catch {
        diagnostics[leg.id] = 'book_unavailable_or_malformed'
        continue
      }
      const retrievedAt = new Date()
      const observedAt = new Date(book.time)
      const [bid, ask] = book.levels.map((levels) => levels[0])
      if (!bid || !ask || Number(bid.px) > Number(ask.px) || observedAt > retrievedAt
        || retrievedAt.getTime() - book.time > 120_000 || retrievedAt >= row.deadline) {
        diagnostics[leg.id] = 'empty_crossed_stale_or_ineligible'
        continue
      }
      const midpoint = new Decimal(bid.px).plus(ask.px).div(2)
      const spread = new Decimal(ask.px).minus(bid.px)
      const liquidity: OutcomeBookEvidence = { bestBid: bid.px, bestAsk: ask.px, bidQuantity: bid.sz,
        askQuantity: ask.sz, absoluteSpread: spread.toFixed(), relativeSpread: midpoint.isZero() ? null : spread.div(midpoint).toFixed(12) }
      quotes.push({ id: leg.id, asset: 'USDC', price: midpoint.toFixed(), observedAt, retrievedAt, liquidity })
    }
    signal.throwIfAborted()
    return { ...row, quotes, diagnostics, retrievedAt: new Date() }
  }

  async accountBalances(address: string, signal: AbortSignal) {
    const user = hyperliquidAccountAddress.parse(address)
    const reply = await this.info({ type: 'spotClearinghouseState', user }, signal)
    return z.object({ balances: z.array(z.unknown()).max(2000) }).parse(reply).balances
  }

  async accountFills(address: string, signal: AbortSignal) {
    const user = hyperliquidAccountAddress.parse(address)
    const reply = await this.info({ type: 'userFills', user, aggregateByTime: false }, signal, 1_500_000)
    return z.array(z.unknown()).max(2000).parse(reply)
  }

  async history(coin: string, from: number, through: number, signal: AbortSignal) {
    if (!/^#[1-9][0-9]{0,8}[01]$/.test(coin) || through <= from) throw new Error('hyperliquid_history_scope')
    const first = Math.max(from, through - 48 * 3_600_000)
    const data = z.array(z.object({ s: z.literal(coin), i: z.literal('1h'),
      t: timestamp, T: timestamp, c: price, n: z.number().int().nonnegative() })).max(50)
      .parse(await this.info({ type: 'candleSnapshot', req: { coin, interval: '1h', startTime: Math.floor(first / 3_600_000) * 3_600_000, endTime: through } }, signal))
    return data.filter((row) => row.n > 0 && row.T === row.t + 3_599_999 && row.T >= first && row.T <= through)
      .map((row) => ({ at: new Date(row.T).toISOString(), price: row.c }))
  }
}
