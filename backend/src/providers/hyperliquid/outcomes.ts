import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { normalizedRecordSchema } from '../../domain/model.js'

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
const sides = z.tuple([z.object({ name: z.enum(['template:Yes', 'Yes']) }), z.object({ name: z.enum(['template:No', 'No']) })])
const candidate = z.object({ outcome: z.number().int().positive(), name: z.string().max(100),
  quoteToken: z.literal('USDC'), venue: z.literal('out'), description: z.string().max(1000), sideSpecs: sides })
const question = z.object({ question: z.number().int().positive(), name: z.string().max(100), description: z.string().max(2000),
  fallbackOutcome: z.number().int().positive(), namedOutcomes: z.array(z.number().int().positive()).max(200),
  settledNamedOutcomes: z.array(z.number().int().positive()).max(200).default([]) })
const touchRule = /^perp:(BTC|HYPE)\|priceDescription:\1-USDC perp mark\|seconds:3\|target:([1-9][0-9]{0,8})\|time:(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/
const stamp = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `key:value|key:value` template fields, as Hyperliquid publishes them in `outcomeMeta`. */
export function templateFields(description: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  for (const part of description.split('|')) {
    const at = part.indexOf(':')
    if (at > 0) out[part.slice(0, at)] = part.slice(at + 1)
  }
  return out
}
function instant(value: string | undefined) {
  const m = value ? stamp.exec(value) : null
  if (!m) return null
  const text = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z`
  const at = new Date(text)
  return Number.isFinite(at.getTime()) && at.toISOString() === text ? at : null
}
/** Hyperliquid's URL slug: lowercase, alphanumerics and single hyphens (the app's own normalisation). */
export function hyperliquidSlug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
}
/** The official outcome page: `out:` venue, question name (if any), outcome name, then the side. */
export function hyperliquidOutcomeUrl(parts: string[], side: 'yes' | 'no' = 'yes') {
  return 'https://app.hyperliquid.xyz/outcomes/out:' + hyperliquidSlug([...parts, side].join(' '))
}
const utcName = (at: Date) => {
  const h = at.getUTCHours(), m = String(at.getUTCMinutes()).padStart(2, '0')
  return `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()} at ${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'} UTC`
}
const grouped = (n: string) => n.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const day = (at: Date) => `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}, ${at.getUTCFullYear()}`
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim()

export interface HyperliquidCatalogRow {
  id: string; family: 'price_touch' | 'policy_rate_decision' | 'tournament_winner'
  /** Trading stops at this instant; after it a quote is ineligible. */
  deadline: Date
  /** When the outcome is scheduled to be decided (the decision or the touch deadline; a tournament's latest deadline). */
  resolvesAt: Date
  eventId: string; eventName: string; title: string; rules: string; link: string; eventLink: string
  underlying?: 'BTC' | 'HYPE'; threshold?: string
  outcomes: Array<{ id: string; side: 'yes' | 'no' }>
}

/** Standalone price-touch outcomes and the named outcomes of supported questions. A question is one event; each of its
 *  named outcomes is a Yes/No market of that event, exactly as Hyperliquid lists them. Fallback outcomes, settled
 *  outcomes and unsupported templates are excluded and counted. */
export function hyperliquidCatalog(meta: { outcomes: unknown[]; questions?: unknown[] | undefined }) {
  const byId = new Map<number, z.infer<typeof candidate>>()
  for (const item of meta.outcomes) {
    const row = candidate.safeParse(item).data
    if (row && hyperliquidOutcomeId.safeParse(String(row.outcome)).success) byId.set(row.outcome, row)
  }
  const legs = (id: string) => [{ id: '#' + id + '0', side: 'yes' as const }, { id: '#' + id + '1', side: 'no' as const }]
  const supported: HyperliquidCatalogRow[] = []
  const inQuestion = new Set<number>()
  for (const item of meta.questions ?? []) {
    const q = question.safeParse(item).data
    if (!q) continue
    for (const id of [q.fallbackOutcome, ...q.namedOutcomes]) inQuestion.add(id)
    const f = templateFields(q.description)
    const family = q.name === 'template:policyRateDecision' ? 'policy_rate_decision' as const
      : q.name === 'template:sportsTournamentWinner' ? 'tournament_winner' as const : null
    if (!family) continue
    const eventName = family === 'policy_rate_decision' ? `${f.institution ?? ''} ${f.decisionLabel ?? ''} rate decision`
      : `${f.season ?? ''} ${f.competition ?? ''} winner`
    const deadline = instant(family === 'policy_rate_decision' ? f.decisionDeadline : f.resolutionDeadline)
    const scheduled = family === 'policy_rate_decision' ? instant(f.scheduledDecision) : deadline
    if (!deadline || !scheduled || !tidy(eventName) || /\s{2,}|^\s|\s$/.test(tidy(eventName))) continue
    const named = q.namedOutcomes.filter((id) => !q.settledNamedOutcomes.includes(id))
      .flatMap((id) => { const row = byId.get(id); return row ? [row] : [] })
    const titled = named.flatMap((row) => {
      const name = family === 'policy_rate_decision'
        ? { 'template:policyRateNoChange': 'No change', 'template:policyRateDecrease': 'Decrease', 'template:policyRateIncrease': 'Increase' }[row.name]
        : row.name === 'template:sportsTournamentParticipant' ? templateFields(row.description).participant : undefined
      return name && name.trim() ? [{ row, name: tidy(name) }] : []
    })
    if (!titled.length) continue
    // The app opens a question on its first named outcome.
    const eventLink = hyperliquidOutcomeUrl([eventName, titled[0]!.name])
    for (const { row, name } of titled) {
      const id = String(row.outcome)
      // Rules belong to the event (the question), which every named outcome shares; the outcome is its market title.
      supported.push({ id, family, deadline, resolvesAt: scheduled, eventId: 'q' + q.question, eventName: tidy(eventName), title: name,
        rules: [q.name, q.description].join('\n'), link: hyperliquidOutcomeUrl([eventName, name]), eventLink,
        outcomes: legs(id) })
    }
  }
  for (const row of byId.values()) {
    if (inQuestion.has(row.outcome) || row.name !== 'template:priceTouch') continue
    const match = touchRule.exec(row.description)
    const deadline = match ? instant(`${match[3]}${match[4]}${match[5]}-${match[6]}${match[7]}`) : null
    if (!match || !deadline) continue
    const underlying = match[1] as 'BTC' | 'HYPE'
    const id = String(row.outcome)
    const link = hyperliquidOutcomeUrl([`${underlying} touches ${match[2]} by ${utcName(deadline)}`])
    supported.push({ id, family: 'price_touch', deadline, resolvesAt: deadline, eventId: id,
      eventName: `${underlying} touches ${grouped(match[2]!)} by ${day(deadline)}`, title: `${underlying} touches ${grouped(match[2]!)} by ${day(deadline)}`,
      // The rule identity recorded since the first release of this family; it never changes for a listed outcome.
      rules: underlying + '-USDC perpetual mark touches ' + match[2] + ' for 3 seconds by ' + deadline.toISOString(),
      link, eventLink: link, underlying, threshold: match[2]!, outcomes: legs(id) })
  }
  return supported
}

/** The canonical market record of a supported outcome, as discovery and account acquisition both register it. */
export function hyperliquidMarketRecord(row: HyperliquidCatalogRow, lifecycle: 'open' | 'closed' | 'unknown', retrievedAt: Date) {
  return normalizedRecordSchema.parse({ kind: 'market', externalEventId: row.eventId, externalMarketId: row.id,
    eventName: row.eventName, marketTitle: row.title, marketLifecycle: lifecycle, eventLifecycle: 'unknown',
    settlementAssetCode: 'USDC', rawPayload: {}, sourceUpdatedAt: retrievedAt.toISOString(),
    eventSourceUpdatedAt: retrievedAt.toISOString(), eventResolvesAt: row.resolvesAt.toISOString(), eventDescription: null,
    resolutionRules: row.rules, settlementRules: null,
    outcomes: row.outcomes.map((leg) => ({ externalId: leg.id, name: leg.side.toUpperCase(), outcomeType: leg.side,
      payoutAmount: null, settlementAssetCode: 'USDC' })) })
}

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
    const rows = z.object({ outcomes: z.array(z.unknown()).max(1500), questions: z.array(z.unknown()).max(500).optional() })
      .parse(await this.info({ type: 'outcomeMeta' }, signal, 2_000_000))
    const supported = hyperliquidCatalog(rows)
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

  /** Every supported outcome Hyperliquid still lists, including those past their trading deadline. */
  async supportedOutcomes(signal: AbortSignal) {
    await this.coverage(signal)
    return this.catalog!.rows.supported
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

  /** The account's fills from `startTime` (ms, inclusive), oldest first, at most 2,000 per reply. The venue keeps only
   *  the 10,000 most recent fills of an account. */
  async accountFillsByTime(address: string, startTime: number, signal: AbortSignal) {
    const user = hyperliquidAccountAddress.parse(address)
    if (!Number.isSafeInteger(startTime) || startTime < 0) throw new Error('hyperliquid_fill_window_invalid')
    const reply = await this.info({ type: 'userFillsByTime', user, startTime, aggregateByTime: false }, signal, 1_500_000)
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
